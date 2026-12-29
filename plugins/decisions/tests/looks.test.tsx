import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, RenderPropsOf } from 'claude-code'

import { EMPTY_LOOKS, markLookRead, mergeLooks, unreadCount } from '../hooks/looks'
import { DESCRIPTION, REPLY_DESCRIPTION } from '../hooks/tools'
import type { Look } from '../types'
import { EPIC, KEY, TOOL, host, missingShare, start } from './host'

const SURFACES = ['terminal', 'desktop'] as const
// Claude Code cuts a longer tool description (2.1.352).
const DESCRIPTION_MAX = 4096
const HOUR_MS = 60 * 60 * 1000

const line = { did: 'Kept the short label', why: 'It fits on a phone', other: 'The long label', undo: 'Revert #12', ref: '#12', kind: 'naming', visible: false }
const look = (number: number, fields: Partial<Look> = {}): Look => ({
  id: `L${number}`,
  at: 1_000 - 3 * HOUR_MS,
  session: 'builder',
  did: `Choice ${number}`,
  why: 'A reason',
  other: 'The other way',
  undo: `Revert #${number}`,
  ref: `#${number}`,
  ...fields,
})
const stored = { [KEY]: { next: 1, decisions: [], epic: EPIC, pending: [] } }

const quiet = (on: On) => {
  on('ui.scroll', () => ({ value: {} }) as never)
  on('ui.toast', () => ({ value: undefined }))
}
const paneOf = ($: Engine, surface: (typeof SURFACES)[number]) =>
  $.ui.mount({
    plugin: 'decisions',
    surface,
    component: 'Pane',
    requestId: 'decisions',
    props: { title: 'Decisions', isFocused: false, bodyColumns: 60, placement: 'dock' } as unknown as RenderPropsOf['Pane'],
  })
const bandOf = ($: Engine, surface: (typeof SURFACES)[number]) =>
  $.ui.mount({ plugin: 'decisions', surface, component: 'AbovePrompt', props: { hasSurvey: false } as unknown as RenderPropsOf['AbovePrompt'] })

test('the model gets the full description of each tool', () => {
  for (const text of [DESCRIPTION, REPLY_DESCRIPTION]) expect(text.length).toBeLessThanOrEqual(DESCRIPTION_MAX)
})

test('mergeLooks keeps a line read that the person read while the log was read', () => {
  const first = mergeLooks({ ...EMPTY_LOOKS, epic: EPIC }, { count: 5, lines: [look(3), look(2)] })
  expect(unreadCount(first)).toBe(5)
  const read = markLookRead(first, 'L3')
  const second = mergeLooks(read, { count: 6, lines: [look(4), look(3), look(2)] })
  expect(second.lines.map(({ id, isRead }) => [id, isRead])).toEqual([['L4', false], ['L3', true], ['L2', false]])
  expect(second.hidden).toBe(3)
  expect(mergeLooks(second, { count: 0, lines: [] }).lines.map(({ id }) => id)).toEqual(['L3'])
})

test('the result of a look line says that it is no question, and a look on a raise is refused', async ($, on) => {
  const { commands } = host(on)
  await start($)
  const { result } = await $.tool.call({ tool: TOOL, action: 'log', epic: EPIC, items: [{ ...line, look: true }, line] })
  expect(result).toEqual(expect.stringMatching(/^Logged 2 lines in shop\/previews\. L14: the person sees it now as a finished choice, not as a question\. Do not wait for an answer/))
  expect(commands[0]!.entries.map(({ record }) => 'look' in record)).toEqual([true, false])
  const asked = await $.tool.call({ tool: TOOL, action: 'log', items: [{ ...line, look: true, did: 'Keep it?' }] })
  expect(asked.deny).toEqual(expect.stringMatching(/^Not logged\. Item 1: did of a look line says what you did/))
  const raised = await $.tool.call({
    tool: TOOL,
    action: 'raise',
    items: [{ title: 'Send it', body: 'Text', stop: 'c', because: 'It sends a message.', holds: 'nothing', look: true }],
  })
  expect(raised.deny).toEqual(expect.stringMatching(/Item 1: look goes with a log line[^]*Where each thing goes:/))
  expect(commands.length).toBe(1)
})

