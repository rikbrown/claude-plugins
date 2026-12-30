import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { isPageUrl, isTime } from './contract.ts'
import { acted, ageOf, createOnce, list, listNumbers, readAll, readJson, requireShare, writeOnce } from './files.ts'
import { HOLD_MS } from './limits.ts'

// `lines` and `rulings`: the IDs that the page showed as new. `state`: a hash of all that it showed. `latest`: the number
// of the last run when this one ended, which is higher than its own when another one took the epic.
export type RunEnd = {
  outcome: 'published' | 'failed' | 'unchanged'
  latest: number
  lines: string[]
  rulings: string[]
  state: string
}
// The live page after a digest. `number`: of the digest. `at`: when it started. `shown`: the count of the lines that the
// epic had then.
export type DigestPage = { url: string; number: number; at: number; shown: number }
// One run of `digest`. `end`: null while it runs, or when it stopped with no end.
export type Run = { number: number; at: number; end: RunEnd | null }

const numbersOf = (root: string, epic: string) => join(acted(root, epic), 'numbers')
const runsOf = (root: string, epic: string) => join(acted(root, epic), 'digests')

// The line of each number, lowest number first. An empty number file is from a writer that stopped: its number stays
// unused. A line can have two numbers, when the writer of a look line stopped and tried again: both name it.
export async function readNumbers(root: string, epic: string): Promise<Map<number, string>> {
  const directory = numbersOf(root, epic)
  const names = (await listNumbers(directory)).map(String)
  const found = await readAll(names, async name => [Number(name), await readFile(join(directory, name), 'utf8')] as const)

  return new Map(found.filter(([, id]) => id !== ''))
}

// The line of one number, such as `L14`, or undefined. It reads no other number.
export async function lineOf(root: string, epic: string, lineId: string): Promise<string | undefined> {
  const found = await readFile(join(numbersOf(root, epic), lineId.slice(1)), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })

  return found || undefined
}

// The number that a page shows for each line: the lowest.
export const numberByLine = (numbers: Map<number, string>) => new Map([...numbers].reverse().map(([number, id]) => [id, number]))

// Gives the line the next free number. Many writers can do it at once: only one of them can make each file.
async function giveNumber(directory: string, id: string, last: number): Promise<number> {
  let next = last + 1
  while (!(await createOnce(join(directory, String(next)), id))) next += 1

  return next
}

// The number of a new look line. It reads no other number, so it is quick in a long log.
export async function numberLook(root: string, epic: string, id: string): Promise<number> {
  const directory = numbersOf(root, epic)
  await mkdir(directory, { recursive: true })

  return giveNumber(directory, id, (await listNumbers(directory)).at(-1) ?? 0)
}

// Gives each line without a number the next free one, in the given order. Only the digest that holds the epic calls it.
export async function giveNumbers(root: string, epic: string, lineIds: string[]): Promise<Map<number, string>> {
  const directory = numbersOf(root, epic)
  await mkdir(directory, { recursive: true })
  const numbers = await readNumbers(root, epic)
  const numbered = new Set(numbers.values())
  let last = (await listNumbers(directory)).at(-1) ?? 0
  for (const id of lineIds.filter(candidate => !numbered.has(candidate))) {
    last = await giveNumber(directory, id, last)
    numbers.set(last, id)
  }

  return numbers
}

const isIds = (value: unknown): value is string[] => Array.isArray(value) && value.every(id => typeof id === 'string')

async function readEnd(path: string): Promise<RunEnd | null> {
  const end = (await readJson(path)) as RunEnd | null

  return end && isIds(end.lines) && isIds(end.rulings) && Number.isInteger(end.latest) ? end : null
}

const PAGE_FILE = /^(\d{1,9})-page\.json$/
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0

// The page that the last digest left, or null. It opens one file: a long epic has hundreds of digests, and to read them
// all takes many seconds on a network share.
export async function readDigestPage(root: string, epic: string): Promise<DigestPage | null> {
  const directory = runsOf(root, epic)
  const names = (await list(directory)).filter(name => PAGE_FILE.test(name))
  for (const name of names.sort((left, right) => parseInt(right) - parseInt(left))) {
    const page = (await readJson(join(directory, name))) as DigestPage | null
    if (page && isPageUrl(page.url) && isTime(page.at) && isCount(page.number) && isCount(page.shown)) return page
  }

  return null
}

export async function readRuns(root: string, epic: string): Promise<Run[]> {
  const directory = runsOf(root, epic)
  const names = new Set(await list(directory))

  return readAll((await listNumbers(directory)).map(String), async name => {
    // A run's file appears before its content.
    const run = (await readJson(join(directory, name))) as { at?: unknown } | null
    const end = names.has(`${name}-end.json`) ? await readEnd(join(directory, `${name}-end.json`)) : null

    return { number: Number(name), at: isTime(run?.at) ? run.at : 0, end }
  })
}

// Starts a digest, or says when the epic is free at the latest, while another one holds it. Only one process can make
// the next number, so two digests never number, build, publish and mark at once.
export async function startRun(root: string, epic: string): Promise<{ number: number; at: number } | { freeInMs: number }> {
  const directory = runsOf(root, epic)
  await mkdir(directory, { recursive: true })
  const last = (await readRuns(root, epic)).at(-1)
  const freeInMs = last && last.end === null ? HOLD_MS - (await ageOf(directory, String(last.number))) : 0
  if (freeInMs > 0) return { freeInMs }
  const number = (last?.number ?? 0) + 1
  const at = Date.now()

  return (await createOnce(join(directory, String(number)), JSON.stringify({ at }))) ? { number, at } : { freeInMs: HOLD_MS }
}

// False: a later run took the epic, as after the sleep of this machine. The live page can then be the older one of the
// two, so this end is a failure, and the next digest publishes again. `page`: with no `url`, the publish command named
// none, and the page keeps the URL of an earlier digest.
export async function endRun(
  root: string,
  epic: string,
  number: number,
  end: Omit<RunEnd, 'latest'>,
  page?: Omit<DigestPage, 'url'> & { url: string | null },
): Promise<boolean> {
  await requireShare(root)
  const directory = runsOf(root, epic)
  const latest = (await listNumbers(directory)).at(-1)!
  const outcome = end.outcome === 'published' && latest !== number ? 'failed' : end.outcome
  const url = outcome === 'published' && page ? (page.url ?? (await readDigestPage(root, epic))?.url) : undefined
  // Before the end: a page that is not written leaves the lines new, and the next digest writes both.
  if (url !== undefined) await writeOnce(directory, `${number}-page.json`, JSON.stringify({ ...page, url }))
  await writeOnce(directory, `${number}-end.json`, JSON.stringify({ ...end, outcome, latest }))

  return latest === number
}
