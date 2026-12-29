import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { heldFile } from '../hooks/contract.ts'
import type { Held, Inspection, Restored, Saved } from '../hooks/contract.ts'
import { listBlockers, matchShells } from './blockers.ts'
import { hideJson, isScriptRunner, quote, readStartFlags, startCommand } from './flags.ts'
import type { StartFlags } from './flags.ts'
import { checkMail, readMailAddress } from './mailCheck.ts'
import type { MailAddress, MailCheck } from './mailCheck.ts'
import { NoAnswer, ask, mailbox } from './mailbox.ts'
import type { Address } from './mailbox.ts'
import { findTerminal, typeInterrupt, typeLine } from './orca.ts'
import { childrenOf, hasTerminal, isAncestor, isEditingLine, isInteractiveShell, listProcesses, readArguments } from './processes.ts'
import type { Process } from './processes.ts'
import { hasReplyBetween, isResumableFrom, lastPermissionMode, listSessions, queuedPrompts, readTail } from './sessions.ts'
import type { RunningSession } from './sessions.ts'
import { readUntil } from './wait.ts'

const MINUTE = 60_000
const COMPACTION_START_MS = 60_000
const COMPACTION_MS = 20 * MINUTE
const IDLE_MS = 30 * MINUTE
const EXIT_MS = 2 * MINUTE
const SHELL_READY_MS = MINUTE
const SHORTEST_START_MS = 5000
const START_MS = 2 * MINUTE
const ANSWER_MS = 90_000
const MULTIPLEXERS = ['TMUX', 'STY', 'ZELLIJ']

// Nothing changed: the session still runs in its old process.
export class Refusal extends Error {}

// The old process ended, or got its signal, and no session is known to run in its place.
export class Stopped extends Error {}

export type SwapOptions = { instructions?: string; prompt?: string }

// What can change while the session compacts.
type Target = {
  session: RunningSession
  terminal: string
  program: string
  flags: StartFlags
  inspection: Inspection
  saved: Saved
  mode: string | undefined
}

export type Plan = { process: Process; shell: Process; transcriptBytes: number; target: Target }

