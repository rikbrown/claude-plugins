import { stat, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import type { Inspection, Restored, Saved } from '../hooks/contract.ts'
import { listBlockers } from './blockers.ts'
import { isScriptRunner, readStartFlags, startCommand } from './flags.ts'
import type { StartFlags } from './flags.ts'
import { checkMail } from './mailCheck.ts'
import { ask, mailbox } from './mailbox.ts'
import type { Address } from './mailbox.ts'
import { findTerminal, typeLine } from './orca.ts'
import { childrenOf, hasTerminal, isEditingLine, isShell, listProcesses, readArguments } from './processes.ts'
import type { Process } from './processes.ts'
import { isResumableFrom, lastPermissionMode, listSessions, queuedPrompts, readTail } from './sessions.ts'
import type { RunningSession } from './sessions.ts'
import { readUntil } from './wait.ts'

const MINUTE = 60_000
const COMPACTION_START_MS = 60_000
const COMPACTION_MS = 20 * MINUTE
const IDLE_MS = 30 * MINUTE
const EXIT_MS = 30_000
const SHELL_READY_MS = 20_000
const START_MS = 2 * MINUTE
const ANSWER_MS = 90_000

// Nothing changed: the session still runs in its old process.
export class Refusal extends Error {}

export type SwapOptions = { instructions?: string; prompt?: string }

export type Plan = {
  session: RunningSession
  process: Process
  shell: Process
  terminal: string
  program: string
  flags: StartFlags
  inspection: Inspection
  transcriptBytes: number
}

const say = (text: string) => console.log(text)
export const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`
export const labelOf = ({ name, sessionId }: RunningSession) => (name === undefined ? sessionId : `"${name}" (${sessionId})`)
const count = (number: number, noun: string) => `${number} ${noun}${number === 1 ? '' : 's'}`

async function readActivity(session: RunningSession, inspection: Inspection) {
  const [processes, lines] = await Promise.all([listProcesses(), readTail(inspection.transcriptPath).catch(() => [])])
  const shells = childrenOf(processes, session.pid).filter(child => child.command.includes('shell-snapshots')).length
  return listBlockers({ ...inspection, shells, queue: queuedPrompts(lines, session.startedAt) })
}

const refuse = (session: RunningSession, reasons: readonly string[]): never => {
  throw new Refusal([`The session ${labelOf(session)} cannot be swapped now.`, ...reasons.map(reason => `  - ${reason}`)].join('\n'))
}

export async function makePlan(session: RunningSession, { isOwnTurn }: { isOwnTurn: boolean }): Promise<Plan> {
  const processes = await listProcesses()
  const process = processes.get(session.pid)
  if (process === undefined) throw new Refusal(`The process ${session.pid} of the session does not run.`)
  const shell = processes.get(process.parent)
  if (!hasTerminal(process) || shell === undefined || !isShell(shell) || shell.tty !== process.tty) {
    refuse(session, ['It was not started from a shell in a terminal, so no shell is left to start it again.'])
  }
  const inspection = await ask(session, 'inspect')
  const [program = '', ...args] = await readArguments(session.pid)
  const flags = readStartFlags(args)
  const terminal = inspection.paneKey === undefined ? undefined : await findTerminal(inspection.paneKey)
  const activity = isOwnTurn ? [] : await readActivity(session, inspection)
  const reasons = [
    ...activity,
    ...(terminal === undefined ? ['Its terminal is not an open tab of Orca on this machine.'] : []),
    ...(isScriptRunner(program) ? [`It runs under ${program}, not as the claude program.`] : []),
    ...(flags.unknown.length > 0 ? [`It was started with a flag that session-swap does not know: ${flags.unknown.join(', ')}.`] : []),
    ...(isResumableFrom(session.cwd, inspection.transcriptPath)
      ? []
      : ['Its working directory is not the one it started in, so --resume does not find it.']),
  ]
  const transcript = await stat(inspection.transcriptPath).catch(() => undefined)
  if (transcript === undefined) reasons.push('It has no transcript yet, so there is nothing to compact.')
  if (reasons.length > 0) refuse(session, reasons)
  return {
    session,
    process,
    shell: shell!,
    terminal: terminal!,
    program,
    flags,
    inspection,
    transcriptBytes: transcript!.size,
  }
}

const commandOf = ({ session, program, flags }: Plan, { model, effort }: Inspection, permissionMode: string | undefined, isFork: boolean) =>
  startCommand(
    { cwd: session.cwd, program, flags, model, effort, permissionMode, name: session.name, sessionId: session.sessionId },
    { isFork },
  )

function describeSaved({ schedules, monitors }: Saved) {
  return [
    ...schedules.map(({ cron, prompt }) => `     scheduled prompt "${cron}": ${JSON.stringify(prompt)}`),
    ...monitors.map(({ description, command, ws }) => `     monitor "${description}": ${command ?? ws?.url}`),
  ]
}

export async function printPlan(plan: Plan) {
  const { session, process, inspection, transcriptBytes } = plan
  const mode = lastPermissionMode(await readTail(inspection.transcriptPath))
  const { schedules, monitors } = inspection.saved
  say(`Plan for the session ${labelOf(session)}, process ${session.pid} on ${process.tty}:`)
  say(`  1. Compact it with self-compact. Transcript ${megabytes(transcriptBytes)}, memory ${megabytes(process.rssKb * 1024)}.`)
  say(`  2. Save ${count(schedules.length, 'scheduled prompt')} and ${count(monitors.length, 'monitor')}.`)
  for (const line of describeSaved(inspection.saved)) say(line)
  say(`  3. End process ${session.pid}, and type this in the same tab:`)
  say(`     ${commandOf(plan, inspection, mode, true)}`)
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

const isAlive = async (pid: number) => (await listProcesses()).has(pid)

async function endProcess(session: RunningSession) {
  process.kill(session.pid, 'SIGTERM')
  const ended = await readUntil(EXIT_MS, 200, async () => ((await isAlive(session.pid)) ? undefined : true))
  if (ended) return
  await ask(session, 'unseal').catch(() => undefined)
  throw new Refusal(`The process ${session.pid} did not end in 30 seconds after SIGTERM. The session still runs in it.`)
}

const isForeground = ({ state }: Process) => state.includes('+')

async function typeInShell({ shell, terminal }: Plan, command: string) {
  await readUntil(SHELL_READY_MS, 200, async () => {
    const now = (await listProcesses()).get(shell.pid)
    return now !== undefined && isForeground(now) && (await isEditingLine(shell.tty)) ? true : undefined
  })
  await sleep(300)
  await typeLine(terminal, command)
}

type Started = { session: RunningSession; inspection?: Inspection }

async function start(plan: Plan, command: string): Promise<Started | undefined> {
  const { shell } = plan
  await typeInShell(plan, command)
  const typedAt = Date.now()
  let hasRun = false
  let session: RunningSession | undefined
  const outcome = await readUntil(START_MS, 400, async () => {
    const processes = await listProcesses()
    const children = childrenOf(processes, shell.pid).filter(child => child.tty === shell.tty && isForeground(child))
    if (children.length > 0) hasRun = true
    // The shell has the terminal again, so the command ended. One that ends between two looks is found by the time.
    else if (hasRun || Date.now() - typedAt > 15_000) return 'ended'
    session = (await listSessions(processes)).find(({ pid }) => processes.get(pid)?.tty === shell.tty)
    return session === undefined ? undefined : 'started'
  })
  if (outcome !== 'started') {
    for (const child of childrenOf(await listProcesses(), shell.pid)) {
      if (child.tty === shell.tty && isForeground(child)) process.kill(child.pid, 'SIGTERM')
    }
    return undefined
  }
  const { pid } = session!
  let inspection: Inspection | undefined
  await readUntil(ANSWER_MS, 1000, async () => {
    const processes = await listProcesses()
    if (!processes.has(pid)) return true
    session = (await listSessions(processes)).find(found => found.pid === pid) ?? session
    inspection = await ask(session!, 'inspect', { timeoutMs: 10_000 }).catch(() => undefined)
    return inspection === undefined ? undefined : true
  })
  return (await isAlive(pid)) ? { session: session!, inspection } : undefined
}

const isDifferent = (before: string | undefined, after: string | undefined) => before !== undefined && before !== after

function describeRestored({ schedules, monitors }: Saved, restored: Restored) {
  if (schedules.length + monitors.length === 0) return 'none before, none now'
  return `${restored.schedules} of ${count(schedules.length, 'scheduled prompt')} and ${restored.monitors} of ${count(monitors.length, 'monitor')} set`
}

// Gives the number of problems that the person must look at.
export async function swap(plan: Plan, { instructions, prompt }: SwapOptions): Promise<number> {
  const { session } = plan
  say(`Compacting ${labelOf(session)}. Transcript ${megabytes(plan.transcriptBytes)}, memory ${megabytes(plan.process.rssKb * 1024)}.`)
  await compact(session, instructions)
  await waitForTurnEnd(session)

  const inspection = await ask(session, 'seal').catch((error: Error) => refuse(session, [error.message]))
  const blockers = await readActivity(session, inspection)
  if (blockers.length > 0) {
    await ask(session, 'unseal')
    refuse(session, ['It was compacted, and then it did something new:', ...blockers])
  }
  const savedPath = join(mailbox(), `${session.sessionId}.saved.json`)
  await writeFile(savedPath, JSON.stringify(inspection.saved, undefined, 2), { mode: 0o600 })

  say(`Ending process ${session.pid}.`)
  await endProcess(session).catch(async (error: Error) => {
    await rm(savedPath, { force: true })
    throw error
  })
  const mode = lastPermissionMode(await readTail(inspection.transcriptPath))
  const problems: string[] = []

  say('Starting the new session in the same tab.')
  let started = await start(plan, commandOf(plan, inspection, mode, true))
  const isFork = started !== undefined
  if (started === undefined) {
    problems.push('The new session did not start. The old session runs again under its old ID.')
    say('The new session did not start. Starting the old session again.')
    started = await start(plan, commandOf(plan, inspection, mode, false))
  }
  if (started === undefined) {
    say('The old session did not start again either. Its transcript is unchanged. Type this in its tab:')
    say(`  ${commandOf(plan, inspection, mode, false)}`)
    say(`Its scheduled prompts and monitors are in ${savedPath}`)
    return 1
  }

  let restored: Restored | undefined
  let mail = { text: 'not checked: the mod does not answer in the new session' } as Awaited<ReturnType<typeof checkMail>>
  let lost: string[] = []
  if (started.inspection !== undefined) {
    const now = started.inspection
    restored = await ask(started.session, 'restore', { saved: inspection.saved, timeoutMs: 60_000 }).catch(
      (error: Error): Restored => ({ schedules: 0, monitors: 0, problems: [error.message] }),
    )
    problems.push(...restored.problems)
    // The first row that a forked session gets writes its transcript file.
    await ask(started.session, 'note', {
      text: isFork
        ? `session-swap started this session in a new process, in place of ${session.sessionId}.`
        : 'session-swap started this session again. The new session with a new ID did not start.',
    }).catch((error: Error) => problems.push(error.message))
    lost = inspection.environmentNames.filter(name => !now.environmentNames.includes(name))
    if (isDifferent(inspection.model, now.model)) problems.push(`The model was ${inspection.model} and is ${now.model}.`)
    if (lost.length > 0) problems.push(`The new process does not have these environment variables: ${lost.join(', ')}.`)
    mail = await checkMail(started.session, session.name)
    if (mail.isReached === false) problems.push(`Session mail: ${mail.text}.`)
    if (prompt !== undefined) await ask(started.session, 'prompt', { text: prompt })
  } else {
    problems.push(`The new session does not answer, so its scheduled prompts and monitors are not set. They are in ${savedPath}`)
  }

  const after = (await listProcesses()).get(started.session.pid)
  const transcript = started.inspection?.transcriptPath
  const bytes = transcript === undefined ? undefined : await stat(transcript).then(file => file.size, () => undefined)
  if (session.name !== undefined && started.session.name !== session.name) {
    problems.push(`The name was "${session.name}" and is "${started.session.name}".`)
  }
  if (restored !== undefined && restored.problems.length === 0) await rm(savedPath, { force: true })

  say(problems.length === 0 ? 'Done.' : 'Done, with problems.')
  say(`  Old process    ${session.pid} ended`)
  say(`  ${isFork ? 'New session ' : 'Old session '}   ${labelOf(started.session)}, process ${started.session.pid}, same tab`)
  say(`  Transcript     ${megabytes(plan.transcriptBytes)} before, ${bytes === undefined ? 'unknown' : megabytes(bytes)} now`)
  say(`  Memory         ${megabytes(plan.process.rssKb * 1024)} before, ${after === undefined ? 'unknown' : megabytes(after.rssKb * 1024)} now`)
  if (restored !== undefined) say(`  Schedules      ${describeRestored(inspection.saved, restored)}`)
  if (started.inspection !== undefined) say(`  Environment    ${lost.length === 0 ? 'each variable is there' : 'variables are missing'}`)
  say(`  Session mail   ${mail.text}`)
  if (isFork) say(`  Old transcript ${inspection.transcriptPath}, not changed after the compaction`)
  for (const problem of problems) say(`  ! ${problem}`)
  return problems.length
}
