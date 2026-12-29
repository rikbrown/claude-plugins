import type { Inspection } from '../hooks/contract.ts'

export type Activity = Pick<
  Inspection,
  'status' | 'waitingFor' | 'hasDraft' | 'agents' | 'tasks' | 'unknownMonitors' | 'saved' | 'hasSelfCompact'
> & {
  // Shells that the session started and that still run. The task list is from the end of the last turn, so a task can
  // have ended since, and one from a stopped turn is not in it.
  shells: number
  queue: readonly string[]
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
  const { status, waitingFor, hasDraft, agents, tasks, unknownMonitors, saved, hasSelfCompact, shells, queue } = activity
  const watchers = saved.monitors.filter(monitor => monitor.command !== undefined).length + unknownMonitors.length
  return [
    ...(agents.length > 0 ? [`It runs a subagent${named(agents)}.`] : []),
    ...(shells > watchers && status !== 'busy' ? [`It runs a background command${named(tasks)}.`] : []),
    ...(status === 'busy' ? ['It runs a turn.'] : []),
    ...(status === 'waiting' ? [`It waits for an answer${waitingFor === undefined ? '' : ` (${waitingFor})`}.`] : []),
    ...(status === 'busy' && queue.length > 0 ? [`It has ${queue.length} queued prompt(s)${named(queue)}.`] : []),
    ...(hasDraft ? ['Its prompt box holds text that is not sent.'] : []),
    ...(unknownMonitors.length > 0
      ? [`It runs a monitor whose full command is not known, so it cannot start again${named(unknownMonitors)}.`]
      : []),
    ...(hasSelfCompact ? [] : ['It has no self-compact plugin, which compacts it. Install self-compact 0.5.0 or later.']),
  ]
}
