import { atom, update } from 'claude-code'
import type { EngineInterface, RenderElement } from 'claude-code'

import { isNothing } from '../log/contract.ts'
import type { Act, Acts, LookList } from '../types'
import { normaliseActId, openActs, reasonWords } from './acts'
import type { ActRequest } from './acts'
import { LIVE_COLOR, MARKS, TITLE_COLOR } from './constants'
import { readLook } from './lookStore'
import { isDrained, lookFacts, unreadCount } from './looks'
import { jump, toast } from './navigation'
import { ageText } from './sameWork'
import { truncate } from './text'

// The engine reads an atom only from a const of the file that uses it.
const expanded = atom({ plugin: 'decisions', key: 'expanded' } as const, null)

type Ui = ReturnType<EngineInterface['ui']['resolve']>
// `shown`: the ID of the row that the pane shows in full.
type Pane = { shown: string | null; width: number; now: number }

function toggle($: EngineInterface, id: string) {
  return update($, expanded, current => (current === id ? null : id))
}

type Row = { id: string; mark: string; title: string; note: string; isRed: boolean; onPress: () => Promise<void> }

// One line for the title and one for its note, then the full text of the row that is open.
const rowWithDetail = ({ Box, Button, Text }: Ui, { shown, width }: Pane, row: Row, detail: () => RenderElement[]) => {
  const prefix = `${row.mark} ${row.id}  `
  const color = row.isRed ? LIVE_COLOR : TITLE_COLOR

  return [
    <Button key={`row-${row.id}`} plain onPress={row.onPress}>
      <Text dimColor>{prefix}</Text>
      <Text bold color={color}>
        {truncate(row.title.replace(/\s+/g, ' '), width - prefix.length)}
      </Text>
    </Button>,
    ...(row.note ? [<Text dimColor>{truncate(`${' '.repeat(prefix.length)}${row.note}`, width)}</Text>] : []),
    ...(shown === row.id
      ? [
          <Box flexDirection="column" paddingLeft={2} marginBottom={1}>
            {detail()}
          </Box>,
        ]
      : []),
  ]
}

function fillButton($: EngineInterface, { Button }: Ui, id: string, label: string, text: string) {
  return <Button key={`answer-${id}`} label={label} plain onPress={() => void $.prompt.fill({ text, mode: 'insert' })} />
}

// A line that the person read leaves the list when they close it.
const shownLooks = ({ lines }: LookList, shown: string | null) => lines.filter(({ id, isRead }) => !isRead || id === shown)

export function lookSection($: EngineInterface, ui: Ui, pane: Pane, list: LookList): RenderElement[] {
  const { Text } = ui
  const lines = shownLooks(list, pane.shown)
  if (lines.length + list.hidden === 0) return []
  const rows = lines.flatMap(line => {
    const { id, did, alarm, session, at } = line
    const row: Row = {
      id,
      mark: MARKS.look,
      title: did,
      note: `${alarm ? `${alarm} · ` : ''}${session} · ${ageText(pane.now - at)} ago`,
      isRed: alarm !== undefined,
      onPress: async () => {
        await toggle($, id)
        await readLook($, id)
      },
    }

    return rowWithDetail(ui, pane, row, () => [
      <Text>{did}</Text>,
      ...lookFacts(line, list.epic).map(([name, value]) => (
        <Text>
          <Text dimColor>{name}:</Text> {value}
        </Text>
      )),
      fillButton($, ui, id, `↵ answer ${id}`, `${id}: `),
    ])
  })
  const more = list.hidden > 0 ? [<Text dimColor>{list.hidden} older {isDrained(list) ? 'to load from the log.' : 'not shown until you read these.'}</Text>] : []

  return [<Text dimColor>Look · {unreadCount(list)}</Text>, ...rows, ...more]
}

export function yoursSection($: EngineInterface, ui: Ui, pane: Pane, acts: Acts): RenderElement[] {
  const { Text } = ui
  const open = openActs(acts)
  if (open.length === 0) return []
  const rows = open.flatMap(act => {
    const { id, title, step, holds, only } = act
    const row: Row = {
      id,
      mark: MARKS.yours,
      title,
      note: isNothing(holds) ? '' : `holds ${holds}`,
      isRed: false,
      onPress: async () => {
        await toggle($, id)
        toast($, await jump($, act, 'latest'))
      },
    }

    return rowWithDetail(ui, pane, row, () => [
      <Text>{title}</Text>,
      <Text bold>{step}</Text>,
      <Text dimColor>
        {reasonWords(only)}. Holds: {holds}
      </Text>,
      fillButton($, ui, id, `↵ ${id} done`, `${id} done `),
    ])
  })

  return [<Text dimColor>Yours · {open.length}</Text>, ...rows]
}

// The transcript rows of a yours or a yours-done call. An act has no ID here before the call ends, or 7 days after it
// closed.
export function actRows({ Box, Text }: Ui, { action, items }: ActRequest, { items: acts }: Acts, call: string): RenderElement {
  const text = (value: unknown) => String(value ?? '')
  const listed = (item: ActRequest['items'][number]) => {
    const act = acts.find(({ mentions, only, step }) => mentions.includes(call) && only === item.only && step === text(item.step).trim())

    return (
      <Box flexDirection="column" marginBottom={1}>
        <Text bold>
          {[MARKS.yours, act?.id, 'yours'].filter(Boolean).join(' ')}  {text(item.title)}
        </Text>
        <Text>{'  '}{text(item.step)}</Text>
        <Text dimColor>
          {'  '}Holds: {text(item.holds)}
        </Text>
      </Box>
    )
  }
  const closed = ({ id: raw, outcome }: ActRequest['items'][number]) => {
    const id = normaliseActId(raw) ?? '?'
    const act: Act | undefined = acts.find(candidate => candidate.id === id)
    const isDropped = (act?.closed?.outcome ?? outcome) === 'dropped'

    return (
      <Text>
        <Text bold>
          {isDropped ? MARKS.withdrawn : MARKS.yoursDone} {id} {isDropped ? 'dropped' : 'done'}
        </Text>
        {act ? `: ${act.title}` : ''}
      </Text>
    )
  }

  return <Box flexDirection="column">{items.map(action === 'yours' ? listed : closed)}</Box>
}

// What the band shows after the stops.
export function bandButtons({ Button, Text }: Ui, looks: LookList, acts: Acts, open: () => void): RenderElement[] {
  const counts = [
    { key: 'band-look', count: unreadCount(looks), text: `${MARKS.look} ${unreadCount(looks)} look` },
    { key: 'band-yours', count: openActs(acts).length, text: `${MARKS.yours} ${openActs(acts).length} yours` },
  ]

  return counts
    .filter(({ count }) => count > 0)
    .map(({ key, text }) => (
      <Button key={key} plain onPress={open}>
        <Text>{text}</Text>
      </Button>
    ))
}
