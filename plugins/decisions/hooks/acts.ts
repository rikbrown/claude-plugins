import { ROUTING, isNothing, isQuestion, parseId, textError } from '../log/contract.ts'
import type { Act, ActOutcome, ActReason, Acts } from '../types'
import { CLOSED_TTL_MS } from './constants'

export type ActRequest = { action: 'yours' | 'yours-done'; items: Record<string, unknown>[] }

export const EMPTY_ACTS: Acts = { next: 1, items: [] }

const URL_OR_HOST = /https?:\/\/\S|\blocalhost\b|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/i
// Why no agent can do the act, and the form of the step that lets the person do it. The forms catch an empty or a vague
// step: they do not check that the step is right.
const REASONS: Record<ActReason, { words: string; step: string; form: RegExp }> = {
  command: {
    words: 'only a person runs this command',
    step: 'the exact command line',
    // A text that starts with a capital letter is prose. Prose in lower case passes. `!` and `$` are a prompt, and
    // `NAME=value` can come first.
    form: /^(?:[!$] *)?(?:[A-Z_][A-Z0-9_]*=\S* +)*[a-z0-9._~/"'({[]/,
  },
  'sign-in': { words: 'only the person can sign in', step: 'the URL or the host, and the account', form: URL_OR_HOST },
  message: {
    words: 'only the person sends this message',
    step: '"To <recipient>:" and then the text',
    form: /^to(?::\s*|\s+)[^\s:][^:\n]*[:\n]\s*\S/i,
  },
  payment: {
    words: 'only the person pays',
    step: 'the URL or the amount with its currency',
    form: /https?:\/\/\S|\p{Sc}\s?\d|\d\s?\p{Sc}|\b[A-Z]{3}\s?\d|\d\s?[A-Z]{3}\b/u,
  },
  access: { words: 'only the person has the access', step: '"<system>:" and then what to do there', form: /^[^\s:][^:\n]*:\s*\S/ },
}
export const ACT_REASONS = Object.keys(REASONS) as ActReason[]
export const ACT_OUTCOMES = ['did', 'dropped'] as const satisfies readonly ActOutcome[]
export const reasonWords = (only: ActReason) => REASONS[only].words
export const STEP_FORMS = ACT_REASONS.map(only => `${only}: ${REASONS[only].step}`).join('; ')

const isReason = (value: unknown): value is ActReason => (ACT_REASONS as readonly unknown[]).includes(value)
const isOutcome = (value: unknown): value is ActOutcome => (ACT_OUTCOMES as readonly unknown[]).includes(value)

export const normaliseActId = (raw: unknown) => parseId('Y', raw)
const numberOf = (id: string) => Number(id.slice(1))

export function restoreActs(stored: unknown): Acts {
  const value = stored as Partial<Acts> | null | undefined

  return typeof value?.next === 'number' && Array.isArray(value.items) ? (value as Acts) : EMPTY_ACTS
}

export const pruneActs = ({ next, items }: Acts, now: number): Acts => ({
  next,
  items: items.filter(({ closed }) => closed === null || now - closed.at < CLOSED_TTL_MS),
})

// The acts that hold work come first, each group oldest first.
export function openActs({ items }: Acts): Act[] {
  const open = items.filter(({ closed }) => closed === null)

  return [...open.filter(({ holds }) => !isNothing(holds)), ...open.filter(({ holds }) => isNothing(holds))]
}

type Fields = Pick<Act, 'title' | 'step' | 'holds' | 'only'>
const ACT_FIELDS = ['title', 'step', 'holds', 'only']

function parseAct(item: Record<string, unknown>): Fields | { errors: string[] } {
  const errors: string[] = []
  const text = (field: 'title' | 'step' | 'holds') => {
    const error = item[field] === undefined ? `${field} is missing.` : textError(field, item[field])
    const value = String(item[field]).trim()
    if (error) errors.push(error)
    else if (field !== 'step' && /[\r\n]/.test(value)) errors.push(`${field} must be one line.`)

    return value
  }
  const [title, step, holds] = [text('title'), text('step'), text('holds')]
  const { only } = item
  const extra = Object.keys(item).filter(field => !ACT_FIELDS.includes(field))
  if (extra.length > 0) errors.push(`a yours item has no ${extra.join(', ')}. An act with a choice in it is a question.`)
  if (isQuestion(title)) errors.push('title is a question. It says what the person does, as a command to them.')
  if (!isReason(only)) return { errors: [...errors, `only must be one of ${ACT_REASONS.join(', ')}.`] }
  if (textError('step', item.step) === null && !REASONS[only].form.test(step)) errors.push(`step for ${only} is ${REASONS[only].step}.`)

  return errors.length > 0 ? { errors } : { title, step, holds, only }
}

// `text`: the result of the call. `isListed`: it opened an act.
export type AppliedActs = { acts: Acts; text: string; isListed: boolean } | { error: string }

const refusal = (what: string, errors: string[], end = '') => ({
  error: [`${what} Nothing in this call was done.`, ...errors, ...(end ? [end] : [])].join('\n'),
})

const names = (acts: Act[]) => acts.map(({ id, title }) => `${id} (${title})`).join(', ')

function addActs(acts: Acts, items: ActRequest['items'], mention: string, now: number): AppliedActs {
  const parsed = items.map(parseAct)
  const errors = parsed.flatMap((item, index) => ('errors' in item ? item.errors.map(error => `Item ${index + 1}: ${error}`) : []))
  if (errors.length > 0) return refusal('Not listed.', errors, ROUTING)
  const all = [...acts.items]
  let { next } = acts
  const touched = new Set<string>()
  for (const fields of parsed as Fields[]) {
    // The same step is the same act: what it holds can change.
    const index = all.findIndex(({ closed, only, step }) => closed === null && only === fields.only && step === fields.step)
    const act = all[index] ?? { id: `Y${next}`, mentions: [], at: now, closed: null }
    if (index === -1) next += 1
    all[index === -1 ? all.length : index] = { ...act, ...fields, mentions: [...new Set([...act.mentions, mention])] }
    touched.add(act.id)
  }
  const listed = all.filter(({ id }) => touched.has(id))
  const added = listed.filter(({ id }) => numberOf(id) >= acts.next)
  const known = listed.filter(({ id }) => numberOf(id) < acts.next)
  const isWorking = ({ holds }: Act) => !isNothing(holds)
  const wasWorking = ({ id }: Act) => acts.items.some(act => act.id === id && isWorking(act))
  const rung = listed.filter(act => isWorking(act) && !wasWorking(act)).map(({ id }) => id)
  const text = [
    added.length > 0 ? `Listed ${names(added)}.` : null,
    known.length > 0 ? `Open already, not listed again: ${names(known)}.` : null,
    rung.length > 0 ? `Ring once for ${rung.join(', ')}: work waits on it.` : 'Do not ring.',
    'Continue the work that does not wait. Do not repeat the act in prose. An item is no approval: an act that a clause covers needs its ruling first.',
    'When the person did it, or it is no longer needed, call yours-done.',
  ]

  return { acts: { next, items: all }, text: text.filter(Boolean).join(' '), isListed: added.length > 0 }
}

function closeActs(acts: Acts, items: ActRequest['items'], now: number): AppliedActs {
  const errors: string[] = []
  const outcomes = new Map<string, ActOutcome>()
  const isAnswer = items.some(({ id: _id, outcome: _outcome, ...rest }) => Object.keys(rest).length > 0)
  for (const { id: raw, outcome, ...rest } of items) {
    const id = normaliseActId(raw)
    if (id === null) errors.push('yours-done needs the id of each item, such as Y3.')
    else if (numberOf(id) < 1 || numberOf(id) >= acts.next) errors.push(`${id} is not a yours item of this worktree. Use list to see them.`)
    else if (!isOutcome(outcome)) errors.push(`${id}: outcome must be did or dropped.`)
    else if (Object.keys(rest).length > 0) errors.push(`${id}: yours-done takes id and outcome only. A ruling goes to its decision or its line, with action "rule".`)
    else outcomes.set(id, outcome)
  }
  if (errors.length > 0) return refusal('Not closed.', errors, isAnswer ? ROUTING : '')
  const close = (act: Act): Act => {
    const outcome = outcomes.get(act.id)

    return outcome === undefined || act.closed !== null ? act : { ...act, closed: { at: now, outcome } }
  }
  const closed = acts.items.map(close)
  // The first outcome stays. An act that closed more than 7 days ago is not in the list.
  const ended = [...outcomes.keys()].map(id => {
    const outcome = closed.find(act => act.id === id)?.closed?.outcome

    return outcome ? `${id} (${outcome})` : id
  })

  return { acts: { ...acts, items: closed }, text: `Closed ${ended.join(', ')}.`, isListed: false }
}

export function applyActs(acts: Acts, { action, items }: ActRequest, mention: string, now: number): AppliedActs {
  if (items.length === 0) return { error: `${action} needs at least one item.` }

  return action === 'yours' ? addActs(acts, items, mention, now) : closeActs(acts, items, now)
}

export const actText = ({ id, title, step, holds, only, closed }: Act) =>
  [`${id} [${closed?.outcome ?? 'open'}] ${title}`, `${reasonWords(only)}. Step: ${step}`, `Holds: ${holds}`].join('\n')

export function actsText(acts: Acts, ids: string[] | null): string | null {
  const open = openActs(acts)
  if (ids === null) return open.length === 0 ? null : ['Yours, open: only the person can do these.', ...open.map(actText)].join('\n\n')

  return ids
    .map(id => {
      const act = acts.items.find(candidate => candidate.id === id)
      if (act) return actText(act)

      return `${id} is not in the list of this worktree. A closed item leaves it after 7 days.`
    })
    .join('\n\n')
}
