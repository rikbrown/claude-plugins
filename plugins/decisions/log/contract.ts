// Shared by the mod and by the command `bin/decisions-log`: no Node import here, and no engine import.

import type { Alarm, Common, Kind, LineRuling, LinkRecord, LogLine, LogRecord, Stop, StopEvent } from '../types/index.d.ts'

// `words`: the short name on the card and the digest, and in the notification script of the person.
export const CLAUSES = [
  { key: 'a', words: 'User rollout', test: 'reaches users outside the staff, or widens a gate beyond the staff' },
  { key: 'b', words: 'Data loss', test: 'destroys production data, or is a migration that cannot be reversed' },
  { key: 'c', words: 'Outward message', test: 'sends a message, a post or a form to a person or a vendor' },
  { key: 'd', words: 'Over budget', test: 'spends above the budget of the run' },
  {
    key: 'e',
    words: 'Privacy or security',
    test: 'changes the privacy, security or legal position: tracking, sign-in and tokens, grants across schemas',
  },
  { key: 'f', words: 'Ruling or scope', test: 'overturns a ruling of the person, or cuts scope that they asked for' },
] as const satisfies readonly { key: Stop; words: string; test: string }[]

export const DIRECTION = 'direction' satisfies Stop
const STOPS: readonly unknown[] = [...CLAUSES.map(clause => clause.key), DIRECTION]
export const STOP_KEYS = STOPS as readonly Stop[]
export const isStop = (value: unknown): value is Stop => STOPS.includes(value)

export const CLAUSE_TEST = [
  'It is a stop only if the change:',
  ...CLAUSES.map(clause => `(${clause.key}) ${clause.test}`),
  "Not a stop: a fix that restores what users already had, or an additive database change inside the feature's own schema.",
].join('\n')

