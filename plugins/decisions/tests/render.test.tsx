import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { RenderPropsOf } from 'claude-code'

import { EPIC, TOOL, host, start } from './host'

const SURFACES = ['terminal', 'desktop'] as const

const decision = (title: string) => ({
  title,
  body: `Why **${title}** matters.\n\n- one\n- two`,
  options: [
    { key: 'a', label: 'Yes' },
    { key: 'b', label: 'No' },
  ],
  recommendation: 'a',
  holds: 'nothing',
  stop: 'c',
  because: `${title} sends a message to a vendor.`,
})

test('the pane, the band and the tool row draw on each surface', async ($, on) => {
  host(on)

  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [decision('One'), decision('Two')] })

  for (const surface of SURFACES) {
    const pane = await $.ui.mount({
      plugin: 'decisions',
      surface,
      component: 'Pane',
      requestId: 'decisions',
      props: { title: 'Decisions', isFocused: false, bodyColumns: 60, placement: 'dock' } as unknown as RenderPropsOf['Pane'],
    })
    expect(await pane.find({ key: 'row-D1' })).toBeTruthy()

    const band = await $.ui.mount({
      plugin: 'decisions',
      surface,
      component: 'AbovePrompt',
      props: { hasSurvey: false } as unknown as RenderPropsOf['AbovePrompt'],
    })
    expect(await band.find({ key: 'band-D2' })).toBeTruthy()

    await $.ui.mount({
      plugin: 'decisions',
      surface,
      component: 'ToolUse',
      requestId: 'row-1',
      props: {
        tool_use_id: 'row-1',
        tool: TOOL,
        input: { action: 'raise', epic: EPIC, items: [decision('One')] },
        isRunning: false,
        isErrored: false,
        isInterrupted: false,
      } as unknown as RenderPropsOf['ToolUse'],
    })
  }
})

test('the pane hides ruled decisions until the Ruled heading is clicked', async ($, on) => {
  host(on)

  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [decision('One'), decision('Two')] })
  await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'D1', ruling: 'D1a' }] })

  const pane = await $.ui.mount({
    plugin: 'decisions',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'decisions',
    props: { title: 'Decisions', isFocused: false, bodyColumns: 60, placement: 'dock' } as unknown as RenderPropsOf['Pane'],
  })
  expect(await pane.find({ key: 'row-D2' })).toBeTruthy()
  expect(await pane.find({ key: 'row-D1' })).toBeUndefined()

  await pane.press({ key: 'heading-ruled' })
  expect(await pane.find({ key: 'row-D1' })).toBeTruthy()
})

test('the pane closes when the last open decision closes', async ($, on) => {
  const closed: string[] = []
  host(on)
  on('ui.panes', () => ({
    value: [{ id: 'decisions', title: 'Decisions', isShown: true, isFocused: false, isPlaced: true }],
  }))
  on('ui.close', (_$, e) => {
    closed.push(e.id)

    return { value: undefined }
  })

  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [decision('One'), decision('Two')] })
  await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'D1', ruling: 'D1a' }] })
  expect(closed).toEqual([])

  await $.tool.call({ tool: TOOL, action: 'withdraw', items: [{ id: 'D2', ruling: 'Not needed' }] })
  expect(closed).toEqual(['decisions'])
})

test('a pane that does not open or close refuses no call', async ($, on) => {
  host(on, { hasPane: false })
  on('ui.panes', () => ({ deny: 'No pane.' }))
  await start($)
  const raised = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [decision('One')] })
  expect(raised.result).toEqual(expect.stringMatching(/^Raised D1/))
  const ruled = await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'D1', ruling: 'D1a' }] })
  expect(ruled.result).toEqual(expect.stringContaining('D1'))
})

test('an open decision draws each option in full, as a button that fills the prompt', async ($, on) => {
  const filled: string[] = []
  const long = 'A long option label that must wrap over several rows of a narrow pane and keep every word of it'
  host(on)
  on('prompt.fill', (_$, e) => {
    filled.push(e.text)

    return { isFilled: true }
  })
  on('ui.scroll', () => ({ value: {} }) as never)
  on('ui.toast', () => ({ value: undefined }))

  await start($)
  await $.tool.call({
    tool: TOOL,
    action: 'raise',
    epic: EPIC,
    items: [{ ...decision('One'), options: [{ key: 'a', label: long }, { key: 'b', label: 'No' }] }],
  })

  for (const surface of SURFACES) {
    const pane = await $.ui.mount({
      plugin: 'decisions',
      surface,
      component: 'Pane',
      requestId: 'decisions',
      props: { title: 'Decisions', isFocused: false, bodyColumns: 30, placement: 'dock' } as unknown as RenderPropsOf['Pane'],
    })
    if (!(await pane.find({ key: 'option-D1-a' }))) await pane.press({ key: 'row-D1' })
    expect(await pane.find({ key: 'option-D1-a' })).toBeTruthy()
    expect(await pane.find({ text: long })).toBeTruthy()
    await pane.press({ key: 'option-D1-a' })
  }
  expect(filled).toEqual(['D1a ', 'D1a '])
})

