import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { DIRECTION, EPIC_HELP, groupOpen, isEpic, isEpicPart, isLook, parseRecord, refsOf, stopWords } from './contract.ts'
import type { LineRuling, LinkRecord, LogLine, LogRecord, Look, Page, StopEvent } from '../types/index.d.ts'
import type { Entry, OpenStop, Outcome } from './contract.ts'
import { lineOf, numberByLine, numberLook, publishedRuns, readNumbers, readRuns } from './digests.ts'
import type { Run } from './digests.ts'
import { ACTED, acted, ageOf, createOnce, exists, list, listDirectories, listNumbers, passLocked, placeOnce, readAll, readBytes, readJson, requireShare, writeOnce } from './files.ts'
import { HOLD_MS } from './limits.ts'
import { readLinks, writeLink } from './links.ts'
import { listLooks, markLook } from './looks.ts'

const PICTURE_MAX_BYTES = 10 * 1024 * 1024

type Stored<T> = T & { id: string }
export type StoredLine = Stored<LogLine> & { shot?: string }
export type StoredStop = Stored<StopEvent>
export type StoredRuling = Stored<LineRuling>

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

export const shotPath = (root: string, epic: string, shot: string) => join(acted(root, epic), 'shots', shot)

const hash = (parts: unknown) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16)

// `code`: in the file name. `rank`: the order that events have, whatever their times say.
const EVENTS: Record<StopEvent['event'], { code: string; rank: number; isClosing: boolean }> = {
  raised: { code: '0', rank: 0, isClosing: false },
  updated: { code: '1', rank: 1, isClosing: false },
  ruled: { code: '2', rank: 2, isClosing: true },
  withdrawn: { code: '3', rank: 2, isClosing: true },
}
const CLOSING_CODES = Object.values(EVENTS).flatMap(({ code, isClosing }) => (isClosing ? [code] : []))
const CARD_LENGTH = 8
const cardOf = (uid: string) => hash(uid).slice(0, CARD_LENGTH)

// A second try of the same record gives the same file: a line leaves its time out, because a shell makes a new one.
function recordId(record: Exclude<LogRecord, LinkRecord>): string {
  switch (record.type) {
    case 'line': {
      const { at: _, ...content } = record

      return hash(Object.entries(content).sort(([left], [right]) => (left < right ? -1 : 1)))
    }
    case 'stop':
      // The card, its event, then the rest: a listing shows which cards are closed. See `splitStops`.
      return (
        cardOf(record.uid) +
        EVENTS[record.event].code +
        hash([record.uid, record.event, record.at]).slice(CARD_LENGTH + 1)
      )
    case 'ruling':
      return hash([record.session, record.line, record.ruling, record.at])
  }
}

