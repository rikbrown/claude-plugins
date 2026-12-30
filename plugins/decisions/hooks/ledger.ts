import {
  CLAUSE_TEST,
  DIRECTION,
  EPIC_HELP,
  groupOpen,
  isEpic,
  isStop,
  isUrl,
  ROUTING,
  parseId,
  parseLine,
  parseLineId,
  parseLink,
  plural,
  recordHolds,
  refsOf,
  splitBody,
  stopWords,
  textError,
} from '../log/contract.ts'
import type {
  Common,
  Decision,
  DecisionOption,
  Ledger,
  LineRuling,
  LinkRecord,
  LogLine,
  LogRecord,
  PendingEntry,
  Stop,
  StopEvent,
} from '../types'
import { parseActId } from './acts'
import type { ActRequest } from './acts'
import { cardText } from './cardText'
import { CLOSED_TTL_MS } from './constants'

export const ACTIONS = ['raise', 'log', 'update', 'rule', 'withdraw', 'yours', 'yours-done', 'link', 'list'] as const
export type Action = (typeof ACTIONS)[number]
type ChangeAction = 'raise' | 'update' | 'rule' | 'withdraw'

// The fields as the model gave them, unchecked: `itemErrors` reads each one before use.
export type Item = {
  id?: unknown
  title?: unknown
  body?: unknown
  options?: unknown
  recommendation?: unknown
  ruling?: unknown
  stop?: unknown
  because?: unknown
  page?: unknown
  holds?: unknown
  live?: unknown
  look?: unknown
}

// `ids`: these decisions in full. Otherwise: the open decisions in full when `before` is null, and `limit` closed
// decisions below `before`, newest ID first. `epic`: whose digest the line IDs are of, when the call names one.
export type ListQuery = { ids: string[] | null; before: string | null; limit: number; epic: string | null }
// `epic`: null when the call names none.
export type ChangeRequest = { action: ChangeAction; epic: string | null; items: Item[] }
export type LogRequest = { action: 'log'; epic: string | null; items: Record<string, unknown>[] }
export type LinkRequest = { action: 'link'; epic: string | null; items: Record<string, unknown>[] }
export type Request = ChangeRequest | LogRequest | LinkRequest | ActRequest | { action: 'list'; query: ListQuery }

export const EMPTY_LEDGER: Ledger = { next: 1, decisions: [], epic: null, pending: [] }

const LABEL_MAX = 500
const OPTION_KEY = /^[a-z0-9]{1,3}$/
const LATEST_CLOSED = 5
const CLOSED_PAGE = 20
const LIMIT_MAX = 100

export const parseDecisionId = parseId('D', true)

const idNumber = (id: string) => Number(id.slice(1))

export function isLedger(value: unknown): value is Ledger {
  const candidate = value as Partial<Ledger> | null

  return typeof candidate?.next === 'number' && Array.isArray(candidate.decisions)
}

// A stored ledger, or one that an earlier version stored without the fields of the log.
export function restore(stored: unknown): Ledger {
  if (!isLedger(stored)) return EMPTY_LEDGER
  const decisions = stored.decisions.map(decision => ({ ...NO_CLAUSE, ...decision }))

  return { ...EMPTY_LEDGER, ...stored, decisions }
}

const NO_CLAUSE = { stop: null, because: null, page: null, epic: null, uid: null }

export function prune(ledger: Ledger, now: number): Ledger {
  const decisions = ledger.decisions.filter(
    decision => decision.status === 'open' || now - decision.changedAt < CLOSED_TTL_MS,
  )

  return { ...ledger, next: decisions.length === 0 ? 1 : ledger.next, decisions }
}

export const isEmpty = ({ decisions, epic, pending }: Ledger) =>
  decisions.length === 0 && epic === null && pending.length === 0

