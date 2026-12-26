import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { access, copyFile, mkdir, open, readFile, readdir, rename, stat } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'

import { stopWords } from './contract.ts'
import type { LineRuling, LogLine, LogRecord, StopEvent } from '../types/index.d.ts'
import type { Entry, Outcome } from './contract.ts'

const MARKER = '.agent-share-ready'
const READ_POOL = 32
const PICTURE_MAX_BYTES = 10 * 1024 * 1024

export class ShareMissing extends Error {}

type Stored<T> = T & { id: string; host: string }
export type StoredLine = Stored<LogLine> & { shot?: string }
export type StoredStop = Stored<StopEvent>
export type StoredRuling = Stored<LineRuling>
// One page that `digest` built. `lines`: the IDs that it shows as new. `state`: a hash of what the page shows.
export type Build = { type: 'build'; build: string; at: number; lines: string[]; state: string }
type Published = { type: 'published'; build: string; at: number }

export type Epic = {
  lines: StoredLine[]
  stops: StoredStop[]
  rulings: StoredRuling[]
  builds: Build[]
  published: Published[]
  // Line ID by line number.
  numbers: Map<number, string>
  // Files that hold no record.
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
      `${root} has no ${MARKER}: the share is not mounted. Do not make the marker or the directory. Continue the work, and log again later.`,
    )
  }
}

const temporaryName = (name: string) => `.tmp-${name}-${process.pid}-${randomBytes(4).toString('hex')}`

// Readers never see a half-written file: they skip temporary names, and a rename is one step. The first writer wins, so
// a retry keeps the time of the first try.
async function writeOnce(directory: string, name: string, body: string) {
  if (await exists(join(directory, name))) return
  const temporary = join(directory, temporaryName(name))
  const handle = await open(temporary, 'wx')
  try {
    await handle.writeFile(body)
  } finally {
    await handle.close()
  }
  await rename(temporary, join(directory, name))
}

const hash = (parts: unknown) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16)

