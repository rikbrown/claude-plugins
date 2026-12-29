import type { EngineInterface, PromptOrigin, Timer } from 'claude-code'

import { MAILBOX, answerFile, heldFile, requestFile } from './contract'
import type {
  Answer,
  Answers,
  Compaction,
  Held,
  Inspection,
  MonitorInput,
  Request,
  Restored,
  Saved,
  Schedule,
  SessionStatus,
} from './contract'

const POLL_MS = 1000
// Longer than the command waits for the process to end.
const SEAL_MS = 240_000
const COMPACT_TOOL = 'mcp__self-compact__compact'
const COMPACT_STARTED = 'Compaction started.'
// A Stop hook gets at most this much of a command.
const CLIPPED_COMMAND_LENGTH = 1000
const LONGEST_MONITOR_MS = 1_800_000
const MISSED_RUN_DELAY_MS = 90_000
const TASKS_WITH_OWN_CHECK = ['shell', 'subagent', 'monitor']
const SOURCES_OF_THE_PERSON = ['bridge', 'slack-ping', 'scheduled-trigger']

type Task = { id: string; type: string; status: string; description?: string; command?: string }
type Stop = { effort?: { level?: string }; permission_mode?: string; background_tasks?: Task[] }

export type SwapState = {
  mailbox: string
  pid: string
  compaction: Compaction
  isSealed: boolean
  sealTimer: Timer | undefined
  held: Held[]
  isAnswering: boolean
  blindSince: number | undefined
  effort: string | undefined
  permissionMode: string | undefined
  tasks: Task[]
  monitors: Map<string, MonitorInput>
  mailToken: string | undefined
  hasMail: boolean
}

export const newState = (): SwapState => ({
  mailbox: '',
  pid: '',
  compaction: 'none',
  isSealed: false,
  sealTimer: undefined,
  held: [],
  isAnswering: false,
  blindSince: undefined,
  effort: undefined,
  permissionMode: undefined,
  tasks: [],
  monitors: new Map(),
  mailToken: undefined,
  hasMail: false,
})

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
let drafts = 0
const nameOf = (task: Task) => task.description || task.command || task.id

// The command can read the file at any time.
async function writeWhole($: EngineInterface, path: string, value: unknown) {
  const draft = `${path}.${drafts++}`
  await $.fs.write(draft, JSON.stringify(value))
  await $.fs.rename(draft, path)
}

export function trackMonitor(state: SwapState, input: MonitorInput, result: unknown) {
  const { taskId, endsWithFinalResponse } = (result ?? {}) as { taskId?: unknown; endsWithFinalResponse?: boolean }
  if (typeof taskId !== 'string' || endsWithFinalResponse) return
  const { description, timeout_ms, command, ws } = input
  state.monitors.set(taskId, {
    description,
    timeout_ms,
    ...(command === undefined ? {} : { command }),
    ...(ws === undefined ? {} : { ws }),
  })
}

export function readStop(state: SwapState, stop: Stop) {
  state.blindSince = undefined
  state.effort = stop.effort?.level ?? state.effort
  state.permissionMode = stop.permission_mode ?? state.permissionMode
  state.tasks = (stop.background_tasks ?? []).filter(task => task.status === 'running' || task.status === 'pending')
  const running = new Set(state.tasks.map(task => task.id))
  for (const id of state.monitors.keys()) if (!running.has(id)) state.monitors.delete(id)
  // A monitor from before this mod loaded.
  for (const { id, type, command, description } of state.tasks) {
    if (type !== 'monitor' || state.monitors.has(id)) continue
    if (command === undefined || command === '' || command.length >= CLIPPED_COMMAND_LENGTH) continue
    state.monitors.set(id, { description: description ?? command, timeout_ms: LONGEST_MONITOR_MS, command })
  }
}

async function readSchedules($: EngineInterface): Promise<Schedule[]> {
  const { result, deny } = await $.tool.call({ tool: 'CronList' })
  if (deny !== undefined) throw new Error(`CronList is refused: ${deny}`)
  const { jobs } = result as { jobs: Schedule[] }
  return jobs.map(({ id, cron, prompt, recurring, durable, nextFireAt }) => ({
    id,
    cron,
    prompt,
    recurring: recurring === true,
    durable: durable === true,
    nextFireAt,
  }))
}

async function readStatus($: EngineInterface, state: SwapState): Promise<SessionStatus & { transcriptPath: string }> {
  const [info, box] = await Promise.all([$.session.info(), $.prompt.read()])
  return {
    transcriptPath: info.transcriptPath,
    status: info.state?.status ?? 'idle',
    waitingFor: info.state?.waitingFor,
    hasDraft: box.text.trim() !== '',
    compaction: state.compaction,
  }
}

