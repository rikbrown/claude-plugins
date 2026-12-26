// Shared by the mod and by the command `bin/decisions-log`: no Node import here, and no engine import.

import type { Alarm, Common, Kind, LogLine, LogRecord, Stop } from '../types/index.d.ts'

export const CLAUSES = [
  { key: 'a', words: 'users outside the staff', test: 'reaches users outside the staff, or widens a gate beyond the staff' },
  { key: 'b', words: 'production data', test: 'destroys production data, or is a migration that cannot be reversed' },
  { key: 'c', words: 'an outward message', test: 'sends a message, a post or a form to a person or a vendor' },
  { key: 'd', words: 'the budget', test: 'spends above the budget of the run' },
  {
    key: 'e',
    words: 'privacy, security or legal',
    test: 'changes the privacy, security or legal position: tracking, sign-in and tokens, grants across schemas',
  },
  { key: 'f', words: 'a ruling or the scope', test: 'overturns a ruling of the person, or cuts scope that they asked for' },
] as const satisfies readonly { key: Stop; words: string; test: string }[]

export const DIRECTION = 'direction' satisfies Stop
export const STOPS: readonly Stop[] = [...CLAUSES.map(clause => clause.key), DIRECTION]

export const CLAUSE_TEST = [
  'It is a stop only if the change:',
  ...CLAUSES.map(clause => `(${clause.key}) ${clause.test}`),
  "Not a stop: a fix that restores what users already had, or an additive database change inside the feature's own schema.",
].join('\n')

export const stopWords = (stop: Stop) => {
  const clause = CLAUSES.find(candidate => candidate.key === stop)

  return clause ? `Stop (${clause.key}) ${clause.words}` : 'Direction check'
}

// In the order of the digest: the kinds whose recommendation a person overrules most often come first, by the rates
// measured in December 2026 (gate 67 % kept, naming 100 %). Scope and process have the same rate: scope is first,
// because it changes the product. `other` has no rate and takes the middle. `database` has none and is near the end: a
// choice that can lose data is a stop, so a logged one only adds.
export const KINDS = [
  'gate',
  'product-ux',
  'scope',
  'process',
  'architecture',
  'other',
  'eval',
  'merge',
  'database',
  'naming',
] as const satisfies readonly Kind[]
export const LIKELY_KINDS: readonly Kind[] = ['gate', 'product-ux']

export const ALARMS = ['waiver', 'drift', 'eval'] as const satisfies readonly Alarm[]

// A record on its way to the log. `isRetry`: the session already told the model that the record is kept, so a refusal
// can reach no one.
export type Entry = { key: string; epic: string; record: LogRecord; isRetry: boolean }
export type Outcome = { key: string; refusal: string | null; isNewEpic: boolean }

export const SHARE_MISSING_EXIT = 75

const EPIC = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*){1,3}$/i
export const EPIC_HELP =
  'epic is the directory of the work below the log root, such as "shop/previews". Take it from your brief. With no ' +
  'brief, use <project>/<ticket or branch>, such as "shop/eng-101". The command makes the directory.'

export const isEpic = (value: unknown): value is string => typeof value === 'string' && EPIC.test(value)

export function normaliseLineId(raw: string): string | null {
  const match = /^\s*l(\d+)\s*$/i.exec(raw)

  return match ? `L${Number(match[1])}` : null
}

const TEXT_FIELDS = ['did', 'why', 'other', 'undo', 'ref'] as const
const TEXT_MAX = 1000

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

// One line from the model's or the shell's fields, or why it is not one.
export function parseLine(input: Record<string, unknown>, common: Common): LogLine | { error: string } {
  const missing = TEXT_FIELDS.filter(field => !isText(input[field]))
  if (missing.length > 0) return { error: `a log line needs ${missing.join(', ')}.` }
  const long = TEXT_FIELDS.find(field => (input[field] as string).length > TEXT_MAX)
  if (long) return { error: `${long} has at most ${TEXT_MAX} characters.` }
  if (!(KINDS as readonly unknown[]).includes(input.kind)) return { error: `kind must be one of ${KINDS.join(', ')}.` }
  if (input.alarm !== undefined && !(ALARMS as readonly unknown[]).includes(input.alarm)) {
    return { error: `alarm must be one of ${ALARMS.join(', ')}.` }
  }
  if (typeof input.visible !== 'boolean') {
    return { error: 'visible must be true or false: does a person see the change on a screen?' }
  }
  const { screenshot, noScreenshot } = input
  if (input.visible && isText(screenshot) === isText(noScreenshot)) {
    return { error: 'a visible line needs screenshot (the path of a PNG or JPEG) or noScreenshot (why there is none).' }
  }
  if (!input.visible && (screenshot !== undefined || noScreenshot !== undefined)) {
    return { error: 'screenshot and noScreenshot go with visible: true.' }
  }
  const text = (field: (typeof TEXT_FIELDS)[number]) => (input[field] as string).trim()

  return {
    type: 'line',
    ...common,
    kind: input.kind as Kind,
    did: text('did'),
    why: text('why'),
    other: text('other'),
    undo: text('undo'),
    ref: text('ref'),
    visible: input.visible,
    ...(isText(screenshot) ? { screenshot: screenshot.trim() } : {}),
    ...(isText(noScreenshot) ? { noScreenshot: noScreenshot.trim() } : {}),
    ...(input.alarm === undefined ? {} : { alarm: input.alarm as Alarm }),
  }
}
