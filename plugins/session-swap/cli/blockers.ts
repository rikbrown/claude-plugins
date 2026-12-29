import type { Inspection, MonitorInput } from '../hooks/contract.ts'

export type Activity = Pick<
  Inspection,
  'status' | 'waitingFor' | 'hasDraft' | 'agents' | 'tasks' | 'otherTasks' | 'unknownMonitors' | 'hasSelfCompact'
> & {
  // Shells that run and are of no known monitor. The task list is from the end of the last turn, so a task can have ended
  // since, and one from a stopped turn is not in it.
  shells: number
  queue: readonly string[]
  isBlind: boolean
}

const letters = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '')

// Finds the monitors whose shell runs, and counts the other shells. A shell gets its command quoted.
export function matchShells(monitors: readonly MonitorInput[], shells: readonly string[]) {
  const others = shells.map(letters)
  const ended = new Set<MonitorInput>()
  const longestFirst = [...monitors].sort((a, b) => (b.command?.length ?? 0) - (a.command?.length ?? 0))
  for (const monitor of longestFirst) {
    if (monitor.command === undefined) continue
    const at = others.findIndex(shell => shell.includes(letters(monitor.command!)))
    if (at === -1) ended.add(monitor)
    else others.splice(at, 1)
  }
  return { running: monitors.filter(monitor => !ended.has(monitor)), others: others.length }
}

const short = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

// Claude Code records no text for a queued prompt of a plugin.
const named = (names: readonly string[]) => {
  const texts = names.map(short).filter(Boolean)
  return texts.length === 0 ? '' : `: ${texts.join('; ')}`
}

export function listBlockers(activity: Activity): string[] {
  const { status, waitingFor, hasDraft, agents, tasks, otherTasks, unknownMonitors, hasSelfCompact, shells, queue, isBlind } = activity
  return [
    ...(agents.length > 0 ? [`It runs a subagent${named(agents)}.`] : []),
    ...(shells > unknownMonitors.length && status !== 'busy' ? [`It runs a background command${named(tasks)}.`] : []),
    ...(otherTasks.length > 0 ? [`It runs a background task${named(otherTasks)}.`] : []),
    ...(status === 'busy' ? ['It runs a turn.'] : []),
    ...(status === 'waiting' ? [`It waits for an answer${waitingFor === undefined ? '' : ` (${waitingFor})`}.`] : []),
    ...(status === 'busy' && queue.length > 0 ? [`It has ${queue.length} queued prompt(s)${named(queue)}.`] : []),
    ...(hasDraft ? ['Its prompt box holds text that is not sent.'] : []),
    ...(unknownMonitors.length > 0
      ? [`It runs a monitor whose full command is not known, so it cannot start again${named(unknownMonitors)}.`]
      : []),
    ...(isBlind && status !== 'busy'
      ? ['session-swap loaded in it after a turn, so its tasks and effort are not known yet. Send it a prompt, then try again.']
      : []),
    ...(hasSelfCompact ? [] : ['It has no self-compact plugin, which compacts it. Install self-compact 0.5.0 or later.']),
  ]
}
