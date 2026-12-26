import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { access, copyFile, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'

import { EPIC_HELP, isEpic, isTime, parseRecord, stopWords } from './contract.ts'
import type { LineRuling, LogLine, LogRecord, StopEvent } from '../types/index.d.ts'
import type { Entry, Outcome } from './contract.ts'
import { HOLD_MS } from './limits.ts'

const MARKER = '.agent-share-ready'
const READ_POOL = 32
const PICTURE_MAX_BYTES = 10 * 1024 * 1024

export class ShareMissing extends Error {}

// `host`: for a person who reads the file. A Mac can change its name with the network, so no ID uses it.
type Stored<T> = T & { id: string; host: string }
export type StoredLine = Stored<LogLine> & { shot?: string }
export type StoredStop = Stored<StopEvent>
export type StoredRuling = Stored<LineRuling>
// `lines` and `rulings`: the IDs that the page showed as new. `state`: a hash of all that it showed. `latest`: the number
// of the last run when this one ended, which is higher than its own when another one took the epic.
export type RunEnd = {
  outcome: 'published' | 'failed' | 'unchanged'
  latest: number
  lines: string[]
  rulings: string[]
  state: string
}
// One run of `digest`. `end`: null while it runs, or when it stopped with no end.
export type Run = { number: number; at: number; holdMs: number; end: RunEnd | null }

export type Epic = {
  lines: StoredLine[]
  stops: StoredStop[]
  rulings: StoredRuling[]
  // By number.
  runs: Run[]
  // Line ID by line number.
  numbers: Map<number, string>
  // Files that hold no record that a page can show.
  damaged: string[]
}

export const logRoot = () => process.env.DECISIONS_LOG_ROOT || join(homedir(), '.shared')

const acted = (root: string, epic: string) => join(root, epic, 'acted')
export const shotPath = (root: string, epic: string, shot: string) => join(acted(root, epic), 'shots', shot)

const exists = (path: string) =>
  access(path, constants.F_OK).then(
    () => true,
    () => false,
  )

// The marker tells a mounted share from an empty mount point and from a local directory of the same name.
export async function requireShare(root: string) {
  if (!(await exists(join(root, MARKER)))) {
    throw new ShareMissing(
      `${root} has no ${MARKER}: the share is not mounted. Do not make the marker or the directory.`,
    )
  }
}

const temporaryName = (name: string) => `.tmp-${name}-${process.pid}-${randomBytes(4).toString('hex')}`

// Readers never see a half-written file: they skip temporary names, and a rename is one step. The first writer wins, so
// a retry keeps the time of the first try.
async function placeOnce(directory: string, name: string, fill: (temporary: string) => Promise<void>) {
  if (await exists(join(directory, name))) return
  const temporary = join(directory, temporaryName(name))
  try {
    await fill(temporary)
    await rename(temporary, join(directory, name))
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

const writeOnce = (directory: string, name: string, body: string) =>
  placeOnce(directory, name, temporary => writeFile(temporary, body, { flag: 'wx' }))

// How long ago a file of the share was written, by the clock of the share: the clocks of two machines can differ by more
// than the limits here.
async function ageOf(directory: string, name: string): Promise<number> {
  const probe = join(directory, temporaryName('now'))
  try {
    await writeFile(probe, '-', { flag: 'wx' })
    const [now, then] = await Promise.all([stat(probe), stat(join(directory, name))])

    return now.mtimeMs - then.mtimeMs
  } finally {
    await rm(probe, { force: true }).catch(() => undefined)
  }
}

// Makes a file that only one process on any machine can make. False: it exists.
async function createOnce(path: string, body: string): Promise<boolean> {
  try {
    const handle = await open(path, 'wx')
    try {
      await handle.writeFile(body)
    } finally {
      await handle.close()
    }

    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

const hash = (parts: unknown) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16)

// A second try of the same record gives the same file: a line leaves its time out, because a shell makes a new one.
function recordId(record: LogRecord): string {
  switch (record.type) {
    case 'line': {
      const { at: _, ...content } = record

      return hash(Object.entries(content).sort(([left], [right]) => (left < right ? -1 : 1)))
    }
    case 'stop':
      return hash([record.uid, record.event, record.at])
    case 'ruling':
      return hash([record.session, record.line, record.ruling, record.at])
  }
}

const PICTURES = [
  { extension: '.png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { extension: '.jpg', magic: [0xff, 0xd8, 0xff] },
]

async function pictureExtension(path: string): Promise<string | { refusal: string }> {
  const size = await stat(path).then(
    found => (found.isFile() ? found.size : 0),
    () => 0,
  )
  if (size === 0) return { refusal: `screenshot: ${path} is not a file.` }
  if (size > PICTURE_MAX_BYTES) return { refusal: 'screenshot: the picture is larger than 10 MB.' }
  try {
    const handle = await open(path)
    try {
      const { buffer } = await handle.read({ buffer: Buffer.alloc(4), position: 0 })
      const picture = PICTURES.find(({ magic }) => magic.every((byte, index) => buffer[index] === byte))

      return picture?.extension ?? { refusal: `screenshot: ${path} is not a PNG or a JPEG.` }
    } finally {
      await handle.close()
    }
  } catch (error) {
    return { refusal: `screenshot: ${path} cannot be read (${(error as NodeJS.ErrnoException).code}).` }
  }
}

type Holder = { uid: string; decision: string; session: string }

// Whether the direction check `uid` was withdrawn before a ruling.
async function isReleased(directory: string, uid: string): Promise<boolean> {
  const { records } = await readRecords(directory)
  const events = records.flatMap(record => (record.type === 'stop' && record.uid === uid ? [record.event] : []))

  return events.includes('withdrawn') && !events.includes('ruled')
}

const readJson = (path: string) => readFile(path, 'utf8').then(JSON.parse)

// One direction check for each epic: `directions/<n>` names the holder, and only one writer can make the next number.
async function claimDirection(directory: string, { uid, decision, session }: StopEvent): Promise<string | null> {
  const claims = join(directory, 'directions')
  await mkdir(claims, { recursive: true })
  for (;;) {
    const last = Math.max(0, ...(await list(claims)).map(Number).filter(Number.isInteger))
    if (last > 0) {
      const holder: Holder | null = await readJson(join(claims, String(last))).catch(() => null)
      if (holder?.uid === uid) return null
      // A claim's file appears before its content. One that stays empty is from a writer that stopped.
      const isFree = holder === null ? (await ageOf(claims, String(last))) > HOLD_MS : await isReleased(directory, holder.uid)
      if (!isFree) {
        return (
          `${holder ? `${holder.decision} of ${holder.session}` : 'Another decision'} is the direction check of this epic, ` +
          'and an epic gets one. If the plan now goes against its ruling, raise that with stop "f". Otherwise act and log.'
        )
      }
    }
    if (await createOnce(join(claims, String(last + 1)), JSON.stringify({ uid, decision, session }))) return null
  }
}

async function writeEntry(root: string, host: string, { epic, record: input, isRetry }: Entry): Promise<Omit<Outcome, 'key'>> {
  if (!isEpic(epic)) return { refusal: EPIC_HELP, problem: null, isNewEpic: false }
  const directory = acted(root, epic)
  const isNewEpic = !(await exists(join(root, epic)))
  const refuse = (refusal: string) => ({ refusal, problem: null, isNewEpic })
  const record = parseRecord(input)
  if ('error' in record) return refuse(record.error)
  const id = recordId(record)
  let body: LogRecord & { shot?: string } = record

  if (record.type === 'line' && record.screenshot !== undefined) {
    const { screenshot, ...line } = record
    const extension = await pictureExtension(screenshot)
    if (typeof extension !== 'string') {
      if (!isRetry) return refuse(extension.refusal)
      body = { ...line, noScreenshot: 'The picture was gone when the share came back.' }
    } else {
      const shot = `${id}${extension}`
      await mkdir(join(directory, 'shots'), { recursive: true })
      await placeOnce(join(directory, 'shots'), shot, temporary => copyFile(screenshot, temporary))
      body = { ...line, shot }
    }
  }
  if (record.type === 'ruling' && !isRetry && !(await readNumbers(root, epic)).has(Number(record.line.slice(1)))) {
    return refuse(`${record.line} is not a line of ${epic}.`)
  }
  await mkdir(directory, { recursive: true })
  if (record.type === 'stop' && record.event === 'raised' && record.stop === 'direction') {
    const refusal = await claimDirection(directory, record)
    if (refusal !== null && !isRetry) return refuse(refusal)
  }
  await writeOnce(directory, `${record.type}-${id}.json`, JSON.stringify({ id, host, ...body }))

  return { refusal: null, problem: null, isNewEpic }
}

// The epic is not a possible directory: a file has its name, or the name is too long. No later try can write the record.
const WRONG_PATH = ['ENOTDIR', 'EEXIST', 'ENAMETOOLONG']

function failed(error: NodeJS.ErrnoException, { epic }: Entry): Omit<Outcome, 'key'> {
  const { code, message } = error
  if (code !== undefined && WRONG_PATH.includes(code)) {
    return { refusal: `${epic} cannot be a directory of the log (${code}). ${EPIC_HELP}`, problem: null, isNewEpic: false }
  }

  return { refusal: null, problem: `${message}.`, isNewEpic: false }
}

export async function writeEntries(root: string, entries: Entry[], host = hostname()): Promise<Outcome[]> {
  await requireShare(root)
  const outcomes: Outcome[] = []
  for (const entry of entries) {
    const outcome = await writeEntry(root, host, entry).catch(error => failed(error, entry))
    outcomes.push({ key: entry.key, ...outcome })
  }

  return outcomes
}

async function readAll<T>(names: string[], read: (name: string) => Promise<T>): Promise<T[]> {
  const results: T[] = []
  for (let start = 0; start < names.length; start += READ_POOL) {
    results.push(...(await Promise.all(names.slice(start, start + READ_POOL).map(read))))
  }

  return results
}

const list = (directory: string) =>
  readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [] as string[]
    throw error
  })

// The numbers that a digest gave. A number file that is empty is from a digest that stopped: its number stays unused.
export async function readNumbers(root: string, epic: string): Promise<Map<number, string>> {
  const directory = join(acted(root, epic), 'numbers')
  const names = (await list(directory)).filter(name => /^\d+$/.test(name))
  const found = await readAll(names, async name => [Number(name), await readFile(join(directory, name), 'utf8')] as const)
  const byLine = new Map<string, number>()
  for (const [number, id] of found) {
    if (id !== '' && number < (byLine.get(id) ?? Infinity)) byLine.set(id, number)
  }

  return new Map([...byLine].map(([id, number]) => [number, id]))
}

const RECORD = /^(line|stop|ruling)-([0-9a-f]{16})\.json$/
const SHOT = /^[0-9a-f]{16}\.(png|jpg)$/

// A file of the share is data: another machine wrote it. A record with a field that is not of its type is no record.
function parseStored(name: string, stored: Record<string, unknown>): StoredLine | StoredStop | StoredRuling | null {
  const { id, host, shot } = stored
  const [, type, fileId] = RECORD.exec(name)!
  if (stored.type !== type || id !== fileId || typeof host !== 'string') return null
  if (shot !== undefined && !(typeof shot === 'string' && SHOT.test(shot))) return null
  const record = parseRecord(shot === undefined ? stored : { ...stored, screenshot: shot })
  if ('error' in record) return null
  if (record.type !== 'line') return { ...record, id: fileId!, host }
  const { screenshot: _, ...line } = record

  return { ...line, id: fileId!, host, ...(shot === undefined ? {} : { shot }) }
}

async function readRecords(directory: string) {
  const names = (await list(directory)).filter(name => /^(line|stop|ruling)-.*\.json$/.test(name))
  const found = await readAll(names, async name => ({
    name,
    record: RECORD.test(name) ? await readJson(join(directory, name)).then(stored => parseStored(name, stored)).catch(() => null) : null,
  }))

  return {
    records: found.flatMap(({ record }) => (record === null ? [] : [record])),
    damaged: found.filter(({ record }) => record === null).map(({ name }) => name).sort(),
  }
}

const isIds = (value: unknown): value is string[] => Array.isArray(value) && value.every(id => typeof id === 'string')

async function readEnd(path: string): Promise<RunEnd | null> {
  const end = (await readJson(path).catch(() => null)) as RunEnd | null

  return end && isIds(end.lines) && isIds(end.rulings) && Number.isInteger(end.latest) ? end : null
}

async function readRuns(directory: string): Promise<Run[]> {
  const names = await list(directory)
  const numbers = names.filter(name => /^\d+$/.test(name)).map(Number)

  return readAll(numbers.map(String), async name => {
    // A run's file appears before its content.
    const { at, holdMs } = await readJson(join(directory, name)).catch(() => ({}))
    const end = names.includes(`${name}-end.json`) ? await readEnd(join(directory, `${name}-end.json`)) : null

    return { number: Number(name), at: isTime(at) ? at : 0, holdMs: isTime(holdMs) ? holdMs : HOLD_MS, end }
  }).then(runs => runs.sort((left, right) => left.number - right.number))
}

const runsOf = (root: string, epic: string) => join(acted(root, epic), 'digests')

export async function readEpic(root: string, epic: string): Promise<Epic> {
  await requireShare(root)
  const { records, damaged } = await readRecords(acted(root, epic))
  const of = <T>(type: LogRecord['type']) =>
    records.filter(record => record.type === type).sort((left, right) => left.at - right.at) as T[]

  return {
    lines: of<StoredLine>('line'),
    stops: of<StoredStop>('stop'),
    rulings: of<StoredRuling>('ruling'),
    runs: await readRuns(runsOf(root, epic)),
    numbers: await readNumbers(root, epic),
    damaged,
  }
}

// Gives each line without a number the next free one, in the given order. Only the digest that holds the epic calls it.
export async function giveNumbers(root: string, epic: string, lineIds: string[]): Promise<Map<number, string>> {
  const directory = join(acted(root, epic), 'numbers')
  await mkdir(directory, { recursive: true })
  const numbers = await readNumbers(root, epic)
  const numbered = new Set(numbers.values())
  let next = Math.max(0, ...(await list(directory)).map(Number).filter(Number.isInteger))
  for (const id of lineIds.filter(candidate => !numbered.has(candidate))) {
    do next += 1
    while (!(await createOnce(join(directory, String(next)), id)))
    numbers.set(next, id)
  }

  return numbers
}

// Starts a digest, or gives null while another one holds the epic. Only one process can make the next number, so two
// digests never number, build, publish and mark at once.
export async function startRun(root: string, epic: string): Promise<number | null> {
  const directory = runsOf(root, epic)
  await mkdir(directory, { recursive: true })
  const last = (await readRuns(directory)).at(-1)
  if (last && last.end === null && (await ageOf(directory, String(last.number))) < last.holdMs) return null
  const number = (last?.number ?? 0) + 1

  return (await createOnce(join(directory, String(number)), JSON.stringify({ at: Date.now(), holdMs: HOLD_MS }))) ? number : null
}

// False: a later run took the epic, as after the sleep of this machine. The live page can then be the older one of the
// two, so this end is a failure, and the next digest publishes again.
export async function endRun(root: string, epic: string, number: number, end: Omit<RunEnd, 'latest'>): Promise<boolean> {
  await requireShare(root)
  const directory = runsOf(root, epic)
  const latest = (await readRuns(directory)).at(-1)!.number
  const outcome = end.outcome === 'published' && latest !== number ? 'failed' : end.outcome
  await writeOnce(directory, `${number}-end.json`, JSON.stringify({ ...end, outcome, latest }))

  return latest === number
}

const RANK: Record<StopEvent['event'], number> = { raised: 0, updated: 1, ruled: 2, withdrawn: 2 }

// The last event of each decision, by the order that events have and then by time: the clock of a machine can step back.
export function currentStops(stops: StoredStop[]): StoredStop[] {
  const last = new Map<string, StoredStop>()
  for (const stop of stops) {
    const other = last.get(stop.uid)
    if (!other || (RANK[stop.event] - RANK[other.event] || stop.at - other.at) > 0) last.set(stop.uid, stop)
  }

  return [...last.values()]
}

export const isOpen = (stop: StopEvent) => stop.event === 'raised' || stop.event === 'updated'

export const stateHash = (epic: Epic) =>
  hash([
    epic.lines.map(line => line.id).sort(),
    epic.rulings.map(ruling => ruling.id).sort(),
    currentStops(epic.stops)
      .filter(isOpen)
      .map(stop => stop.id)
      .sort(),
    raisesByClause(epic.stops),
  ])

export const raisesByClause = (stops: StoredStop[]): [words: string, count: number][] => {
  const counts = new Map<string, number>()
  for (const { stop } of currentStops(stops)) counts.set(stopWords(stop), (counts.get(stopWords(stop)) ?? 0) + 1)

  return [...counts].sort(([left], [right]) => (left < right ? -1 : 1))
}
