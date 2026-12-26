import { expect, test } from 'claude-code/testing'
import type { On, RenderPropsOf } from 'claude-code'

import type { Command } from './host'
import { EPIC, ROOT, TOOL, host, missingShare, start } from './host'

const noPanes = (on: On) => on('ui.panes', () => ({ value: [] }))

const stop = {
  title: 'Send the vendor a message',
  body: 'The vendor must open the feed.',
  options: [
    { key: 'a', label: 'Send it' },
    { key: 'b', label: 'Wait' },
  ],
  recommendation: 'a',
  stop: 'c',
  because: 'It sends a message to a vendor.',
}
const { stop: _stop, because: _because, ...oldStop } = stop
const direction = {
  ...stop,
  title: 'Is this the right page?',
  stop: 'direction',
  because: 'Most of the work follows from this page.',
  page: 'https://example.com/mock',
}
const line = {
  did: 'Kept the short label',
  why: 'It fits on a phone',
  other: 'The long label',
  undo: 'Revert #12',
  ref: '#12',
  kind: 'naming',
  visible: false,
}

const oldDecision = {
  id: 'D1',
  title: 'Old one',
  body: 'From before the clauses.',
  options: [],
  recommendation: null,
  status: 'open',
  ruling: null,
  mentions: [],
  raisedAt: 1,
  changedAt: 1,
}
const KEY = `ledger:${ROOT}`

const refuse = (refusal: string) => ({ entries }: Command) => ({
  stdout: JSON.stringify(entries.map(({ key }) => ({ key, refusal, isNewEpic: false }))),
})
const events = (commands: Command[]) =>
  commands.flatMap(({ entries }) => entries.map(({ record }) => (record.type === 'stop' ? record.event : record.type)))

test('a raise with no clause gives the clause test, raises nothing and runs no command', async ($, on) => {
  const { commands } = host(on)
  await start($)
  const { deny } = await $.tool.call({ tool: TOOL, action: 'raise', items: [stop, oldStop] })
  expect(deny).toEqual(expect.stringMatching(/^Not raised, no stop clause: "Send the vendor a message"\. Nothing in this call was raised\./))
  expect(deny).toEqual(expect.stringContaining('(c) sends a message, a post or a form to a person or a vendor'))
  expect(deny).toEqual(expect.stringContaining('then call this tool with action "log"'))
  expect(deny).toEqual(expect.stringContaining('Both need epic'))
  expect(commands).toEqual([])
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toBe('The ledger of this worktree is empty.')
})

test('a raise needs a known clause, a reason and an epic', async ($, on) => {
  const { commands } = host(on)
  await start($)
  const raise = (item: object, epic?: string) => $.tool.call({ tool: TOOL, action: 'raise', epic, items: [item] })
  expect((await raise({ ...stop, stop: 'z' }, EPIC)).deny).toEqual(expect.stringContaining('stop must be one of a, b, c, d, e, f, direction'))
  expect((await raise({ ...stop, because: ' ' }, EPIC)).deny).toEqual(expect.stringContaining('because needs one sentence'))
  expect((await raise(stop)).deny).toEqual(expect.stringMatching(/^Not raised: the epic is not known\./))
  expect((await raise(stop, '../out')).deny).toEqual(expect.stringMatching(/^epic is the directory/))
  expect(commands).toEqual([])
})

test('a direction check needs a page and a call of its own', async ($, on) => {
  host(on)
  await start($)
  const { page: _page, ...bare } = direction
  const raise = (items: object[]) => $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items })
  expect((await raise([bare])).deny).toEqual(expect.stringContaining('needs page'))
  expect((await raise([direction, stop])).deny).toBe('Raise the direction check in a call of its own.')
  expect((await raise([direction])).result).toEqual(expect.stringMatching(/^Raised D1 /))
})

test('a direction check that the log refuses leaves the ledger, and its ID is used again', async ($, on) => {
  const { commands } = host(on, {
    answer: command => (commands.length === 1 ? refuse('D4 of other is the direction check of this epic.')(command) : undefined),
  })
  noPanes(on)
  await start($)
  const refused = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [direction] })
  expect(refused.deny).toBe('Not raised: D4 of other is the direction check of this epic.')
  const raised = await $.tool.call({ tool: TOOL, action: 'raise', items: [stop] })
  expect(raised.result).toEqual(expect.stringMatching(/^Raised D1 \(Send the vendor/))
})

