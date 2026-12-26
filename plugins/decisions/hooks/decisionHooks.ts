import type { On } from 'claude-code'

import { apply, listText, normaliseId, parseRequest, resultText } from './ledger'
import { load, save } from './ledgerStore'
import { findReply, openPane, show, showReply, togglePane } from './navigation'
import { normaliseReplyId, replyTitle } from './replies'

export const TOOL = 'mcp__decisions__decisions'
export const COMMAND = 'decisions'

export function registerDecisionHooks(on: On) {
  on('tool.call', { tool: TOOL }, async ($, e) => {
    const request = parseRequest(e as unknown as Record<string, unknown>)
    if ('error' in request) return { deny: request.error }
    if (request.action === 'list') return { result: listText(await load($), request.query) }
    const now = await $.clock.now()
    const current = await load($)
    const applied = apply(current, request, e.agentId === undefined ? e.tool_use_id : null, now)
    if ('error' in applied) return { deny: applied.error }
    await save($, applied.ledger)
    if (request.action === 'raise') await openPane($, false)

    return { result: resultText(request.action, applied.touched) }
  }).catch(() => ({ deny: 'decisions: the ledger could not be read or written. Try again.' }))

  on('command.run', { command: COMMAND }, async ($, e) => {
    const arg = e.args.trim()
    if (!arg) {
      const isOpen = await togglePane($)

      return { text: isOpen ? 'Decisions pane opened.' : 'Decisions pane closed.' }
    }
    const replyId = normaliseReplyId(arg)
    if (replyId) {
      const reply = await findReply($, replyId)
      if (!reply) return { text: `${replyId} is not among this session's replies.` }
      await showReply($, reply)

      return { text: `${reply.id}: ${replyTitle(reply)}` }
    }
    const id = normaliseId(arg)
    if (!id) return { text: `Usage: /${COMMAND} [D3 | R2]` }
    const decision = (await load($)).decisions.find(candidate => candidate.id === id)
    if (!decision) return { text: `${id} is not in this worktree's ledger.` }
    await show($, decision)

    return { text: `${decision.id}: ${decision.title}` }
  }).catch(() => ({ text: 'decisions: the ledger could not be read.' }))
}