const paneOf = ($: Engine, surface: (typeof SURFACES)[number], bodyColumns = 60) =>
  $.ui.mount({
    plugin: 'decisions',
    surface,
    component: 'Pane',
    requestId: 'decisions',
    props: { title: 'Decisions', isFocused: false, bodyColumns, placement: 'dock' } as unknown as RenderPropsOf['Pane'],
  })

// The keys and the texts of the drawn nodes that match, in the order of the screen.
const inOrder = async (view: Pick<Awaited<ReturnType<typeof paneOf>>, 'findAll'>, pattern: RegExp) =>
  (await view.findAll({ text: /./ })).flatMap(({ key, text }) => {
    const [, ...groups] = pattern.exec(key ?? text ?? '') ?? []

    return groups.find(group => group !== undefined) ?? []
  })

test('a live card is first and marked in the pane and the band, and each card shows what it holds once', async ($, on) => {
  host(on)
  on('ui.scroll', () => ({ value: {} }) as never)
  on('ui.toast', () => ({ value: undefined }))
  await start($)
  const items = [decision('One'), { ...decision('Two'), holds: '#12' }, { ...decision('Three'), live: true, holds: '#13 and its stack' }]
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [...items, { ...decision('Four'), holds: '#14' }] })
  await $.tool.call({ tool: TOOL, action: 'update', items: [{ id: 'D2', title: 'Changed last' }] })

  for (const surface of SURFACES) {
    const pane = await paneOf($, surface)
    expect(await inOrder(pane, /^(row-D\d)$|^(.*) · \d$/)).toEqual(['Live in production', 'row-D3', 'Work waits', 'row-D2', 'row-D4', 'Nothing waits', 'row-D1'])
    for (const text of ['Live in production · 1', 'Work waits · 2', 'Nothing waits · 1', 'LIVE', /holds #12/, /holds #13 and its stack/]) {
      expect(await pane.find({ text })).toBeTruthy()
    }
    expect(await pane.find({ text: /holds nothing/ })).toBeUndefined()
    await pane.press({ key: 'row-D3' })
    expect(await pane.find({ text: /holds #13/ })).toBeUndefined()
    expect(await pane.find({ text: /Holds: #13 and its stack/ })).toBeTruthy()
    await pane.press({ key: 'row-D3' })

    const band = await $.ui.mount({
      plugin: 'decisions',
      surface,
      component: 'AbovePrompt',
      props: { hasSurvey: false } as unknown as RenderPropsOf['AbovePrompt'],
    })
    expect(await inOrder(band, /^band-(D\d)$/)).toEqual(['D3', 'D2', 'D4', 'D1'])
    expect(await band.find({ text: /LIVE D3/ })).toBeTruthy()
    expect(await band.find({ text: /LIVE D2/ })).toBeUndefined()
  }
})

test('the transcript card shows the stored text of the fields', async ($, on) => {
  host(on)
  await start($)
  const raised = { ...decision('One'), live: true, holds: '#12' }
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [raised] })
  const row = (surface: (typeof SURFACES)[number], action: string, items: object[]) =>
    $.ui.mount({
      plugin: 'decisions',
      surface,
      component: 'ToolUse',
      requestId: `row-${action}`,
      props: { tool_use_id: `row-${action}`, tool: TOOL, input: { action, epic: EPIC, items }, isRunning: false, isErrored: false, isInterrupted: false } as unknown as RenderPropsOf['ToolUse'],
    })
  for (const surface of SURFACES) {
    const card = await row(surface, 'raise', [raised])
    expect(await card.find({ text: /LIVE: One/ })).toBeTruthy()
    expect(await card.find({ text: /Holds: #12/ })).toBeTruthy()
    const update = await row(surface, 'update', [{ id: 'D1', title: 'Other', holds: '#13' }])
    expect(await update.find({ text: /LIVE: Other/ })).toBeTruthy()
    expect(await update.find({ text: /Holds: #13/ })).toBeTruthy()
    expect(await update.find({ text: /matters/ })).toBeUndefined()
  }
})
