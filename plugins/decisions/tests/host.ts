import { mock } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Entry, Outcome } from '../log/contract.ts'

export const TOOL = 'mcp__decisions__decisions'
export const ROOT = '/tmp/worktree'
export const EPIC = 'shop/previews'

type Ran = { exitCode: number; stdout: string; stderr: string }
export type Command = { argv: string[]; entries: Entry[] }

const taken = (entries: Entry[]): Outcome[] => entries.map(({ key }) => ({ key, refusal: null, isNewEpic: false }))

export const missingShare = () => ({ exitCode: 75, stdout: '', stderr: 'not mounted' })

type Slot = { value: unknown; version: number }

// `beat` makes the next conditional write lose, as when another session wrote first.
function memoryStore(on: On, stored: Record<string, unknown>) {
  const slots = new Map<string, Slot>(Object.entries(stored).map(([key, value]) => [key, { value, version: 1 }]))
  let isBeaten = false
  on('store.get', (_$, e) => {
    const slot = slots.get(e.key)

    return { value: slot?.value, ...(e.isVersioned ? { version: slot?.version ?? 0 } : {}) }
  })
  on('store.set', (_$, e) => {
    const version = slots.get(e.key)?.version ?? 0
    const isMiss = e.ifVersion !== undefined && (isBeaten || e.ifVersion !== version)
    isBeaten = false
    if (!isMiss) slots.set(e.key, { value: JSON.parse(JSON.stringify(e.value)), version: version + 1 })

    return { value: e.ifVersion === undefined ? undefined : { isSet: !isMiss, version: isMiss ? version : version + 1 } }
  })
  on('store.delete', (_$, e) => {
    const isDeleted = slots.delete(e.key)

    return { value: e.ifVersion === undefined ? undefined : { isDeleted, version: 0 } }
  })
  on('store.keys', () => ({ value: [...slots.keys()] }))

  return {
    has: (key: string) => slots.has(key),
    beat: () => {
      isBeaten = true
    },
  }
}

// The engine beneath the plugin. `opened`: each pane that opened. `commands`: each run of `decisions-log`, oldest first. Its answer is the one that
// `answer` gives, or success.
export function host(on: On, { answer, stored = {} }: { answer?: (command: Command) => Partial<Ran> | undefined; stored?: Record<string, unknown> } = {}) {
  const commands: Command[] = []
  const opened: string[] = []
  const store = memoryStore(on, stored)
  const clock = mock.clock(on, { now: 1_000 })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: ROOT }))
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__decisions__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', (_$, e) => {
    opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('process.run', (_$, e) => {
    const stdin = e.init?.stdin
    const command = { argv: [...e.argv], entries: stdin ? (JSON.parse(stdin).entries as Entry[]) : [] }
    commands.push(command)
    const ran = { exitCode: 0, stdout: JSON.stringify(taken(command.entries)), stderr: '', ...answer?.(command) }

    return { value: { ...ran, isStdoutTruncated: false, isStderrTruncated: false } }
  })

  return { clock, commands, opened, store }
}

export const start = ($: Engine) => $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
