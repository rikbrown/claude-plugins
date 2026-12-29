import type { EngineInterface } from 'claude-code'

import { MAILBOX, answerFile, requestFile } from './contract'
import type { Answer, Answers, Compaction, Inspection, MonitorInput, Request, Restored, Saved, Schedule, SessionStatus } from './contract'

const POLL_MS = 1000
const SEAL_MS = 60_000
const COMPACT_TOOL = 'mcp__self-compact__compact'
const COMPACT_STARTED = 'Compaction started.'
// A Stop hook gets at most this much of a command.
const CLIPPED_COMMAND_LENGTH = 1000
const LONGEST_MONITOR_MS = 1_800_000
const MISSED_RUN_DELAY_MS = 90_000

type Task = { id: string; type: string; status: string; description?: string; command?: string }
type Stop = { effort?: { level?: string }; background_tasks?: Task[] }

export type SwapState = {
  mailbox: string
  pid: string
  compaction: Compaction
  isSealed: boolean
  isAnswering: boolean
  effort: string | undefined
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
  isAnswering: false,
  effort: undefined,
  tasks: [],
  monitors: new Map(),
  mailToken: undefined,
  hasMail: false,
})

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const nameOf = (task: Task) => task.description || task.command || task.id

export function trackMonitor(state: SwapState, input: MonitorInput, result: unknown) {
  const taskId = (result as { taskId?: unknown } | undefined)?.taskId
  if (typeof taskId !== 'string') return
  const { description, timeout_ms, command, ws } = input
  state.monitors.set(taskId, {
    description,
    timeout_ms,
    ...(command === undefined ? {} : { command }),
    ...(ws === undefined ? {} : { ws }),
  })
}

export function readStop(state: SwapState, stop: Stop) {
  state.effort = stop.effort?.level ?? state.effort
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

async function readStatus($: EngineInterface, state: SwapState): Promise<SessionStatus> {
  const [info, box] = await Promise.all([$.session.info(), $.prompt.read()])
  return {
    status: info.state?.status ?? 'idle',
    waitingFor: info.state?.waitingFor,
    hasDraft: box.text.trim() !== '',
    compaction: state.compaction,
  }
}

async function inspect($: EngineInterface, state: SwapState): Promise<Inspection> {
  const [status, info, schedules, agents, config, tools, paneKey, environment] = await Promise.all([
    readStatus($, state),
    $.session.info(),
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
    tasks: state.tasks.filter(task => task.type !== 'monitor').map(nameOf),
    unknownMonitors: state.tasks.filter(task => task.type === 'monitor' && !state.monitors.has(task.id)).map(nameOf),
    model: typeof model === 'string' ? model : undefined,
    effort: state.effort,
    paneKey,
    transcriptPath: info.transcriptPath,
    environmentNames: environment.stdout.split('\n').filter(Boolean).sort(),
    hasSelfCompact: tools.some(tool => tool.name === COMPACT_TOOL),
  }
}

async function compact($: EngineInterface, state: SwapState, instructions: string | undefined) {
  state.compaction = 'requested'
  const { result, deny } = await $.tool.call({
    tool: COMPACT_TOOL,
    ...(instructions === undefined ? {} : { instructions }),
  })
  if (deny !== undefined) throw new Error(`self-compact refused: ${deny}`)
  if (result !== COMPACT_STARTED) {
    throw new Error('This session runs an old self-compact. Update it to 0.5.0 or later and run /reload-plugins there. It compacts at the end of its next turn.')
  }
  return null
}

async function seal($: EngineInterface, state: SwapState): Promise<Inspection> {
  if (state.isSealed) throw new Error('Another swap of this session is running.')
  state.isSealed = true
  try {
    const inspection = await inspect($, state)
    $.clock.after(SEAL_MS, () => {
      state.isSealed = false
    })
    return inspection
  } catch (error) {
    state.isSealed = false
    throw error
  }
}

const isWakeup = ({ cron, prompt, recurring }: Schedule) =>
  recurring !== true && /^\d+ \d+ \* \* \*$/.test(cron) && /^(\/loop\b|<<autonomous-loop)/.test(prompt)

const cronAt = (time: number) => {
  const at = new Date(time)
  return `${at.getMinutes()} ${at.getHours()} ${at.getDate()} ${at.getMonth() + 1} *`
}

const isSame = (a: Schedule, b: Schedule) =>
  a.cron === b.cron && a.prompt === b.prompt && (a.recurring === true) === (b.recurring === true)

async function restoreSchedule($: EngineInterface, saved: Schedule, present: readonly Schedule[], now: number) {
  const { cron, prompt, recurring = false, durable = false, nextFireAt } = saved
  const there = present.find(schedule => isSame(schedule, saved))
  const isMissed = nextFireAt !== undefined && nextFireAt <= now
  const results = []
  if (isMissed) {
    if (!recurring && there !== undefined) results.push(await $.tool.call({ tool: 'CronDelete', id: there.id }))
    const soon = cronAt(now + MISSED_RUN_DELAY_MS)
    results.push(await $.tool.call({ tool: 'CronCreate', cron: soon, prompt, recurring: false }))
  }
  if (there === undefined && (recurring || !isMissed)) {
    results.push(
      isWakeup(saved) && nextFireAt !== undefined
        ? await $.tool.call({
            tool: 'ScheduleWakeup',
            delaySeconds: Math.max(60, Math.round((nextFireAt - now) / 1000)),
            reason: 'Set again by session-swap',
            prompt,
            noop: true,
          })
        : await $.tool.call({ tool: 'CronCreate', cron, prompt, recurring, durable }),
    )
  }
  const failed = results.find(result => result.deny !== undefined || result.isError)
  if (failed !== undefined) throw new Error(failed.deny ?? failed.text ?? 'the tool failed')
}

async function restore($: EngineInterface, state: SwapState, { schedules, monitors }: Saved): Promise<Restored> {
  const restored: Restored = { schedules: 0, monitors: 0, problems: [] }
  const [present, now] = await Promise.all([readSchedules($), $.clock.now()])
  for (const schedule of schedules) {
    try {
      await restoreSchedule($, schedule, present, now)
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

async function submit($: EngineInterface, text: string) {
  void $.prompt.submit({ text, wait: false }).catch((error: unknown) => $.ui.toast(`session-swap: ${messageOf(error)}`))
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
      state.isSealed = false
      return null
    case 'restore':
      return restore($, state, required(request.saved, 'saved'))
    case 'note':
      return writeNote($, required(request.text, 'text'))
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
  const draft = `${state.mailbox}/${state.pid}.answer.${request.id}`
  await $.fs.write(draft, JSON.stringify(answer))
  await $.fs.rename(draft, `${state.mailbox}/${answerFile(state.pid)}`)
}

export async function listen($: EngineInterface, state: SwapState) {
  const [home, { CLAUDE_PID }] = await Promise.all([$.env.get('HOME'), $.process.hookEnv()])
  if (home === undefined || CLAUDE_PID === undefined) return
  state.mailbox = `${home}/${MAILBOX}`
  state.pid = CLAUDE_PID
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
