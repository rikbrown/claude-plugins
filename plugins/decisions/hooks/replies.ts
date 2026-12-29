import { parseId, plural } from '../log/contract.ts'
import type { Message, Messages, Reply } from '../types'
import { ageText, truncate } from './text'

export const EMPTY_MESSAGES: Messages = { next: 1, starters: [], items: [] }

const COUNT_MAX = 30
// The engine keeps a value of at most 100,000 characters with the conversation, and writes it again in each turn that
// changes it. `CLOSED_MAX` is the share of the closed messages.
const VALUE_MAX = 90_000
const CLOSED_MAX = 50_000
const MESSAGE_MAX = 10_000
const TEXT_MAX = 20_000
const TEXT_MIN = 100
const LATER_MAX = 200
const LINE_MAX = 60
const CANDIDATES_MAX = 5

export const parseMessageId = parseId('M')

const RULING_IDS = /^(?:d\d+[a-z][a-z0-9]{0,2}(?:[\s,;.&+/]+(?:and\s+)?|$))+$/i
export const isRulingOnly = (text: string) => RULING_IDS.test(text.trim())

export const firstLine = (text: string) => text.split('\n').find(line => line.trim() !== '')?.trim() ?? '(no text)'
const quoted = ({ id, text }: Message) => `${id} ("${truncate(firstLine(text), LINE_MAX)}")`
const name = ({ id }: Message) => id

export type MessageStatus = 'open' | 'later' | 'replied' | 'none'
export const statusOf = ({ state, replies }: Message): MessageStatus =>
  state !== 'closed' ? state : replies.length > 0 ? 'replied' : 'none'
