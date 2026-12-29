import { atom, memberOf, read, update } from 'claude-code'
import type { EngineInterface, On, PromptOrigin } from 'claude-code'

import { MARKS, REPLY_COLOR } from './constants'
import { load } from './ledgerStore'
import { changeMessages, readMessages } from './messageStore'
import { jumpToNextReply } from './navigation'
import {
  RECAP,
  addReply,
  answersOf,
  arrive,
  cueMark,
  cueText,
  endTurn,
  firstLine,
  laterText,
  markRead,
  messageKey,
  parseReply,
  recapText,
  repliedText,
  resolveTo,
  setLater,
  textOf,
  trackRow,
} from './replies'
import type { Pending } from './replies'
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
const isNarration = atom({ plugin: 'decisions', key: 'isNarration' } as const, false)

// The kinds of prompt that a person writes: at the terminal, on a phone or the web, in the app that hosts the session,
// and from Slack. A notification, a schedule, another session and a plugin have other kinds.
const PERSON_ORIGINS: readonly PromptOrigin['kind'][] = ['composer', 'bridge', 'sdk', 'slack-ping']
// The text after a reply that leaves the reply on the screen.
const CLOSING_MAX = 600

type Ui = ReturnType<EngineInterface['ui']['resolve']>

// A reply in the transcript: bright text on a dark background between two rules, so that it stands out from the work
// around it. No side borders and no padding: a copied line holds only the answer's text.
// No prop is ever undefined: the terminal can throw while it draws one, and then draws the engine's own row.
const RULE_MARGIN = 4
const replyBox = (
  { Box, Text, Markdown }: Ui,
  columns: number | undefined,
  label: string,
  question: string,
  text: string,
) => {
  const width = Math.max(20, (columns ?? 80) - RULE_MARGIN)
  const header = truncate(`── ${MARKS.reply} ${label}  ${question} `, width)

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
  // Of the main thread, and lost at a reload: the text then stays bright, and a reply stays unread.
  // The text blocks that no tool call follows yet.
  let pending: Pending[] = []
  // The prompts that did not reach the model yet, by message ID. One that the person takes back never does.
  const waiting = new Map<string, string>()
  // The last row that can be a message of the person: its cue follows it.
  let lastPrompt: { uuid: string; isStarter: boolean } | null = null
  // Whether the model's context can miss the messages that have `later`.
  let isRecapDue = true
  let lastCall: string | null = null
  // The reply at the bottom of the transcript as the person types, and the length of the text below it.
  let bottom: string | null = null
  let closing = 0

  // A failed reload keeps the ledger that the pane shows and never stops the prompt.
  on('prompt.submit', async ($, e, next) => {
    const context = [...(e.context ?? [])]
    if (!e.isMeta && PERSON_ORIGINS.includes(e.origin.kind)) {
      const seen = e.turnId === undefined ? bottom : null
      const text = e.text.trim() === '' ? '(an attachment)' : e.text
      let id = ''
      await changeMessages($, messages => {
        id = `M${messages.next}`

        return { ...(seen === null ? messages : markRead(messages, seen)), next: messages.next + 1 }
      })
      waiting.set(id, text)
      context.push(cueText(id, text))
    }
    if (isRecapDue) {
      const recap = recapText(await readMessages($))
      if (recap === null) isRecapDue = false
      else context.push(recap)
    }
    await load($)

    return next(context.length === 0 ? e : { ...e, context })
  }).catch(($, e, next) => next(e))

  on('session.append', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    const { door, uuid } = e
    const { content } = e.message
    const text = textOf(content)

    if (door === 'prompt' || door === 'command' || door === 'delivery') lastPrompt = { uuid, isStarter: door !== 'delivery' }
    if (door === 'prompt' || door === 'command') bottom = null
    if (door === 'compaction') isRecapDue = true
    // The cue of a message is in the transcript only when the message reached the model.
    if (door === 'hook-context') {
      if (text.includes(RECAP)) isRecapDue = false
      for (const [id, prompt] of waiting) {
        if (!text.includes(cueMark(id))) continue
        waiting.delete(id)
        const at = await $.clock.now()
        await changeMessages($, messages =>
          arrive(messages, { id, text: prompt, row: lastPrompt?.uuid ?? null, isStarter: lastPrompt?.isStarter ?? true, at }),
        )
      }
    }
    if (door === 'response') {
      const call = content.findLast(block => block.type === 'tool_use')
      if (call) lastCall = String(call.id)
      closing += text.length
      if (call || closing > CLOSING_MAX) bottom = null
    }

    const tracked = trackRow(pending, { uuid, door, content })
    pending = tracked.pending
    for (const row of tracked.narration) {
      await update($, memberOf(isNarration, { requestId: messageKey(row) }), () => true)
    }

    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const last = pending.at(-1)?.uuid ?? null
    pending = []
    const { starters, items } = await readMessages($)
    if (starters.length > 0 || items.some(({ state }) => state === 'open')) await changeMessages($, messages => endTurn(messages, last))

    return next(e)
  }).catch(($, e, next) => next(e))

  // `/clear` and a resume inside the process go on with another conversation, and start no session.
  on('session.end', ($, e, next) => {
    pending = []
    waiting.clear()
    lastPrompt = null
    isRecapDue = true
    bottom = null

    return next(e)
  })

  on('tool.call', { tool: REPLY_TOOL }, async ($, e) => {
    if (e.agentId !== undefined) {
      return { deny: 'Only the session that the person talks to replies to them. Put the answer in your report.' }
    }
    const input = parseReply(e as unknown as Record<string, unknown>)
    if ('error' in input) return { deny: input.error }
    const targets = resolveTo(await readMessages($), input.to)
    if ('error' in targets) return { deny: targets.error }
    const ids = targets.map(({ id }) => id)
    const mention = e.tool_use_id
    if ('later' in input) {
      await changeMessages($, messages => setLater(messages, ids, input.later, mention))

      return { result: laterText(targets) }
    }
    const at = await $.clock.now()
    await changeMessages($, messages => addReply(messages, ids, input.text, mention, at))
    if (lastCall === mention) {
      bottom = mention
      closing = 0
    }

    return { result: repliedText(targets) }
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
    const answers = answersOf(await readMessages($))
    if (answers.length === 0) return engineLine
    const { Box, Button, Text } = $.ui.resolve(e)
    const label = ` ${MARKS.reply} ctrl+x r`

    return (
      <Box flexDirection="row">
        {engineLine}
        <Button key="next-reply" action={BORROWED_ACTION} plain onPress={() => void jumpToNextReply($)}>
          {answers.some(answer => !answer.isRead) ? <Text color={REPLY_COLOR}>{label}</Text> : <Text dimColor>{label}</Text>}
        </Button>
      </Box>
    )
  })

  // A box only for a reply that is recorded: a call that is refused, or that still runs, keeps the engine's own row.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.tool !== REPLY_TOOL || e.props.isErrored) return next(e)
    const mention = e.props.tool_use_id
    const messages = await readMessages($)
    const answer = answersOf(messages).find(candidate => candidate.mention === mention)
    if (answer) {
      const question = messages.items.find(({ id }) => id === answer.ids[0])

      return replyBox($.ui.resolve(e), e.viewport?.columns, answer.ids.join(' '), firstLine(question?.text ?? ''), answer.text)
    }
    const input = parseReply((e.props.input ?? {}) as Record<string, unknown>)
    if (e.props.isRunning || e.props.isInterrupted || !('later' in input)) return next(e)
    const { Text } = $.ui.resolve(e)
    const marked = messages.items.filter(({ row }) => row === mention).map(({ id }) => id)
    const ids = marked.length > 0 ? marked : input.to

    return <Text dimColor>{[MARKS.later, ...ids, `later: ${input.later}`].join(' ')}</Text>
  })

  // Text that a tool call followed in the same turn: drawn dim, so that replies and the text that ends a turn stand out.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)
    const isDim = await read($, memberOf(isNarration, { requestId: messageKey(e.requestId) }))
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
