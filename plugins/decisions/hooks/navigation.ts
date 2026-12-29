import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Decision, Reply } from '../types'
import { PANE } from './constants'
import { EMPTY_REPLIES, drawnMessageId, markRead, nextReply } from './replies'

// The engine reads an atom only from a const of the file that uses it.
const replies = atom({ plugin: 'decisions', key: 'replies' } as const, EMPTY_REPLIES)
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

// `mentions`: the tool calls whose rows name it, oldest first.
type Named = Pick<Decision, 'id' | 'mentions'>

// Scrolls the transcript to the newest row that raised or changed the decision. Works only for a press or a command.
export async function jump($: EngineInterface, decision: Named, which: 'raised' | 'latest'): Promise<string | null> {
  const requestId = which === 'raised' ? decision.mentions[0] : decision.mentions.at(-1)
  if (!requestId) return `${decision.id} was raised by a subagent: no row to jump to.`
  try {
    const { deny } = await $.ui.scroll({ to: { requestId }, block: 'start' })

    return deny ? `${decision.id}: no row in this transcript (${deny})` : null
  } catch (error) {
    return `${decision.id}: jump failed (${error instanceof Error ? error.message : String(error)})`
  }
}

// Shows a row of the pane in full. False: the terminal is too narrow for the pane.
export async function reveal($: EngineInterface, id: string): Promise<boolean> {
  await update($, expanded, () => id)

  return openPane($, true)
}

export async function show($: EngineInterface, decision: Named) {
  await reveal($, decision.id)
  toast($, await jump($, decision, 'latest'))
}

export async function jumpToReply($: EngineInterface, reply: Reply): Promise<string | null> {
  await update($, replies, value => markRead(value, reply.id))
  // A message's row is drawn under its full uuid or under `drawnMessageId`, which differs between sessions.
  const targets = reply.mention === drawnMessageId(reply.mention) ? [reply.mention] : [reply.mention, drawnMessageId(reply.mention)]
  let problem = ''
  for (const requestId of new Set(targets)) {
    try {
      const { deny } = await $.ui.scroll({ to: { requestId }, block: 'start' })
      if (!deny) return null
      problem = `no row in this transcript (${deny})`
    } catch (error) {
      problem = `jump failed (${error instanceof Error ? error.message : String(error)})`
    }
  }

  return `${reply.id}: ${problem}`
}

export async function findReply($: EngineInterface, id: string): Promise<Reply | undefined> {
  return (await read($, replies)).items.find(reply => reply.id === id)
}

export async function showReply($: EngineInterface, reply: Reply) {
  await reveal($, reply.id)
  toast($, await jumpToReply($, reply))
}

// The reply that `/next-reply` last jumped to: the next press goes to the one before it. A reload clears it.
let lastJumped: string | null = null

export async function jumpToNextReply($: EngineInterface) {
  const reply = nextReply((await read($, replies)).items, lastJumped)
  if (!reply) {
    $.ui.toast('No replies in this session.')

    return
  }
  lastJumped = reply.id
  toast($, await jumpToReply($, reply))
}

// Opens the pane, which lists the replies. A terminal too narrow for the pane jumps to the oldest unread reply instead.
export async function showReplies($: EngineInterface) {
  if (!(await openPane($, true))) await jumpToNextReply($)
}

export function toast($: EngineInterface, problem: string | null) {
  if (problem) $.ui.toast(problem)
}
