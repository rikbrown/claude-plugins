import {
  CLAUSES,
  CLAUSE_TEST,
  DIRECTION,
  EPIC_HELP,
  STOPS,
  isEpic,
  normaliseLineId,
  parseLine,
  stopWords,
} from '../log/contract.ts'
import type {
  Common,
  Decision,
  DecisionOption,
  Ledger,
  LineRuling,
  LogLine,
  LogRecord,
  PendingEntry,
  Stop,
  StopEvent,
} from '../types'

export const ACTIONS = ['raise', 'log', 'update', 'rule', 'withdraw', 'list', 'digest'] as const
export type Action = (typeof ACTIONS)[number]
type ChangeAction = 'raise' | 'update' | 'rule' | 'withdraw'

export type Item = {
  id?: string
  title?: string
  body?: string
  options?: DecisionOption[]
  recommendation?: string
  ruling?: string
  stop?: Stop
  because?: string
  page?: string
}

// `ids`: these decisions in full. Otherwise: the open decisions in full when `before` is null, and `limit` closed
// decisions below `before`, newest ID first.
export type ListQuery = { ids: string[] | null; before: string | null; limit: number }
// `epic`: null when the call names none.
export type ChangeRequest = { action: ChangeAction; epic: string | null; items: Item[] }
export type LogRequest = { action: 'log'; epic: string | null; items: Record<string, unknown>[] }
export type DigestRequest = { action: 'digest'; epic: string | null; published: string | null }
export type Request =
  | ChangeRequest
  | LogRequest
  | { action: 'list'; query: ListQuery }
  | DigestRequest

export const EMPTY_LEDGER: Ledger = { next: 1, decisions: [], epic: null, pending: [] }

// A ruled or withdrawn decision stays in the ledger for this long after its last change.
export const CLOSED_TTL_MS = 7 * 24 * 60 * 60 * 1000
const TITLE_MAX = 200
const BODY_MAX = 20_000
const OPTION_KEY = /^[a-z0-9]{1,3}$/
const LATEST_CLOSED = 5
const CLOSED_PAGE = 20
const LIMIT_MAX = 100

export function normaliseId(raw: string): string | null {
  const match = /^\s*d?(\d+)\s*$/i.exec(raw)

  return match ? `D${Number(match[1])}` : null
}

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

const NO_CLAUSE = { stop: null, because: null, page: null, epic: null }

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
  if (action === 'list') return parseList(input)
  if (input.epic !== undefined && !isEpic(input.epic)) return { error: EPIC_HELP }
  const epic = input.epic ?? null
  if (action === 'digest') {
    if (input.published !== undefined && typeof input.published !== 'string') {
      return { error: 'published must be the build that digest returned.' }
    }

    return { action, epic, published: input.published ?? null }
  }
  const items = input.items ?? []
  if (!Array.isArray(items) || items.some(item => typeof item !== 'object' || item === null)) {
    return { error: 'items must be an array of objects.' }
  }

  return { action, epic, items } as ChangeRequest | LogRequest
}

function parseList({ ids, before, limit }: Record<string, unknown>): Request | { error: string } {
  if (ids !== undefined) {
    const normalised = Array.isArray(ids)
      ? ids.map(id => (typeof id === 'string' ? (normaliseId(id) ?? normaliseLineId(id)) : null))
      : []
    if (normalised.length === 0 || normalised.includes(null)) {
      return { error: 'ids must be a non-empty array of IDs, such as ["D3"] or ["L14"].' }
    }
    if (before !== undefined || limit !== undefined) return { error: 'list takes ids, or before and limit: not both.' }

    return { action: 'list', query: { ids: normalised as string[], before: null, limit: 0 } }
  }
  const beforeId = typeof before === 'string' ? normaliseId(before) : null
  if (before !== undefined && beforeId === null) return { error: 'before must be an ID, such as D38.' }
  if (limit !== undefined && !(Number.isInteger(limit) && (limit as number) >= 1 && (limit as number) <= LIMIT_MAX)) {
    return { error: `limit must be a whole number from 1 to ${LIMIT_MAX}.` }
  }
  const fallback = beforeId === null ? LATEST_CLOSED : CLOSED_PAGE

  return { action: 'list', query: { ids: null, before: beforeId, limit: (limit as number | undefined) ?? fallback } }
}