// The tool's input, or why it is not one. The engine passes the model's arguments unchecked.
export function parseRequest(input: Record<string, unknown>): Request | { error: string } {
  const action = input.action
  if (typeof action !== 'string' || !(ACTIONS as readonly string[]).includes(action)) {
    return { error: `action must be one of ${ACTIONS.join(', ')}.` }
  }
  if (input.epic !== undefined && !isEpic(input.epic)) return { error: EPIC_HELP }
  const epic = input.epic ?? null
  if (action === 'list') return parseList(input, epic)
  const items = input.items ?? []
  if (!Array.isArray(items) || items.some(item => typeof item !== 'object' || item === null)) {
    return { error: 'items must be an array of objects.' }
  }
  if (items.some(item => 'epic' in item)) {
    return { error: 'epic goes beside items, not in an item. Nothing in this call was done.' }
  }

  return { action, epic, items } as ChangeRequest | LogRequest | LinkRequest | ActRequest
}

function parseList({ ids, before, limit }: Record<string, unknown>, epic: string | null): Request | { error: string } {
  if (ids !== undefined) {
    const normalised = Array.isArray(ids)
      ? ids.map(id => parseDecisionId(id) ?? parseLineId(id) ?? parseActId(id))
      : []
    if (normalised.length === 0 || normalised.includes(null)) {
      return { error: 'ids must be a non-empty array of IDs, such as ["D3"], ["L14"] or ["Y3"].' }
    }
    if (before !== undefined || limit !== undefined) return { error: 'list takes ids, or before and limit: not both.' }

    return { action: 'list', query: { ids: normalised as string[], before: null, limit: 0, epic } }
  }
  const beforeId = parseDecisionId(before)
  if (before !== undefined && beforeId === null) return { error: 'before must be an ID, such as D38.' }
  if (limit !== undefined && !(Number.isInteger(limit) && (limit as number) >= 1 && (limit as number) <= LIMIT_MAX)) {
    return { error: `limit must be a whole number from 1 to ${LIMIT_MAX}.` }
  }
  const fallback = beforeId === null ? LATEST_CLOSED : CLOSED_PAGE

  return { action: 'list', query: { ids: null, before: beforeId, limit: (limit as number | undefined) ?? fallback, epic } }
}

function checkOptions(options: unknown): string | null {
  if (!Array.isArray(options)) return 'options must be an array.'
  const keys = new Set<string>()
  for (const option of options as Partial<DecisionOption>[]) {
    if (typeof option?.key !== 'string' || !OPTION_KEY.test(option.key)) {
      return 'each option key must be 1 to 3 lowercase letters or digits, such as a.'
    }
    if (typeof option.label !== 'string' || option.label.trim() === '') return `option ${option.key} needs a label.`
    if (option.label.length > LABEL_MAX) return `the label of option ${option.key} has at most ${LABEL_MAX} characters.`
    if (keys.has(option.key)) return `option key ${option.key} appears twice.`
    keys.add(option.key)
  }

  return null
}

type Fields = Partial<Pick<Decision, 'title' | 'body' | 'options' | 'recommendation' | 'because' | 'page'>> & { stop?: Stop }

// The checked fields of the card that an item sets, and what is wrong with the others.
function cardFields(item: Item, current: Decision | null): { fields: Fields; errors: string[] } {
  const { errors, ...fields }: Fields & ReturnType<typeof cardText> = cardText(item, current)
  for (const field of ['because', 'page'] as const) {
    const value = item[field]
    if (value === undefined) continue
    const error = textError(field, value)
    if (error) errors.push(error)
    else fields[field] = (value as string).trim()
  }
  if (fields.page && !isUrl(fields.page)) errors.push('page must be a URL.')
  if (typeof item.recommendation === 'string' && item.recommendation.trim() === '') fields.recommendation = null
  else if (item.recommendation !== undefined) {
    const error = textError('recommendation', item.recommendation)
    if (error) errors.push(error)
    else fields.recommendation = (item.recommendation as string).trim()
  }
  const optionsError = item.options === undefined ? null : checkOptions(item.options)
  if (optionsError) errors.push(optionsError)
  else if (item.options !== undefined) fields.options = item.options as DecisionOption[]
  if (isStop(item.stop)) fields.stop = item.stop
  if (item.look === true) errors.push('look goes with a log line: a stop waits for a ruling.')

  return { fields, errors }
}

