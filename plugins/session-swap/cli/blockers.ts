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

// Claude Code quotes the command, and can add `< /dev/null` in it.
const letters = (text: string) => text.replaceAll('/dev/null', '').replace(/[^\p{L}\p{N}]+/gu, '')
const commandOf = (shell: string) => letters(/ && eval (.*) && pwd -P >\| /s.exec(shell)?.[1] ?? shell)

// Finds the monitors whose shell runs, and counts the other shells.
export function matchShells(monitors: readonly MonitorInput[], shells: readonly string[]) {
  const others = shells.map(commandOf)
  const running = monitors.filter(({ command }) => {
    if (command === undefined) return true
    const at = others.indexOf(letters(command))
    if (at !== -1) others.splice(at, 1)
    return at !== -1
  })
  return { running, others: others.length }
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
