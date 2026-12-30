import { atom, read, update } from 'claude-code'
import type { On, RenderElement } from 'claude-code'

import { holdsLine, isLive, isLook, isStop, parseLineId, plural, splitBody, splitTitle } from '../log/contract.ts'
import type { Decision, DecisionOption, LogLine, Message } from '../types'
import { EMPTY_ACTS, openActs } from './acts'
import { CELL_GAP, cellRow, separated, widthOf } from './band'
import type { Cell } from './band'
import { cardText } from './cardText'
import { LIVE_COLOR, MARKS, PANE, REPLY_COLOR, TITLE_COLOR } from './constants'
import { TOOL } from './decisionHooks'
import { clauseText, groupDecisions, openInOrder, optionName, parseDecisionId, parseRequest, recommendationText } from './ledger'
import { readLedger } from './ledgerStore'
import { actRows, bandButtons, lookRows, yoursRows } from './lookViews'
import { EMPTY_LOOKS, isDrained, unreadCount } from './looks'
import { changeMessages, readMessages } from './messageStore'
import { jump, jumpToMessage, openPane, readExpanded, show, showReplies, toast, toggleExpanded } from './navigation'
import { EMPTY_PAGES } from './pages'
import { linkCells, linkRows, pageGroup } from './pageViews'
import { answerable, answersOf, dismiss, firstLine, laterNote, statusOf } from './replies'
import { truncate } from './text'

const PANE_PAD_X = 1
// The fields of a call that the tool took: it denies any other type, and a denied call has no card.
type CardItem = { [field in 'id' | 'title' | 'body' | 'recommendation' | 'ruling' | 'stop' | 'because' | 'page' | 'holds']?: string } & {
  options?: DecisionOption[]
  live?: boolean
}

// A row of the pane. `badge`: a word on `color` before the title. `note`: a line below the row while `detail` is hidden.
// `press`: jumps to its row in the transcript, and returns what went wrong.
export type PaneRow = {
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
const acts = atom({ plugin: 'decisions', key: 'acts' } as const, EMPTY_ACTS)
const looks = atom({ plugin: 'decisions', key: 'looks' } as const, EMPTY_LOOKS)
const pages = atom({ plugin: 'decisions', key: 'pages' } as const, EMPTY_PAGES)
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
          {request.items.map(item => {
            const isSeen = isLook(item as Pick<LogLine, 'look' | 'alarm'>)

            return (
              <Text dimColor={!isSeen}>
                {isSeen ? `${MARKS.look} look` : '· logged'}  {String(item.did ?? '')}  {String(item.ref ?? '')}
              </Text>
            )
          })}
        </Box>
      )
    }
    if (request.action === 'link') return linkRows($.ui.resolve(e), request.items)
    if (request.action === 'yours' || request.action === 'yours-done') {
      return actRows($.ui.resolve(e), request, await read($, acts), e.props.tool_use_id)
    }
    const value = await readLedger($)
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
    const [value, seen, yours, linked, messages] = await Promise.all([
      readLedger($),
      read($, looks),
      read($, acts),
      read($, pages),
      readMessages($),
    ])
    const open = openInOrder(value)
    const unread = answersOf(messages).filter(answer => !answer.isRead)
    if (e.props.hasSurvey) return next(e)
    const ui = $.ui.resolve(e)
    const { Box, Button, Text } = ui
    const openIt = () => void openPane($, true)
    const others = bandButtons(ui, seen, yours, openIt)
    if (unread.length > 0) {
      const text = `${MARKS.reply} ${unread.length} unread`
      others.push({
        text,
        element: (
          <Button key="band-unread" plain onPress={() => void showReplies($)}>
            <Text color={REPLY_COLOR}>{text}</Text>
          </Button>
        ),
      })
    }
    const stops = open.map((decision): Cell => {
      const press = () => void show($, decision)
      const { id } = decision
      if (!isLive(decision.title)) return { text: id, element: <Button key={`band-${id}`} label={id} plain onPress={press} /> }
      const text = `LIVE ${id}`

      return {
        text,
        element: (
          <Button key={`band-${id}`} plain onPress={press}>
            <Text bold inverse color={LIVE_COLOR}>
              {text}
            </Text>
          </Button>
        ),
      }
    })
    const count = `${MARKS.open} ${plural(open.length, 'stop')}`
    const counts = [
      ...(open.length > 0 ? [{ text: count, element: <Text dimColor>{count}</Text> }, ...stops] : []),
      ...separated(ui, others, open.length > 0),
    ]
    const taken = counts.length > 0 ? widthOf(counts) + CELL_GAP : 0
    const links = linkCells(ui, linked, e.props.bodyColumns - taken, openIt)
    if (counts.length + links.length === 0) return next(e)
    if (links.length === 0) return cellRow(ui, counts)

    return (
      <Box flexDirection="row" justifyContent="space-between" width="100%">
        {cellRow(ui, counts, 0)}
        {cellRow(ui, links)}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Markdown, Text } = ui
    const [value, seen, yours, linked, messages, now, shown, isClosedShown] = await Promise.all([
      readLedger($),
      read($, looks),
      read($, acts),
      read($, pages),
      readMessages($),
      $.clock.now(),
      readExpanded($),
      read($, showClosed),
    ])
    const width = Math.max(10, e.props.bodyColumns - 2 * PANE_PAD_X)
    const asked = answerable(messages)
    const lines = lookRows($, ui, seen, { shown, now })
    const listed = yoursRows($, ui, yours)
    if (value.decisions.length + lines.length + seen.hidden + listed.length + linked.items.length + asked.length === 0) {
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
            await toggleExpanded($, id)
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
        {replies.map((reply, index) => (
          <Box marginTop={index > 0 || state === 'later' ? 1 : 0}>
            <Markdown text={reply.text} />
          </Box>
        ))}
        {state === 'later' ? <Text dimColor>later: {waitsOn}</Text> : null}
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
        ...(isLater || replies.length > 0 ? { color: REPLY_COLOR } : {}),
        note: isLater ? laterNote(message, now) : null,
        press: () => jumpToMessage($, message),
        detail: () => messageDetail(message),
      }
    }
    const newestFirst = [...asked].reverse()
    const isLater = ({ state }: Message) => state === 'later'
    const messageRows = [...newestFirst.filter(isLater), ...newestFirst.filter(message => !isLater(message))].map(messageRow)
    const replied = asked.filter(message => statusOf(message) === 'replied')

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
        {pageGroup(ui, linked, now)}
        {value.decisions.length > 0 && all.length === 0 ? <Text dimColor>No open decisions.</Text> : null}
        {group(<Text bold color={LIVE_COLOR}>Live in production · {live.length}</Text>, live.map(waitingRow))}
        {group(<Text dimColor>Work waits · {work.length}</Text>, work.map(waitingRow))}
        {group(<Text dimColor>Nothing waits · {nothing.length}</Text>, nothing.map(decisionRow))}
        {group(<Text dimColor>Look · {unreadCount(seen)}</Text>, lines)}
        {seen.hidden > 0 ? (
          <Text dimColor>
            {plural(seen.hidden, 'older look line')} {isDrained(seen) ? 'to load from the log.' : 'not shown until you read these.'}
          </Text>
        ) : null}
        {group(<Text dimColor>Yours · {listed.length}</Text>, listed)}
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