const NO_HOLDS = 'holds is missing: one line that names the pull requests and the work that wait on the ruling, or "nothing".'
const DIRECTION_PAGE = 'a direction check needs page, the URL of a page with pictures.'

// What a session does with a decision that names no clause: first the test, so that a real stop is raised again.
export function refusalText(titles: string[], hasEpic: boolean): string {
  return [
    `Not raised, no stop clause: ${titles.map(title => `"${title}"`).join(', ')}. Nothing in this call was raised.`,
    `First test each one against the clauses. ${CLAUSE_TEST}`,
    ROUTING,
    'If a clause applies: raise it again with stop (the letter) and because (one sentence: why the clause applies), and do not act on it before the ruling.',
    'If no clause applies: act on your recommendation now, then call this tool with action "log". If you already acted, it is a log line too. Do not ask in prose, and do not ring.',
    `The one direction check of an epic: stop "${DIRECTION}", with because and page (the URL of a page with pictures).`,
    ...(hasEpic ? [] : [`Both need epic, once for each worktree. ${EPIC_HELP}`]),
  ].join('\n\n')
}

const NO_CLAUSE_HELP =
  'If a clause applies, update the decision with stop (the letter) and because (one sentence: why the clause applies). ' +
  'If none does, act on its recommendation, log that, and withdraw the decision.'
const NO_CLAUSE_LINE = 'No stop clause: see the test above.'
const NO_BECAUSE = 'because is missing: one sentence that says why the clause applies.'

// The test, once for all the open decisions that an earlier version raised, or null.
function clauseTestText(decisions: Decision[], epic: string | null): string | null {
  const bare = decisions.filter(decision => decision.status === 'open' && decision.stop === null)
  if (bare.length === 0) return null
  const epicHelp = epic === null ? ` The update needs epic too. ${EPIC_HELP}` : ''

  return `No stop clause: ${bare.map(({ id }) => id).join(', ')}. ${CLAUSE_TEST}\n${NO_CLAUSE_HELP}${epicHelp}`
}

// `left`: decisions that the call moved to another epic, as the log of the earlier one must show them.
export type Applied = { ledger: Ledger; touched: Decision[]; left: Decision[] } | { error: string }
// `named`: the epic that the call names, or null. `epic`: that one, or the epic of the worktree.
type Change = { named: string | null; epic: string | null; mention: string | null; now: number }

function raise(ledger: Ledger, items: Item[], { epic, mention, now }: Change): Applied {
  const checked = items.map(item => cardFields(item, null))
  const errors = items.flatMap((item, index) => {
    const { fields, errors: wrong } = checked[index]!
    if (item.id !== undefined) wrong.push('raise gives the IDs: leave id out.')
    for (const field of ['title', 'body'] as const) if (item[field] === undefined) wrong.push(`${field} is missing.`)
    if (item.holds === undefined && splitBody(String(item.body)).holds === null) wrong.push(NO_HOLDS)
    if (fields.stop && item.because === undefined) wrong.push(NO_BECAUSE)
    if (fields.stop === DIRECTION && item.page === undefined) wrong.push(DIRECTION_PAGE)
    if (fields.stop === DIRECTION && items.length > 1) wrong.push('raise the direction check in a call of its own.')

    return wrong.map(error => `Item ${index + 1}: ${error}`)
  })
  const bare = items.filter(item => !isStop(item.stop))
  if (bare.length > 0) {
    const refusal = refusalText(bare.map(item => String(item.title ?? '')), epic !== null)

    return { error: [refusal, ...(errors.length > 0 ? [`Also wrong:\n${errors.join('\n')}`] : [])].join('\n\n') }
  }
  if (epic === null) errors.push(`The epic is not known. ${EPIC_HELP}`)
  if (errors.length > 0) {
    const routing = items.some(item => item.look === true) ? [ROUTING] : []

    return { error: ['Not raised. Nothing in this call was raised.', ...errors, ...routing].join('\n') }
  }

  const touched = checked.map(({ fields }, index): Decision => ({
    id: `D${ledger.next + index}`,
    title: fields.title!,
    body: fields.body!,
    options: fields.options ?? [],
    recommendation: fields.recommendation ?? null,
    status: 'open',
    ruling: null,
    mentions: mention === null ? [] : [mention],
    raisedAt: now,
    changedAt: now,
    stop: fields.stop!,
    because: fields.because!,
    page: fields.page ?? null,
    epic,
    uid: crypto.randomUUID(),
  }))

  return { ledger: { ...ledger, next: ledger.next + items.length, decisions: [...ledger.decisions, ...touched], epic }, touched, left: [] }
}