// The descriptions of both tools and the refusals give it.
export const ROUTING = [
  'Where each thing goes:',
  '- A choice to which a clause applies: action "raise".',
  '- A choice of your own: action "log". Set look when the person would want to see it now.',
  '- An act that only the person can do: action "yours".',
  '- The answer to a question or a request of the person: the reply tool.',
  '- A question about what the person wants: the last prose of the turn that their message started. Never a reply, a later line, a look line or a yours item.',
  'The tools cannot check what a text means: you do.',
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

// A record on its way to the log. `isRetry`: an earlier call kept it, so its picture can be gone: the line is then
// written without it.
export type Entry = { key: string; epic: string; record: LogRecord; isRetry: boolean }
// `refusal`: why the log never takes the record. `isWrongEpic`: because its epic can be no directory. `problem`: why the
// log did not take it now. `lineId`: the number of a look line, such as `L14`.
export type Outcome = {
  key: string
  refusal: string | null
  isWrongEpic: boolean
  problem: string | null
  isNewEpic: boolean
  lineId: string | null
}

export const SHARE_MISSING_EXIT = 75

const EPIC_PART = '[a-z0-9][a-z0-9._-]*'
const EPIC = new RegExp(`^${EPIC_PART}(/${EPIC_PART}){1,3}$`, 'i')
const PART = new RegExp(`^${EPIC_PART}$`, 'i')
export const EPIC_HELP =
  'epic is the directory of the work below the log root, such as "shop/previews". Take it from your brief. With no ' +
  'brief, use <project>/<ticket or branch>, such as "shop/eng-101". The command makes the directory.'

export const isEpic = (value: unknown): value is string => typeof value === 'string' && EPIC.test(value)
export const isEpicPart = (name: string) => PART.test(name)

// Reads the IDs of one letter, such as D3. `isBareAllowed`: a number with no letter is one too. A number file of the log
// has at most 9 digits.
export function parseId(prefix: string, isBareAllowed = false) {
  const pattern = new RegExp(`^\\s*${prefix}${isBareAllowed ? '?' : ''}(\\d{1,9})\\s*$`, 'i')

  return (raw: unknown): string | null => {
    const match = typeof raw === 'string' ? pattern.exec(raw) : null

    return match ? `${prefix}${Number(match[1])}` : null
  }
}
export const parseLineId = parseId('L')

// The text form of two facts of a card: a version that does not know the fields shows them too, because they are its text.
const LIVE = 'LIVE:'
const HOLDS = /^[*_]*Holds:[*_]*(.*?)[*_]*$/

export const isLive = (title: string) => title.startsWith(LIVE)
export const splitTitle = (title: string) =>
  isLive(title) ? { text: title.slice(LIVE.length).trim(), isLive: true } : { text: title, isLive: false }
export const joinTitle = (text: string, isMarked: boolean) => (isMarked ? `${LIVE} ${text}` : text)

export function splitBody(body: string): { text: string; holds: string | null } {
  const trimmed = body.trimEnd()
  const start = trimmed.lastIndexOf('\n') + 1
  const [, holds] = HOLDS.exec(trimmed.slice(start)) ?? []

  return holds === undefined ? { text: body, holds: null } : { text: trimmed.slice(0, start).trimEnd(), holds: holds.trim() }
}
export const holdsLine = (holds: string) => `Holds: ${holds}`
export const joinBody = (text: string, holds: string | null) => (holds === null ? text : `${text}\n\n${holdsLine(holds)}`)

type Facts = { id: string; title: string; holds: string | null; raisedAt: number }
type OpenGroups<T> = { live: T[]; work: T[]; nothing: T[]; all: T[] }

export const isNothing = (holds: string) => /^nothing\W*$/i.test(holds)
const holdsNothing = ({ holds }: Facts) => holds !== null && isNothing(holds)

// The one order of open cards, each group oldest first. A card that does not say what it holds can hold work.
export function groupOpen<T>(cards: T[], factsOf: (card: T) => Facts): OpenGroups<T> {
  const sorted = cards
    .map(card => ({ card, facts: factsOf(card) }))
    .sort(({ facts: left }, { facts: right }) => left.raisedAt - right.raisedAt || Number(left.id.slice(1)) - Number(right.id.slice(1)))
  const pick = (isPicked: (facts: Facts) => boolean) => sorted.flatMap(({ card, facts }) => (isPicked(facts) ? [card] : []))

  const live = pick(({ title }) => isLive(title))
  const work = pick(facts => !isLive(facts.title) && !holdsNothing(facts))
  const nothing = pick(facts => !isLive(facts.title) && holdsNothing(facts))

  return { live, work, nothing, all: [...live, ...work, ...nothing] }
}

const REFERENCE = /\/(?:pull|issues)\/(\d+)|(?:(?<![\w&#])|(?<![\w./-])[\w.-]+\/[\w.-]+)#(\d+)\b|\b([A-Z][A-Z0-9]{1,9}-\d{2,})\b/g
export const isPullRequest = (ref: string) => ref.startsWith('#')
// The pull requests and the tickets that a text names, such as #12 and ENG-34.
export const refsOf = (text: string): string[] => [
  ...new Set([...text.matchAll(REFERENCE)].map(([, linked, number, ticket]) => ticket ?? `#${linked ?? number}`)),
]
export const isRef = (value: unknown): value is string => typeof value === 'string' && refsOf(value)[0] === value

// An open card of another session. `uid` and `epic` are null for one that a version before 0.3.0 raised.
export type OpenStop = Pick<Facts, 'id' | 'title' | 'raisedAt'> & { uid: string | null; session: string; epic: string | null; refs: string[] }

export const isUrl = (text: string) => /^https?:\/\/\S+$/.test(text)
// A text that ends with a question. One that quotes a question, such as a label, is not one.
export const isQuestion = (text: string) => /\?[)\]*_\s]*$/.test(text)
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

const TEXT_MAX = 1000
const LIMITS = {
  did: TEXT_MAX,
  why: TEXT_MAX,
  other: TEXT_MAX,
  undo: TEXT_MAX,
  ref: TEXT_MAX,
  noScreenshot: TEXT_MAX,
  because: TEXT_MAX,
  recommendation: TEXT_MAX,
  ruling: 4000,
  title: 200,
  body: 20_000,
  holds: 500,
  page: 2000,
  session: 255,
  uid: 64,
  step: 4000,
  name: 20,
  url: 2000,
}

// The end of a text of an earlier version can be empty, or longer than a record takes.
export const recordHolds = (body: string) => splitBody(body).holds?.slice(0, LIMITS.holds) || null

// Why a value is not the text of a field, or null. `included`: a part of the text that the writer did not give.
export function textError(field: keyof typeof LIMITS, value: unknown, included = ''): string | null {
  if (typeof value !== 'string') return `${field} must be text.`
  if (value.trim() === '') return `${field} is empty.`

  return value.length > LIMITS[field] ? `${field} has at most ${LIMITS[field]} characters${included && `, ${included} included`}.` : null
}

const CONTROL = /[\p{C}\p{Zl}\p{Zp}]/u

// A URL that the band can open. Only a terminal opens another scheme than https. The engine refuses a whole band or pane
// with a link of more than 2048 characters in its encoded form.
export function isPageUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('https://') || !isUrl(value) || CONTROL.test(value)) return false

  return URL.canParse(value) && Math.max(value.length, new URL(value).href.length) <= LIMITS.url
}