test('the band counts the unread look lines of the epic, and a click in the pane shows one and marks it read', async ($, on) => {
  const { clock, lookRuns } = host(on, { stored, looks: () => ({ count: 4, lines: [look(9, { alarm: 'drift' }), look(8)] }) })
  quiet(on)
  const filled: string[] = []
  on('prompt.fill', (_$, e) => {
    filled.push(e.text)

    return { isFilled: true }
  })
  await start($)
  await clock.advance(0)
  expect(lookRuns).toEqual([`looks ${EPIC}`])
  for (const surface of SURFACES) {
    const band = await bandOf($, surface)
    expect(await band.find({ text: surface === 'terminal' ? /4 look/ : /3 look/ })).toBeTruthy()
    await band.unmount()
    const id = surface === 'terminal' ? 'L9' : 'L8'
    const pane = await paneOf($, surface)
    expect(await pane.find({ text: /2 older look lines not shown/ })).toBeTruthy()
    expect(await pane.find({ text: /builder · 3 hours ago/ })).toBeTruthy()
    expect(await pane.find({ text: /The other way/ })).toBeUndefined()
    await pane.press({ key: `row-${id}` })
    expect(await pane.find({ text: /The other way/ })).toBeTruthy()
    await pane.press({ key: `answer-${id}` })
    await clock.advance(0)
    await pane.press({ key: `row-${id}` })
    expect(await pane.find({ key: `row-${id}` })).toBeUndefined()
    await pane.unmount()
  }
  expect(filled).toEqual(['L9: ', 'L8: '])
  // The last one loads the 2 older lines.
  expect(lookRuns.slice(0, 4)).toEqual([`looks ${EPIC}`, `read ${EPIC} L9`, `read ${EPIC} L8`, `looks ${EPIC}`])
})

test('no prompt waits for the log, and it is read once a minute, or at once after a look line or a ruling', async ($, on) => {
  const { clock, lookRuns } = host(on, { stored, looks: () => new Promise(() => undefined) })
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  await start($)
  await clock.advance(0)
  const prompt = async () => {
    await $.prompt.submit({ text: 'Go on', origin: { kind: 'composer' } } as never)
    await clock.advance(0)
  }
  await prompt()
  await prompt()
  expect(lookRuns.length).toBe(1)
  await clock.advance(60_000)
  await prompt()
  expect(lookRuns.length).toBe(2)
  await $.tool.call({ tool: TOOL, action: 'log', items: [line] })
  await clock.advance(0)
  expect(lookRuns.length).toBe(2)
  await $.tool.call({ tool: TOOL, action: 'log', items: [{ ...line, look: true }] })
  await clock.advance(0)
  expect(lookRuns.length).toBe(3)
  await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'L14', ruling: 'undo it' }] })
  await clock.advance(0)
  expect(lookRuns.length).toBe(4)
})

test('an answer for the epic before the last one is dropped', async ($, on) => {
  let give: (answer: { count: number; lines: Look[] }) => void = () => undefined
  const slow = new Promise<{ count: number; lines: Look[] }>(resolve => {
    give = resolve
  })
  const { clock } = host(on, { stored, looks: epic => (epic === EPIC ? slow : { count: 1, lines: [look(2, { did: 'Of the new epic' })] }) })
  await start($)
  await clock.advance(0)
  await $.tool.call({ tool: TOOL, action: 'log', epic: 'shop/other', items: [{ ...line, look: true }] })
  await clock.advance(0)
  give({ count: 1, lines: [look(1, { did: 'Of the old epic' })] })
  await clock.advance(0)
  const pane = await paneOf($, 'terminal')
  expect(await pane.find({ text: /Of the new epic/ })).toBeTruthy()
  expect(await pane.find({ text: /Of the old epic/ })).toBeUndefined()
})

test('a log that does not answer keeps the lines, and a read mark that it lost is sent again', async ($, on) => {
  let isMissing = false
  const { clock, lookRuns } = host(on, { stored, looks: () => (isMissing ? missingShare() : { count: 1, lines: [look(8)] }) })
  quiet(on)
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  await start($)
  await clock.advance(0)
  isMissing = true
  await clock.advance(60_000)
  await $.prompt.submit({ text: 'Go on', origin: { kind: 'composer' } } as never)
  await clock.advance(0)
  const pane = await paneOf($, 'terminal')
  await pane.press({ key: 'row-L8' })
  await clock.advance(0)
  isMissing = false
  await clock.advance(60_000)
  await $.prompt.submit({ text: 'Go on', origin: { kind: 'composer' } } as never)
  await clock.advance(0)
  expect(lookRuns).toEqual([`looks ${EPIC}`, `looks ${EPIC}`, `read ${EPIC} L8`, `looks ${EPIC}`, `read ${EPIC} L8`])
  const band = await bandOf($, 'terminal')
  expect(await band.find({ key: 'band-look' })).toBeUndefined()
})