const EPIC_UNKNOWN = `the epic is not known. ${EPIC_HELP}`
const isMoved = (current: Decision, named: string | null) =>
  current.status === 'open' && current.epic !== null && named !== null && named !== current.epic

// A decision that moves to another epic gets a new `uid`: it can come back to the first one, whose log has it closed.
function updated(current: Decision, item: Item, { named, epic }: Change): Decision | { errors: string[] } {
  const { fields, errors } = cardFields(item, current)
  const moves = isMoved(current, named)
  const next: Decision = {
    ...current,
    ...fields,
    epic: moves ? named : (current.epic ?? epic),
    uid: moves ? crypto.randomUUID() : (current.uid ?? crypto.randomUUID()),
  }
  const isBare = item.stop === undefined ? current.stop === null && current.status === 'open' : !isStop(item.stop)
  if (isBare) errors.push(`no stop clause. ${CLAUSE_TEST}\n${NO_CLAUSE_HELP}`)
  if (next.stop !== null) {
    if (next.because === null) errors.push(NO_BECAUSE)
    if (next.epic === null) errors.push(EPIC_UNKNOWN)
    if (moves && current.stop === DIRECTION) errors.push(`it is the direction check of ${current.epic}. Withdraw it and raise it in ${named}.`)
    if ((next.stop === DIRECTION) !== (current.stop === DIRECTION)) {
      errors.push('an update cannot make or end a direction check. Withdraw it and raise it again.')
    } else if (next.stop === DIRECTION && next.page === null) errors.push(DIRECTION_PAGE)
  }

  return errors.length > 0 ? { errors } : next
}

function closed(current: Decision, item: Item, action: 'rule' | 'withdraw', epic: string | null): Decision | { errors: string[] } {
  const isMissing = item.ruling === undefined || item.ruling === null || item.ruling === ''
  if (isMissing && action === 'rule') return { errors: ['rule needs the ruling.'] }
  const error = isMissing ? null : textError('ruling', item.ruling)
  if (error) return { errors: [error] }
  if (current.stop !== null && current.epic === null && epic === null) return { errors: [EPIC_UNKNOWN] }

  return { ...current, epic: current.epic ?? epic, status: action === 'rule' ? 'ruled' : 'withdrawn', ruling: isMissing ? null : (item.ruling as string).trim() }
}

const withdrawn = (decision: Decision, reason: string, now: number): Decision => ({
  ...decision,
  status: 'withdrawn',
  ruling: reason,
  changedAt: now,
})

