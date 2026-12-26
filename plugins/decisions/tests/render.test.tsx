import { expect, test } from 'claude-code/testing'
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
