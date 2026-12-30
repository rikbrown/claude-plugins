// The file work of `cli.ts`, in a process of its own.

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { text } from 'node:stream/consumers'
import { parseArgs } from 'node:util'

import type { LogRecord } from '../types/index.d.ts'
import { ALARMS, EPIC_HELP, KINDS, SHARE_MISSING_EXIT, isEpic, isRef, parseLine, parseLineId, parseLink, plural, splitTitle } from './contract.ts'
import type { Entry } from './contract.ts'
import { endRun, giveNumbers, numberByLine, startRun } from './digests.ts'
import type { DigestPage, RunEnd } from './digests.ts'
import { ShareMissing, readAll } from './files.ts'
import { dateTime, groupLines, inOrder, lastShown, newRulings, newsOf, pageHtml, redLines, splitDigests } from './page.ts'
import { epicPages, findStops, logRoot, openStops, readEpic, readLooks, readPicture, shotPath, stateHash, unreadLooks, writeEntries } from './store.ts'
import type { Epic, StoredLine } from './store.ts'

// Each picture can have 10 MB.
const PICTURE_POOL = 4

const USAGE = `usage:
  decisions-log add --epic E [--session NAME] <<'EOF'
  kind: ${KINDS.join('|')}
  did: what you did
  why: the reason
  other: the option that you did not take
  undo: how to undo it
  ref: the pull request, the commit or the file
  visible: true
  screenshot: /path/of/a.png
  EOF
      One line for each field. The quotes of 'EOF' keep the shell out of the text. With "visible: false", leave
      screenshot out. With no picture, give "noScreenshot: why". For a red line, give "alarm: ${ALARMS.join('|')}".
      Give "look: true" when the person would want to see this choice now, before the next digest. A red line is a look
      line with no flag.
  decisions-log rule --epic E L14 <<'EOF'
  what the person said
  EOF
  decisions-log show --epic E L14 [L15 ...]
  decisions-log digest --epic E --publish COMMAND
      COMMAND is a shell command that publishes the directory "$1". Its lines stay new until it exits 0. The last output
      line that is an https URL becomes the link of the page.
  decisions-log stops '#12' [ENG-34 ...]
      The open stops of every epic that name one of these, as JSON.
  decisions-log looks --epic E
      The unread look lines, as JSON.
  decisions-log read --epic E L14 [L15 ...]
      Marks look lines as read by the person.
  decisions-log link --epic E NAME [URL]
      Shows a page of the epic in the band and the pane of each session. The same name replaces the URL, and no URL
      removes the link.
  decisions-log links --epic E
      The page links, as JSON.
  decisions-log write     entries as JSON on stdin (the decisions tool)`

// `url`: the page URL that the publish command printed, or null.
type End = Omit<RunEnd, 'latest'> & { epic: string; number: number; url: string | null; page: Omit<DigestPage, 'url'> }
// `end`: the publish command of a digest ended.
export type Job = { argv: string[] } | { end: End }
// `built`: the page that the command must publish, with the shell command `publish`, before it sends the `end`.
type Page = { directory: string; publish: string; end: Omit<End, 'outcome' | 'url'> }
export type Answer = { exitCode: number; text: string; built?: Page }

class Refusal extends Error {}

const COMMANDS = ['add', 'digest', 'show', 'rule', 'stops', 'looks', 'read', 'link', 'links', 'write']

// The name of the worktree that holds the cwd.
function sessionName(): string {
  let directory = process.cwd()
  while (!existsSync(join(directory, '.git'))) {
    const parent = dirname(directory)
    if (parent === directory) return basename(process.cwd())
    directory = parent
  }

  return basename(directory)
}

async function writeOne(epic: string, record: LogRecord) {
  const [outcome] = await writeEntries(logRoot(), [{ key: 'shell', epic, record, isRetry: false }])
  if (outcome!.refusal) throw new Refusal(outcome!.refusal)
  if (outcome!.problem) throw new Error(outcome!.problem)

  const place = outcome!.isNewEpic ? `${epic} (a new directory: check the name)` : epic

  return outcome!.lineId === null ? place : `${place} as ${outcome!.lineId}, a look line. Do not wait for an answer`
}

function lineText(line: StoredLine, epic: Epic): string {
  const number = numberByLine(epic.numbers).get(line.id)
  const ruling = epic.rulings.findLast(candidate => epic.numbers.get(Number(candidate.line.slice(1))) === line.id)

  return [
    `L${number} [${line.kind}] ${line.did}`,
    `Why: ${line.why}`,
    `Not taken: ${line.other}`,
    `Undo: ${line.undo}`,
    `${line.ref} · ${line.session} · ${dateTime(line.at)}`,
    ...(ruling ? [`Changed by the person: ${ruling.ruling}`] : []),
  ].join('\n')
}

