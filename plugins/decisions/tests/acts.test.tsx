import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, RenderPropsOf } from 'claude-code'

import { ACT_REASONS, EMPTY_ACTS, applyActs, pruneActs } from '../hooks/acts'
import type { ActRequest } from '../hooks/acts'
import { EMPTY_LEDGER } from '../hooks/ledger'
import type { ActReason, Acts, Ledger } from '../types'
import { ACTS_KEY, EPIC, KEY, TOOL, host, start } from './host'

const SURFACES = ['terminal', 'desktop'] as const
const DAY_MS = 24 * 60 * 60 * 1000

const act = { title: 'Sign in to the feed console', step: 'https://feeds.example.com as the shop owner', holds: '#12', only: 'sign-in' }
const stop = { title: 'Send it', body: 'Text', stop: 'c', because: 'It sends a message.', holds: 'nothing' }

const yours = (items: object[], action: ActRequest['action'] = 'yours') => ({ action, items }) as ActRequest
const errorOf = (item: object) => {
  const applied = applyActs(EMPTY_ACTS, yours([item]), 'call', 1)

  return 'error' in applied ? applied.error : null
}
const call = ($: Engine, action: string, items: object[]) => $.tool.call({ tool: TOOL, action, items })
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
    props: { title: 'Decisions', isFocused: false, bodyColumns: 70, placement: 'dock' } as unknown as RenderPropsOf['Pane'],
  })

test('a step has the form of its reason', () => {
  const steps: Record<ActReason, { right: string[]; wrong: string[] }> = {
    command: { right: ['gh auth login', '! gcloud auth login', 'TOKEN=x ./deploy.sh --all', '/usr/bin/true'], wrong: ['Run the login', 'Confirm the plan'] },
    'sign-in': { right: ['https://example.com/login as the owner', 'console.example.com, shop account'], wrong: ['Choose which account to sign in to'] },
    message: { right: ['To the vendor: Please open the feed.', 'to: Vendor\nPlease open the feed.'], wrong: ['Tell the vendor', 'To the vendor:'] },
    payment: { right: ['https://example.com/pay', 'Pay £20 to the vendor', '20 EUR'], wrong: ['Pay the invoice'] },
    access: { right: ['Billing console: raise the quota to 20'], wrong: ['Review #123', 'Confirm the plan'] },
  }
  for (const only of ACT_REASONS) {
    for (const step of steps[only].right) expect([step, errorOf({ ...act, only, step })]).toEqual([step, null])
    for (const step of steps[only].wrong) expect(errorOf({ ...act, only, step })).toEqual(expect.stringContaining(`Item 1: step for ${only} is `))
  }
})

test('a yours item with a question, a choice or a missing field is refused, and nothing is listed', () => {
  const { step: _step, ...noStep } = act
  const cases: [object, string][] = [
    [{ ...act, title: 'Which account do you want?' }, 'title is a question'],
    [{ ...act, options: [{ key: 'a', label: 'Yes' }] }, 'a yours item has no options. An act with a choice in it is a question.'],
    [{ ...act, title: 'One\nTwo' }, 'title must be one line.'],
    [{ ...act, holds: ' ' }, 'holds is empty.'],
    [{ ...act, only: 'approval' }, 'only must be one of command, sign-in, message, payment, access.'],
    [{ ...act, id: 'Y1' }, 'a yours item has no id.'],
    [noStep, 'step is missing.'],
  ]
  for (const [item, expected] of cases) {
    const error = errorOf(item)
    expect(error).toEqual(expect.stringMatching(/^Not listed\. Nothing in this call was done\.\n/))
    expect(error).toEqual(expect.stringContaining(expected))
    expect(error).toEqual(expect.stringContaining('Where each thing goes:'))
  }
  expect(errorOf({ ...act, title: 'Press "Continue?" in the console' })).toBe(null)
  expect(errorOf({ ...act, title: 'Confirm the plan?', step: 'Confirm the plan', only: 'access' })).toEqual(expect.stringMatching(/title is a question[^]*step for access is/))
})

