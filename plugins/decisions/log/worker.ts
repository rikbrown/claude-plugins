// The file work of `cli.ts`, in a process of its own.

import { existsSync } from 'node:fs'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { text } from 'node:stream/consumers'
import { parseArgs } from 'node:util'

import type { LogRecord } from '../types/index.d.ts'
import { EPIC_HELP, SHARE_MISSING_EXIT, isEpic, normaliseLineId, parseLine } from './contract.ts'
import type { Entry } from './contract.ts'
import { dateTime, groupLines, inOrder, lastPublished, pageHtml, splitDigests } from './page.ts'
import {
  ShareMissing,
  currentStops,
  giveNumbers,
  isOpen,
  logRoot,
  markPublished,
  readEpic,
  recordBuild,
  shotPath,
  stateHash,
  writeEntries,
} from './store.ts'
import type { Epic, StoredLine } from './store.ts'

const USAGE = `usage:
  decisions-log add --epic E --kind K --did T --why T --other T --undo T --ref T --visible yes|no
                    [--screenshot FILE | --no-screenshot REASON] [--alarm waiver|drift|eval] [--session NAME]
  decisions-log digest --epic E [--publish COMMAND | --published BUILD]
                    COMMAND is a shell command that publishes the directory "$1". Exit 0 marks the build as published.
  decisions-log show --epic E L14 [L15 ...]
  decisions-log rule --epic E L14 --ruling "what the person said"
  decisions-log write     entries as JSON on stdin (the decisions tool)`

// `built`: the page that the command must publish itself, with the shell command `publish`.
type Page = { epic: string; directory: string; build: string; publish: string }
export type Answer = { exitCode: number; text: string; built?: Page }

class Refusal extends Error {}

const COMMANDS = ['add', 'digest', 'show', 'rule', 'write']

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

  return outcome!.isNewEpic ? `${epic} (a new directory: check the name)` : epic
}

function lineText(line: StoredLine, epic: Epic): string {
  const number = [...epic.numbers].find(([, id]) => id === line.id)?.[0]
  const ruling = epic.rulings.findLast(candidate => candidate.line === `L${number}`)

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

type Built = { directory: string; build: string; text: string }

// A string: why no page was built.
async function buildDigest(name: string): Promise<Built | string> {
  const root = logRoot()
  const found = await readEpic(root, name)
  const state = stateHash(found)
  const last = lastPublished(found)
  const { earlier, fresh } = splitDigests(found)
  if (last?.state === state && fresh.length === 0) {
    return `Nothing changed in ${name} since digest ${earlier.length}, ${dateTime(earlier.at(-1)!.at)}. No page was built: publish nothing.`
  }
  if (found.lines.length === 0 && found.stops.length === 0) return `${name} has no line and no stop. No page was built.`

  const groups = groupLines(fresh)
  const ordered = inOrder(groups)
  const numbers = await giveNumbers(root, name, ordered.map(line => line.id))
  const at = Date.now()
  const build = await recordBuild(root, name, { at, lines: ordered.map(line => line.id), state })
  const directory = join(tmpdir(), 'decisions-digest', build)
  await mkdir(join(directory, 'shots'), { recursive: true })
  for (const { shot } of found.lines) {
    if (shot) await copyFile(shotPath(root, name, shot), join(directory, 'shots', shot)).catch(() => undefined)
  }
  const epic = { ...found, numbers }
  await writeFile(join(directory, 'index.html'), pageHtml(name, epic, at))

  const numberOf = new Map([...numbers].map(([number, id]) => [id, number]))
  const open = currentStops(found.stops).filter(isOpen)

  const summary = [
    `Digest ${earlier.length + 1} of ${name}: ${directory}`,
    `New lines: ${ordered.length}. Red: ${groups.red.length}. Open stops: ${open.length}.`,
    ...groups.red.map(line => `Red L${numberOf.get(line.id)}: ${line.did}`),
  ]

  return { directory, build, text: summary.join('\n') }
}

async function digest(epic: string, publish: string | undefined): Promise<Pick<Answer, 'text' | 'built'>> {
  const built = await buildDigest(epic)
  if (typeof built === 'string') return { text: built }
  const { build, directory, text } = built
  if (publish !== undefined) return { text, built: { epic, directory, build, publish } }

  return {
    text: `${text}\nPublish the directory to the page of the epic, then call digest with published "${build}". Until then its lines stay new. Do not ring.`,
  }
}

async function run(argv: string[]): Promise<string | Pick<Answer, 'text' | 'built'>> {
  const [command, ...rest] = argv
  if (!COMMANDS.includes(command ?? '')) throw new Refusal(USAGE)
  if (command === 'write') {
    const { entries } = JSON.parse(await text(process.stdin)) as { entries: Entry[] }

    return JSON.stringify(await writeEntries(logRoot(), entries))
  }
  const option = { type: 'string' } as const
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      epic: option,
      session: option,
      kind: option,
      did: option,
      why: option,
      other: option,
      undo: option,
      ref: option,
      visible: option,
      screenshot: option,
      'no-screenshot': option,
      alarm: option,
      publish: option,
      published: option,
      ruling: option,
    },
  })
  const { epic } = values
  if (!isEpic(epic)) throw new Refusal(EPIC_HELP)
  const common = { at: Date.now(), session: values.session ?? sessionName() }
  const ids = positionals.map(normaliseLineId).filter(id => id !== null)
  if (ids.length !== positionals.length) throw new Refusal('a line ID looks like L14.')

  if (command === 'add') {
    const isVisible = { yes: true, no: false }[values.visible ?? '']
    const line = parseLine({ ...values, visible: isVisible, noScreenshot: values['no-screenshot'] }, common)
    if ('error' in line) throw new Refusal(line.error)

    return `Logged in ${await writeOne(epic, line)}.`
  }
  if (command === 'rule') {
    const ruling = values.ruling?.trim()
    if (ids.length !== 1 || !ruling) throw new Refusal('rule needs one line ID and --ruling.')
    await writeOne(epic, { type: 'ruling', ...common, line: ids[0]!, ruling })

    return `Recorded the ruling on ${ids[0]}.`
  }
  if (command === 'show') {
    if (ids.length === 0) throw new Refusal('show needs a line ID, such as L14.')

    return show(epic, ids)
  }
  if (values.published === undefined) return digest(epic, values.publish)
  if (!(await markPublished(logRoot(), epic, values.published, Date.now()))) {
    throw new Refusal(`${values.published} is not a build of ${epic}.`)
  }

  return `Marked build ${values.published} of ${epic} as published.`
}

async function answer(argv: string[]): Promise<Answer> {
  try {
    const done = await run(argv)

    return { exitCode: 0, ...(typeof done === 'string' ? { text: done } : done) }
  } catch (error) {
    const { message, code } = error as NodeJS.ErrnoException
    if (error instanceof ShareMissing) return { exitCode: SHARE_MISSING_EXIT, text: message }
    if (error instanceof Refusal || code?.startsWith('ERR_PARSE_ARGS')) return { exitCode: 2, text: message }

    // The share fails now and then with such as EBADF. The same line again gives the same file.
    return { exitCode: 1, text: code ? `${message}. Continue the work, and log again later.` : message }
  }
}

process.send!(await answer(process.argv.slice(2)))
