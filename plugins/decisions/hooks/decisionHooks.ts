import type { On } from 'claude-code'

import { answerChange, answerList, answerLog } from './decisionActions'
import { parseDecisionId, parseRequest } from './ledger'
import { load } from './ledgerStore'
import { findMessage, show, showMessage, togglePane } from './navigation'
import { firstLine, parseMessageId } from './replies'

export const TOOL = 'mcp__decisions__decisions'
export const COMMAND = 'decisions'
const SUBAGENT_RAISE =
  'Only the session that the person talks to raises decisions. If a stop clause applies, put the question, the clause, your ' +
  'recommendation, the work that waits on it and whether the fault is live in production in your report. If none ' +
  'applies, act on the recommendation and use action "log".'

export function registerDecisionHooks(on: On) {
  on('tool.call', { tool: TOOL }, async ($, e) => {
    const request = parseRequest(e as unknown as Record<string, unknown>)
    if ('error' in request) return { deny: request.error }
    const isSubagent = e.agentId !== undefined
    if (isSubagent && request.action === 'raise') return { deny: SUBAGENT_RAISE }
    const call = { id: e.tool_use_id, mention: isSubagent ? null : e.tool_use_id }
    switch (request.action) {
      case 'list':
        return answerList($, request.query, isSubagent)
      case 'log':
        return answerLog($, request, call)
      default:
        return answerChange($, request, call)
    }
  }).catch(() => ({ deny: 'decisions: the ledger could not be read or written. Try again.' }))

  on('command.run', { command: COMMAND }, async ($, e) => {
    const arg = e.args.trim()
    if (!arg) {
      const isOpen = await togglePane($)

      return { text: isOpen ? 'Decisions pane opened.' : 'Decisions pane closed.' }
    }
    const messageId = parseMessageId(arg)
    if (messageId) {
      const message = await findMessage($, messageId)
      if (!message) return { text: `${messageId} is not among this session's latest messages.` }
      await showMessage($, message)

      return { text: `${message.id}: ${firstLine(message.text)}` }
    }
    const id = parseDecisionId(arg)
    if (!id) return { text: `Usage: /${COMMAND} [D3 | M7]` }
    const decision = (await load($)).decisions.find(candidate => candidate.id === id)
    if (!decision) return { text: `${id} is not in this worktree's ledger.` }
    await show($, decision)

    return { text: `${decision.id}: ${decision.title}` }
  }).catch(() => ({ text: 'decisions: the ledger could not be read.' }))
}
