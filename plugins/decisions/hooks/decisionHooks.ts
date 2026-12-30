import type { On } from 'claude-code'

import { parseLineId } from '../log/contract.ts'
import { parseActId } from './acts'
import { answerActs, answerChange, answerList, answerRecords } from './decisionActions'
import { parseDecisionId, parseRequest } from './ledger'
import { load } from './ledgerStore'
import { findLook, readLook } from './lookStore'
import { expand, findMessage, show, showMessage, togglePane } from './navigation'
import { firstLine, parseMessageId } from './replies'

export const TOOL = 'mcp__decisions__decisions'
export const COMMAND = 'decisions'
const SUBAGENT_RAISE =
  'Only the session that the person talks to raises decisions. If a stop clause applies, put the question, the clause, your ' +
  'recommendation, the work that waits on it and whether the fault is live in production in your report. If none ' +
  'applies, act on the recommendation and use action "log".'
const SUBAGENT_YOURS =
  'Only the session that the person talks to keeps the yours list. Put the act in your report: what the person does, the exact ' +
  'step, why no agent can do it, and what waits on it.'

export function registerDecisionHooks(on: On) {
  on('tool.call', { tool: TOOL }, async ($, e) => {
    const request = parseRequest(e as unknown as Record<string, unknown>)
    if ('error' in request) return { deny: request.error }
    const isSubagent = e.agentId !== undefined
    if (isSubagent && request.action === 'raise') return { deny: SUBAGENT_RAISE }
    const isAct = request.action === 'yours' || request.action === 'yours-done'
    if (isSubagent && isAct) return { deny: SUBAGENT_YOURS }
    const call = { id: e.tool_use_id, mention: isSubagent ? null : e.tool_use_id }
    switch (request.action) {
      case 'list':
        return answerList($, request.query, isSubagent)
      case 'log':
      case 'link':
        return answerRecords($, request, call)
      case 'yours':
      case 'yours-done':
        return answerActs($, request, call)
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
    const lineId = parseLineId(arg)
    if (lineId) {
      const look = await findLook($, lineId)
      if (!look) return { text: `${lineId} is not among the unread look lines of this epic.` }
      const isShown = await expand($, lineId)
      await readLook($, lineId)

      return { text: isShown ? look.title : look.text }
    }
    const id = parseActId(arg) ?? parseDecisionId(arg)
    if (!id) return { text: `Usage: /${COMMAND} [D3 | L14 | Y3 | M7]` }
    const { ledger, acts } = await load($)
    const act = acts.items.find(candidate => candidate.id === id)
    // The pane lists the open acts only.
    if (act?.closed) return { text: `${id} is closed (${act.closed.outcome}): ${act.title}` }
    const found = act ?? ledger.decisions.find(candidate => candidate.id === id)
    if (!found) return { text: `${id} is not in this worktree's ledger.` }
    await show($, found)

    return { text: `${id}: ${found.title}` }
  }).catch(() => ({ text: 'decisions: the ledger could not be read.' }))
}