test('of two reads that start in one millisecond, the later one counts', async ($, on) => {
  const answers: ((found: { count: number; lines: Look[] }) => void)[] = []
  const { clock } = host(on, { stored, looks: () => new Promise(resolve => answers.push(resolve)) })
  await start($)
  await clock.advance(0)
  await $.tool.call({ tool: TOOL, action: 'log', items: [{ ...line, look: true }] })
  await clock.advance(0)
  expect(answers.length).toBe(2)
  answers[1]!({ count: 1, lines: [look(14)] })
  await clock.advance(0)
  answers[0]!({ count: 0, lines: [] })
  await clock.advance(0)
  const band = await bandOf($, 'terminal')
  expect(await band.find({ text: /1 look/ })).toBeTruthy()
})

test('the last line that the pane has loads the older ones, and the pane stays while there are more', async ($, on) => {
  const read = new Set<string>()
  const all = [3, 2, 1]
  const closed: string[] = []
  const { clock, lookRuns } = host(on, {
    stored,
    looks: () => {
      for (const run of lookRuns) if (run.startsWith('read')) read.add(run.split(' ').at(-1)!)
      const unread = all.filter(number => !read.has(`L${number}`))

      return { count: unread.length, lines: unread.slice(0, 1).map(number => look(number)) }
    },
  })
  quiet(on)
  on('ui.panes', () => ({ value: [{ id: 'decisions', title: 'Decisions', isShown: true, isFocused: false, isPlaced: true }] }))
  on('ui.close', (_$, e) => {
    closed.push(e.id)

    return { value: undefined }
  })
  await start($)
  await clock.advance(0)
  await $.tool.call({ tool: TOOL, action: 'raise', items: [{ title: 'Send it', body: 'Text', stop: 'c', because: 'It sends a message.', holds: 'nothing' }] })
  const pane = await paneOf($, 'terminal')
  await pane.press({ key: 'row-L3' })
  await pane.press({ key: 'row-L3' })
  expect(await pane.find({ text: /2 older look lines to load from the log\./ })).toBeTruthy()
  await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'D1', ruling: 'Yes' }] })
  expect(closed).toEqual([])
  await clock.advance(0)
  expect(lookRuns).toEqual([`looks ${EPIC}`, `read ${EPIC} L3`, `looks ${EPIC}`])
  expect(await pane.find({ key: 'row-L2' })).toBeTruthy()
  expect(await pane.find({ text: /1 older look line not shown/ })).toBeTruthy()
})

test('a ruling that the log did not take reads no look lines', async ($, on) => {
  const { clock, lookRuns } = host(on, { stored, answer: missingShare })
  await start($)
  await clock.advance(0)
  await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'L14', ruling: 'undo it' }] })
  await clock.advance(0)
  expect(lookRuns).toEqual([`looks ${EPIC}`])
})

test('/decisions L8 gives the line in full when the terminal is too narrow for the pane', async ($, on) => {
  const { clock } = host(on, { stored, isNarrow: true, looks: () => ({ count: 1, lines: [look(8)] }) })
  quiet(on)
  await start($)
  await clock.advance(0)
  const { text } = (await $.command.run({ command: 'decisions', args: 'L8' } as never)) as { text?: string }
  expect(text).toBe('L8: Choice 8\nWhy: A reason\nNot taken: The other way\nUndo: Revert #8\nReference: #8\nEpic: shop/previews')
})

test('/decisions L8 shows the line in the pane and marks it read', async ($, on) => {
  const { clock, lookRuns, opened } = host(on, { stored, looks: () => ({ count: 1, lines: [look(8)] }) })
  await start($)
  await clock.advance(0)
  const run = (args: string) => $.command.run({ command: 'decisions', args } as never)
  expect(((await run('l8')) as { text?: string }).text).toBe('L8: Choice 8')
  await clock.advance(0)
  expect(opened).toEqual(['decisions'])
  expect(lookRuns.at(-1)).toBe(`read ${EPIC} L8`)
  expect(((await run('L7')) as { text?: string }).text).toBe('L7 is not among the unread look lines of this epic.')
})

test('the transcript draws a look line bright and names it', async ($, on) => {
  host(on)
  await start($)
  for (const surface of SURFACES) {
    const row = await $.ui.mount({
      plugin: 'decisions',
      surface,
      component: 'ToolUse',
      requestId: 'row-1',
      props: { tool_use_id: 'row-1', tool: TOOL, input: { action: 'log', items: [{ ...line, look: true }, { ...line, did: 'Another' }] }, isRunning: false, isErrored: false, isInterrupted: false } as unknown as RenderPropsOf['ToolUse'],
    })
    expect(await row.find({ text: /look {2}Kept the short label/ })).toBeTruthy()
    expect(await row.find({ text: /logged {2}Another/ })).toBeTruthy()
  }
})
