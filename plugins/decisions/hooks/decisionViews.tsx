import { atom, read, update } from 'claude-code'
import type { On, RenderElement } from 'claude-code'

import { holdsLine, isLive, isStop, parseLineId, plural, splitBody, splitTitle } from '../log/contract.ts'
import type { Decision, DecisionOption, Message } from '../types'
import { cardText } from './cardText'
import { LIVE_COLOR, MARKS, PANE, REPLY_COLOR } from './constants'
import { TOOL } from './decisionHooks'
import { EMPTY_LEDGER, clauseText, groupDecisions, openInOrder, optionName, parseDecisionId, parseRequest, recommendationText } from './ledger'
import { changeMessages, readMessages } from './messageStore'
import { jump, jumpToMessage, show, showReplies, toast } from './navigation'
import { answerable, answersOf, dismiss, firstLine, laterNote } from './replies'
import { truncate } from './text'

const PANE_PAD_X = 1
// The fields of a call that the tool took: it denies any other type, and a denied call has no card.
type CardItem = { [field in 'id' | 'title' | 'body' | 'recommendation' | 'ruling' | 'stop' | 'because' | 'page' | 'holds']?: string } & {
  options?: DecisionOption[]
  live?: boolean
}
const TITLE_COLOR = '#ffffff'

// A row of the pane. `badge`: a word on `color` before the title. `note`: a line below the row while `detail` is hidden.
// `press`: jumps to its row in the transcript, and returns what went wrong.
type PaneRow = {
  id: string
  mark: string
  title: string
  isBright: boolean
  color?: string
  badge?: string
  note?: string | null
  press: () => Promise<string | null>
  detail: () => RenderElement
}

// The engine reads an atom only from a const of the file that uses it.
const ledger = atom({ plugin: 'decisions', key: 'ledger' } as const, EMPTY_LEDGER)
const expanded = atom({ plugin: 'decisions', key: 'expanded' } as const, null)
const showClosed = atom({ plugin: 'decisions', key: 'showClosed' } as const, false)