function changeEach(ledger: Ledger, action: Exclude<ChangeAction, 'raise'>, items: Item[], change: Change): Applied {
  const { named, epic, mention, now } = change
  const decisions = [...ledger.decisions]
  const touched: Decision[] = []
  const left: Decision[] = []
  const errors: string[] = []
  for (const item of items) {
    const line = parseLineId(item.id)
    const act = parseActId(item.id)
    const id = parseDecisionId(item.id)
    const index = decisions.findIndex(decision => decision.id === id)
    if (act) errors.push(`${act} is a yours item. Close it with yours-done.`)
    else if (line) errors.push(`${line} is a line of the log. Record what the person said about it with rule.`)
    else if (!id) errors.push(`${action} needs the id of each item, such as D3.`)
    else if (index === -1) errors.push(`${id} is not in this worktree's ledger. Use list to see it.`)
    else {
      const current = decisions[index]!
      const changed = action === 'update' ? updated(current, item, change) : closed(current, item, action, epic)
      if ('errors' in changed) {
        errors.push(...changed.errors.map(error => `${id}: ${error}`))
        continue
      }
      if (action === 'update' && isMoved(current, named)) left.push(withdrawn(current, `Moved to ${named}.`, now))
      const isKnown = mention === null || current.mentions.includes(mention)
      decisions[index] = { ...changed, mentions: isKnown ? current.mentions : [...current.mentions, mention], changedAt: now }
      touched.push(decisions[index])
    }
  }
  if (errors.length > 0) {
    return { error: [...errors, ...(items.length > 1 ? ['Nothing in this call was changed.'] : [])].join('\n') }
  }

  return { ledger: { ...ledger, decisions, epic }, touched, left }
}

/**
 * Applies one tool call to the ledger. `mention` is the call's tool_use_id, or null for a call that the main
 * transcript does not draw (a subagent's).
 */
export function apply(ledger: Ledger, request: ChangeRequest, mention: string | null, now: number): Applied {
  const { action, items } = request
  if (items.length === 0) return { error: `${action} needs at least one item.` }
  const change = { named: request.epic, epic: request.epic ?? ledger.epic, mention, now }

  return action === 'raise' ? raise(ledger, items, change) : changeEach(ledger, action, items, change)
}

export const decisionRefs = ({ title, body }: Decision) => refsOf(`${title}\n${body}`)

export const groupDecisions = (decisions: Decision[]) =>
  groupOpen(
    decisions.filter(decision => decision.status === 'open'),
    ({ id, title, body, raisedAt }) => ({ id, title, holds: splitBody(body).holds, raisedAt }),
  )

export const openInOrder = (ledger: Ledger) => groupDecisions(ledger.decisions).all

export type LogEntry = { epic: string; record: LogRecord }

// The change of a decision for the log of its epic. A decision that an earlier version raised has no clause or epic, and
// is not in the log.
export function stopEntries(decisions: Decision[], action: ChangeAction, session: string): LogEntry[] {
  return decisions.flatMap(decision => {
    const { id, uid, stop, because, page, title, body, raisedAt, changedAt, ruling, epic, status } = decision
    if (uid === null || stop === null || because === null || epic === null) return []
    const record: StopEvent = {
      type: 'stop',
      uid,
      event: action === 'raise' ? 'raised' : status === 'open' ? 'updated' : status,
      at: changedAt,
      session,
      decision: id,
      raisedAt,
      stop,
      because,
      page,
      title,
      recommendation: recommendationText(decision),
      ruling,
      holds: recordHolds(body),
      refs: decisionRefs(decision),
    }

    return [{ epic, record }]
  })
}

export const WORKTREE_GONE = 'The worktree was removed.'

// The ledger of a worktree that no longer exists: each open decision is withdrawn, once, so that the log closes it.
export function closeAll(ledger: Ledger, session: string, now: number): Ledger {
  const withdraw = (decision: Decision) => withdrawn(decision, WORKTREE_GONE, now)
  const open = ledger.decisions.filter(decision => decision.status === 'open')
  const decisions = ledger.decisions.map(decision => (decision.status === 'open' ? withdraw(decision) : decision))

  const entries = stopEntries(open.map(withdraw), 'withdraw', session)

  return keep(enqueue({ ...ledger, decisions }, `gone:${now}`, entries), entries.map((_, index) => entryKey(`gone:${now}`, index)))
}

// Takes the epics that can be no directory from the ledger and its decisions: a later call then names the right one.
export const forgetEpics = (ledger: Ledger, wrong: ReadonlySet<string>): Ledger => ({
  ...ledger,
  epic: ledger.epic !== null && wrong.has(ledger.epic) ? null : ledger.epic,
  decisions: ledger.decisions.map(decision =>
    decision.epic !== null && wrong.has(decision.epic) ? { ...decision, epic: null } : decision,
  ),
})