// The ID leaves the time out, so that a second try of the same record gives the same file.
function recordId(record: LogRecord, host: string): string {
  switch (record.type) {
    case 'line': {
      const { at: _, ...content } = record

      return hash([host, Object.entries(content).sort(([left], [right]) => (left < right ? -1 : 1))])
    }
    case 'stop':
      return hash([host, record.session, record.decision, record.raisedAt, record.event, record.at])
    case 'ruling':
      return hash([host, record.session, record.line, record.ruling, record.at])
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
  const handle = await open(path)
  try {
    const { buffer } = await handle.read({ buffer: Buffer.alloc(4), position: 0 })
    const picture = PICTURES.find(({ magic }) => magic.every((byte, index) => buffer[index] === byte))

    return picture?.extension ?? { refusal: `screenshot: ${path} is not a PNG or a JPEG.` }
  } finally {
    await handle.close()
  }
}

const directionId = (stop: StopEvent, host: string) => hash([host, stop.session, stop.decision, stop.raisedAt])

// One direction check for each epic: the exclusive creation of one file, which the share serialises between machines.
async function claimDirection(directory: string, stop: StopEvent, host: string): Promise<string | null> {
  const path = join(directory, 'direction.json')
  const id = directionId(stop, host)
  try {
    const handle = await open(path, 'wx')
    try {
      await handle.writeFile(JSON.stringify({ id, decision: stop.decision, session: stop.session }))
    } finally {
      await handle.close()
    }

    return null
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const holder = await readFile(path, 'utf8').then(JSON.parse).catch(() => null)
  if (holder?.id === id) return null

  return (
    `${holder ? `${holder.decision} of ${holder.session}` : 'Another decision'} is the direction check of this epic, ` +
    'and an epic gets one. If the plan now goes against its ruling, raise that with stop "f". Otherwise act and log.'
  )
}

async function writeEntry(root: string, host: string, { epic, record, isRetry }: Entry) {
  const directory = acted(root, epic)
  const isNewEpic = !(await exists(join(root, epic)))
  const id = recordId(record, host)
  let body: LogRecord & { shot?: string } = record

  if (record.type === 'line' && record.screenshot !== undefined) {
    const { screenshot, ...line } = record
    const extension = await pictureExtension(screenshot)
    if (typeof extension !== 'string') {
      if (!isRetry) return { refusal: extension.refusal, isNewEpic }
      body = { ...line, noScreenshot: 'The picture was gone when the share came back.' }
    } else {
      const shots = join(directory, 'shots')
      const shot = `${id}${extension}`
      await mkdir(shots, { recursive: true })
      if (!(await exists(join(shots, shot)))) {
        const temporary = join(shots, temporaryName(shot))
        await copyFile(screenshot, temporary)
        await rename(temporary, join(shots, shot))
      }
      body = { ...line, shot }
    }
  }
  if (record.type === 'ruling' && !(await exists(join(directory, 'numbers', record.line.slice(1)))) && !isRetry) {
    return { refusal: `${record.line} is not a line of ${epic}.`, isNewEpic }
  }
  await mkdir(directory, { recursive: true })
  if (record.type === 'stop' && record.event === 'raised' && record.stop === 'direction') {
    const refusal = await claimDirection(directory, record, host)
    if (refusal !== null && !isRetry) return { refusal, isNewEpic }
  }
  await writeOnce(directory, `${record.type}-${id}.json`, JSON.stringify({ id, host, ...body }))

  return { refusal: null, isNewEpic }
}

export async function writeEntries(root: string, entries: Entry[], host = hostname()): Promise<Outcome[]> {
  await requireShare(root)
  const outcomes: Outcome[] = []
  for (const entry of entries) outcomes.push({ key: entry.key, ...(await writeEntry(root, host, entry)) })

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

const NUMBER_WAIT_MS = 2000

// A number file appears before its content. One that stays empty is from a writer that stopped: the number stays unused.
async function readNumber(path: string): Promise<string | null> {
  for (;;) {
    const id = await readFile(path, 'utf8').catch(() => '')
    if (id !== '') return id
    const { mtimeMs } = await stat(path)
    if (Date.now() - mtimeMs > NUMBER_WAIT_MS) return null
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

export async function readNumbers(root: string, epic: string): Promise<Map<number, string>> {
  const directory = join(acted(root, epic), 'numbers')
  const names = (await list(directory)).filter(name => /^\d+$/.test(name))
  const found = await readAll(names, async name => [Number(name), await readNumber(join(directory, name))] as const)
  const byLine = new Map<string, number>()
  for (const [number, id] of found) {
    if (id !== null && number < (byLine.get(id) ?? Infinity)) byLine.set(id, number)
  }

  return new Map([...byLine].map(([id, number]) => [number, id]))
}

const RECORD = /^(line|stop|ruling|build|published)-[0-9a-f]+\.json$/

export async function readEpic(root: string, epic: string): Promise<Epic> {
  await requireShare(root)
  const directory = acted(root, epic)
  const names = (await list(directory)).filter(name => RECORD.test(name))
  const damaged: string[] = []
  const records = await readAll(names, name =>
    readFile(join(directory, name), 'utf8')
      .then(JSON.parse)
      .catch(() => {
        damaged.push(name)

        return null
      }),
  )
  const of = <T>(type: string) =>
    records.filter(record => record?.type === type).sort((left, right) => left.at - right.at) as T[]

  return {
    lines: of<StoredLine>('line'),
    stops: of<StoredStop>('stop'),
    rulings: of<StoredRuling>('ruling'),
    builds: of<Build>('build'),
    published: of<Published>('published'),
    numbers: await readNumbers(root, epic),
    damaged: damaged.sort(),
  }
}

// Gives each line without a number the next free one, in the given order. Two digests at once share the numbers: the
// exclusive creation of the number's file decides who gets it.
export async function giveNumbers(root: string, epic: string, lineIds: string[]): Promise<Map<number, string>> {
  const directory = join(acted(root, epic), 'numbers')
  await mkdir(directory, { recursive: true })
  for (;;) {
    const numbers = await readNumbers(root, epic)
    const numbered = new Set(numbers.values())
    const rest = lineIds.filter(id => !numbered.has(id))
    if (rest.length === 0) return numbers
    const taken = (await list(directory)).map(Number).filter(Number.isInteger)
    let next = Math.max(0, ...taken) + 1
    try {
      for (const id of rest) {
        const handle = await open(join(directory, String(next)), 'wx')
        try {
          await handle.writeFile(id)
        } finally {
          await handle.close()
        }
        next += 1
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

export async function recordBuild(root: string, epic: string, build: Omit<Build, 'type' | 'build'>): Promise<string> {
  const token = randomBytes(4).toString('hex')
  const directory = acted(root, epic)
  await mkdir(directory, { recursive: true })
  await writeOnce(directory, `build-${token}.json`, JSON.stringify({ type: 'build', build: token, ...build }))

  return token
}

export async function markPublished(root: string, epic: string, build: string, at: number): Promise<boolean> {
  await requireShare(root)
  const directory = acted(root, epic)
  if (!/^[0-9a-f]{8}$/.test(build) || !(await exists(join(directory, `build-${build}.json`)))) return false
  await writeOnce(directory, `published-${build}.json`, JSON.stringify({ type: 'published', build, at }))

  return true
}

// The latest event of each decision, with the time of its raise.
export function currentStops(stops: StoredStop[]): StoredStop[] {
  const latest = new Map<string, StoredStop>()
  for (const stop of stops) latest.set(directionId(stop, stop.host), stop)

  return [...latest.values()]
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
  ])

export const raisesByClause = (stops: StoredStop[]): [words: string, count: number][] => {
  const counts = new Map<string, number>()
  for (const { stop } of currentStops(stops)) counts.set(stopWords(stop), (counts.get(stopWords(stop)) ?? 0) + 1)

  return [...counts].sort(([left], [right]) => (left < right ? -1 : 1))
}
