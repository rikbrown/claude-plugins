import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { RenderPropsOf } from 'claude-code'

import { digestText, placeLinks } from '../hooks/pages'
import type { Page } from '../types'
import { EPIC, KEY, TOOL, host, missingShare, start } from './host'

const SURFACES = ['terminal', 'desktop'] as const
const ledger: Page = { name: 'Ledger', url: 'https://example.test/ledger' }
const plan: Page = { name: 'Plan', url: 'https://example.test/plan' }
const tests: Page = { name: 'Tests', url: 'https://example.test/tests' }
const choices: Page = { name: 'Choices', url: 'https://example.test/choices', digest: { number: 8, at: 0, fresh: 14 } }
const stored = { [KEY]: { next: 1, decisions: [], epic: EPIC, pending: [] } }
const stop = { title: 'Send it', body: 'Text', stop: 'c', because: 'It sends a message.', holds: 'nothing' }

const bandOf = ($: Engine, bodyColumns: number, surface: (typeof SURFACES)[number] = 'terminal', hasSurvey = false) =>
  $.ui.mount({ plugin: 'decisions', surface, component: 'AbovePrompt', props: { hasSurvey, bodyColumns } as unknown as RenderPropsOf['AbovePrompt'] })
const paneOf = ($: Engine, surface: (typeof SURFACES)[number] = 'terminal') =>
  $.ui.mount({
    plugin: 'decisions',
    surface,
    component: 'Pane',
    requestId: 'decisions',
    props: { title: 'Decisions', isFocused: false, bodyColumns: 60, placement: 'dock' } as unknown as RenderPropsOf['Pane'],
  })

test('placeLinks gives the last place to the count of the others', () => {
  const names = (items: Page[], places: number) => {
    const { shown, rest } = placeLinks(items, places)

    return [...shown.map(({ name }) => name), rest]
  }
  expect(names([ledger, plan, choices], 3)).toEqual(['Ledger', 'Plan', 'Choices', 0])
  expect(names([ledger, plan, tests, choices], 3)).toEqual(['Ledger', 'Plan', 2])
  expect(names([ledger, plan, choices], 2)).toEqual(['Ledger', 2])
})

test('digestText gives the day only when it is not today', () => {
  const morning = new Date(2026, 11, 30, 8, 3).getTime()
  const text = (now: Date, fresh = 14) => digestText({ number: 8, at: morning, fresh }, now.getTime())
  expect(text(new Date(2026, 11, 30, 23, 0))).toBe('digest 8, today 08:03 · 14 new since')
  expect(text(new Date(2026, 11, 31, 1, 0), 0)).toBe('digest 8, 30 Dec 08:03 · nothing new since')
})

test('the band shows the links with nothing else open, and the pane lists them first', async ($, on) => {
  const { clock, linkRuns, opened } = host(on, { stored, links: () => [ledger, choices] })
  await start($)
  await clock.advance(0)
  expect(linkRuns).toEqual([EPIC])
  for (const surface of SURFACES) {
    const band = await bandOf($, 80, surface)
    expect(await band.find({ text: /Ledger ↗/ })).toBeTruthy()
    expect(await band.find({ text: /Choices ↗/ })).toBeTruthy()
    await band.unmount()
    const survey = await bandOf($, 80, surface, true)
    expect(await survey.find({ text: /Ledger/ })).toBeUndefined()
    await survey.unmount()
    const pane = await paneOf($, surface)
    for (const text of [/Pages · 2/, /https:\/\/example\.test\/ledger/, /digest 8, .* · 14 new since/]) expect(await pane.find({ text })).toBeTruthy()
    await pane.unmount()
  }
  expect(opened).toEqual([])
})

test('the links leave a narrow band before a count, and the count of the others opens the pane', async ($, on) => {
  const { clock, opened } = host(on, { stored, links: () => [ledger, plan, tests, choices] })
  on('ui.scroll', () => ({ value: {} }) as never)
  await start($)
  await clock.advance(0)
  await $.tool.call({ tool: TOOL, action: 'raise', items: [stop] })
  opened.length = 0
  // "◆ 1 stop D1" and "Ledger ↗ · Plan ↗ · +2", with a column between them.
  const wide = await bandOf($, 34)
  expect(await wide.find({ text: /Plan ↗/ })).toBeTruthy()
  await wide.press({ key: 'band-pages' })
  expect(opened).toEqual(['decisions'])
  await wide.unmount()
  const narrow = await bandOf($, 33)
  expect(await narrow.find({ text: /Ledger ↗/ })).toBeTruthy()
  expect(await narrow.find({ text: /\+3/ })).toBeTruthy()
  expect(await narrow.find({ text: /Plan/ })).toBeUndefined()
  await narrow.unmount()
  const slim = await bandOf($, 20)
  expect(await slim.find({ key: 'band-D1' })).toBeTruthy()
  expect(await slim.find({ text: /↗|\+/ })).toBeUndefined()
})