// Takes back the decisions of a raise that the log refused.
export function takeBack(ledger: Ledger, raised: string[]): Ledger {
  const decisions = ledger.decisions.filter(decision => !raised.includes(decision.id))
  const isLatest = raised.length > 0 && idNumber(raised.at(-1)!) === ledger.next - 1

  return {
    ...ledger,
    decisions,
    next: isLatest ? idNumber(raised[0]!) : ledger.next,
  }
}

// The items of a `rule` call that name a line of the digest, as records; and the rest, which name decisions.
export function splitRulings(items: Item[], common: Common): { rulings: LineRuling[]; rest: Item[] } | { error: string } {
  const rulings: LineRuling[] = []
  const rest: Item[] = []
  for (const item of items) {
    const line = parseLineId(item.id)
    const error = line === null ? null : textError('ruling', item.ruling)
    if (line === null) rest.push(item)
    else if (error) return { error: `${line}: ${error} Nothing in this call was recorded.` }
    else rulings.push({ type: 'ruling', ...common, line, ruling: (item.ruling as string).trim() })
  }

  return { rulings, rest }
}

// How the results name the records of a call.
const WORDS = {
  log: { refused: 'Not logged.', record: 'line', done: 'logged' },
  link: { refused: 'Not linked.', record: 'link', done: 'changed' },
} as const

export function parseItems({ action, items }: LogRequest | LinkRequest, common: Common): { records: (LogLine | LinkRecord)[] } | { error: string } {
  if (items.length === 0) return { error: `${action} needs at least one item.` }
  const records: (LogLine | LinkRecord)[] = []
  for (const [index, item] of items.entries()) {
    const record = action === 'log' ? parseLine(item, common) : parseLink(item, common)
    if ('error' in record) return { error: `${WORDS[action].refused} Item ${index + 1}: ${record.error}` }
    records.push(record)
  }

  return { records }
}

export const entryKey = (call: string, index: number) => `${call}:${index}`
export const isOfCall = (key: string, call: string | null) => call !== null && key.startsWith(`${call}:`)

export function enqueue(ledger: Ledger, call: string, entries: LogEntry[]): Ledger {
  const added: PendingEntry[] = entries.map((entry, index) => ({ key: entryKey(call, index), ...entry, isKept: false }))

  return { ...ledger, pending: [...ledger.pending, ...added] }
}

export const dequeue = (ledger: Ledger, keys: Set<string>): Ledger => ({
  ...ledger,
  pending: ledger.pending.filter(entry => !keys.has(entry.key)),
})

// Marks the records whose call answers that they are kept: from now on any call writes them.
export const keep = (ledger: Ledger, keys: string[]): Ledger => ({
  ...ledger,
  pending: ledger.pending.map(entry => (keys.includes(entry.key) ? { ...entry, isKept: true } : entry)),
})

// What became of the records of one call. `problem`: why the log does not hold some of them yet, or null. `refusals`:
// why it never takes one, by the record's place in the call. `isWrongEpic`: because of the epic. `dropped`: the refused
// ones of the records that earlier calls kept.
export type Written = {
  problem: string | null
  // The numbers of the look lines of the call.
  looks: string[]
  refusals: Map<number, string>
  isWrongEpic: boolean
  dropped: { reason: string; advice: string }[]
  isNewEpic: boolean
}

// What the model does about a kept record that the log refuses.
export function adviceOn(record: LogRecord, isWrongEpic: boolean): string {
  if (record.type !== 'stop') return 'Correct it and send it again.'

  return isWrongEpic
    ? `Update ${record.decision} with the right epic.`
    : `Correct ${record.decision} with update, or withdraw it.`
}

export function recordName(record: LogRecord): string {
  switch (record.type) {
    case 'line':
      return `the line "${record.did}"`
    case 'stop':
      return `${record.decision} (${record.event})`
    case 'ruling':
      return `the ruling on ${record.line}`
    case 'link':
      return `the link ${record.name}`
  }
}