// A message that holds only rulings asks for no reply.
export const answerable = ({ items }: Messages) => items.filter(message => !message.isRuling)

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max)}\n…`)
const sizeOf = (value: unknown) => JSON.stringify(value).length

const isUnread = ({ replies }: Message) => replies.some(({ isRead }) => !isRead)
const activeAt = ({ at, replies }: Message) => replies.at(-1)?.at ?? at
const shorten = (message: Message, max: number): Message => ({
  ...message,
  text: cut(message.text, max),
  replies: message.replies.map(reply => ({ ...reply, text: cut(reply.text, max) })),
})

/**
 * Keeps each open or later message, and the closed ones that fit: those with an unread reply first, then by the time of
 * their last reply, so that a late answer to an old message stays. Only messages that together pass the limit of the
 * engine lose text, the longest texts first.
 */
export function trim(messages: Messages): Messages {
  const waiting = messages.items.filter(({ state }) => state !== 'closed')
  const closed = messages.items
    .filter(({ state }) => state === 'closed')
    .reverse()
    .sort((left, right) => Number(isUnread(right)) - Number(isUnread(left)) || activeAt(right) - activeAt(left))
  const kept = new Set(waiting)
  let room = Math.min(CLOSED_MAX, VALUE_MAX - sizeOf(waiting))
  let count = waiting.length
  for (const [index, message] of closed.entries()) {
    room -= sizeOf(message)
    if (!message.isRuling) count++
    if (index > 0 && (room < 0 || count > COUNT_MAX)) break
    kept.add(message)
  }
  let items = messages.items.filter(message => kept.has(message))
  for (let max = TEXT_MAX; max > TEXT_MIN && sizeOf(items) > VALUE_MAX; max /= 2) items = items.map(message => shorten(message, max))

  return { ...messages, items }
}

export type Arrival = { id: string; text: string; row: string | null; isStarter: boolean; at: number }

// Adds a message that reached the model.
export function arrive(messages: Messages, { id, text, row, isStarter, at }: Arrival): Messages {
  const isRuling = isRulingOnly(text)
  const message: Message = { id, at, text: cut(text, MESSAGE_MAX), isRuling, state: isRuling ? 'closed' : 'open', waitsOn: null, laterCalls: [], row, replies: [] }

  return { ...messages, starters: isStarter ? [...messages.starters, id] : messages.starters, items: [...messages.items, message] }
}

// Closes each message that the turn left open. `row`: the last text of the turn, which can hold the answer.
export const endTurn = (messages: Messages, row: string | null): Messages => ({
  ...messages,
  starters: [],
  items: messages.items.map(message => (message.state === 'open' ? { ...message, state: 'closed', row: row ?? message.row } : message)),
})

export type ReplyInput = { to: string[] } & ({ text: string } | { later: string })

const isBlank = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
const TO_HELP = 'to is the ID of a message, such as M7, or a list of IDs.'

function parseTo(to: unknown): string[] | null {
  if (isBlank(to)) return []
  const given = Array.isArray(to) ? to : String(to).split(/[\s,]+/).filter(part => part !== '')
  const ids = given.map(parseMessageId)

  return ids.includes(null) ? null : [...new Set(ids as string[])]
}

// The tool's input, or why it is not one. The engine passes the model's arguments unchecked. A model fills an optional
// field with "", so a blank one counts as absent.
export function parseReply({ to, text, later }: Record<string, unknown>): ReplyInput | { error: string } {
  const ids = parseTo(to)
  if (ids === null) return { error: TO_HELP }
  if (!isBlank(text) && !isBlank(later)) return { error: 'Give text or later, not both. An answer needs text only.' }
  if (!isBlank(later)) {
    if (typeof later !== 'string') return { error: 'later must be text.' }
    const line = later.trim()
    if (/[\r\n]/.test(line) || line.length > LATER_MAX) return { error: `later is one line of at most ${LATER_MAX} characters.` }
    if (line.endsWith('?')) return { error: 'later names work or evidence that the answer waits on, never a question.' }

    return { to: ids, later: line }
  }
  if (isBlank(text)) return { error: 'reply needs text, the answer; or later, what the answer waits on.' }
  if (typeof text !== 'string') return { error: 'text must be text.' }
  if (text.length > TEXT_MAX) return { error: `text is at most ${TEXT_MAX} characters.` }

  return { to: ids, text: text.trim() }
}

const STATUS_WORDS = { open: 'open', later: 'later', replied: 'has a reply', none: 'no reply' } as const
const statusLine = (message: Message) => `- ${quoted(message)}: ${STATUS_WORDS[statusOf(message)]}${message.waitsOn === null ? '' : `: ${message.waitsOn}`}`

function candidatesText(messages: Messages): string {
  const all = answerable(messages)
  const waiting = all.filter(({ state }) => state !== 'closed')
  const closed = all.filter(({ state }) => state === 'closed').slice(-CANDIDATES_MAX)
  if (all.length === 0) return 'This session has no message of the person that takes a reply: write prose.'

  return ['To reply to one of these, name it in to:', ...[...waiting, ...closed].map(statusLine)].join('\n')
}

const RULING_HELP = 'Record them with action "rule" of the decisions tool, and write what you did as prose.'
const refusal = (reason: string, messages: Messages) => ({ error: `${reason}\n\n${candidatesText(messages)}` })

/**
 * The messages that a call answers. With no `to`: the one that started the turn, while it takes a reply (prompts that
 * waited start one together). In a turn that no message of the person started: the only open one, else the only later one.
 */
export function resolveTo(messages: Messages, to: string[]): Message[] | { error: string } {
  const { items } = messages
  if (to.length > 0) {
    const found = to.map(id => items.find(message => message.id === id))
    const unknown = to.filter((_, index) => found[index] === undefined)
    if (unknown.length > 0) return refusal(`${unknown.join(', ')}: not a message of the person in this session.`, messages)
    const rulings = (found as Message[]).filter(({ isRuling }) => isRuling)

    return rulings.length > 0 ? { error: `${rulings.map(name).join(', ')} holds only rulings. ${RULING_HELP}` } : (found as Message[])
  }
  const starters = items.filter(({ id }) => messages.starters.includes(id))
  const inState = (list: Message[], state: Message['state']) => list.filter(message => message.state === state)
  const own = starters.length > 0 ? starters : items
  const open = inState(own, 'open')
  if (open.length === 1) return open
  if (open.length > 1) return refusal('Several messages of the person are open.', messages)
  const later = inState(own, 'later')
  if (later.length === 1 && inState(items, 'open').length === 0) return later
  if (later.length > 1) return refusal('Several messages have later.', messages)
  const last = starters.at(-1)
  if (last?.isRuling) return refusal(`${last.id}, which started this turn, holds only rulings. ${RULING_HELP}`, messages)

  return refusal(last ? `${last.id}, which started this turn, is not open.` : 'No message of the person is open.', messages)
}

const changeThese = (messages: Messages, ids: string[], change: (message: Message) => Message): Messages => ({
  ...messages,
  items: messages.items.map(message => (ids.includes(message.id) ? change(message) : message)),
})

export const addReply = (messages: Messages, ids: string[], text: string, mention: string, at: number) =>
  changeThese(messages, ids, message => ({
    ...message,
    state: 'closed',
    waitsOn: null,
    replies: [...message.replies, { text, mention, at, isRead: false }],
  }))

export const setLater = (messages: Messages, ids: string[], waitsOn: string, mention: string) =>
  changeThese(messages, ids, message => ({ ...message, state: 'later', waitsOn, laterCalls: [...message.laterCalls, mention] }))

export const dismiss = (messages: Messages, id: string) =>
  changeThese(messages, [id], message => ({ ...message, state: 'closed', waitsOn: null }))

export const markRead = (messages: Messages, mentions: readonly string[]): Messages => ({
  ...messages,
  items: messages.items.map(message => ({
    ...message,
    replies: message.replies.map(reply => (mentions.includes(reply.mention) ? { ...reply, isRead: true } : reply)),
  })),
})

export const repliedText = (targets: Message[]) =>
  `Shown as the answer to ${targets.map(quoted).join(' and ')}. Do not repeat it. End the turn, unless work or other news is left: news goes in prose.`
export const laterText = (targets: Message[]) => {
  const ids = targets.map(name).join(', ')

  return `Not shown as an answer. Do not wait for the person: reply to ${ids} when it is ready.`
}

// The sentence that a message's cue starts with, by which its row is found.
export const cueMark = (id: string) => `This is message ${id} of the person.`
export const cueText = (id: string, text: string) =>
  isRulingOnly(text)
    ? `${cueMark(id)} It holds only rulings. ${RULING_HELP} It takes no reply.`
    : `${cueMark(id)} If it asks a question or makes a request, give the answer with the reply tool (to: "${id}"), also when the answer is the last thing of the turn. ` +
      'An answer that waits on work gets later. An acknowledgement, a progress note and your own question to the person are prose.'

export const RECAP = 'These messages of the person still wait on an answer. Reply to each with the reply tool, with to, when it is ready.'

export function recapText(messages: Messages): string | null {
  const later = messages.items.filter(({ state }) => state === 'later')

  return later.length === 0 ? null : [RECAP, ...later.map(({ id, waitsOn, text }) => `${id}, later: ${waitsOn}\n${text}`)].join('\n\n')
}

// What `list` of the decisions tool says about the messages, or null when the session has none.
export function messagesText(messages: Messages): string | null {
  const all = answerable(messages)
  if (all.length === 0) return null
  const of = (status: MessageStatus) => all.filter(message => statusOf(message) === status)
  const later = of('later')
  const counts = [`${of('replied').length} with a reply`, `${later.length} with later`, `${of('none').length} with neither`]
  const open = of('open')

  return [
    `Latest ${plural(all.length, 'message')} of the person: ${counts.join(', ')}${open.length > 0 ? `, ${open.length} open now` : ''}.`,
    ...[...open, ...later, ...of('none')].map(statusLine),
  ].join('\n')
}

export const laterNote = ({ at, waitsOn }: Message, now: number) => `later, ${ageText(now - at)}: ${waitsOn}`

// One call of the tool: an answer to two messages is stored with both, and is one answer to read.
export type Answer = Reply & { ids: string[] }

export function answersOf({ items }: Messages): Answer[] {
  const answers = new Map<string, Answer>()
  for (const { id, replies } of items) {
    for (const reply of replies) {
      const known = answers.get(reply.mention)
      if (known) known.ids.push(id)
      else answers.set(reply.mention, { ...reply, ids: [id] })
    }
  }

  return [...answers.values()].sort((left, right) => left.at - right.at)
}

/**
 * The answer that `/next-reply` jumps to: the oldest unread one; with none unread, the one before `lastJumped`, from the
 * newest, wrapping round to the newest after the oldest.
 */
export function nextAnswer(answers: readonly Answer[], lastJumped: string | null): Answer | null {
  const unread = answers.find(answer => !answer.isRead)
  if (unread) return unread
  const newestFirst = [...answers].reverse()
  const index = newestFirst.findIndex(answer => answer.mention === lastJumped)

  return newestFirst[(index + 1) % newestFirst.length] ?? null
}

// The id that the transcript draws a stored row's message under keeps the row uuid's first four groups only
// (`9c2a0ccf-5fa2-4924-818d-ad0a4c0ea650` draws as `9c2a0ccf-5fa2-4924-818d-000000000000`). Both sides key by these.
export const messageKey = (id: string) => id.slice(0, 23)
// The id of the drawn row, for a jump to it.
export const drawnMessageId = (uuid: string) => `${messageKey(uuid)}-000000000000`

type Block = { type: string; text?: string }
export type Row = { uuid: string; door: string; content: readonly Block[] }
export const textOf = (content: readonly Block[]) =>
  content
    .filter(block => block.type === 'text')
    .map(block => block.text ?? '')
    .join('\n')
    .trim()

/**
 * Follows the main thread's rows. `pending`: the text blocks of the turn that no tool call follows yet. A text block is
 * narration when a tool call follows it in the same turn; the text that ends a turn is not. The caller clears `pending`
 * when a turn completes.
 */
export function trackRow(pending: readonly string[], row: Row): { pending: string[]; narration: string[] } {
  if (row.door === 'prompt' || row.door === 'command') return { pending: [], narration: [] }
  if (row.door !== 'response') return { pending: [...pending], narration: [] }
  const texts = textOf(row.content) === '' ? pending : [...pending, row.uuid]

  return row.content.some(block => block.type === 'tool_use') ? { pending: [], narration: [...texts] } : { pending: [...texts], narration: [] }
}