const PICTURES = [
  { extension: '.png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { extension: '.jpg', magic: [0xff, 0xd8, 0xff] },
]

// One check for the picture of a writer and for the copy on the share, which another machine wrote.
export async function readPicture(path: string): Promise<{ extension: string; bytes: Buffer } | { refusal: string }> {
  const bytes = await readBytes(path, PICTURE_MAX_BYTES)
  if (bytes === 'no file') return { refusal: `screenshot: ${path} is not a file.` }
  if (bytes === 'too large') return { refusal: 'screenshot: the picture is larger than 10 MB.' }
  const picture = PICTURES.find(({ magic }) => magic.every((byte, index) => bytes[index] === byte))

  return picture ? { extension: picture.extension, bytes } : { refusal: `screenshot: ${path} is not a PNG or a JPEG.` }
}

type Holder = { uid: string; decision: string; session: string }

// Whether the direction check `uid` was withdrawn before a ruling.
async function isReleased(directory: string, uid: string): Promise<boolean> {
  const { records } = await readRecords(directory, stopNames)
  const events = records.flatMap(record => (record.type === 'stop' && record.uid === uid ? [record.event] : []))

  return events.includes('withdrawn') && !events.includes('ruled')
}

// One direction check for each epic: `directions/<n>` names the holder, and only one writer can make the next number.
async function claimDirection(directory: string, { uid, decision, session }: StopEvent): Promise<string | null> {
  const claims = join(directory, 'directions')
  await mkdir(claims, { recursive: true })
  for (;;) {
    const last = (await listNumbers(claims)).at(-1) ?? 0
    if (last > 0) {
      const holder = (await readJson(join(claims, String(last)))) as Holder | null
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

type Answer = Omit<Outcome, 'key'>
const WRITTEN: Answer = { refusal: null, problem: null, isNewEpic: false, isWrongEpic: false, lineId: null }

// A line that an earlier try numbered keeps that number. To find one with no mark, the numbers of the epic are read, so
// only a line that can have one gets that search.
async function lookNumber(root: string, epic: string, id: string, isTried: boolean): Promise<number> {
  const marked = (await listLooks(root, epic)).find(look => look.id === id)
  if (marked) return marked.number
  const given = isTried ? numberByLine(await readNumbers(root, epic)).get(id) : undefined

  return given ?? (await numberLook(root, epic, id))
}

async function writeEntry(root: string, { epic, record: input, isRetry }: Entry): Promise<Answer> {
  if (!isEpic(epic)) return { ...WRITTEN, refusal: EPIC_HELP, isWrongEpic: true }
  const directory = acted(root, epic)
  const isNewEpic = !(await exists(join(root, epic)))
  const refuse = (refusal: string): Answer => ({ ...WRITTEN, refusal, isNewEpic })
  const record = parseRecord(input)
  if ('error' in record) return refuse(record.error)
  if (record.type === 'link') {
    const refusal = await writeLink(root, epic, record, isRetry)

    return refusal === null ? { ...WRITTEN, isNewEpic } : refuse(refusal)
  }
  const id = recordId(record)
  let body: typeof record & { shot?: string } = record

  if (record.type === 'line' && record.screenshot !== undefined) {
    const { screenshot, ...line } = record
    const picture = await readPicture(screenshot).catch((error: NodeJS.ErrnoException) => ({
      refusal: `screenshot: ${screenshot} cannot be read (${error.code}).`,
    }))
    if ('refusal' in picture) {
      if (!isRetry) return refuse(picture.refusal)
      body = { ...line, noScreenshot: 'The picture was gone when the share came back.' }
    } else {
      const shot = `${id}${picture.extension}`
      await mkdir(join(directory, 'shots'), { recursive: true })
      await placeOnce(join(directory, 'shots'), shot, temporary => writeFile(temporary, picture.bytes, { flag: 'wx' }))
      body = { ...line, shot }
    }
  }
  if (record.type === 'ruling') {
    if ((await lineOf(root, epic, record.line)) === undefined) return refuse(`${record.line} is not a line of ${epic}.`)
    // The person has seen the line that they rule on. A mark that fails must not make the caller send the ruling again.
    await readLooks(root, epic, [record.line]).catch(() => undefined)
  }
  await mkdir(directory, { recursive: true })
  if (record.type === 'stop' && isOpen(record) && record.stop === DIRECTION) {
    const refusal = await claimDirection(directory, record)
    if (refusal !== null) return refuse(refusal)
  }
  const file = `${record.type}-${id}.json`
  // The number and the mark come before the line: a digest that reads the line finds its number, and a line that is
  // stored needs no other write. A mark with no line is not shown.
  let number: number | null = null
  if (record.type === 'line' && isLook(record)) {
    number = await lookNumber(root, epic, id, isRetry || (await exists(join(directory, file))))
    await markLook(root, epic, id, number)
  }
  await writeOnce(directory, file, JSON.stringify({ id, ...body }))

  return { ...WRITTEN, isNewEpic, lineId: number === null ? null : `L${number}` }
}

// The epic is not a possible directory: a file has its name, or the name is too long. No later try can write the record.
const WRONG_PATH = ['ENOTDIR', 'EEXIST', 'ENAMETOOLONG']

function failed({ code, message }: NodeJS.ErrnoException, { epic }: Entry): Answer {
  return code !== undefined && WRONG_PATH.includes(code)
    ? { ...WRITTEN, refusal: `${epic} cannot be a directory of the log (${code}). ${EPIC_HELP}`, isWrongEpic: true }
    : { ...WRITTEN, problem: `${message}.` }
}

export async function writeEntries(root: string, entries: Entry[]): Promise<Outcome[]> {
  await requireShare(root)
  const outcomes: Outcome[] = []
  for (const entry of entries) {
    const answer = await writeEntry(root, entry).catch(error => failed(error, entry))
    outcomes.push({ key: entry.key, ...answer })
  }

  return outcomes
}

const RECORD = /^(line|stop|ruling)-([0-9a-f]{16})\.json$/
const SHOT = /^[0-9a-f]{16}\.(png|jpg)$/

// A file of the share is data: another machine wrote it. A record with a field that is not of its type is no record.
function parseStored(name: string, stored: unknown): StoredLine | StoredStop | StoredRuling | null {
  if (typeof stored !== 'object' || stored === null) return null
  const { type: storedType, id, shot } = stored as Record<string, unknown>
  const [, type, fileId] = RECORD.exec(name)!
  if (storedType !== type || id !== fileId) return null
  if (shot !== undefined && !(typeof shot === 'string' && SHOT.test(shot))) return null
  const record = parseRecord(shot === undefined ? stored : { ...stored, screenshot: shot })
  if ('error' in record || record.type === 'link') return null
  if (record.type !== 'line') return { ...record, id: fileId! }
  const { screenshot: _, ...line } = record

  return { ...line, id: fileId!, ...(shot === undefined ? {} : { shot }) }
}

const stopNames = (names: string[]) => names.filter(name => name.startsWith('stop-'))

// `names`: the stops without the cards that have an opening and a closing event. `closed`: the cards with a closing
// event. A name that version 0.3.0 wrote is random: it shares its first characters with no other, and stays.
function splitStops(all: string[]): { names: string[]; closed: Set<string> } {
  const start = 'stop-'.length
  const cardIn = (name: string) => name.slice(start, start + CARD_LENGTH)
  const isClosing = (name: string) => CLOSING_CODES.includes(name[start + CARD_LENGTH]!)
  const stops = stopNames(all)
  const opened = new Set(stops.filter(name => !isClosing(name)).map(cardIn))
  const closed = new Set(stops.filter(isClosing).map(cardIn))

  return { names: stops.filter(name => !(opened.has(cardIn(name)) && closed.has(cardIn(name)))), closed }
}

const readRecord = async (directory: string, name: string) =>
  RECORD.test(name) ? parseStored(name, await readJson(join(directory, name))) : null

async function readRecords(directory: string, pick = (names: string[]) => names) {
  const names = pick((await list(directory)).filter(name => /^(line|stop|ruling)-.*\.json$/.test(name)))
  const found = await readAll(names, async name => ({ name, record: await readRecord(directory, name) }))

  return {
    records: found.flatMap(({ record }) => (record === null ? [] : [record])),
    damaged: found.filter(({ record }) => record === null).map(({ name }) => name).sort(),
  }
}

const LOOKS_MAX = 30
const DIGEST_PAGE = 'Choices'

// The newest unread look lines, and the count of all of them.
export async function unreadLooks(root: string, epic: string): Promise<{ count: number; lines: Look[] }> {
  await requireShare(root)
  const unread = (await listLooks(root, epic)).filter(look => !look.isRead)
  const shown = unread.slice(0, LOOKS_MAX)
  const read = await readAll(shown, async ({ id, number }) => {
    const line = await readRecord(acted(root, epic), `line-${id}.json`)
    if (line?.type !== 'line') return []
    const { at, session, did, why, other, undo, ref, alarm } = line

    return [{ id: `L${number}`, at, session, did, why, other, undo, ref, ...(alarm ? { alarm } : {}) }]
  })

  const lines = read.flat()

  // A line that is not readable is not counted: the digest names it.
  return { count: unread.length - (shown.length - lines.length), lines }
}

// Marks the look lines as read, or gives the IDs that are no look line of the epic and marks none.
export async function readLooks(root: string, epic: string, lineIds: string[]): Promise<string[]> {
  await requireShare(root)
  const looks = new Set((await listLooks(root, epic)).map(look => look.id))
  const found = await readAll(lineIds, async lineId => ({ lineId, id: await lineOf(root, epic, lineId) }))
  const unknown = found.filter(({ id }) => id === undefined || !looks.has(id)).map(({ lineId }) => lineId)
  if (unknown.length === 0) for (const { id } of found) await markLook(root, epic, id!, 'read')

  return unknown
}

// The registered links, then the page of the last digest whose publish named one, as `Choices`. A registered link with
// that name takes its place.
export async function epicPages(root: string, epic: string): Promise<Page[]> {
  await requireShare(root)
  const [links, runs] = await Promise.all([readLinks(root, epic), readRuns(root, epic)])
  const published = publishedRuns(runs)
  const url = published.findLast(({ end }) => end!.url !== undefined)?.end!.url
  if (url === undefined || links.some(({ name }) => name.toLowerCase() === DIGEST_PAGE.toLowerCase())) return links
  const shown = new Set(published.flatMap(({ end }) => end!.lines))
  // The name of a file holds the ID of its line: to read each line of a long log takes many seconds on a network share.
  const lines = (await list(acted(root, epic))).map(name => RECORD.exec(name)).filter(match => match?.[1] === 'line')
  const fresh = lines.filter(match => !shown.has(match![2]!)).length

  return [...links, { name: DIGEST_PAGE, url, digest: { number: published.length, at: published.at(-1)!.at, fresh } }]
}

export async function readEpic(root: string, epic: string): Promise<Epic> {
  await requireShare(root)
  const { records, damaged } = await readRecords(acted(root, epic))
  const of = <T>(type: LogRecord['type']) =>
    records.filter(record => record.type === type).sort((left, right) => left.at - right.at) as T[]

  return {
    lines: of<StoredLine>('line'),
    stops: of<StoredStop>('stop'),
    rulings: of<StoredRuling>('ruling'),
    runs: await readRuns(root, epic),
    numbers: await readNumbers(root, epic),
    damaged,
  }
}

// The last event of each decision, by the order that events have and then by time: the clock of a machine can step back.
export function currentStops(stops: StoredStop[]): StoredStop[] {
  const last = new Map<string, StoredStop>()
  for (const stop of stops) {
    const other = last.get(stop.uid)
    if (!other || (EVENTS[stop.event].rank - EVENTS[other.event].rank || stop.at - other.at) > 0) last.set(stop.uid, stop)
  }

  return [...last.values()]
}

export const isOpen = (stop: StopEvent) => !EVENTS[stop.event].isClosing

export const openStops = (stops: StoredStop[]) =>
  groupOpen(currentStops(stops).filter(isOpen), ({ decision, title, holds, raisedAt }) => ({ id: decision, title, holds, raisedAt }))

const EPIC_SEGMENTS_MAX = 4

async function findEpics(root: string): Promise<string[]> {
  const epics: string[] = []
  let level = ['']
  for (let depth = 0; depth <= EPIC_SEGMENTS_MAX; depth += 1) {
    const found = await readAll(level, async path => ({ path, names: await listDirectories(join(root, path)) }))
    epics.push(...found.filter(({ path, names }) => isEpic(path) && names.includes(ACTED)).map(({ path }) => path))
    level = found.flatMap(({ path, names }) =>
      names.filter(name => name !== ACTED && isEpicPart(name)).map(name => (path === '' ? name : `${path}/${name}`)),
    )
  }

  return epics
}

// The open stops of every epic that name one of `refs`.
export async function findStops(root: string, refs: string[]): Promise<OpenStop[]> {
  await requireShare(root)
  const epics = await readAll(await findEpics(root), async epic => ({
    epic,
    ...splitStops(await list(acted(root, epic)).catch(passLocked<string[]>([]))),
  }))
  // One pool for the files of all epics.
  const files = epics.flatMap(({ epic, names }) => names.map(name => ({ epic, name })))
  const read = await readAll(files, async ({ epic, name }) => ({
    epic,
    record: await readRecord(acted(root, epic), name).catch(passLocked(null)),
  }))
  const found = epics.flatMap(({ epic, closed }) => {
    const stops = read.flatMap(({ epic: of, record }) => (of === epic && record?.type === 'stop' ? [record] : []))

    // A card that both versions wrote can have a closing event that `names` leaves out.
    return currentStops(stops)
      .filter(stop => isOpen(stop) && !closed.has(cardOf(stop.uid)))
      .map(({ uid, decision, session, title, raisedAt, refs: named }) => ({
        uid, id: decision, session, epic, title, raisedAt, refs: [...new Set([...named, ...refsOf(title)])],
      }))
  })

  return found.filter(stop => stop.refs.some(ref => refs.includes(ref)))
}

export const stateHash = (epic: Epic) =>
  hash([
    epic.lines.map(line => line.id).sort(),
    epic.rulings.map(ruling => ruling.id).sort(),
    currentStops(epic.stops)
      .filter(isOpen)
      .map(stop => stop.id)
      .sort(),
    raisesByClause(epic.stops),
    epic.damaged,
  ])

export const raisesByClause = (stops: StoredStop[]): [words: string, count: number][] => {
  const counts = new Map<string, number>()
  for (const { stop } of currentStops(stops)) counts.set(stopWords(stop), (counts.get(stopWords(stop)) ?? 0) + 1)

  return [...counts].sort(([left], [right]) => (left < right ? -1 : 1))
}