// The end of a result: where the records are, when that needs a word.
export function placeText(epic: string, { problem, dropped, isNewEpic }: Written): string {
  const sentences: string[] = []
  if (problem !== null) {
    sentences.push(
      `Kept in this session's store, not yet in ${epic}: ${problem} Do not send it again: the next call writes it. ` +
        'Continue the work. If your work ends before that, name it in your last report.',
    )
  } else if (isNewEpic) sentences.push(`${epic} is a new directory: check the name.`)
  if (dropped.length > 0) {
    const each = dropped.map(({ reason, advice }) => `${reason} ${advice}`)
    sentences.push(`The log refused what an earlier call kept. ${each.join(' ')}`)
  }

  return sentences.join(' ')
}

// A model that guesses an epic moves the worktree to it: the result says so.
export const movedText = (before: string | null, after: string | null) =>
  before === null || before === after
    ? null
    : `The epic of this worktree was ${before} and is now ${after}. If your brief does not name ${after}, give epic "${before}" in the next call.`

const lookText = (ids: string[]) =>
  `${ids.join(', ')}: the person sees ${ids.length === 1 ? 'it' : 'them'} now as a finished choice, not as a question. Do not wait for an answer, and do not name ${ids.length === 1 ? 'it' : 'them'} as open in prose.`

// The result of a call that sent one record for each item.
export function writtenText(epic: string, records: (LogLine | LinkRecord)[], written: Written, action: 'log' | 'link'): { result: string } | { deny: string } {
  const { problem, refusals, looks } = written
  const words = WORDS[action]
  const look = looks.length === 0 ? null : lookText(looks)
  const place = placeText(epic, written)
  const others = records.length - refusals.size
  if (refusals.size > 0) {
    const refused = [...refusals].map(([index, reason]) => `Item ${index + 1}: ${reason}`)
    const state = `${others === 1 ? 'is' : 'are'} ${problem === null ? words.done : 'kept'}`
    const rest = others === 0 ? [] : [`The other ${plural(others, words.record)} ${state}: do not send ${others === 1 ? 'it' : 'them'} again.`]

    return { deny: [words.refused, ...refused, ...rest, look, place].filter(Boolean).join(' ') }
  }
  if (problem !== null) return { result: place }
  const [done, next] = action === 'log' ? loggedText(epic, records.length) : linkedText(epic, records as LinkRecord[])

  return { result: [done, place, look, next].filter(Boolean).join(' ') }
}

const loggedText = (epic: string, count: number) => [
  `Logged ${plural(count, 'line')} in ${epic}.`,
  `No card and no ring: the next digest shows ${count === 1 ? 'it' : 'them'}. Continue the work.`,
]

function linkedText(epic: string, links: LinkRecord[]) {
  const names = (isRemoved: boolean) => links.filter(({ url }) => (url === null) === isRemoved).map(({ name }) => name).join(', ')
  const [linked, removed] = [names(false), names(true)]

  return [
    [linked && `Linked ${linked} in ${epic}.`, removed && `Removed ${removed} from ${epic}.`].filter(Boolean).join(' '),
    'The band and the pane of each session of the epic show the links. No ring. Continue the work.',
  ]
}

// `D3a`, the name of an option in prose and in the person's reply.
export const optionName = (decision: Decision, key: string) => `${decision.id}${key}`

export function recommendationText(decision: Decision): string | null {
  const { recommendation } = decision
  if (recommendation === null) return null
  const option = decision.options.find(candidate => candidate.key === recommendation)

  return option ? `${optionName(decision, option.key)} (${option.label})` : recommendation
}

export const clauseText = ({ stop, because, page }: Pick<Decision, 'stop' | 'because' | 'page'>) =>
  [`${stopWords(stop!)}: ${because}`, ...(page ? [page] : [])].join(' ')

