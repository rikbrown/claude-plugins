import { mock } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { isLook } from '../log/contract.ts'
import type { Entry, Outcome } from '../log/contract.ts'
import type { Look, Page } from '../types'

export const TOOL = 'mcp__decisions__decisions'
export const ROOT = '/tmp/worktree'
export const KEY = `ledger:${ROOT}`
export const ACTS_KEY = `acts:${ROOT}`
export const EPIC = 'shop/previews'

type Ran = { exitCode: number; stdout: string; stderr: string }
type Answer = Partial<Ran> | undefined
export type Command = { argv: string[]; entries: Entry[] }

// Each look line gets the number L14.
const taken = (entries: Entry[]): Outcome[] =>
  entries.map(({ key, record }) => ({
    key,
    refusal: null,
    isWrongEpic: false,
    problem: null,
    isNewEpic: false,
    lineId: record.type === 'line' && isLook(record) ? 'L14' : null,
  }))

export const missingShare = () => ({ exitCode: 75, stdout: '', stderr: 'not mounted' })

type Slot = { value: unknown; version: number }

// `beat`: before the next conditional write, another session makes this change to the same key.
function memoryStore(on: On, stored: Record<string, unknown>) {
  const slots = new Map<string, Slot>(Object.entries(stored).map(([key, value]) => [key, { value, version: 1 }]))
  let rival: ((value: unknown) => unknown) | null = null
  on('store.get', (_$, e) => {
    const slot = slots.get(e.key)

    return { value: slot?.value, ...(e.isVersioned ? { version: slot?.version ?? 0 } : {}) }
  })
  on('store.set', (_$, e) => {
    if (rival && e.ifVersion !== undefined) {
      const slot = slots.get(e.key)
      slots.set(e.key, { value: rival(slot?.value), version: (slot?.version ?? 0) + 1 })
      rival = null
    }
    const version = slots.get(e.key)?.version ?? 0
    const isMiss = e.ifVersion !== undefined && e.ifVersion !== version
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
    get: (key: string) => slots.get(key)?.value,
    delete: (key: string) => slots.delete(key),
    set: (key: string, value: unknown) => slots.set(key, { value, version: (slots.get(key)?.version ?? 0) + 1 }),
    beat: (change: (value: unknown) => unknown) => {
      rival = change
    },
  }
}

type LooksAnswer = { count: number; lines: Look[] } | Partial<Ran>
type LinksAnswer = Page[] | Partial<Ran>
export type HostOptions = { answer?: (command: Command) => Answer | Promise<Answer>; stored?: Record<string, unknown>; root?: () => string; hasPane?: boolean; isNarrow?: boolean; looks?: (epic: string) => LooksAnswer | Promise<LooksAnswer>; links?: (epic: string) => LinksAnswer | Promise<LinksAnswer> }

// The engine beneath the plugin. `opened`: each pane that opened. `commands`: each run of `decisions-log`, oldest
// first. Its answer is the one that `answer` gives, or success. `lookRuns`: the arguments of each `looks` and `read` run,
// which are not in `commands`: they run beside the calls. `linkRuns`: the epic of each `links` run.
export function host(on: On, { answer, stored = {}, root = () => ROOT, hasPane = true, isNarrow = false, looks, links }: HostOptions = {}) {
  const commands: Command[] = []
  const lookRuns: string[] = []
  const linkRuns: string[] = []
  const opened: string[] = []
  const store = memoryStore(on, stored)
  const clock = mock.clock(on, { now: 1_000 })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: root() }))
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__decisions__${e.name}` } }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('ui.open', (_$, e) => {
    if (!hasPane) return { deny: 'No pane.' }
    opened.push(e.id)

    return { value: isNarrow ? { isPlaced: false, reason: 'narrow' } : { isPlaced: true } }
  })
  on('process.run', async (_$, e) => {
    const [, name, , epic, ...ids] = e.argv
    if (name === 'looks' || name === 'read') {
      lookRuns.push([name, epic, ...ids].join(' '))
      const answered = name === 'read' ? {} : ((await looks?.(epic!)) ?? { count: 0, lines: [] })
      const isRan = 'exitCode' in answered || name === 'read'
      const ranLook = { exitCode: 0, stdout: isRan ? '' : JSON.stringify(answered), stderr: '', ...(isRan ? answered : {}) }

      return { value: { ...ranLook, isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (name === 'links') {
      linkRuns.push(epic!)
      const answered = (await links?.(epic!)) ?? []
      const ranLinks = { exitCode: 0, stdout: '', stderr: '', ...(Array.isArray(answered) ? { stdout: JSON.stringify(answered) } : answered) }

      return { value: { ...ranLinks, isStdoutTruncated: false, isStderrTruncated: false } }
    }
    const stdin = e.init?.stdin
    const command = { argv: [...e.argv], entries: stdin ? (JSON.parse(stdin).entries as Entry[]) : [] }
    commands.push(command)
    const ran = { exitCode: 0, stdout: JSON.stringify(taken(command.entries)), stderr: '', ...(await answer?.(command)) }

    return { value: { ...ran, isStdoutTruncated: false, isStderrTruncated: false } }
  })

  return { clock, commands, lookRuns, linkRuns, opened, store }
}

export const start = ($: Engine) => $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