function checkOptions(options: unknown): string | null {
  if (!Array.isArray(options)) return 'options must be an array.'
  const keys = new Set<string>()
  for (const option of options as Partial<DecisionOption>[]) {
    if (typeof option?.key !== 'string' || !OPTION_KEY.test(option.key)) {
      return 'each option key must be 1 to 3 lowercase letters or digits, such as a.'
    }
    if (typeof option.label !== 'string' || option.label.trim() === '') return `option ${option.key} needs a label.`
    if (keys.has(option.key)) return `option key ${option.key} appears twice.`
    keys.add(option.key)
  }

  return null
}

function checkText(item: Item, isRaise: boolean): string | null {
  if (isRaise && (typeof item.title !== 'string' || item.title.trim() === '')) return 'raise needs a title.'
  if (isRaise && (typeof item.body !== 'string' || item.body.trim() === '')) return 'raise needs a body.'
  if (item.title !== undefined && (typeof item.title !== 'string' || item.title.length > TITLE_MAX)) {
    return `a title is a string of at most ${TITLE_MAX} characters.`
  }
  if (item.body !== undefined && (typeof item.body !== 'string' || item.body.length > BODY_MAX)) {
    return `a body is a string of at most ${BODY_MAX} characters.`
  }

  return item.options === undefined ? null : checkOptions(item.options)
}

const isPage = (page: unknown) => typeof page === 'string' && /^https?:\/\/\S+$/.test(page)

// What a session does with a decision that names no clause: first the test, so that a real stop is raised again.
export function refusalText(titles: string[], hasEpic: boolean): string {
  return [
    `Not raised, no stop clause: ${titles.map(title => `"${title}"`).join(', ')}. Nothing in this call was raised.`,
    `First test each one against the clauses. ${CLAUSE_TEST}`,
    'If a clause applies: raise it again with stop (the letter) and because (one sentence: why the clause applies), and do not act on it before the ruling.',
    'If no clause applies: act on your recommendation now, then call this tool with action "log". If you already acted, it is a log line too. Do not ask in prose, and do not ring.',
    `The one direction check of an epic: stop "${DIRECTION}", with because and page (the URL of a page with pictures).`,
    ...(hasEpic ? [] : [`Both need epic, once for each worktree. ${EPIC_HELP}`]),
  ].join('\n\n')
}

export const NO_CLAUSE_LINE =
  `No stop clause. Test it: ${CLAUSES.map(({ key, words }) => `(${key}) ${words}`).join(', ')}. ` +
  'If a clause applies, update it with stop and because. If none does, act on the recommendation, log it, and withdraw this.'

// Why the clause of a raised or changed decision does not stand. A decision with no clause has its own refusal.
function checkClause({ title, stop, because, page }: Decision): string | null {
  if (!STOPS.includes(stop as Stop)) return `"${title}": stop must be one of ${STOPS.join(', ')}.`
  if (typeof because !== 'string' || because.trim() === '') {
    return `"${title}": because needs one sentence that says why the clause applies.`
  }
  if (stop === DIRECTION && !isPage(page)) return `"${title}": a direction check needs page, the URL of a page with pictures.`

  return null
}

export type Applied = { ledger: Ledger; touched: Decision[] } | { error: string }

/**
 * Applies one tool call to the ledger. `mention` is the call's tool_use_id, or null for a call that the main
 * transcript does not draw (a subagent's).
 */
