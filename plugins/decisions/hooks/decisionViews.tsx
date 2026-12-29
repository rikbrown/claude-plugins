import { atom, read, update } from 'claude-code'
import type { On, RenderElement } from 'claude-code'

import { holdsLine, isLive, isLook, isStop, normaliseLineId, plural, splitBody, splitTitle } from '../log/contract.ts'
import type { Decision, DecisionOption, LogLine, Reply } from '../types'
import { EMPTY_ACTS, openActs } from './acts'
import { cardText } from './cardText'
import { LIVE_COLOR, MARKS, PANE, REPLY_COLOR, TITLE_COLOR } from './constants'
import { TOOL } from './decisionHooks'
import { EMPTY_LEDGER, clauseText, groupDecisions, normaliseId, openInOrder, optionName, parseRequest, recommendationText } from './ledger'
import { actRows, bandButtons, lookSection, yoursSection } from './lookViews'
import { EMPTY_LOOKS, unreadCount } from './looks'
import { jump, jumpToReply, openPane, show, showReplies, toast } from './navigation'
import { EMPTY_REPLIES, replyTitle } from './replies'
import { truncate } from './text'

const PANE_PAD_X = 1
// The fields of a call that the tool took: it denies any other type, and a denied call has no card.
type CardItem = { [field in 'id' | 'title' | 'body' | 'recommendation' | 'ruling' | 'stop' | 'because' | 'page' | 'holds']?: string } & {
  options?: DecisionOption[]
  live?: boolean
}