// One change of a page link from the model's or the shell's fields, or from a stored record.
export function parseLink({ name, url = null }: Record<string, unknown>, common: Common): LinkRecord | { error: string } {
  const trimmed = typeof name === 'string' ? name.trim() : name
  const error = textError('name', trimmed)
  if (error !== null) return { error }
  if (CONTROL.test(trimmed as string)) return { error: 'name must be one line of plain text.' }
  if (url !== null && !isPageUrl(url)) {
    return { error: `url must be an https URL of at most ${LIMITS.url} characters in its encoded form. To remove the link, give no url.` }
  }

  return { type: 'link', ...common, name: trimmed as string, url }
}

const TEXT_FIELDS = ['did', 'why', 'other', 'undo', 'ref'] as const
// The fields of a question that waits: a look line stands with no answer.
const WAITING_FIELDS = ['holds', 'options', 'recommendation', 'stop']

function lookError(input: Record<string, unknown>): string | null {
  const name = input.look === true ? 'a look line' : 'an alarm line'
  if (isQuestion(input.did as string)) return `did of ${name} says what you did: it is not a question.\n${ROUTING}`
  const waiting = WAITING_FIELDS.filter(field => input[field] !== undefined)

  return waiting.length > 0 ? `${name} has no ${waiting.join(', ')}: nothing waits on it.\n${ROUTING}` : null
}

// The digest shows an alarm line with the look lines, so it is one with no flag of its own.
export const isLook = ({ look, alarm }: Pick<LogLine, 'look' | 'alarm'>) => look === true || alarm !== undefined

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

// One new line from the model's or the shell's fields, or why it is not one.
export function parseLine(input: Record<string, unknown>, common: Common): LogLine | { error: string } {
  const line = parseLineRecord(input, common)
  const wrongLook = 'error' in line || !isLook(line) ? null : lookError(input)

  return wrongLook === null ? line : { error: wrongLook }
}