async function inspect($: EngineInterface, state: SwapState): Promise<Inspection> {
  const [status, schedules, agents, config, tools, paneKey, environment] = await Promise.all([
    readStatus($, state),
    readSchedules($),
    $.agent.list(),
    $.config.list(),
    $.tool.list(),
    $.env.get('ORCA_PANE_KEY'),
    // Names only: a value can be a secret.
    $.process.run(['awk', 'BEGIN { for (name in ENVIRON) print name }']),
  ])
  const model = config.find(row => row.key === 'model')?.value
  return {
    ...status,
    saved: { schedules, monitors: [...state.monitors.values()] },
    agents: agents.filter(agent => ['pending', 'running'].includes(agent.taskStatus)).map(agent => agent.description),
    tasks: state.tasks.filter(task => task.type === 'shell').map(nameOf),
    otherTasks: state.tasks.filter(task => !TASKS_WITH_OWN_CHECK.includes(task.type)).map(nameOf),
    unknownMonitors: state.tasks.filter(task => task.type === 'monitor' && !state.monitors.has(task.id)).map(nameOf),
    model: typeof model === 'string' ? model : undefined,
    effort: state.effort,
    permissionMode: state.permissionMode,
    blindSince: state.blindSince,
    paneKey,
    environmentNames: environment.stdout.split('\n').filter(Boolean).sort(),
    hasSelfCompact: tools.some(tool => tool.name === COMPACT_TOOL),
  }
}

async function compact($: EngineInterface, state: SwapState, instructions: string | undefined) {
  if ((await $.session.info()).state?.status === 'busy') throw new Error('It runs a turn.')
  state.compaction = 'requested'
  const { result, deny } = await $.tool.call({
    tool: COMPACT_TOOL,
    ...(instructions === undefined ? {} : { instructions }),
  })
  if (deny !== undefined) throw new Error(`self-compact refused: ${deny}`)
  if (result !== COMPACT_STARTED) {
    throw new Error(
      'self-compact did not start at once: a turn started first, or the session runs a version before 0.5.0. The session compacts when its next turn ends.',
    )
  }
  return null
}

async function seal($: EngineInterface, state: SwapState): Promise<Inspection> {
  if (state.isSealed) throw new Error('Another swap of this session is running.')
  Object.assign(state, { isSealed: true, held: [], sealTimer: $.clock.after(SEAL_MS, () => void unseal($, state)) })
  const heldPath = `${state.mailbox}/${heldFile(state.pid)}`
  try {
    // An earlier process can have had this ID.
    if (await $.fs.exists(heldPath)) await $.fs.remove(heldPath)
    return await inspect($, state)
  } catch (error) {
    await unseal($, state)
    throw error
  }
}

// Answers what the sender of a prompt reads when the session is sealed.
export async function hold($: EngineInterface, state: SwapState, text: string, { kind }: PromptOrigin) {
  if (kind === 'composer') {
    return 'session-swap is starting this session again in a new process. Send the prompt again when the new session is ready.'
  }
  // A plugin can send a refused prompt again each second, with more text at its end.
  state.held = [...state.held.filter(held => kind !== 'plugin' || held.from !== 'plugin' || !text.startsWith(held.text)), { text, from: kind }]
  await writeWhole($, `${state.mailbox}/${heldFile(state.pid)}`, state.held).catch((error: unknown) =>
    $.ui.log(`session-swap: ${messageOf(error)}`, { to: 'debug' }),
  )
  return 'session-swap is starting this session again in a new process, and gives it this prompt.'
}

async function unseal($: EngineInterface, state: SwapState) {
  state.sealTimer?.cancel()
  const { held } = state
  Object.assign(state, { isSealed: false, sealTimer: undefined, held: [] })
  // A plugin knows that its prompt did not enter, and can send it again itself.
  deliver($, held.filter(({ from }) => from !== 'plugin'))
  if (held.length > 0) await $.fs.remove(`${state.mailbox}/${heldFile(state.pid)}`).catch(() => undefined)
  return null
}

function deliver($: EngineInterface, held: readonly Held[]) {
  for (const { text, from } of held) {
    const isOfThePerson = SOURCES_OF_THE_PERSON.includes(from)
    submit($, isOfThePerson ? text : `This came while the session was restarting. It is not from the user (source: ${from}).\n\n${text}`)
  }
  return null
}

const isWakeup = ({ cron, prompt, recurring, durable }: Schedule) =>
  recurring !== true && durable !== true && /^\d+ \d+ \* \* \*$/.test(cron) && /^(\/loop\b|<<autonomous-loop)/.test(prompt)

const cronAt = (time: number) => {
  const at = new Date(time)
  return `${at.getMinutes()} ${at.getHours()} ${at.getDate()} ${at.getMonth() + 1} *`
}

const isSame = (a: Schedule, b: Schedule) =>
  a.cron === b.cron && a.prompt === b.prompt && (a.recurring === true) === (b.recurring === true) && (a.durable === true) === (b.durable === true)