const say = (text: string) => console.log(text)
export const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`
export const labelOf = ({ name, sessionId }: RunningSession) => (name === undefined ? sessionId : `"${name}" (${sessionId})`)
const count = (number: number, noun: string) => `${number} ${noun}${number === 1 ? '' : 's'}`

async function readActivity(session: RunningSession, inspection: Inspection, { isOwnTurn = false } = {}) {
  const [processes, lines] = await Promise.all([listProcesses(), readTail(inspection.transcriptPath).catch(() => [])])
  const shells = await Promise.all(
    childrenOf(processes, session.pid)
      .filter(({ pid, command }) => command.includes('shell-snapshots') && !isAncestor(processes, pid, process.pid))
      .map(({ pid }) => readArguments(pid).then(args => args.join(' '), () => undefined)),
  )
  const { running, others } = matchShells(inspection.saved.monitors, shells.filter(shell => shell !== undefined))
  const { blindSince } = inspection
  const blockers = listBlockers({
    ...inspection,
    ...(isOwnTurn ? { status: 'idle' } : {}),
    shells: others,
    queue: queuedPrompts(lines, session.startedAt),
    isBlind: !isOwnTurn && blindSince !== undefined && hasReplyBetween(lines, session.startedAt, blindSince),
  })
  return { blockers, saved: { ...inspection.saved, monitors: running }, mode: lastPermissionMode(lines) ?? inspection.permissionMode }
}

const refuse = (session: RunningSession, reasons: readonly string[]): never => {
  throw new Refusal([`The session ${labelOf(session)} cannot be swapped now.`, ...reasons.map(reason => `  - ${reason}`)].join('\n'))
}

const locate = async ({ paneKey }: Inspection) => (paneKey === undefined ? undefined : findTerminal(paneKey))

const placeProblems = (session: RunningSession, inspection: Inspection, terminal: string | undefined) => [
  ...(terminal === undefined ? ['Its terminal is not an open tab of Orca on this machine.'] : []),
  ...(isResumableFrom(session.cwd, inspection.transcriptPath)
    ? []
    : ['Its working directory is not the one it started in, so --resume does not find it.']),
]

export async function makePlan(session: RunningSession, { isOwnTurn }: { isOwnTurn: boolean }): Promise<Plan> {
  const processes = await listProcesses()
  const process = processes.get(session.pid)
  if (process === undefined) throw new Refusal(`The process ${session.pid} of the session does not run.`)
  const shell = processes.get(process.parent)
  const isTabShell = shell !== undefined && shell.tty === process.tty && isInteractiveShell(await readArguments(shell.pid).catch(() => []))
  if (!hasTerminal(process) || !isTabShell) {
    refuse(session, ['It was not started from the prompt of zsh or bash, so no prompt is left to start it again.'])
  }
  const inspection = await ask(session, 'inspect')
  const [program = '', ...args] = await readArguments(session.pid)
  const flags = readStartFlags(args)
  const [terminal, { blockers, saved, mode }] = await Promise.all([locate(inspection), readActivity(session, inspection, { isOwnTurn })])
  const multiplexer = MULTIPLEXERS.find(name => inspection.environmentNames.includes(name))
  const reasons = [
    ...blockers,
    ...placeProblems(session, inspection, terminal),
    ...(multiplexer === undefined ? [] : [`It runs in a terminal multiplexer (${multiplexer} is set), so its tab can show something else.`]),
    ...(isScriptRunner(program) ? [`It runs under ${program}, not as the claude program.`] : []),
    ...(flags.unknown.length > 0 ? [`It was started with a flag that session-swap does not know: ${flags.unknown.join(', ')}.`] : []),
  ]
  const transcript = await stat(inspection.transcriptPath).catch(() => undefined)
  if (transcript === undefined) reasons.push('It has no transcript yet, so there is nothing to compact.')
  if (reasons.length > 0) refuse(session, reasons)
  return {
    process,
    shell: shell!,
    transcriptBytes: transcript!.size,
    target: { session, terminal: terminal!, program, flags, inspection, saved, mode },
  }
}

const commandOf = ({ session, program, flags, inspection: { model, effort }, mode }: Target, { isFork }: { isFork: boolean }) =>
  startCommand(
    { cwd: session.cwd, program, flags, model, effort, permissionMode: mode, name: session.name, sessionId: session.sessionId },
    { isFork },
  )

function describeSaved({ schedules, monitors }: Saved) {
  return [
    ...schedules.map(({ cron, prompt }) => `     scheduled prompt "${cron}": ${JSON.stringify(prompt)}`),
    ...monitors.map(({ description, command, ws }) => `     monitor "${description}": ${command ?? ws?.url}`),
  ]
}

export function printPlan(plan: Plan) {
  const { process, transcriptBytes, target } = plan
  const { session, saved } = target
  say(`Plan for the session ${labelOf(session)}, process ${session.pid} on ${process.tty}:`)
  say(`  1. Compact it with self-compact. Transcript ${megabytes(transcriptBytes)}, memory ${megabytes(process.rssKb * 1024)}.`)
  say(`  2. Save ${count(saved.schedules.length, 'scheduled prompt')} and ${count(saved.monitors.length, 'monitor')}.`)
  for (const line of describeSaved(saved)) say(line)
  say(`  3. End process ${session.pid}, and type this in the same tab:`)
  say(`     ${commandOf({ ...target, flags: hideJson(target.flags) }, { isFork: true })}`)
  say('     If the new session does not start, type the same without --fork-session.')
  say('  4. Set the scheduled prompts and monitors again, and check the new session and its mail.')
  say('Dry run: nothing changed.')
}

export async function waitForTurnEnd(session: Address) {
  const idle = await readUntil(IDLE_MS, 2000, async () => {
    const { status } = await ask(session, 'status')
    return status === 'idle' ? true : undefined
  })
  if (idle === undefined) throw new Refusal('The session did not become idle in 30 minutes.')
}

async function compact(session: RunningSession, instructions: string | undefined) {
  await ask(session, 'compact', { instructions }).catch((error: Error) => refuse(session, [error.message]))
  const isStarted = await readUntil(COMPACTION_START_MS, 1000, async () =>
    (await ask(session, 'status')).compaction === 'requested' ? undefined : true,
  )
  if (!isStarted) refuse(session, ['The compaction did not start. The conversation can be too short for one.'])
  const outcome = await readUntil(COMPACTION_MS, 2000, async () => {
    const { compaction } = await ask(session, 'status', { timeoutMs: 60_000 })
    return compaction === 'running' ? undefined : compaction
  })
  if (outcome !== 'done') refuse(session, [`The compaction ${outcome === undefined ? 'did not end in 20 minutes' : 'failed'}.`])
}

function sendTerm(pid: number) {
  try {
    process.kill(pid, 'SIGTERM')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
  }
}

const isForeground = ({ state }: Process) => state.includes('+')

const isAtPrompt = async (processes: Map<number, Process>, { pid, tty }: Process) => {
  const shell = processes.get(pid)
  return shell !== undefined && isForeground(shell) && (await isEditingLine(tty))
}

async function waitForPrompt(shell: Process) {
  const isReady = await readUntil(SHELL_READY_MS, 200, async () => ((await isAtPrompt(await listProcesses(), shell)) ? true : undefined))
  if (!isReady) throw new Error('The shell of the tab showed no prompt in a minute, so the command was not typed.')
  await sleep(300)
}

async function typeInShell(shell: Process, terminal: string, command: string) {
  await waitForPrompt(shell)
  // Ends what the person typed while no program read the keys, also an open quote.
  await typeInterrupt(terminal)
  await waitForPrompt(shell)
  await typeLine(terminal, command)
}

type Started = { session: RunningSession; inspection?: Inspection }

async function start({ shell, target }: Plan, { isFork }: { isFork: boolean }): Promise<Started | undefined> {
  const pidsBefore = new Set((await listSessions(await listProcesses())).map(({ pid }) => pid))
  await typeInShell(shell, target.terminal, commandOf(target, { isFork }))
  const typedAt = Date.now()
  let session: RunningSession | undefined
  await readUntil(START_MS, 400, async () => {
    const processes = await listProcesses()
    session = (await listSessions(processes)).find(({ pid }) => !pidsBefore.has(pid) && processes.get(pid)?.tty === shell.tty)
    if (session !== undefined) return true
    return Date.now() - typedAt > SHORTEST_START_MS && (await isAtPrompt(processes, shell)) ? true : undefined
  })
  if (session === undefined) {
    for (const child of childrenOf(await listProcesses(), shell.pid)) {
      if (child.tty === shell.tty && isForeground(child)) sendTerm(child.pid)
    }
    return undefined
  }
  const { pid } = session
  let inspection: Inspection | undefined
  await readUntil(ANSWER_MS, 1000, async () => {
    const processes = await listProcesses()
    if (!processes.has(pid)) return true
    session = (await listSessions(processes)).find(found => found.pid === pid) ?? session
    inspection = await ask(session!, 'inspect', { timeoutMs: 10_000 }).catch(() => undefined)
    return inspection === undefined ? undefined : true
  })
  return (await listProcesses()).has(pid) ? { session, inspection } : undefined
}

// Reads again what can have changed during the compaction. The session is sealed.
async function readTarget({ target }: Plan, inspection: Inspection): Promise<Target> {
  const { pid, sessionId } = target.session
  const session = (await listSessions(await listProcesses())).find(found => found.pid === pid && found.sessionId === sessionId)
  if (session === undefined) throw new Refusal(`The process ${pid} does not run the session ${sessionId} any more.`)
  const [terminal, { blockers, saved, mode }] = await Promise.all([locate(inspection), readActivity(session, inspection)])
  const reasons = [...blockers, ...placeProblems(session, inspection, terminal)]
  if (reasons.length > 0) refuse(session, ['It was compacted, and then something changed:', ...reasons])
  return { ...target, session, terminal: terminal!, inspection, saved, mode }
}

const isDifferent = (before: string | undefined, after: string | undefined) => before !== undefined && before !== after

function describeRestored({ schedules, monitors }: Saved, restored: Restored) {
  if (schedules.length + monitors.length === 0) return 'none before, none now'
  return `${restored.schedules} of ${count(schedules.length, 'scheduled prompt')} and ${restored.monitors} of ${count(monitors.length, 'monitor')} set`
}

// Gives the number of problems that the person must look at.
export async function swap(plan: Plan, { instructions, prompt }: SwapOptions): Promise<number> {
  const { session } = plan.target
  say(`Compacting ${labelOf(session)}. Transcript ${megabytes(plan.transcriptBytes)}, memory ${megabytes(plan.process.rssKb * 1024)}.`)
  await compact(session, instructions)
  await waitForTurnEnd(session)
  const mailAddress = session.name === undefined ? { missing: 'the session has no name' } : await readMailAddress(session)

  const savedPath = join(mailbox(), `${session.sessionId}.${session.pid}.saved.json`)
  const startPath = join(mailbox(), `${session.sessionId}.${session.pid}.start`)
  const inspection = await ask(session, 'seal').catch(async (error: Error) => {
    if (error instanceof NoAnswer) await ask(session, 'unseal').catch(() => undefined)
    return refuse(session, [error.message])
  })
  let target: Target
  try {
    target = await readTarget(plan, inspection)
    await writeFile(savedPath, JSON.stringify(target.saved, undefined, 2), { mode: 0o600 })
    await writeFile(startPath, `${commandOf(target, { isFork: false })}\n`, { mode: 0o600 })
    say(`Ending process ${session.pid}.`)
    sendTerm(session.pid)
  } catch (error) {
    await ask(session, 'unseal').catch(() => undefined)
    await Promise.all([rm(savedPath, { force: true }), rm(startPath, { force: true })])
    throw error
  }

  const stopped = (reason: string) =>
    new Stopped(
      [
        reason,
        `The session ${labelOf(target.session)} does not run now. Its transcript is complete. To start it, type this at the prompt of its tab:`,
        `  . ${quote(startPath)}`,
        `Its scheduled prompts and monitors, and what came during the restart, are in ${savedPath}`,
      ].join('\n'),
    )
  let started: Started | undefined
  let isFork = true
  let held: Held[] = []
  try {
    const hasEnded = await readUntil(EXIT_MS, 200, async () => ((await listProcesses()).has(session.pid) ? undefined : true))
    if (!hasEnded) throw new Error(`The process ${session.pid} got SIGTERM and did not end in 2 minutes. Wait until it ends.`)
    held = (await readHeld(session.pid)).filter(prompt => !isMissedRun(prompt, target.saved, Date.now()))
    if (held.length > 0) await writeFile(savedPath, JSON.stringify({ ...target.saved, held }, undefined, 2), { mode: 0o600 })
    say('Starting the new session in the same tab.')
    started = await start({ ...plan, target }, { isFork })
    if (started === undefined) {
      say('The new session did not start. Starting the old session again.')
      isFork = false
      started = await start({ ...plan, target }, { isFork })
    }
  } catch (error) {
    throw stopped((error as Error).message)
  }
  if (started === undefined) throw stopped('The old session did not start again either.')
  await rm(startPath, { force: true })
  return finish({ ...plan, target }, started, { isFork, held, prompt, mailAddress, savedPath }).catch((error: Error) => {
    say(`${labelOf(started.session)} runs in process ${started.session.pid}, but its check failed: ${error.message}`)
    return 1
  })
}

async function readHeld(pid: number): Promise<Held[]> {
  const path = join(mailbox(), heldFile(pid))
  const text = await readFile(path, 'utf8').catch(() => '[]')
  await rm(path, { force: true })
  return JSON.parse(text) as Held[]
}

// The restore makes up for a saved run that was due, so its held prompt would be a second one.
export const isMissedRun = ({ text, from }: Held, { schedules }: Saved, now: number) =>
  from === 'scheduled-trigger' &&
  schedules.some(({ prompt, durable, nextFireAt }) => prompt === text && durable !== true && nextFireAt !== undefined && nextFireAt <= now)

type Finish = { isFork: boolean; held: readonly Held[]; prompt: string | undefined; mailAddress: MailAddress; savedPath: string }

async function finish(plan: Plan, started: Started, { isFork, held, prompt, mailAddress, savedPath }: Finish) {
  const { session, inspection, saved } = plan.target
  const problems = isFork ? [] : ['The new session did not start. The old session runs again under its old ID.']
  const attempt = <T>(step: Promise<T>) => step.catch((error: Error) => void problems.push(error.message))
  let restored: Restored | undefined
  let mail: MailCheck = { text: `not checked: ${'missing' in mailAddress ? mailAddress.missing : 'the mod does not answer in the new session'}` }
  let lost: string[] = []
  if (started.inspection !== undefined) {
    const now = started.inspection
    restored = await ask(started.session, 'restore', { saved, timeoutMs: 60_000 }).catch(
      (error: Error): Restored => ({ schedules: 0, monitors: 0, problems: [error.message] }),
    )
    // session-mail itself gives an unread letter to the old ID again.
    const undelivered = isFork ? held : held.filter(({ from }) => from !== 'plugin')
    if (undelivered.length > 0) {
      await ask(started.session, 'deliver', { held: undelivered }).catch((error: Error) => restored!.problems.push(`What came during the restart: ${error.message}`))
    }
    problems.push(...restored.problems)
    if (restored.problems.length > 0) problems.push(`What the swap saved is in ${savedPath}`)
    // The first row that a forked session gets writes its transcript file.
    await attempt(
      ask(started.session, 'note', {
        text: isFork
          ? `session-swap started this session in a new process, in place of ${session.sessionId}.`
          : 'session-swap started this session again. The new session with a new ID did not start.',
      }),
    )
    lost = inspection.environmentNames.filter(name => !now.environmentNames.includes(name))
    if (isDifferent(inspection.model, now.model)) problems.push(`The model was ${inspection.model} and is ${now.model}.`)
    if (lost.length > 0) problems.push(`The new process does not have these environment variables: ${lost.join(', ')}.`)
    if ('address' in mailAddress) mail = await checkMail(started.session, mailAddress.address)
    if (mail.isReached === false) problems.push(`Session mail: ${mail.text}.`)
    if (prompt !== undefined) await attempt(ask(started.session, 'prompt', { text: prompt }))
  } else {
    problems.push(`The new session does not answer, so its scheduled prompts and monitors are not set. What the swap saved is in ${savedPath}`)
  }

  const after = (await listProcesses()).get(started.session.pid)
  const transcript = started.inspection?.transcriptPath
  const bytes = transcript === undefined ? undefined : await stat(transcript).then(({ size }) => size, () => undefined)
  if (session.name !== undefined && started.session.name !== session.name) {
    problems.push(`The name was "${session.name}" and is "${started.session.name}".`)
  }
  if (restored !== undefined && restored.problems.length === 0) await rm(savedPath, { force: true })

  say(problems.length === 0 ? 'Done.' : 'Done, with problems.')
  say(`  Old process    ${session.pid} ended`)
  say(`  ${isFork ? 'New session ' : 'Old session '}   ${labelOf(started.session)}, process ${started.session.pid}, same tab`)
  say(`  Transcript     ${megabytes(plan.transcriptBytes)} before, ${bytes === undefined ? 'unknown' : megabytes(bytes)} now`)
  say(`  Memory         ${megabytes(plan.process.rssKb * 1024)} before, ${after === undefined ? 'unknown' : megabytes(after.rssKb * 1024)} now`)
  if (restored !== undefined) say(`  Schedules      ${describeRestored(saved, restored)}`)
  if (started.inspection !== undefined) say(`  Environment    ${lost.length === 0 ? 'each variable is there' : 'variables are missing'}`)
  say(`  Session mail   ${mail.text}`)
  if (isFork) say(`  Old transcript ${inspection.transcriptPath}, not changed after the compaction`)
  for (const problem of problems) say(`  ! ${problem}`)
  if (problems.length > 0 && started.inspection !== undefined) {
    await ask(started.session, 'note', { text: `session-swap found problems: ${problems.join(' ')}` }).catch(() => undefined)
  }
  return problems.length
}