async function show(name: string, ids: string[]): Promise<string> {
  const epic = await readEpic(logRoot(), name)

  return ids
    .map(id => {
      const line = epic.lines.find(candidate => candidate.id === epic.numbers.get(Number(id.slice(1))))

      return line ? lineText(line, epic) : `${id} is not a line of ${name}.`
    })
    .join('\n\n')
}

// Why the epic needs no new page, or null.
function idleText(name: string, epic: Epic): string | null {
  if (epic.lines.length + epic.stops.length + epic.damaged.length === 0) return `${name} has no line and no stop. No page was built.`
  const last = lastShown(epic)
  if (last?.end!.outcome !== 'published' || last.end!.state !== stateHash(epic)) return null
  const { earlier, fresh } = splitDigests(epic)
  if (fresh.length > 0) return null

  return `Nothing changed in ${name} since digest ${earlier.length}, ${dateTime(earlier.at(-1)!.at)}. No page was built.`
}

type Built = { directory: string; lines: string[]; rulings: string[]; text: string; digest: number }

async function buildPage(name: string, found: Epic): Promise<Built> {
  const root = logRoot()
  const { earlier, fresh } = splitDigests(found)
  const groups = groupLines(fresh)
  const lines = inOrder(groups).map(line => line.id)
  const epic = { ...found, numbers: await giveNumbers(root, name, lines) }
  const directory = await mkdtemp(join(tmpdir(), 'decisions-digest-'))
  await mkdir(join(directory, 'shots'))
  const news = newsOf(epic)
  const shots = epic.lines.flatMap(({ id, shot }) => (shot && news.has(id) ? [shot] : []))
  const copied = await readAll(
    shots,
    async shot => {
      const picture = await readPicture(shotPath(root, name, shot))
      if ('refusal' in picture) return []
      await writeFile(join(directory, 'shots', shot), picture.bytes)

      return [shot]
    },
    PICTURE_POOL,
  )
  const pictures = new Set(copied.flat())
  await writeFile(join(directory, 'index.html'), pageHtml(name, epic, Date.now(), pictures))

  const numberOf = numberByLine(epic.numbers)
  const red = redLines(groups)
  const { live, all } = openStops(epic.stops)
  const digest = earlier.length + 1
  const summary = [
    `Digest ${digest} of ${name}.`,
    `New lines: ${lines.length}. Look: ${groups.look.length}. Red: ${red.length}. Open stops: ${all.length}.`,
    ...live.map(({ decision, title }) => `Live ${decision}: ${splitTitle(title).text}`),
    ...red.map(line => `Red L${numberOf.get(line.id)}: ${line.did}`),
    ...epic.lines
      .filter(({ id, shot }) => shot !== undefined && news.has(id) && !pictures.has(shot))
      .map(({ id }) => `The picture of L${numberOf.get(id)} is not available.`),
    ...epic.damaged.map(file => `Not readable: ${file}`),
  ]

  return { directory, lines, rulings: newRulings(epic).map(ruling => ruling.id), text: summary.join('\n'), digest }
}

async function digest(epic: string, publish: string): Promise<Pick<Answer, 'text' | 'built'>> {
  const root = logRoot()
  const idle = idleText(epic, await readEpic(root, epic))
  if (idle !== null) return { text: idle }
  const run = await startRun(root, epic)
  if ('freeInMs' in run) {
    const minutes = Math.ceil(run.freeInMs / 60_000)
    throw new Error(`Another digest of ${epic} is running. If it stopped, a new one can start in ${plural(minutes, 'minute')}.`)
  }
  const { number, at } = run
  const end = (outcome: RunEnd['outcome'], state: string) =>
    endRun(root, epic, number, { outcome, lines: [], rulings: [], state })
  let state = ''
  try {
    // Again: a run that ended after the first read can have published the same state.
    const found = await readEpic(root, epic)
    state = stateHash(found)
    const isIdle = idleText(epic, found)
    if (isIdle !== null) {
      await end('unchanged', state)

      return { text: isIdle }
    }
    const { directory, text, digest: count, ...shown } = await buildPage(epic, found)
    const page = { number: count, at, shown: found.lines.length }

    return { text, built: { directory, publish, end: { epic, number, state, page, ...shown } } }
  } catch (error) {
    await end('failed', state).catch(() => undefined)
    throw error
  }
}

const withUsage = (why: string) => new Refusal(`${why}\n${USAGE}`)

async function readStdin(what: string): Promise<string> {
  const body = process.stdin.isTTY ? '' : (await text(process.stdin)).trim()
  if (body === '') throw withUsage(`Give ${what} on stdin.`)

  return body
}

