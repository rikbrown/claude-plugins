import { atom, memberOf, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { AutoReplyMark } from '../types'
import { MARKS, REPLY_COLOR } from './constants'
import { load } from './ledgerStore'
import { refreshLooks } from './lookStore'
import { jumpToNextReply } from './navigation'
import {
  EMPTY_REPLIES,
  addReply,
  isHarnessMessage,
  markRead,
  messageKey,
  parseReply,
  promptSummary,
  trackRow,
} from './replies'
import type { Pending, Row } from './replies'
import { segments } from './replyText'
import { truncate } from './text'

const REPLY_TOOL = 'mcp__decisions__reply'
export const NEXT_REPLY_COMMAND = 'next-reply'
// Claude Code has no keybinding action of its own for a plugin, so the prompt hint's Button borrows one that only the
// diff dialog handles. Bind a chord to it under `Global` in ~/.claude/keybindings.json.
const BORROWED_ACTION = 'diff:nextFile'
// A dark teal under the reply's text, for a dark terminal theme.
const REPLY_BACKGROUND = '#0e2a30'
const REPLY_TEXT = '#ffffff'
const REPLY_CODE = '#7fe0ea'

// The engine reads an atom only from a const of the file that uses it.
const replies = atom({ plugin: 'decisions', key: 'replies' } as const, EMPTY_REPLIES)
const isNarration = atom({ plugin: 'decisions', key: 'isNarration' } as const, false)
const autoReply = atom({ plugin: 'decisions', key: 'autoReply' } as const, null)

type Ui = ReturnType<EngineInterface['ui']['resolve']>

// A reply in the transcript: bright text on a dark background between two rules, so that it stands out from the work
// around it. No side borders and no padding: a copied line holds only the answer's text.
// No prop is ever undefined: the terminal can throw while it draws one, and then draws the engine's own row.
const RULE_MARGIN = 4
const replyBox = (
  { Box, Text, Markdown }: Ui,
  columns: number | undefined,
  label: string,
  question: string | null,
  text: string,
) => {
  const width = Math.max(20, (columns ?? 80) - RULE_MARGIN)
  const header = truncate(`── ${MARKS.reply} ${label}${question ? `  ${question}` : ''} `, width)

  return (
    <Box flexDirection="column" backgroundColor={REPLY_BACKGROUND}>
      <Text color={REPLY_COLOR}>
        <Text bold>{header}</Text>
        {'─'.repeat(Math.max(0, width - header.length))}
      </Text>
      {segments(text).map(segment =>
        segment.kind === 'markdown' ? (
          <Markdown text={segment.text} />
        ) : segment.kind === 'blank' ? (
          <Text> </Text>
        ) : (
          <Text color={REPLY_TEXT} {...(segment.isHeading ? { bold: true } : {})}>
            {segment.spans.map(span => (
              <Text {...(span.isBold ? { bold: true } : {})} {...(span.isCode ? { color: REPLY_CODE } : {})}>
                {span.text}
              </Text>
            ))}
          </Text>
        ),
      )}
      <Text color={REPLY_COLOR}>{'─'.repeat(width)}</Text>
    </Box>
  )
}

export function registerReplyHooks(on: On) {
  // The main thread's turn, which a reload drops: its text then stays bright and its last text makes no reply.
  // The text blocks that no tool call follows yet.
  let pending: Pending[] = []
  // The question of the person's prompt that started the turn: null for a prompt with no text, undefined for a turn
  // that a notification started.
  let personPrompt: string | null | undefined
  // The reply that ends the last turn when no row follows it: the one at the bottom of the transcript as the person
  // types. Their next prompt marks only this reply read. A reload drops it, and the reply stays unread.
  let replyOnScreen: string | null = null

  // A failed reload keeps the ledger that the pane shows and never stops the prompt.
  on('prompt.submit', async ($, e, next) => {
    if (!e.isMeta && replyOnScreen !== null) {
      const id = replyOnScreen
      replyOnScreen = null
      await update($, replies, value => markRead(value, id))
    }
    await load($)
    refreshLooks($, false)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.append', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    const content = e.message.content as Row['content']
    const tracked = trackRow(pending, { uuid: e.uuid, door: e.door, content })
    pending = tracked.pending
    if (e.door === 'response') replyOnScreen = null
    const isPersonPrompt = (e.door === 'prompt' || e.door === 'delivery') && !e.message.isMeta && !isHarnessMessage(content)
    if (isPersonPrompt) personPrompt = promptSummary(content)
    for (const uuid of tracked.narration) {
      await update($, memberOf(isNarration, { requestId: messageKey(uuid) }), () => true)
    }

    return result
  }).catch(($, e, next) => next(e))

  // The last text of a turn that the person's prompt started is the answer to it: it becomes a reply.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    refreshLooks($, false)
    const last = pending.at(-1)
    const question = personPrompt
    pending = []
    personPrompt = undefined
    if (last && question !== undefined && e.reason === 'answer') {
      const now = await $.clock.now()
      let mark: AutoReplyMark | null = null
      await update($, replies, value => {
        const added = addReply(value, { question, text: last.text }, last.uuid, now)
        mark = { id: added.reply.id, question }

        return added.replies
      })
      await update($, memberOf(autoReply, { requestId: messageKey(last.uuid) }), () => mark)
      replyOnScreen = (mark as AutoReplyMark | null)?.id ?? null
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: REPLY_TOOL }, async ($, e) => {
    if (e.agentId !== undefined) {
      return { deny: 'Only the session that the person talks to replies to them. Put the answer in your report.' }
    }
    const input = parseReply(e as unknown as Record<string, unknown>)
    if ('error' in input) return { deny: input.error }
    const now = await $.clock.now()
    let id = ''
    await update($, replies, value => {
      const added = addReply(value, input, e.tool_use_id, now)
      id = added.reply.id

      return added.replies
    })

    return { result: `Shown to the person as ${id}. Do not repeat it. Continue the work.` }
  }).catch(() => ({ deny: 'reply: the answer could not be recorded. Write it as prose.' }))

  // No text: an output line could add a row and scroll the transcript away from the reply.
  on('command.run', { command: NEXT_REPLY_COMMAND }, async $ => {
    await jumpToNextReply($)

    return {}
  }).catch(() => ({ text: 'next-reply: the replies could not be read.' }))

  // The hint line under the prompt: a button for `/next-reply` that the borrowed action's chord presses. Cyan while a
  // reply is unread; absent while the session has no reply.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const engineLine = await next(e)
    const items = (await read($, replies)).items
    if (items.length === 0) return engineLine
    const { Box, Button, Text } = $.ui.resolve(e)
    const label = ` ${MARKS.reply} ctrl+x r`

    return (
      <Box flexDirection="row">
        {engineLine}
        <Button key="next-reply" action={BORROWED_ACTION} plain onPress={() => void jumpToNextReply($)}>
          {items.some(reply => !reply.isRead) ? <Text color={REPLY_COLOR}>{label}</Text> : <Text dimColor>{label}</Text>}
        </Button>
      </Box>
    )
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.tool !== REPLY_TOOL || e.props.isErrored) return next(e)
    const input = parseReply((e.props.input ?? {}) as Record<string, unknown>)
    if ('error' in input) return next(e)
    const reply = (await read($, replies)).items.find(candidate => candidate.mention === e.props.tool_use_id)

    return replyBox($.ui.resolve(e), e.viewport?.columns, reply?.id ?? 'Reply', input.question, input.text)
  })

  // Text that a tool call followed in the same turn: drawn dim, so that replies and the text that ends a turn stand out.
  // The last text of a turn that the person's prompt started: drawn as a reply.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)
    const key = { requestId: messageKey(e.requestId) }
    const [mark, isDim] = await Promise.all([read($, memberOf(autoReply, key)), read($, memberOf(isNarration, key))])
    if (mark) return replyBox($.ui.resolve(e), e.viewport?.columns, mark.id, mark.question, e.props.text)
    if (!isDim) return next(e)
    const { Box, Text, Markdown } = $.ui.resolve(e)

    return (
      <Box flexDirection="row">
        <Box width={2} flexShrink={0}>
          <Text dimColor>{e.props.isFirstOfReply ? '⏺' : ''}</Text>
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          <Markdown text={e.props.text} dimColor />
        </Box>
      </Box>
    )
  })
}
