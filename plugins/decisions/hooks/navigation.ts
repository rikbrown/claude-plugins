import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Decision, Message } from '../types'
import { PANE } from './constants'
import { changeMessages, readMessages } from './messageStore'
import { answerable, answersOf, drawnMessageId, markRead, nextAnswer } from './replies'

// `mentions`: the tool calls whose rows name it, oldest first.
type Named = Pick<Decision, 'id' | 'mentions'>

const expanded = atom({ plugin: 'decisions', key: 'expanded' } as const, null)

export async function readExpanded($: EngineInterface): Promise<string | null> {
  return read($, expanded)
}

export async function toggleExpanded($: EngineInterface, id: string) {
  await update($, expanded, shown => (shown === id ? null : id))
}

// Opens the pane with the full text of this row. False: the terminal is too narrow for the pane.
export async function expand($: EngineInterface, id: string): Promise<boolean> {
  await update($, expanded, () => id)

  return openPane($, true)
}

export async function openPane($: EngineInterface, isAsked: boolean): Promise<boolean> {
  const { isPlaced } = await $.ui.open({ id: PANE, title: 'Decisions' })
  if (!isPlaced && isAsked) $.ui.toast('Decisions: the pane waits for a wider terminal')
  // A pane opened unasked waits below 144 columns: close it so that it does not appear later.
  if (!isPlaced && !isAsked) await $.ui.close({ id: PANE })

  return isPlaced
}

export async function togglePane($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes()
  if (panes.some(pane => pane.id === PANE && pane.isShown)) {
    await $.ui.close({ id: PANE })

    return false
  }

  return openPane($, true)
}

// Scrolls the transcript to the first of these rows that it draws. Works only for a press or a command. Returns what
// went wrong.
async function reveal($: EngineInterface, id: string, rows: string[]): Promise<string | null> {
  let problem = 'no row to jump to'
  for (const requestId of rows) {
    try {
      const { deny } = await $.ui.scroll({ to: { requestId }, block: 'start' })
      if (!deny) return null
      problem = `no row in this transcript (${deny})`
    } catch (error) {
      problem = `jump failed (${error instanceof Error ? error.message : String(error)})`
    }
  }

  return `${id}: ${problem}`
}

// To the newest row that raised or changed the decision, or to the one that raised it.
export async function jump($: EngineInterface, decision: Named, which: 'raised' | 'latest'): Promise<string | null> {
  const row = which === 'raised' ? decision.mentions[0] : decision.mentions.at(-1)

  return row ? reveal($, decision.id, [row]) : `${decision.id} was raised by a subagent: no row to jump to.`
}

export async function show($: EngineInterface, decision: Named) {
  await expand($, decision.id)
  toast($, await jump($, decision, 'latest'))
}

// To the oldest unread reply of the message, else its latest one. With no reply, to where the answer can be. The pane
// shows each reply of the message, so all of them are read.
export async function jumpToMessage($: EngineInterface, { id, state, laterCalls, row, replies }: Message): Promise<string | null> {
  const reply = replies.find(({ isRead }) => !isRead) ?? replies.at(-1)
  if (replies.some(({ isRead }) => !isRead)) await changeMessages($, messages => markRead(messages, replies.map(({ mention }) => mention)))
  if (reply) return reveal($, id, [reply.mention])
  if (state === 'later') return reveal($, id, laterCalls.slice(-1))

  // A message's row is drawn under its full uuid or under `drawnMessageId`, which differs between sessions.
  return reveal($, id, row === null ? [] : [row, drawnMessageId(row)])
}

export async function findMessage($: EngineInterface, id: string): Promise<Message | undefined> {
  return answerable(await readMessages($)).find(message => message.id === id)
}

export async function showMessage($: EngineInterface, message: Message) {
  await expand($, message.id)
  toast($, await jumpToMessage($, message))
}

// The answer that `/next-reply` last jumped to: the next press goes to the one before it. A reload clears it.
let lastJumped: string | null = null

// Another conversation gives the same IDs to other messages.
export async function forgetPlace($: EngineInterface) {
  lastJumped = null
  await update($, expanded, () => null)
}

export async function jumpToNextReply($: EngineInterface) {
  const answer = nextAnswer(answersOf(await readMessages($)), lastJumped)
  if (!answer) {
    $.ui.toast('No replies in this session.')

    return
  }
  lastJumped = answer.mention
  const problem = await reveal($, answer.ids.join(' '), [answer.mention])
  // With no row to jump to, the pane shows the answer. One that neither shows stays unread.
  const isShown = problem === null || (await expand($, answer.ids[0]!))
  if (isShown && !answer.isRead) await changeMessages($, messages => markRead(messages, [answer.mention]))
  toast($, problem)
}

// Opens the pane, which lists the replies. A terminal too narrow for the pane jumps to the oldest unread reply instead.
export async function showReplies($: EngineInterface) {
  if (!(await openPane($, true))) await jumpToNextReply($)
}

export function toast($: EngineInterface, problem: string | null) {
  if (problem) $.ui.toast(problem)
}