test('a subagent logs and does not raise', async ($, on) => {
  const { commands } = host(on)
  await start($)
  const raised = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop], agentId: 'a1' })
  expect(raised.deny).toEqual(expect.stringMatching(/^Only the session that the person talks to raises/))
  expect(commands).toEqual([])
  const logged = await $.tool.call({ tool: TOOL, action: 'log', epic: EPIC, items: [line], agentId: 'a1' })
  expect(logged.result).toEqual(expect.stringMatching(/^Logged 1 line in shop\/previews\./))
})

test('a stop goes to the log when it is raised, updated, ruled and changed after that', async ($, on) => {
  const { commands } = host(on)
  noPanes(on)
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop, stop] })
  await $.tool.call({ tool: TOOL, action: 'update', items: [{ id: 'D1', title: 'Send it today' }] })
  await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'D1', ruling: 'D1a' }] })
  await $.tool.call({ tool: TOOL, action: 'update', items: [{ id: 'D1', body: 'Sent.' }] })
  await $.tool.call({ tool: TOOL, action: 'withdraw', items: [{ id: 'D2', ruling: 'Not needed' }] })
  expect(events(commands)).toEqual(['raised', 'raised', 'updated', 'ruled', 'ruled', 'withdrawn'])
  expect(commands[2]!.entries[0]).toEqual({
    key: expect.any(String),
    epic: EPIC,
    isRetry: false,
    record: {
      type: 'stop',
      event: 'ruled',
      at: 1_000,
      session: 'worktree',
      decision: 'D1',
      raisedAt: 1_000,
      stop: 'c',
      because: stop.because,
      page: null,
      title: 'Send it today',
      recommendation: 'D1a (Send it)',
      ruling: 'D1a',
    },
  })
})

test('an update checks the whole card and cannot make or end a direction check', async ($, on) => {
  host(on)
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  await $.tool.call({ tool: TOOL, action: 'raise', items: [direction] })
  const update = (item: object) => $.tool.call({ tool: TOOL, action: 'update', items: [item] })
  expect((await update({ id: 'D1', because: '' })).deny).toEqual(expect.stringContaining('because needs one sentence'))
  expect((await update({ id: 'D1', stop: 'direction', page: direction.page })).deny).toEqual(expect.stringContaining('cannot make or end'))
  expect((await update({ id: 'D2', stop: 'a' })).deny).toEqual(expect.stringContaining('cannot make or end'))
  expect((await update({ id: 'D2', page: 'mock.html' })).deny).toEqual(expect.stringContaining('needs page'))
  expect((await update({ id: 'D1', stop: 'f', because: 'It overturns a ruling.' })).result).toEqual(expect.stringMatching(/^Updated D1\./))
})

test('the epic of the first call holds for later calls, also with no decision', async ($, on) => {
  const { commands } = host(on)
  await start($)
  const first = await $.tool.call({ tool: TOOL, action: 'log', items: [line] })
  expect(first.deny).toEqual(expect.stringMatching(/^Not logged: the epic is not known\./))
  await $.tool.call({ tool: TOOL, action: 'log', epic: EPIC, items: [line] })
  const { result } = await $.tool.call({ tool: TOOL, action: 'log', items: [line, line] })
  expect(result).toBe('Logged 2 lines in shop/previews. No card and no ring: the next digest shows them. Continue the work.')
  expect(commands.map(({ argv }) => argv.slice(1))).toEqual([['write'], ['write']])
  expect(commands[0]!.argv[0]).toEqual(expect.stringMatching(/\/decisions\/bin\/decisions-log$/))
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toBe('Epic: shop/previews\n\nThe ledger of this worktree is empty.')
})

test('a call that names another epic says that the worktree moved', async ($, on) => {
  const { commands } = host(on)
  await start($)
  const log = (epic?: string) => $.tool.call({ tool: TOOL, action: 'log', epic, items: [line] })
  expect((await log(EPIC)).result).not.toEqual(expect.stringContaining('is now'))
  expect((await log(EPIC)).result).not.toEqual(expect.stringContaining('is now'))
  expect((await log('shop/other')).result).toEqual(
    expect.stringContaining('The epic of this worktree was shop/previews and is now shop/other.'),
  )
  await log()
  expect(commands.map(({ entries }) => entries[0]!.epic)).toEqual([EPIC, EPIC, 'shop/other', 'shop/other'])
})

test('a log line opens no pane and no band', async ($, on) => {
  const { opened } = host(on)
  await start($)
  await $.tool.call({ tool: TOOL, action: 'log', epic: EPIC, items: [line] })
  expect(opened).toEqual([])
  const band = await $.ui.mount({
    plugin: 'decisions',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false } as unknown as RenderPropsOf['AbovePrompt'],
  })
  expect(await band.find({ key: 'band-D1' })).toBeUndefined()
})