test('a link call writes one record for each item, reads the links again and opens no pane', async ($, on) => {
  const items: Page[] = []
  const { clock, commands, linkRuns, opened } = host(on, { links: () => items })
  await start($)
  await clock.advance(0)
  const call = (fields: object) => $.tool.call({ tool: TOOL, action: 'link', ...fields })
  expect((await call({ items: [ledger] })).deny).toEqual(expect.stringMatching(/^Not linked: the epic is not known\./))
  items.push(ledger)
  const { result } = await call({ epic: EPIC, items: [ledger, { name: 'Plan' }] })
  expect(result).toBe(
    'Linked Ledger in shop/previews. Removed Plan from shop/previews. The band and the pane of each session of the epic show the links. No ring. Continue the work.',
  )
  expect(commands[0]!.entries.map(({ record }) => record)).toEqual([
    { type: 'link', at: 1_000, session: 'worktree', name: 'Ledger', url: ledger.url },
    { type: 'link', at: 1_000, session: 'worktree', name: 'Plan', url: null },
  ])
  await clock.advance(0)
  expect(linkRuns).toEqual([EPIC])
  expect(opened).toEqual([])
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toBe(
    'Epic: shop/previews\n\nThe ledger of this worktree is empty.\n\nPage links of the epic (1):\n- Ledger: https://example.test/ledger',
  )
  expect((await call({ items: [ledger, { ...plan, url: 'http://example.test/plan' }] })).deny).toEqual(expect.stringMatching(/^Not linked\. Item 2: url must be an https URL/))
  expect((await call({ items: [] })).deny).toBe('link needs at least one item.')
  expect(commands.length).toBe(1)
})

test('a call that names another epic reads the links of that epic', async ($, on) => {
  const { clock, linkRuns } = host(on, { stored, links: epic => (epic === EPIC ? [ledger] : [plan]) })
  await start($)
  await clock.advance(0)
  const line = { kind: 'scope', did: 'One', why: 'two', other: 'three', undo: 'four', ref: '#5', visible: false }
  const calls = [
    { action: 'log', epic: 'shop/other', items: [line], label: /Plan ↗/ },
    { action: 'raise', epic: EPIC, items: [stop], label: /Ledger ↗/ },
  ]
  for (const { label, ...call } of calls) {
    expect((await $.tool.call({ tool: TOOL, ...call })).deny).toBeUndefined()
    await clock.advance(0)
    expect(linkRuns.at(-1)).toBe(call.epic)
    const band = await bandOf($, 80)
    expect(await band.find({ text: label })).toBeTruthy()
    await band.unmount()
  }
})

test('a link waits for a missing share, and a refused one is named', async ($, on) => {
  let isMissing = true
  const { clock, commands, linkRuns } = host(on, {
    stored,
    answer: ({ entries }) =>
      isMissing
        ? missingShare()
        : {
            stdout: JSON.stringify(
              entries.map(({ key, record }) => ({
                key,
                refusal: record.type === 'link' && record.url === null ? 'Plan is not a registered link.' : null,
                isWrongEpic: false,
                problem: null,
                isNewEpic: false,
                lineId: null,
              })),
            ),
          },
  })
  await start($)
  await clock.advance(0)
  expect((await $.tool.call({ tool: TOOL, action: 'link', items: [ledger] })).result).toEqual(expect.stringMatching(/^Kept in this session's store/))
  await clock.advance(0)
  expect(linkRuns.length).toBe(1)
  isMissing = false
  const { deny } = await $.tool.call({ tool: TOOL, action: 'link', items: [tests, { name: 'Plan' }] })
  expect(deny).toBe('Not linked. Item 2: Plan is not a registered link. The other 1 link is changed: do not send it again.')
  expect(commands.at(-1)!.entries.map(({ isRetry }) => isRetry)).toEqual([true, false, false])
  await clock.advance(0)
  expect(linkRuns.length).toBe(2)
})

test('links that cannot be read keep the last ones, and another epic has its own', async ($, on) => {
  let isMissing = false
  const { clock } = host(on, { stored, links: epic => (epic !== EPIC ? [plan] : isMissing ? missingShare() : [ledger]) })
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  await start($)
  await clock.advance(0)
  isMissing = true
  await clock.advance(60_000)
  await $.prompt.submit({ text: 'Go on', origin: { kind: 'composer' } } as never)
  await clock.advance(0)
  const before = await bandOf($, 80)
  expect(await before.find({ text: /Ledger ↗/ })).toBeTruthy()
  await before.unmount()
  await $.tool.call({ tool: TOOL, action: 'link', epic: 'shop/other', items: [plan] })
  await clock.advance(0)
  const after = await bandOf($, 80)
  expect(await after.find({ text: /Plan ↗/ })).toBeTruthy()
  expect(await after.find({ text: /Ledger/ })).toBeUndefined()
})

test('links alone do not keep the pane open, and the transcript has one dim row for each', async ($, on) => {
  const closed: string[] = []
  const { clock } = host(on, { stored, links: () => [ledger] })
  on('ui.panes', () => ({ value: [{ id: 'decisions', title: 'Decisions', isShown: true, isFocused: false, isPlaced: true }] }))
  on('ui.close', (_$, e) => {
    closed.push(e.id)

    return { value: undefined }
  })
  await start($)
  await clock.advance(0)
  await $.tool.call({ tool: TOOL, action: 'raise', items: [stop] })
  await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'D1', ruling: 'Yes' }] })
  expect(closed).toEqual(['decisions'])
  const row = await $.ui.mount({
    plugin: 'decisions',
    surface: 'terminal',
    component: 'ToolUse',
    requestId: 'row-1',
    props: { tool_use_id: 'row-1', tool: TOOL, input: { action: 'link', items: [ledger, { name: 'Plan' }] }, isRunning: false, isErrored: false, isInterrupted: false } as unknown as RenderPropsOf['ToolUse'],
  })
  expect(await row.find({ text: /linked {2}Ledger {2}https:\/\/example\.test\/ledger/ })).toBeTruthy()
  expect(await row.find({ text: /link removed {2}Plan/ })).toBeTruthy()
})