export function registerDecisionViews(on: On) {
  // The decision rows in the transcript: the call's own text, drawn as the person reads it.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.tool !== TOOL || e.props.isErrored) return next(e)
    const request = parseRequest((e.props.input ?? {}) as Record<string, unknown>)
    if ('error' in request || request.action === 'list') return next(e)
    const { Box, Text, Markdown } = $.ui.resolve(e)
    if (request.action === 'log') {
      return (
        <Box flexDirection="column">
          {request.items.map(item => (
            <Text dimColor>
              · logged  {String(item.did ?? '')}  {String(item.ref ?? '')}
            </Text>
          ))}
        </Box>
      )
    }
    const value = await read($, ledger)
    const raised = value.decisions.filter(decision => decision.mentions[0] === e.props.tool_use_id)

    const card = (item: CardItem, index: number) => {
      const id = request.action === 'raise' ? (raised[index]?.id ?? 'D…') : (parseDecisionId(item.id) ?? parseLineId(item.id) ?? '?')
      if (request.action === 'rule' || request.action === 'withdraw') {
        const mark = request.action === 'rule' ? MARKS.ruled : MARKS.withdrawn
        const verb = request.action === 'rule' ? 'ruled' : 'withdrawn'

        return (
          <Text>
            <Text bold>
              {mark} {id} {verb}
            </Text>
            {item.ruling ? `: ${item.ruling}` : ''}
          </Text>
        )
      }
      const decision = { id, options: item.options ?? [], recommendation: item.recommendation ?? null } as Decision
      const { stop, because, page = null } = item
      const stored = request.action === 'update' ? value.decisions.find(candidate => candidate.id === id) : undefined
      const { title, body: text } = cardText(item, stored ?? null)
      // An update that changes only what the card holds shows that line, not the body again.
      const body = item.body === undefined && item.holds !== undefined ? holdsLine(item.holds.trim()) : text
      const clause = because && isStop(stop) ? clauseText({ stop, because, page }) : null

      return (
        <Box flexDirection="column" marginBottom={1}>
          <Text bold color={title && isLive(title) ? LIVE_COLOR : undefined}>
            {request.action === 'raise' ? MARKS.open : '◇'} {id}
            {request.action === 'update' ? ' updated' : ''}
            {title ? `  ${title}` : ''}
          </Text>
          {clause ? (
            <Text color="yellow">
              {'  '}
              {clause}
            </Text>
          ) : null}
          {body ? (
            <Box paddingLeft={2}>
              <Markdown text={body} />
            </Box>
          ) : null}
          {(item.options ?? []).map(option => (
            <Text>
              {'  '}
              <Text bold>{optionName(decision, option.key)}</Text> {option.label}
              {option.key === item.recommendation ? <Text color="green"> ← recommended</Text> : ''}
            </Text>
          ))}
          {item.recommendation && !(item.options ?? []).some(option => option.key === item.recommendation) ? (
            <Text>
              {'  '}Recommendation: {recommendationText(decision)}
            </Text>
          ) : null}
        </Box>
      )
    }

    return <Box flexDirection="column">{(request.items as CardItem[]).map(card)}</Box>
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const [value, messages] = await Promise.all([read($, ledger), readMessages($)])
    const open = openInOrder(value)
    const unread = answersOf(messages).filter(answer => !answer.isRead)
    if (e.props.hasSurvey || (open.length === 0 && unread.length === 0)) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="row" gap={1}>
        {open.length > 0 ? <Text dimColor>{MARKS.open} Open:</Text> : null}
        {open.map(decision =>
          isLive(decision.title) ? (
            <Button key={`band-${decision.id}`} plain onPress={() => void show($, decision)}>
              <Text bold inverse color={LIVE_COLOR}>
                LIVE {decision.id}
              </Text>
            </Button>
          ) : (
            <Button key={`band-${decision.id}`} label={decision.id} plain onPress={() => void show($, decision)} />
          ),
        )}
        {open.length > 0 && unread.length > 0 ? <Text dimColor>·</Text> : null}
        {unread.length > 0 ? (
          <Button key="band-unread" plain onPress={() => void showReplies($)}>
            <Text color={REPLY_COLOR}>
              {MARKS.reply} {unread.length} unread
            </Text>
          </Button>
        ) : null}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Markdown, Text } = $.ui.resolve(e)
    const [value, messages, now, shown, isClosedShown] = await Promise.all([
      read($, ledger),
      readMessages($),
      $.clock.now(),
      read($, expanded),
      read($, showClosed),
    ])
    const width = Math.max(10, e.props.bodyColumns - 2 * PANE_PAD_X)
    const asked = answerable(messages)
    if (value.decisions.length === 0 && asked.length === 0) {
      return (
        <Box paddingX={PANE_PAD_X}>
          <Text dimColor>No decisions in this worktree and no messages in this session.</Text>
        </Box>
      )
    }

    // A click scrolls the transcript to the row's place there, and shows or hides its full text here.
    const drawRow = ({ id, mark, title, isBright, color, badge = '', note, press, detail }: PaneRow) => {
      const prefix = `${mark} ${id}  `
      const isShown = shown === id
      const text = truncate(badge ? ` ${title}` : title, width - prefix.length - badge.length)
      const tint = color ? { color } : {}

      return [
        <Button
          key={`row-${id}`}
          plain
          onPress={async () => {
            await update($, expanded, open => (open === id ? null : id))
            toast($, await press())
          }}
        >
          <Text {...tint} dimColor={!(isBright && color)}>
            {prefix}
          </Text>
          {badge ? (
            <Text bold inverse {...tint}>
              {badge}
            </Text>
          ) : null}
          {isBright ? (
            <Text bold color={(badge && color) || TITLE_COLOR}>
              {text}
            </Text>
          ) : (
            <Text dimColor>{text}</Text>
          )}
        </Button>,
        ...(isShown ? [detail()] : []),
        ...(note && !isShown ? [<Text dimColor>{truncate(' '.repeat(prefix.length) + note, width)}</Text>] : []),
      ]
    }
    const group = (heading: RenderElement, rows: PaneRow[], isFolded = false) =>
      rows.length === 0 ? [] : [heading, ...(isFolded ? [] : rows.flatMap(drawRow))]

    const messageDetail = ({ id, text, state, waitsOn, replies }: Message) => (
      <Box flexDirection="column" paddingLeft={2} marginBottom={1}>
        {state === 'later' || replies.length === 0 ? <Markdown text={text} /> : null}
        {replies.map(reply => (
          <Box marginTop={1}>
            <Markdown text={reply.text} />
          </Box>
        ))}
        {state === 'later' ? <Text dimColor>Waits on: {waitsOn}</Text> : null}
        {state === 'later' ? (
          <Button key={`dismiss-${id}`} label="Dismiss: no answer needed" plain onPress={() => void changeMessages($, current => dismiss(current, id))} />
        ) : null}
      </Box>
    )
    const messageRow = (message: Message): PaneRow => {
      const { id, text, state, replies } = message
      const isLater = state === 'later'

      return {
        id,
        mark: isLater ? MARKS.later : replies.length > 0 ? MARKS.reply : MARKS.none,
        title: firstLine(text),
        isBright: isLater || replies.some(({ isRead }) => !isRead),
        color: REPLY_COLOR,
        note: isLater ? laterNote(message, now) : null,
        press: () => jumpToMessage($, message),
        detail: () => messageDetail(message),
      }
    }
    const newestFirst = [...asked].reverse()
    const isLater = ({ state }: Message) => state === 'later'
    const messageRows = [...newestFirst.filter(isLater), ...newestFirst.filter(message => !isLater(message))].map(messageRow)
    const replied = asked.filter(({ replies }) => replies.length > 0)

    const decisionDetail = (decision: Decision) => (
      <Box flexDirection="column" paddingLeft={2} marginBottom={1}>
        {decision.stop ? <Text color="yellow">{clauseText(decision)}</Text> : null}
        {decision.status === 'open' ? (
          <Markdown text={decision.body} />
        ) : (
          <Text>
            {decision.status === 'ruled' ? 'Ruling' : 'Reason'}: {decision.ruling ?? '(none given)'}
          </Text>
        )}
        {decision.status === 'open'
          ? decision.options.map(option => {
              const name = optionName(decision, option.key)
              const isRecommended = option.key === decision.recommendation

              // A Box inside the Button makes it a card, so the label wraps under itself, not under the option name.
              return (
                <Button
                  key={`option-${decision.id}-${option.key}`}
                  label={`${name} ${option.label}${isRecommended ? ' ←' : ''}`}
                  plain
                  onPress={() => void $.prompt.fill({ text: `${name} `, mode: 'insert' })}
                >
                  <Box flexDirection="row" gap={1}>
                    <Box flexShrink={0}>
                      <Text bold>{name}</Text>
                    </Box>
                    <Box flexShrink={1}>
                      <Text wrap="wrap">
                        {option.label}
                        {isRecommended ? <Text color="green"> ←</Text> : ''}
                      </Text>
                    </Box>
                  </Box>
                </Button>
              )
            })
          : null}
        {decision.mentions.length > 1 ? (
          <Button
            key={`raised-${decision.id}`}
            label="↑ where it was first raised"
            plain
            dimColor
            onPress={async () => toast($, await jump($, decision, 'raised'))}
          />
        ) : null}
      </Box>
    )

    const decisionRow = (decision: Decision): PaneRow => {
      const isOpen = decision.status === 'open'
      const isUrgent = isOpen && isLive(decision.title)

      return {
        id: decision.id,
        mark: MARKS[decision.status],
        title: isUrgent ? splitTitle(decision.title).text : decision.title,
        isBright: isOpen,
        ...(isUrgent ? { color: LIVE_COLOR, badge: 'LIVE' } : {}),
        press: () => jump($, decision, 'latest'),
        detail: () => decisionDetail(decision),
      }
    }
    const waitingRow = (decision: Decision): PaneRow => {
      const { holds } = splitBody(decision.body)

      return { ...decisionRow(decision), note: holds ? `holds ${holds}` : null }
    }

    const { live, work, nothing, all } = groupDecisions(value.decisions)
    // The ruled and withdrawn groups are folded until a click on either heading shows both.
    const closed = (status: Exclude<Decision['status'], 'open'>, heading: string) => {
      const rows = value.decisions.filter(decision => decision.status === status).map(decisionRow)

      return group(
        <Button
          key={`heading-${status}`}
          label={`${isClosedShown ? '▾' : '▸'} ${heading} · ${rows.length}`}
          plain
          dimColor
          onPress={() => void update($, showClosed, isShown => !isShown)}
        />,
        rows,
        !isClosedShown,
      )
    }

    return (
      <Box flexDirection="column" paddingX={PANE_PAD_X}>
        {value.decisions.length > 0 && all.length === 0 ? <Text dimColor>No open decisions.</Text> : null}
        {group(<Text bold color={LIVE_COLOR}>Live in production · {live.length}</Text>, live.map(waitingRow))}
        {group(<Text dimColor>Work waits · {work.length}</Text>, work.map(waitingRow))}
        {group(<Text dimColor>Nothing waits · {nothing.length}</Text>, nothing.map(decisionRow))}
        {closed('ruled', 'Ruled')}
        {closed('withdrawn', 'Withdrawn')}
        {group(
          <Text dimColor>
            Replies · {replied.length} of {plural(asked.length, 'message')}
          </Text>,
          messageRows,
        )}
      </Box>
    )
  })
}
