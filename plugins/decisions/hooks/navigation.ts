import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Decision, Message } from '../types'
import { PANE } from './constants'
import { changeMessages, readMessages } from './messageStore'
import { answersOf, drawnMessageId, markRead, nextAnswer } from './replies'

// The engine reads an atom only from a const of the file that uses it.
const expanded = atom({ plugin: 'decisions', key: 'expanded' } as const, null)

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
export async function jump($: EngineInterface, decision: Decision, which: 'raised' | 'latest'): Promise<string | null> {
  const row = which === 'raised' ? decision.mentions[0] : decision.mentions.at(-1)

  return row ? reveal($, decision.id, [row]) : `${decision.id} was raised by a subagent: no row to jump to.`
}

export async function show($: EngineInterface, decision: Decision) {
  await update($, expanded, () => decision.id)
  await openPane($, true)
  toast($, await jump($, decision, 'latest'))
}

async function jumpToAnswer($: EngineInterface, id: string, mention: string): Promise<string | null> {
  await changeMessages($, messages => markRead(messages, mention))

  return reveal($, id, [mention])
}

// To the oldest unread reply of the message, else its latest one. With no reply, to where the answer can be.
export async function jumpToMessage($: EngineInterface, { id, row, replies }: Message): Promise<string | null> {
  const reply = replies.find(({ isRead }) => !isRead) ?? replies.at(-1)
  if (reply) return jumpToAnswer($, id, reply.mention)

  // A message's row is drawn under its full uuid or under `drawnMessageId`, which differs between sessions.
  return reveal($, id, row === null ? [] : [row, drawnMessageId(row)])
}

export async function findMessage($: EngineInterface, id: string): Promise<Message | undefined> {
  return (await readMessages($)).items.find(message => message.id === id)
}

export async function showMessage($: EngineInterface, message: Message) {
  await update($, expanded, () => message.id)
  await openPane($, true)
  toast($, await jumpToMessage($, message))
}

// The answer that `/next-reply` last jumped to: the next press goes to the one before it. A reload clears it.
let lastJumped: string | null = null

export async function jumpToNextReply($: EngineInterface) {
  const answer = nextAnswer(answersOf(await readMessages($)), lastJumped)
  if (!answer) {
    $.ui.toast('No replies in this session.')

    return
  }
  lastJumped = answer.mention
  toast($, await jumpToAnswer($, answer.ids.join(' '), answer.mention))
}

// Opens the pane, which lists the replies. A terminal too narrow for the pane jumps to the oldest unread reply instead.
export async function showReplies($: EngineInterface) {
  if (!(await openPane($, true))) await jumpToNextReply($)
}

export function toast($: EngineInterface, problem: string | null) {
  if (problem) $.ui.toast(problem)
}