test('a log line with a missing field is refused with its place in the call', async ($, on) => {
  const { commands } = host(on)
  await start($)
  const { undo: _undo, ...bare } = line
  const log = (items: object[]) => $.tool.call({ tool: TOOL, action: 'log', epic: EPIC, items })
  expect((await log([line, bare])).deny).toBe('Not logged. Item 2: a log line needs undo.')
  expect((await log([{ ...line, visible: true }])).deny).toEqual(expect.stringContaining('needs screenshot'))
  expect((await log([])).deny).toBe('log needs at least one item.')
  expect(commands).toEqual([])
})

test('an item that the command refuses is named, and the others stay logged', async ($, on) => {
  const { commands } = host(on, {
    answer: ({ entries }) => ({
      stdout: JSON.stringify(entries.map(({ key }, index) => ({ key, refusal: index === 1 ? 'screenshot: /x.png is not a file.' : null, isNewEpic: false }))),
    }),
  })
  await start($)
  const { deny } = await $.tool.call({ tool: TOOL, action: 'log', epic: EPIC, items: [line, line] })
  expect(deny).toBe('Not logged. Item 2: screenshot: /x.png is not a file. The other 1 line is logged: send only the refused again.')
  await $.tool.call({ tool: TOOL, action: 'log', items: [line] })
  expect(commands[1]!.entries).toHaveLength(1)
})

test('while the share is missing the records wait, and the next call writes them', async ($, on) => {
  let isMissing = true
  const { commands } = host(on, { answer: () => (isMissing ? missingShare() : undefined) })
  await start($)
  const kept = await $.tool.call({ tool: TOOL, action: 'log', epic: EPIC, items: [line] })
  expect(kept.result).toEqual(expect.stringMatching(/^Kept in this session's store, not yet in shop\/previews: the share is not mounted/))
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toEqual(expect.stringContaining('until the share answers: 1 record.'))
  isMissing = false
  const next = await $.tool.call({ tool: TOOL, action: 'log', items: [{ ...line, did: 'Second' }] })
  expect(next.result).toEqual(expect.stringMatching(/^Logged 1 line in/))
  expect(commands[1]!.entries.map(({ isRetry }) => isRetry)).toEqual([true, false])
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).not.toEqual(expect.stringContaining('until the share'))
})

test('a ruling on a line of the digest is a record, and update refuses the line', async ($, on) => {
  const { commands } = host(on)
  await start($)
  const unknown = await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'L14', ruling: 'undo it' }] })
  expect(unknown.deny).toEqual(expect.stringMatching(/^Not recorded: the epic is not known\./))
  const ruled = await $.tool.call({ tool: TOOL, action: 'rule', epic: EPIC, items: [{ id: 'l14', ruling: ' undo it ' }] })
  expect(ruled.result).toEqual(expect.stringMatching(/^Recorded the ruling on L14\. Do what it says/))
  expect(commands[0]!.entries[0]!.record).toEqual({ type: 'ruling', at: 1_000, session: 'worktree', line: 'L14', ruling: 'undo it' })
  const updated = await $.tool.call({ tool: TOOL, action: 'update', items: [{ id: 'L14', title: 'x' }] })
  expect(updated.deny).toEqual(expect.stringMatching(/^L14 is a line of the log\./))
})

test('list reads a line from the log', async ($, on) => {
  const { commands } = host(on, { answer: ({ argv }) => (argv[1] === 'show' ? { stdout: 'L14 [naming] Kept it\n' } : undefined) })
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  const { result } = await $.tool.call({ tool: TOOL, action: 'list', ids: ['L14', 'D1'] })
  expect(commands.at(-1)!.argv.slice(1)).toEqual(['show', '--epic', EPIC, 'L14'])
  expect(result).toEqual(expect.stringMatching(/^D1 \[open\][\s\S]*\n\nL14 \[naming\] Kept it$/))
})

test('digest builds a page, and marks a published build', async ($, on) => {
  const { commands } = host(on, { answer: ({ argv }) => ({ stdout: argv.includes('--published') ? 'Marked.\n' : 'Digest 1\n' }) })
  await start($)
  expect((await $.tool.call({ tool: TOOL, action: 'digest', epic: EPIC })).result).toBe('Digest 1')
  expect((await $.tool.call({ tool: TOOL, action: 'digest', published: 'ab12cd34' })).result).toBe('Marked.')
  expect(commands.map(({ argv }) => argv.slice(1))).toEqual([
    ['digest', '--epic', EPIC],
    ['digest', '--epic', EPIC, '--published', 'ab12cd34'],
  ])
})

test('a failed digest says why', async ($, on) => {
  host(on, { answer: missingShare })
  await start($)
  const { deny } = await $.tool.call({ tool: TOOL, action: 'digest', epic: EPIC })
  expect(deny).toBe('No digest: the share is not mounted, or does not answer.')
})