test('an act that is open already takes what it holds now, and rings when it starts to hold work', () => {
  const first = applyActs(EMPTY_ACTS, yours([{ ...act, holds: 'nothing' }]), 'one', 1)
  if ('error' in first) throw new Error(first.error)
  const again = applyActs(first.acts, yours([{ ...act, title: 'Sign in now', holds: '#12 and #13' }]), 'two', 2)
  if ('error' in again) throw new Error(again.error)
  expect(again.text).toEqual(expect.stringMatching(/^Open already, not listed again: Y1 \(Sign in now\)\. Ring once for Y1: work waits on it\./))
  expect(again.acts).toEqual({ next: 2, items: [{ ...act, id: 'Y1', title: 'Sign in now', holds: '#12 and #13', mentions: ['one', 'two'], at: 1, closed: null }] })
  const third = applyActs(again.acts, yours([{ ...act, holds: '#13' }]), 'three', 3)
  expect('error' in third ? third : third.text).toEqual(expect.stringContaining('Do not ring.'))
})

test('the result says when to ring, and an act that is open already is not listed twice', async ($, on) => {
  const { opened, commands } = host(on)
  await start($)
  const first = await call($, 'yours', [act, { ...act, title: 'Run the login', step: 'gh auth login', holds: 'Nothing.', only: 'command' }])
  expect(first.result).toEqual(expect.stringMatching(/^Listed Y1 \(Sign in to the feed console\), Y2 \(Run the login\)\. Ring once for Y1: work waits on it\. Continue/))
  expect(opened).toEqual(['decisions'])
  const again = await call($, 'yours', [{ ...act, title: 'Sign in' }])
  expect(again.result).toEqual(expect.stringMatching(/^Open already, not listed again: Y1 \(Sign in\)\. Do not ring\./))
  expect(opened).toEqual(['decisions'])
  expect(commands).toEqual([])
  const list = (await $.tool.call({ tool: TOOL, action: 'list' })).result
  expect(list).toEqual(expect.stringMatching(/Yours, open: only the person can do these\.\n\nY1 \[open\] Sign in[^\n]*\nonly the person can sign in\. Step: https:[^\n]*\nHolds: #12\n\nY2 \[open\]/))
})

test('yours-done closes an item, also twice, and takes no text and no unknown item', async ($, on) => {
  host(on)
  await start($)
  await call($, 'yours', [act])
  const refusals: [object, string][] = [
    [{ id: 'Y2', outcome: 'did' }, 'Y2 is not a yours item of this worktree.'],
    [{ id: 'Y1' }, 'Y1: outcome must be did or dropped.'],
    [{ id: 'Y1', outcome: 'did', ruling: 'Use the other account' }, 'Y1: yours-done takes id and outcome only.'],
    [{ id: 'D1', outcome: 'did' }, 'yours-done needs the id of each item, such as Y3.'],
  ]
  for (const [item, expected] of refusals) expect((await call($, 'yours-done', [item])).deny).toEqual(expect.stringContaining(expected))
  expect((await call($, 'yours-done', [{ id: 'y1', outcome: 'did' }])).result).toBe('Closed Y1 (did).')
  expect((await call($, 'yours-done', [{ id: 'Y1', outcome: 'dropped' }, { id: 'y1', outcome: 'dropped' }])).result).toBe('Closed Y1 (did).')
  expect((await $.tool.call({ tool: TOOL, action: 'list', ids: ['Y1'] })).result).toEqual(expect.stringMatching(/^Y1 \[did\] Sign in/))
  expect((await call($, 'yours', [act])).result).toEqual(expect.stringMatching(/^Listed Y2 /))
  expect((await call($, 'rule', [{ id: 'Y2', ruling: 'Done' }])).deny).toEqual(expect.stringContaining('Y2 is a yours item. Close it with yours-done.'))
})

test('a subagent lists and closes nothing', async ($, on) => {
  const { store } = host(on)
  await start($)
  for (const action of ['yours', 'yours-done']) {
    const { deny } = await $.tool.call({ tool: TOOL, action, items: [act], agentId: 'agent-1' } as never)
    expect(deny).toEqual(expect.stringMatching(/^Only the session that the person talks to keeps the yours list\./))
  }
  expect(store.has(ACTS_KEY)).toBe(false)
})

test('a closed act leaves after 7 days, an open one stays, and a number is given once', () => {
  const closed = { at: 1, outcome: 'did' } as const
  const item = (id: string, isClosed: boolean) => ({ ...act, id, only: 'sign-in', mentions: [], at: 1, closed: isClosed ? closed : null }) as Acts['items'][number]
  const acts: Acts = { next: 3, items: [item('Y1', true), item('Y2', true)] }
  expect(pruneActs(acts, 6 * DAY_MS)).toEqual(acts)
  const pruned = pruneActs(acts, 8 * DAY_MS)
  expect(pruned).toEqual({ next: 3, items: [] })
  const again = applyActs(pruned, yours([act]), 'call', 1)
  expect('error' in again ? again : again.acts.items.map(({ id }) => id)).toEqual(['Y3'])
  const late = applyActs(pruned, yours([{ id: 'Y1', outcome: 'did' }], 'yours-done'), 'call', 1)
  expect('error' in late ? late : late.text).toBe('Closed Y1.')
  expect(pruneActs({ next: 2, items: [item('Y1', false)] }, 99 * DAY_MS).items.length).toBe(1)
})

// A copy of what version 0.4.0 does with the stored ledger at each change, whatever this version does.
function changedBy040(stored: unknown, edit: (ledger: Ledger) => Ledger): Ledger | null {
  const { decisions, ...rest } = { ...EMPTY_LEDGER, ...(stored as Ledger | undefined) }
  const kept = decisions.filter(decision => decision.status === 'open' || 9e12 - decision.changedAt < 7 * DAY_MS)
  const ledger = edit({ ...rest, next: kept.length === 0 ? 1 : rest.next, decisions: kept })

  return ledger.decisions.length === 0 && ledger.epic === null && ledger.pending.length === 0 ? null : ledger
}

test('a write, a prune and a delete by version 0.4.0 leave the acts and their numbers', async ($, on) => {
  const { store } = host(on)
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  await call($, 'rule', [{ id: 'D1', ruling: 'Yes' }])
  await call($, 'yours', [act])
  const listed = async () => (await $.tool.call({ tool: TOOL, action: 'list', ids: ['Y1'] })).result
  const written = changedBy040(store.get(KEY), ledger => ({ ...ledger, epic: 'shop/other' }))
  expect([written?.next, written?.decisions]).toEqual([1, []])
  store.set(KEY, written)
  expect(await listed()).toEqual(expect.stringMatching(/^Y1 \[open\]/))
  expect(changedBy040(written, ledger => ({ ...ledger, epic: null }))).toBe(null)
  store.delete(KEY)
  expect(await listed()).toEqual(expect.stringMatching(/^Y1 \[open\]/))
  expect((await call($, 'yours', [{ ...act, step: 'https://other.example.com' }])).result).toEqual(expect.stringMatching(/^Listed Y2 /))
})

test('two sessions that list at once give two numbers', async ($, on) => {
  const { store } = host(on)
  await start($)
  store.beat(() => ({ next: 2, items: [{ ...act, id: 'Y1', title: 'Of the other session', step: 'https://other.example.com', mentions: [], at: 1, closed: null }] }))
  expect((await call($, 'yours', [act])).result).toEqual(expect.stringMatching(/^Listed Y2 /))
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toEqual(expect.stringContaining('Y1 [open] Of the other session'))
})

test('the pane stays while an act is open, and closes with the last one', async ($, on) => {
  const closed: string[] = []
  host(on)
  on('ui.panes', () => ({ value: [{ id: 'decisions', title: 'Decisions', isShown: true, isFocused: false, isPlaced: true }] }))
  on('ui.close', (_$, e) => {
    closed.push(e.id)

    return { value: undefined }
  })
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  await call($, 'yours', [act])
  await call($, 'rule', [{ id: 'D1', ruling: 'Yes' }])
  expect(closed).toEqual([])
  await call($, 'yours-done', [{ id: 'Y1', outcome: 'dropped' }])
  expect(closed).toEqual(['decisions'])
})

test('the pane stays when another session rules the last stop and lists an act', async ($, on) => {
  const closed: string[] = []
  const { store } = host(on)
  on('ui.panes', () => ({ value: [{ id: 'decisions', title: 'Decisions', isShown: true, isFocused: false, isPlaced: true }] }))
  on('ui.close', (_$, e) => {
    closed.push(e.id)

    return { value: undefined }
  })
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  const ledger = store.get(KEY) as Ledger
  store.set(KEY, { ...ledger, decisions: ledger.decisions.map(decision => ({ ...decision, status: 'ruled', ruling: 'Yes' })) })
  store.set(ACTS_KEY, { next: 2, items: [{ ...act, id: 'Y1', mentions: [], at: 1, closed: null }] })
  await $.tool.call({ tool: TOOL, action: 'list' })
  expect(closed).toEqual([])
  await call($, 'yours-done', [{ id: 'Y1', outcome: 'did' }])
  expect(closed).toEqual(['decisions'])
  expect(((await $.command.run({ command: 'decisions', args: 'Y1' } as never)) as { text?: string }).text).toBe('Y1 is closed (did): Sign in to the feed console')
})

test('the band counts the acts, and the pane shows the step and a button that fills the prompt', async ($, on) => {
  const filled: string[] = []
  host(on)
  quiet(on)
  on('prompt.fill', (_$, e) => {
    filled.push(e.text)

    return { isFilled: true }
  })
  await start($)
  await call($, 'yours', [{ ...act, step: 'https://idle.example.com', title: 'Idle one', holds: 'nothing' }, act])
  for (const surface of SURFACES) {
    const band = await $.ui.mount({ plugin: 'decisions', surface, component: 'AbovePrompt', props: { hasSurvey: false } as unknown as RenderPropsOf['AbovePrompt'] })
    expect(await band.find({ text: /2 yours/ })).toBeTruthy()
    const pane = await paneOf($, surface)
    const keys = (await pane.findAll({ text: /./ })).flatMap(({ key }) => (key?.startsWith('row-') ? [key] : []))
    expect(keys).toEqual(['row-Y2', 'row-Y1'])
    expect(await pane.find({ text: /holds:? #12/i })).toBeTruthy()
    expect(await pane.find({ text: /holds nothing/ })).toBeUndefined()
    if (!(await pane.find({ key: 'answer-Y2' }))) await pane.press({ key: 'row-Y2' })
    expect(await pane.find({ text: act.step })).toBeTruthy()
    await pane.press({ key: 'answer-Y2' })
  }
  expect(filled).toEqual(['Y2 done ', 'Y2 done '])
})

test('the transcript draws the act with its step, and its end with its title', async ($, on) => {
  host(on)
  await start($)
  const row = ($at: (typeof SURFACES)[number], action: string, items: object[], isErrored = false) =>
    $.ui.mount({
      plugin: 'decisions',
      surface: $at,
      component: 'ToolUse',
      requestId: `row-${action}`,
      props: { tool_use_id: `row-${action}`, tool: TOOL, input: { action, items }, isRunning: false, isErrored, isInterrupted: false } as unknown as RenderPropsOf['ToolUse'],
    })
  await call($, 'yours', [act])
  for (const surface of SURFACES) {
    const listed = await row(surface, 'yours', [act])
    expect(await listed.find({ text: /Sign in to the feed console/ })).toBeTruthy()
    expect(await listed.find({ text: /feeds\.example\.com/ })).toBeTruthy()
    const closed = await row(surface, 'yours-done', [{ id: 'Y1', outcome: 'dropped' }])
    expect(await closed.find({ text: /Y1 dropped: Sign in to the feed console/ })).toBeTruthy()
  }
})

test('the acts of a deleted worktree go at a session start', async ($, on) => {
  const { clock, store } = host(on, { stored: { 'acts:/tmp/gone': { next: 2, items: [] }, [ACTS_KEY]: { next: 4, items: [] } } })
  on('fs.stat', (_$, e) => {
    if (e.path === '/tmp/gone') throw new Error('ENOENT')

    return { value: {} } as never
  })
  await start($)
  await clock.advance(0)
  expect([store.has('acts:/tmp/gone'), store.has(ACTS_KEY)]).toEqual([false, true])
})