const outcomeText = (decision: Decision) =>
  decision.ruling === null ? null : `${decision.status === 'ruled' ? 'Ruling' : 'Reason'}: ${decision.ruling}`

// One decision in full, as the model reads it from `list`.
export function decisionText(decision: Decision): string {
  const lines = [`${decision.id} [${decision.status}] ${decision.title}`]
  if (decision.stop) lines.push(clauseText(decision))
  else if (decision.status === 'open') lines.push(NO_CLAUSE_LINE)
  lines.push(decision.body)
  for (const option of decision.options) lines.push(`- ${optionName(decision, option.key)}: ${option.label}`)
  const recommended = recommendationText(decision)
  if (recommended) lines.push(`Recommendation: ${recommended}`)
  const ruling = outcomeText(decision)
  if (ruling) lines.push(ruling)

  return lines.join('\n')
}

// A closed decision in one line: `list` shows only its title and ruling.
const closedLine = (decision: Decision) =>
  [`${decision.id} [${decision.status}] ${decision.title}`, outcomeText(decision)].filter(Boolean).join(' · ')

export function listText(ledger: Ledger, { ids, before, limit }: Omit<ListQuery, 'epic'>): string {
  if (ids !== null) {
    const missing = (id: string) =>
      `${id} is not in this worktree's ledger. A closed decision leaves it 7 days after its last change.`

    const found = ledger.decisions.filter(({ id }) => ids.includes(id))
    const texts = ids.map(id => {
      const decision = found.find(candidate => candidate.id === id)

      return decision ? decisionText(decision) : missing(id)
    })

    return [clauseTestText(found, ledger.epic), ...texts].filter(Boolean).join('\n\n')
  }

  const closed = ledger.decisions
    .filter(decision => decision.status !== 'open')
    .sort((left, right) => idNumber(right.id) - idNumber(left.id))
  const below = before === null ? closed : closed.filter(decision => idNumber(decision.id) < idNumber(before))
  const page = below.slice(0, limit)
  const sections: string[] = []
  if (before === null) {
    if (ledger.epic !== null) sections.push(`Epic: ${ledger.epic}`)
    const kept = ledger.pending.filter(entry => entry.isKept).length
    if (kept > 0) sections.push(`Kept in this session's store, not yet in the log: ${plural(kept, 'record')}. The next call writes them.`)
    if (ledger.decisions.length === 0) return [...sections, 'The ledger of this worktree is empty.'].join('\n\n')
    const open = openInOrder(ledger)
    const test = clauseTestText(open, ledger.epic)
    if (test) sections.push(test)
    sections.push(open.length === 0 ? 'No open decisions.' : open.map(decisionText).join('\n\n'))
  }
  if (page.length > 0) {
    const heading = before === null ? 'Latest closed' : `Closed before ${before}`
    sections.push([`${heading} (${page.length} of ${closed.length}):`, ...page.map(closedLine)].join('\n'))
  } else if (before !== null) {
    sections.push(`No closed decisions before ${before}.`)
  }
  const last = page.at(-1)
  if (last && below.length > page.length) {
    sections.push(
      `${below.length - page.length} older closed: list with before: "${last.id}". ` +
        `To read a decision in full: list with ids, such as ids: ["${last.id}"].`,
    )
  }

  return sections.join('\n\n')
}

export function resultText(action: ChangeRequest['action'], touched: Decision[]): string {
  const ids = touched.map(decision => decision.id).join(', ')
  switch (action) {
    case 'raise':
      return `Raised ${touched.map(decision => `${decision.id} (${decision.title})`).join(', ')}. Use only these IDs. Continue the work that they do not block.`
    case 'update':
      return `Updated ${ids}.`
    case 'rule':
      return `Recorded the ruling on ${ids}.`
    case 'withdraw':
      return `Withdrew ${ids}.`
  }
}

export const rulingText = (rulings: LineRuling[]) =>
  `Recorded the ruling on ${rulings.map(({ line }) => line).join(', ')}. Do what it says, then log that work as a line that names the number.`