export function apply(ledger: Ledger, request: ChangeRequest, mention: string | null, now: number): Applied {
  const { action, items } = request
  if (items.length === 0) return { error: `${action} needs at least one item.` }
  const epic = request.epic ?? ledger.epic
  if (action === 'raise') {
    const bare = items.filter(item => item.stop === undefined || item.stop === null)
    if (bare.length > 0) return { error: refusalText(bare.map(item => String(item.title ?? '')), epic !== null) }
    if (epic === null) return { error: `Not raised: the epic is not known. ${EPIC_HELP}` }
    if (items.length > 1 && items.some(item => item.stop === DIRECTION)) {
      return { error: 'Raise the direction check in a call of its own.' }
    }
  }

  const decisions = [...ledger.decisions]
  let next = ledger.next
  const touched: Decision[] = []
  const mentions = (decision: Decision) =>
    mention === null || decision.mentions.includes(mention) ? decision.mentions : [...decision.mentions, mention]

  for (const item of items) {
    const textError = checkText(item, action === 'raise')
    if (textError) return { error: textError }

    if (action === 'raise') {
      if (item.id !== undefined) return { error: 'raise gives the IDs: leave id out.' }
      const decision: Decision = {
        id: `D${next}`,
        title: item.title!.trim(),
        body: item.body!.trim(),
        options: item.options ?? [],
        recommendation: item.recommendation?.trim() || null,
        status: 'open',
        ruling: null,
        mentions: mention === null ? [] : [mention],
        raisedAt: now,
        changedAt: now,
        stop: item.stop!,
        because: typeof item.because === 'string' ? item.because.trim() : null,
        page: item.page ?? null,
        epic,
      }
      const clauseError = checkClause(decision)
      if (clauseError) return { error: clauseError }
      next += 1
      decisions.push(decision)
      touched.push(decision)
      continue
    }

    const line = typeof item.id === 'string' ? normaliseLineId(item.id) : null
    if (line) return { error: `${line} is a line of the log. Record what the person said about it with rule.` }
    const id = typeof item.id === 'string' ? normaliseId(item.id) : null
    if (!id) return { error: `${action} needs the id of each item, such as D3.` }
    const index = decisions.findIndex(decision => decision.id === id)
    if (index === -1) return { error: `${id} is not in this worktree's ledger. Use list to see it.` }
    const current = decisions[index]!
    const ruling = item.ruling?.trim() || null
    if (action === 'rule' && !ruling) return { error: `rule needs the ruling for ${id}.` }

    const changed: Decision = {
      ...current,
      ...(item.title === undefined ? {} : { title: item.title.trim() }),
      ...(item.body === undefined ? {} : { body: item.body.trim() }),
      ...(item.options === undefined ? {} : { options: item.options }),
      ...(item.recommendation === undefined ? {} : { recommendation: item.recommendation.trim() || null }),
      ...(action === 'rule' ? { status: 'ruled' as const, ruling } : {}),
      ...(action === 'withdraw' ? { status: 'withdrawn' as const, ruling } : {}),
      ...(item.stop === undefined ? {} : { stop: item.stop }),
      ...(item.because === undefined ? {} : { because: item.because }),
      ...(item.page === undefined ? {} : { page: item.page }),
      epic: current.epic ?? epic,
      mentions: mentions(current),
      changedAt: now,
    }
    if (action === 'update' && changed.status === 'open') {
      if (changed.stop === null) return { error: `${id}: ${NO_CLAUSE_LINE}` }
      if ((changed.stop === DIRECTION) !== (current.stop === DIRECTION)) {
        return { error: `${id}: an update cannot make or end a direction check. Withdraw it and raise it again.` }
      }
      const clauseError = checkClause(changed)
      if (clauseError) return { error: clauseError }
    }
    decisions[index] = changed
    touched.push(changed)
  }

  return { ledger: { ...ledger, next, decisions, epic }, touched }
}

export type LogEntry = { epic: string; record: LogRecord }

// The change of a decision for the log of its epic. A decision that an earlier version raised has no clause or epic, and
// is not in the log.
export function stopEntries(decisions: Decision[], action: ChangeAction, session: string): LogEntry[] {
  return decisions.flatMap(decision => {
    const { id, stop, because, page, title, raisedAt, changedAt, ruling, epic, status } = decision
    if (stop === null || because === null || epic === null) return []
    const record: StopEvent = {
      type: 'stop',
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
    }

    return [{ epic, record }]
  })
}

export const WORKTREE_GONE = 'The worktree was removed.'

// The ledger of a worktree that no longer exists: each open decision is withdrawn, once, so that the log closes it.
export function closeAll(ledger: Ledger, session: string, now: number): Ledger {
  const withdraw = (decision: Decision): Decision => ({
    ...decision,
    status: 'withdrawn',
    ruling: WORKTREE_GONE,
    changedAt: now,
  })
  const open = ledger.decisions.filter(decision => decision.status === 'open')
  const decisions = ledger.decisions.map(decision => (decision.status === 'open' ? withdraw(decision) : decision))

  return enqueue({ ...ledger, decisions }, `gone:${now}`, stopEntries(open.map(withdraw), 'withdraw', session))
}

// Takes back a raise that the log refused.
export function unraise(ledger: Ledger, ids: string[]): Ledger {
  const decisions = ledger.decisions.filter(decision => !ids.includes(decision.id))
  const isLatest = idNumber(ids.at(-1)!) === ledger.next - 1

  return { ...ledger, decisions, next: isLatest ? idNumber(ids[0]!) : ledger.next }
}