const FIELDS = ['kind', 'did', 'why', 'other', 'undo', 'ref', 'visible', 'screenshot', 'noScreenshot', 'alarm', 'look']
const BOOLEANS: Record<string, boolean> = { true: true, false: false }

// Not JSON: the Bash check of Claude Code stops each command that has a quote after an opening brace.
function parseFields(body: string): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  for (const row of body.split('\n').filter(candidate => candidate.trim() !== '')) {
    const [, name = '', value = ''] = /^\s*(\w+):(.*)$/.exec(row) ?? []
    if (!FIELDS.includes(name)) throw withUsage(`"${row.trim().slice(0, 80)}" does not start with a field. Give each field in one line.`)
    if (name in fields) throw withUsage(`${name} is given twice.`)
    fields[name] = value.trim()
  }

  const { visible, look, ...texts } = fields
  const boolean = (value: unknown) => BOOLEANS[value as string] ?? value

  return { ...texts, visible: boolean(visible), ...(look === undefined ? {} : { look: boolean(look) }) }
}

async function run(argv: string[]): Promise<string | Pick<Answer, 'text' | 'built'>> {
  const [command, ...rest] = argv
  if (argv.includes('--help') || argv.includes('-h')) return USAGE
  if (!COMMANDS.includes(command ?? '') || (command !== 'write' && rest.length === 0)) throw new Refusal(USAGE)
  if (command === 'write') {
    const { entries } = JSON.parse(await text(process.stdin)) as { entries: Entry[] }

    return JSON.stringify(await writeEntries(logRoot(), entries))
  }
  if (command === 'stops') {
    if (!rest.every(isRef)) throw new Refusal('stops needs pull requests and tickets, such as #12 or ENG-34.')

    return JSON.stringify(await findStops(logRoot(), rest))
  }
  const option = { type: 'string' } as const
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: { epic: option, session: option, publish: option },
  })
  const { epic } = values
  if (!isEpic(epic)) throw new Refusal(EPIC_HELP)
  const common = { at: Date.now(), session: values.session ?? sessionName() }
  if (command === 'link') {
    if (positionals.length > 2) throw new Refusal('link needs a name, in quotes when it has a space, and a URL.')
    const [name, url] = positionals
    const link = parseLink({ name, url }, common)
    if ('error' in link) throw new Refusal(link.error)
    const place = await writeOne(epic, link)

    return link.url === null ? `Removed the link ${link.name} from ${place}.` : `Linked ${link.name} in ${place}.`
  }
  const ids = positionals.map(parseLineId).filter(id => id !== null)
  if (ids.length !== positionals.length) throw new Refusal('a line ID looks like L14.')

  if (command === 'add') {
    const line = parseLine(parseFields(await readStdin('the fields')), common)
    if ('error' in line) throw new Refusal(line.error)

    return `Logged in ${await writeOne(epic, line)}.`
  }
  if (command === 'rule') {
    if (ids.length !== 1) throw new Refusal('rule needs one line ID, such as L14.')
    await writeOne(epic, { type: 'ruling', ...common, line: ids[0]!, ruling: await readStdin('what the person said') })

    return `Recorded the ruling on ${ids[0]}.`
  }
  if (command === 'show') {
    if (ids.length === 0) throw new Refusal('show needs a line ID, such as L14.')

    return show(epic, ids)
  }
  if (command === 'looks') return JSON.stringify(await unreadLooks(logRoot(), epic))
  if (command === 'links') return JSON.stringify(await epicPages(logRoot(), epic))
  if (command === 'read') {
    if (ids.length === 0) throw new Refusal('read needs a line ID, such as L14.')
    const unknown = await readLooks(logRoot(), epic, ids)
    if (unknown.length > 0) throw new Refusal(`${unknown.join(', ')}: not a look line of ${epic}.`)

    return `Marked ${ids.join(', ')} as read.`
  }
  if (!values.publish) throw new Refusal('digest needs --publish: a shell command that publishes the directory "$1".')

  return digest(epic, values.publish)
}

async function end({ epic, number, url, page, ...fields }: End): Promise<string> {
  if (!(await endRun(logRoot(), epic, number, fields, { ...page, url }))) {
    throw new Error('a newer digest started before this one ended.')
  }

  return ''
}

async function answer(job: Job): Promise<Answer> {
  try {
    const done = await ('end' in job ? end(job.end) : run(job.argv))

    return { exitCode: 0, ...(typeof done === 'string' ? { text: done } : done) }
  } catch (error) {
    const { message, code } = error as NodeJS.ErrnoException
    if (error instanceof ShareMissing) return { exitCode: SHARE_MISSING_EXIT, text: message }

    return { exitCode: error instanceof Refusal || code?.startsWith('ERR_PARSE_ARGS') ? 2 : 1, text: message }
  }
}

process.send!(await answer(JSON.parse(process.argv[2]!) as Job))