test('a ledger from before the clauses loads, and list gives the clause test', async ($, on) => {
  const { commands } = host(on, { stored: { [KEY]: { next: 2, decisions: [oldDecision] } } })
  noPanes(on)
  await start($)
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toEqual(expect.stringMatching(/^D1 \[open\] Old one\nNo stop clause\. Test it: \(a\)/))
  expect((await $.tool.call({ tool: TOOL, action: 'update', items: [{ id: 'D1', body: 'x' }] })).deny).toEqual(expect.stringMatching(/^D1: No stop clause/))
  expect((await $.tool.call({ tool: TOOL, action: 'withdraw', items: [{ id: 'D1', ruling: 'Logged' }] })).result).toEqual(expect.stringMatching(/^Withdrew D1\./))
  expect(commands).toEqual([])
})

const GONE = '/tmp/gone'
const goneLedger = {
  next: 2,
  epic: EPIC,
  pending: [],
  decisions: [{ ...oldDecision, stop: 'c', because: 'It sends.', page: null, epic: EPIC }],
}

const onlyMissing = (on: On, paths: string[]) =>
  on('fs.stat', (_$, e) =>
    paths.includes(e.path) ? { deny: 'ENOENT' } : { value: { kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false } },
  )

test('a worktree on a disk that is not mounted keeps its ledger', async ($, on) => {
  const key = 'ledger:/Volumes/away/shop'
  const { clock, commands, store } = host(on, { stored: { [key]: goneLedger } })
  onlyMissing(on, ['/Volumes/away/shop', '/Volumes/away'])
  await start($)
  await clock.advance(0)
  expect(commands).toEqual([])
  expect(store.has(key)).toBe(true)
})

test('a session start closes the open stops of a deleted worktree in the log', async ($, on) => {
  let isMissing = true
  const { clock, commands, store } = host(on, {
    answer: () => (isMissing ? missingShare() : undefined),
    stored: { ['ledger:' + GONE]: goneLedger, [KEY]: { ...goneLedger, decisions: [] } },
  })
  onlyMissing(on, [GONE])
  await start($)
  await clock.advance(0)
  expect(commands[0]!.entries[0]).toEqual(
    expect.objectContaining({ record: expect.objectContaining({ event: 'withdrawn', session: 'gone', ruling: 'The worktree was removed.' }) }),
  )
  expect(store.has('ledger:' + GONE)).toBe(true)

  isMissing = false
  await start($)
  await clock.advance(0)
  expect(events(commands.slice(1))).toEqual(['withdrawn'])
  expect(store.has('ledger:' + GONE)).toBe(false)
  expect(store.has(KEY)).toBe(true)
})

test('a write that another session beat is applied to the new ledger', async ($, on) => {
  const { store } = host(on)
  await start($)
  store.beat()
  const { result } = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  expect(result).toEqual(expect.stringMatching(/^Raised D1 /))
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toEqual(expect.stringContaining('D1 [open]'))
})

const toolRow = (input: object) =>
  ({ tool_use_id: 'row-1', tool: TOOL, input, isRunning: false, isErrored: false, isInterrupted: false }) as unknown as RenderPropsOf['ToolUse']

test('the card and the pane show the clause, and log and digest draw one line', async ($, on) => {
  host(on)
  on('ui.toast', () => ({ value: undefined }))
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  const clause = 'Stop (c) an outward message: It sends a message to a vendor.'
  for (const surface of ['terminal', 'desktop'] as const) {
    const rowHas = async (input: object, text: string) => {
      const row = await $.ui.mount({ plugin: 'decisions', surface, component: 'ToolUse', requestId: 'row-1', props: toolRow(input) })
      const found = await row.find({ text })
      await row.unmount()

      return Boolean(found)
    }
    const pane = await $.ui.mount({
      plugin: 'decisions',
      surface,
      component: 'Pane',
      requestId: 'decisions',
      props: { title: 'Decisions', isFocused: false, bodyColumns: 60, placement: 'dock' } as unknown as RenderPropsOf['Pane'],
    })
    if (!(await pane.find({ key: 'option-D1-a' }))) await pane.press({ key: 'row-D1' })
    expect(await pane.find({ text: clause })).toBeTruthy()
    expect(await rowHas({ action: 'raise', epic: EPIC, items: [stop] }, clause)).toBe(true)
    expect(await rowHas({ action: 'log', epic: EPIC, items: [line] }, 'Kept the short label')).toBe(true)
    expect(await rowHas({ action: 'digest', epic: EPIC }, 'digest of the log')).toBe(true)
  }
})