// Also for a stored line: an earlier version took an alarm line with a question.
function parseLineRecord(input: Record<string, unknown>, common: Common): LogLine | { error: string } {
  const missing = TEXT_FIELDS.filter(field => !isText(input[field]))
  if (missing.length > 0) return { error: `a log line needs ${missing.join(', ')}.` }
  const { kind, alarm, visible, screenshot, noScreenshot, look } = input
  if (!(KINDS as readonly unknown[]).includes(kind)) return { error: `kind must be one of ${KINDS.join(', ')}.` }
  if (alarm !== undefined && !(ALARMS as readonly unknown[]).includes(alarm)) {
    return { error: `alarm must be one of ${ALARMS.join(', ')}.` }
  }
  if (look !== undefined && typeof look !== 'boolean') return { error: 'look must be true or false.' }
  if (typeof visible !== 'boolean') {
    return { error: 'visible must be true or false: does a person see the change on a screen?' }
  }
  if (visible && isText(screenshot) === isText(noScreenshot)) {
    return { error: 'a visible line needs screenshot (the path of a PNG or JPEG) or noScreenshot (why there is none).' }
  }
  if (!visible && (screenshot !== undefined || noScreenshot !== undefined)) {
    return { error: 'screenshot and noScreenshot go with visible: true.' }
  }
  const long = [...TEXT_FIELDS, ...(isText(noScreenshot) ? (['noScreenshot'] as const) : [])]
    .map(field => textError(field, input[field]))
    .find(error => error !== null)
  if (long) return { error: long }
  const text = (field: (typeof TEXT_FIELDS)[number]) => (input[field] as string).trim()

  return {
    type: 'line',
    ...common,
    kind: kind as Kind,
    did: text('did'),
    why: text('why'),
    other: text('other'),
    undo: text('undo'),
    ref: text('ref'),
    visible,
    ...(isText(screenshot) ? { screenshot: screenshot.trim() } : {}),
    ...(isText(noScreenshot) ? { noScreenshot: noScreenshot.trim() } : {}),
    ...(alarm === undefined ? {} : { alarm: alarm as Alarm }),
    ...(look ? { look } : {}),
  }
}

const EVENTS: readonly unknown[] = ['raised', 'updated', 'ruled', 'withdrawn'] satisfies StopEvent['event'][]
const TIME_MAX = 8.64e15
export const isTime = (value: unknown): value is number => Number.isSafeInteger(value) && Math.abs(value as number) <= TIME_MAX

function parseStop(input: Record<string, unknown>, common: Common): StopEvent | { error: string } {
  const { uid, event, decision, raisedAt, stop, because, page, title, recommendation, ruling } = input
  // Version 0.3.0 writes neither.
  const { holds = null, refs = [] } = input
  if (!EVENTS.includes(event)) return { error: 'event is not one of a stop.' }
  if (typeof decision !== 'string' || !/^D\d{1,9}$/.test(decision)) return { error: 'decision must be an ID, such as D3.' }
  if (!isTime(raisedAt)) return { error: 'raisedAt must be a time.' }
  if (!isStop(stop)) return { error: `stop must be one of ${STOPS.join(', ')}.` }
  if (page !== null && (textError('page', page) !== null || !isUrl(page as string))) return { error: 'page must be a URL.' }
  const error = [
    textError('uid', uid),
    textError('because', because),
    textError('title', title),
    recommendation === null ? null : textError('recommendation', recommendation),
    ruling === null ? null : textError('ruling', ruling),
    holds === null ? null : textError('holds', holds),
  ].find(found => found !== null)
  if (error) return { error }

  return { type: 'stop', ...common, uid, event, decision, raisedAt, stop, because, page, title, recommendation, ruling, holds, refs: Array.isArray(refs) ? refs.filter(isRef) : [] } as StopEvent
}

function parseRuling({ line, ruling }: Record<string, unknown>, common: Common): LineRuling | { error: string } {
  const id = parseLineId(line)
  if (id === null) return { error: 'line must be an ID, such as L14.' }
  const error = textError('ruling', ruling)

  return error === null ? { type: 'ruling', ...common, line: id, ruling: (ruling as string).trim() } : { error }
}

// A record from outside this process: the tool's, or a file that another machine wrote. The result has the fields of
// the record only.
export function parseRecord(input: unknown): LogRecord | { error: string } {
  if (typeof input !== 'object' || input === null) return { error: 'a record is an object.' }
  const fields = input as Record<string, unknown>
  const { at, session } = fields
  if (!isTime(at)) return { error: 'at must be a time.' }
  const error = textError('session', session)
  if (error !== null) return { error }
  const common = { at, session: session as string }
  switch (fields.type) {
    case 'line':
      return parseLineRecord(fields, common)
    case 'stop':
      return parseStop(fields, common)
    case 'ruling':
      return parseRuling(fields, common)
    case 'link':
      return parseLink(fields, common)
    default:
      return { error: 'type must be line, stop, ruling or link.' }
  }
}
