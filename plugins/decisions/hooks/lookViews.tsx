import type { EngineInterface, RenderElement } from 'claude-code'

import { isNothing } from '../log/contract.ts'
import type { Act, Acts, LookList } from '../types'
import { openActs, parseActId, reasonWords } from './acts'
import type { ActRequest } from './acts'
import { LIVE_COLOR, MARKS } from './constants'
import type { PaneRow } from './decisionViews'
import type { Cell } from './pageViews'
import { readLook } from './lookStore'
import { lookFacts, unreadCount } from './looks'
import { jump } from './navigation'
import { ageText } from './text'

type Ui = ReturnType<EngineInterface['ui']['resolve']>

function fillButton($: EngineInterface, { Button }: Ui, id: string, label: string, text: string) {
  return <Button key={`answer-${id}`} label={label} plain onPress={() => void $.prompt.fill({ text, mode: 'insert' })} />
}

const detailBox = ({ Box }: Ui, lines: RenderElement[]) => (
  <Box flexDirection="column" paddingLeft={2} marginBottom={1}>
    {lines}
  </Box>
)

// `shown`: the ID of the row that the pane shows in full. A line that the person read leaves the list when they close it.
export function lookRows($: EngineInterface, ui: Ui, { epic, lines }: LookList, { shown, now }: { shown: string | null; now: number }): PaneRow[] {
  const { Text } = ui

  return lines
    .filter(({ id, isRead }) => !isRead || id === shown)
    .map(line => {
      const { id, did, alarm, session, at } = line
      const note = `${alarm ? `${alarm} · ` : ''}${session} · ${ageText(now - at)} ago`

      return {
        id,
        mark: MARKS.look,
        title: did.replace(/\s+/g, ' '),
        isBright: true,
        ...(alarm ? { color: LIVE_COLOR } : {}),
        note,
        press: async () => {
          await readLook($, id)

          return null
        },
        detail: () =>
          detailBox(ui, [
            <Text>{did}</Text>,
            <Text dimColor>{note}</Text>,
            ...lookFacts(line, epic).map(([name, value]) => (
              <Text>
                <Text dimColor>{name}:</Text> {value}
              </Text>
            )),
            fillButton($, ui, id, `↵ answer ${id}`, `${id}: `),
          ]),
      }
    })
}

export function yoursRows($: EngineInterface, ui: Ui, acts: Acts): PaneRow[] {
  const { Text } = ui

  return openActs(acts).map(act => {
    const { id, title, step, holds, only } = act

    return {
      id,
      mark: MARKS.yours,
      title,
      isBright: true,
      note: isNothing(holds) ? null : `holds ${holds}`,
      press: () => jump($, act, 'latest'),
      detail: () =>
        detailBox(ui, [
          <Text>{title}</Text>,
          <Text bold>{step}</Text>,
          <Text dimColor>
            {reasonWords(only)}. Holds: {holds}
          </Text>,
          fillButton($, ui, id, `↵ ${id} done`, `${id} done `),
        ]),
    }
  })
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
    const id = parseActId(raw) ?? '?'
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
export function bandButtons({ Button, Text }: Ui, looks: LookList, acts: Acts, open: () => void): Cell[] {
  const counts = [
    { key: 'band-look', count: unreadCount(looks), text: `${MARKS.look} ${unreadCount(looks)} look` },
    { key: 'band-yours', count: openActs(acts).length, text: `${MARKS.yours} ${openActs(acts).length} yours` },
  ]

  return counts
    .filter(({ count }) => count > 0)
    .map(({ key, text }) => ({
      text,
      element: (
        <Button key={key} plain onPress={open}>
          <Text>{text}</Text>
        </Button>
      ),
    }))
}