async function restoreSchedule($: EngineInterface, saved: Schedule, isThere: boolean, now: number) {
  const { cron, prompt, recurring = false, durable = false, nextFireAt } = saved
  const isMissed = nextFireAt !== undefined && nextFireAt <= now
  const results = []
  if (isWakeup(saved) && nextFireAt !== undefined) {
    if (isThere) return
    results.push(
      await $.tool.call({
        tool: 'ScheduleWakeup',
        delaySeconds: Math.max(60, Math.round((nextFireAt - now) / 1000)),
        reason: 'Set again by session-swap',
        prompt,
        noop: true,
      }),
    )
  } else {
    // Claude Code keeps a durable schedule in a file, and handles its missed runs itself.
    if (isMissed && !durable) {
      const soon = cronAt(now + MISSED_RUN_DELAY_MS)
      results.push(await $.tool.call({ tool: 'CronCreate', cron: soon, prompt, recurring: false }))
    }
    if (!isThere && (recurring || !isMissed)) {
      results.push(await $.tool.call({ tool: 'CronCreate', cron, prompt, recurring, durable }))
    }
  }
  const failed = results.find(result => result.deny !== undefined || result.isError)
  if (failed !== undefined) throw new Error(failed.deny ?? failed.text ?? 'the tool failed')
}

async function restore($: EngineInterface, state: SwapState, { schedules, monitors }: Saved): Promise<Restored> {
  const restored: Restored = { schedules: 0, monitors: 0, problems: [] }
  const [present, now] = await Promise.all([readSchedules($), $.clock.now()])
  for (const schedule of schedules) {
    try {
      const at = present.findIndex(other => isSame(other, schedule))
      if (at !== -1) present.splice(at, 1)
      await restoreSchedule($, schedule, at !== -1, now)
      restored.schedules += 1
    } catch (error) {
      restored.problems.push(`The scheduled prompt "${schedule.cron}" is not set: ${messageOf(error)}`)
    }
  }
  for (const monitor of monitors) {
    try {
      const { result, deny, isError, text } = await $.tool.call({ tool: 'Monitor', ...monitor })
      if (deny !== undefined || isError) throw new Error(deny ?? text ?? 'the tool failed')
      trackMonitor(state, monitor, result)
      restored.monitors += 1
    } catch (error) {
      restored.problems.push(`The monitor "${monitor.description}" does not run: ${messageOf(error)}`)
    }
  }
  return restored
}

async function writeNote($: EngineInterface, text: string) {
  await $.session.append({ message: { type: 'system', name: 'session-swap.note', content: [{ type: 'text', text }] } })
  return null
}

function submit($: EngineInterface, text: string) {
  void $.prompt.submit({ text }).catch((error: unknown) => $.ui.toast(`session-swap: ${messageOf(error)}`))
  return null
}

const required = <T>(value: T | undefined, name: string): T => {
  if (value === undefined) throw new Error(`The request has no ${name}.`)
  return value
}

async function run($: EngineInterface, state: SwapState, request: Request): Promise<Answers[keyof Answers]> {
  switch (request.operation) {
    case 'status':
      return readStatus($, state)
    case 'inspect':
      return inspect($, state)
    case 'compact':
      return compact($, state, request.instructions)
    case 'seal':
      return seal($, state)
    case 'unseal':
      return unseal($, state)
    case 'restore':
      return restore($, state, required(request.saved, 'saved'))
    case 'note':
      return writeNote($, required(request.text, 'text'))
    case 'deliver':
      return deliver($, required(request.held, 'held'))
    case 'prompt':
      return submit($, required(request.text, 'text'))
    case 'mail':
      if (state.mailToken !== request.token) {
        state.mailToken = required(request.token, 'token')
        state.hasMail = false
      }
      return { hasArrived: state.hasMail }
    default:
      throw new Error(`This version of session-swap has no operation "${String(request.operation)}". Run /reload-plugins in the session.`)
  }
}

async function answerRequest($: EngineInterface, state: SwapState) {
  const path = `${state.mailbox}/${requestFile(state.pid)}`
  if (!(await $.fs.exists(path))) return
  const request = JSON.parse(await $.fs.read(path)) as Request
  await $.fs.remove(path)
  const { transcriptPath } = await $.session.info()
  // The process ID can belong to another session than the one that the request names.
  if (!transcriptPath.endsWith(`/${request.session}.jsonl`)) return
  const answer: Answer = await run($, state, request).then(
    result => ({ id: request.id, result }),
    (error: unknown) => ({ id: request.id, error: messageOf(error) }),
  )
  await writeWhole($, `${state.mailbox}/${answerFile(state.pid)}`, answer)
}

export async function listen($: EngineInterface, state: SwapState) {
  const [home, { CLAUDE_PID }] = await Promise.all([$.env.get('HOME'), $.process.hookEnv()])
  if (home === undefined || CLAUDE_PID === undefined) return
  state.mailbox = `${home}/${MAILBOX}`
  state.pid = CLAUDE_PID
  state.blindSince = await $.clock.now()
  $.clock.every(POLL_MS, () => {
    if (state.isAnswering) return
    state.isAnswering = true
    void answerRequest($, state)
      .catch((error: unknown) => $.ui.log(`session-swap: ${messageOf(error)}`, { to: 'debug' }))
      .finally(() => {
        state.isAnswering = false
      })
  })
}