// The engine reads an atom only from a const of the file that uses it.
const ledger = atom({ plugin: 'decisions', key: 'ledger' } as const, EMPTY_LEDGER)
const acts = atom({ plugin: 'decisions', key: 'acts' } as const, EMPTY_ACTS)
const looks = atom({ plugin: 'decisions', key: 'looks' } as const, EMPTY_LOOKS)
const replies = atom({ plugin: 'decisions', key: 'replies' } as const, EMPTY_REPLIES)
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
    if (request.action === 'yours' || request.action === 'yours-done') {
      return actRows($.ui.resolve(e), request, await read($, acts), e.props.tool_use_id)
    }
    const value = await read($, ledger)
    const raised = value.decisions.filter(decision => decision.mentions[0] === e.props.tool_use_id)

    const card = (item: CardItem, index: number) => {
      const id = request.action === 'raise' ? (raised[index]?.id ?? 'D…') : (normaliseId(item.id ?? '') ?? normaliseLineId(item.id ?? '') ?? '?')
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
    const [value, seen, yours, answers] = await Promise.all([read($, ledger), read($, looks), read($, acts), read($, replies)])
    const open = openInOrder(value)
    const unread = answers.items.filter(reply => !reply.isRead)
    if (e.props.hasSurvey || open.length + unreadCount(seen) + openActs(yours).length + unread.length === 0) return next(e)
    const ui = $.ui.resolve(e)
    const { Box, Button, Text } = ui
    const others = bandButtons(ui, seen, yours, () => void openPane($, true))
    if (unread.length > 0) {
      others.push(
        <Button key="band-unread" plain onPress={() => void showReplies($)}>
          <Text color={REPLY_COLOR}>
            {MARKS.reply} {unread.length} unread
          </Text>
        </Button>,
      )
    }

    return (
      <Box flexDirection="row" gap={1}>
        {open.length > 0 ? <Text dimColor>{MARKS.open} {plural(open.length, 'stop')}</Text> : null}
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
        {others.flatMap((button, index) => (open.length + index > 0 ? [<Text dimColor>·</Text>, button] : [button]))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Markdown, Text } = ui
    const [value, seen, yours, answers, shown, isClosedShown] = await Promise.all([
      read($, ledger),
      read($, looks),
      read($, acts),
      read($, replies),
      read($, expanded),
      read($, showClosed),
    ])
    const width = Math.max(10, e.props.bodyColumns - 2 * PANE_PAD_X)
    const pane = { shown, width, now: await $.clock.now() }
    const lists = [...lookSection($, ui, pane, seen), ...yoursSection($, ui, pane, yours)]
    if (value.decisions.length + lists.length + answers.items.length === 0) {
      return (
        <Box paddingX={PANE_PAD_X}>
          <Text dimColor>No decisions in this worktree and no replies in this session.</Text>
        </Box>
      )
    }

    // A click scrolls the transcript to the reply's row, and shows or hides its full text here.
    const replyRow = (reply: Reply) => {
      const prefix = `${MARKS.reply} ${reply.id}  `
      const title = truncate(replyTitle(reply), width - prefix.length)

      return (
        <Button
          key={`row-${reply.id}`}
          plain
          onPress={async () => {
            await update($, expanded, id => (id === reply.id ? null : reply.id))
            toast($, await jumpToReply($, reply))
          }}
        >
          <Text color={REPLY_COLOR} dimColor={reply.isRead}>
            {prefix}
          </Text>
          {reply.isRead ? (
            <Text dimColor>{title}</Text>
          ) : (
            <Text bold color={TITLE_COLOR}>
              {title}
            </Text>
          )}
        </Button>
      )
    }
    const replyDetail = (reply: Reply): RenderElement => (
      <Box flexDirection="column" paddingLeft={2} marginBottom={1}>
        <Markdown text={reply.text} />
      </Box>
    )
    const newestFirst = [...answers.items].reverse()
    const replySection =
      newestFirst.length === 0
        ? []
        : [
            <Text dimColor>Replies · {newestFirst.length}</Text>,
            ...newestFirst.flatMap(reply => [replyRow(reply), ...(shown === reply.id ? [replyDetail(reply)] : [])]),
          ]

    const detail = (decision: Decision): RenderElement => (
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

    // A click scrolls the transcript to the decision's latest row, and shows or hides its full text here.
    const row = (decision: Decision) => {
      const prefix = `${MARKS[decision.status]} ${decision.id}  `
      const isUrgent = decision.status === 'open' && isLive(decision.title)
      const badge = isUrgent ? 'LIVE' : ''
      const title = truncate(isUrgent ? ` ${splitTitle(decision.title).text}` : decision.title, width - prefix.length - badge.length)

      return (
        <Button
          key={`row-${decision.id}`}
          plain
          onPress={async () => {
            await update($, expanded, id => (id === decision.id ? null : decision.id))
            toast($, await jump($, decision, 'latest'))
          }}
        >
          <Text dimColor={!isUrgent} color={isUrgent ? LIVE_COLOR : undefined}>
            {prefix}
          </Text>
          {isUrgent ? (
            <Text bold inverse color={LIVE_COLOR}>
              {badge}
            </Text>
          ) : null}
          {decision.status === 'open' ? (
            <Text bold color={isUrgent ? LIVE_COLOR : TITLE_COLOR}>
              {title}
            </Text>
          ) : (
            <Text dimColor>{title}</Text>
          )}
        </Button>
      )
    }

    const rowsWithDetail = (rows: Decision[]) =>
      rows.flatMap(decision => [row(decision), ...(shown === decision.id ? [detail(decision)] : [])])

    // The full text of a card ends with what it holds, so only a closed row has this line.
    const holdsRow = (decision: Decision) => {
      const { holds } = splitBody(decision.body)
      const indent = ' '.repeat(`${MARKS.open} ${decision.id}  `.length)

      return !holds || shown === decision.id ? [] : [<Text dimColor>{truncate(`${indent}holds ${holds}`, width)}</Text>]
    }
    const { live, work, nothing, all } = groupDecisions(value.decisions)
    const openGroup = (heading: RenderElement, rows: Decision[], isHoldsShown: boolean) =>
      rows.length === 0
        ? []
        : [heading, ...rows.flatMap(decision => [...rowsWithDetail([decision]), ...(isHoldsShown ? holdsRow(decision) : [])])]
    // The ruled and withdrawn sections are hidden until a click on either heading shows both.
    const closed = (status: Exclude<Decision['status'], 'open'>, heading: string) => {
      const rows = value.decisions.filter(decision => decision.status === status)
      if (rows.length === 0) return []

      return [
        <Button
          key={`heading-${status}`}
          label={`${isClosedShown ? '▾' : '▸'} ${heading} · ${rows.length}`}
          plain
          dimColor
          onPress={() => void update($, showClosed, isShown => !isShown)}
        />,
        ...(isClosedShown ? rowsWithDetail(rows) : []),
      ]
    }

    return (
      <Box flexDirection="column" paddingX={PANE_PAD_X}>
        {value.decisions.length > 0 && all.length === 0 ? <Text dimColor>No open decisions.</Text> : null}
        {openGroup(<Text bold color={LIVE_COLOR}>Live in production · {live.length}</Text>, live, true)}
        {openGroup(<Text dimColor>Work waits · {work.length}</Text>, work, true)}
        {openGroup(<Text dimColor>Nothing waits · {nothing.length}</Text>, nothing, false)}
        {lists}
        {closed('ruled', 'Ruled')}
        {closed('withdrawn', 'Withdrawn')}
        {replySection}
      </Box>
    )
  })
}