// The items of a `rule` call that name a line of the digest, as records; and the rest, which name decisions.
export function splitRulings(items: Item[], common: Common): { rulings: LineRuling[]; rest: Item[] } | { error: string } {
  const rulings: LineRuling[] = []
  const rest: Item[] = []
  for (const item of items) {
    const line = typeof item.id === 'string' ? normaliseLineId(item.id) : null
    const ruling = typeof item.ruling === 'string' ? item.ruling.trim() : ''
    if (line === null) rest.push(item)
    else if (ruling === '') return { error: `rule needs the ruling for ${line}.` }
    else rulings.push({ type: 'ruling', ...common, line, ruling })
  }

  return { rulings, rest }
}

export function parseLines({ items }: LogRequest, common: Common): { lines: LogLine[] } | { error: string } {
  if (items.length === 0) return { error: 'log needs at least one item.' }
  const lines: LogLine[] = []
  for (const [index, item] of items.entries()) {
    const line = parseLine(item, common)
    if ('error' in line) return { error: `Not logged. Item ${index + 1}: ${line.error}` }
    lines.push(line)
  }

  return { lines }
}

export const entryKey = (call: string, index: number) => `${call}:${index}`
export const isOfCall = (key: string, call: string | null) => call !== null && key.startsWith(`${call}:`)

export function enqueue(ledger: Ledger, call: string, entries: LogEntry[]): Ledger {
  const added: PendingEntry[] = entries.map((entry, index) => ({ key: entryKey(call, index), ...entry }))

  return { ...ledger, pending: [...ledger.pending, ...added] }
}

export const dequeue = (ledger: Ledger, keys: Set<string>): Ledger => ({
  ...ledger,
  pending: ledger.pending.filter(entry => !keys.has(entry.key)),
})

// What became of the records of one call. `problem`: why the log took none of them yet, or null. `refusals`: the reason
// by the record's place in the call.
export type Written = { problem: string | null; refusals: Map<number, string>; isNewEpic: boolean }

// The end of a result: where the records are, when that needs a word.
export function placeText(epic: string, { problem, isNewEpic }: Written): string | null {
  if (problem !== null) {
    return (
      `Kept in this session's store, not yet in ${epic}: ${problem} The next call writes it. Continue the work. ` +
      'If your work ends before that, name it in your last report.'
    )
  }

  return isNewEpic ? `${epic} is a new directory: check the name.` : null
}

// A model that guesses an epic moves the worktree to it: the result says so.
export const movedText = (before: string | null, after: string | null) =>
  before === null || before === after
    ? null
    : `The epic of this worktree was ${before} and is now ${after}. If your brief does not name ${after}, give epic "${before}" in the next call.`

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

export function loggedText(epic: string, count: number, written: Written): { result: string } | { deny: string } {
  const place = placeText(epic, written)
  if (written.problem !== null) return { result: place! }
  const logged = count - written.refusals.size
  if (written.refusals.size > 0) {
    const refused = [...written.refusals].map(([index, reason]) => `Item ${index + 1}: ${reason}`)
    const rest = logged === 0 ? [] : [`The other ${plural(logged, 'line')} ${logged === 1 ? 'is' : 'are'} logged: send only the refused again.`]

    return { deny: ['Not logged.', ...refused, ...rest].join(' ') }
  }
  const sentences = [`Logged ${plural(count, 'line')} in ${epic}.`, place, `No card and no ring: the next digest shows ${count === 1 ? 'it' : 'them'}. Continue the work.`]

  return { result: sentences.filter(Boolean).join(' ') }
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

export function listText(ledger: Ledger, { ids, before, limit }: ListQuery): string {
  if (ids !== null) {
    const missing = (id: string) =>
      `${id} is not in this worktree's ledger. A closed decision leaves it 7 days after its last change.`

    return ids
      .map(id => {
        const decision = ledger.decisions.find(candidate => candidate.id === id)

        return decision ? decisionText(decision) : missing(id)
      })
      .join('\n\n')
  }

  const closed = ledger.decisions
    .filter(decision => decision.status !== 'open')
    .sort((left, right) => idNumber(right.id) - idNumber(left.id))
  const below = before === null ? closed : closed.filter(decision => idNumber(decision.id) < idNumber(before))
  const page = below.slice(0, limit)
  const sections: string[] = []
  if (before === null) {
    if (ledger.epic !== null) sections.push(`Epic: ${ledger.epic}`)
    if (ledger.pending.length > 0) {
      sections.push(`Kept in this session's store until the share answers: ${plural(ledger.pending.length, 'record')}. The next call writes them.`)
    }
    if (ledger.decisions.length === 0) return [...sections, 'The ledger of this worktree is empty.'].join('\n\n')
    const open = ledger.decisions.filter(decision => decision.status === 'open')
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
