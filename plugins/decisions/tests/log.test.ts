import { expect, test } from 'claude-code/testing'
import type { On, RenderPropsOf } from 'claude-code'

import { EPIC_HELP } from '../log/contract.ts'
import type { Entry } from '../log/contract.ts'
import type { Command } from './host'
import { EPIC, KEY, TOOL, host, missingShare, start } from './host'

const noPanes = (on: On) => on('ui.panes', () => ({ value: [] }))

const stop = {
  title: 'Send the vendor a message',
  body: 'The vendor must open the feed.',
  options: [
    { key: 'a', label: 'Send it' },
    { key: 'b', label: 'Wait' },
  ],
  recommendation: 'a',
  holds: 'nothing',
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

const refuse = (refusal: string) => refuseSome(() => true, refusal)
// Refuses the entries that `isBad` picks, and takes the others.
const refuseSome = (isBad: (entry: Entry, index: number) => boolean, refusal: string, isWrongEpic = false) => ({ entries }: Command) => ({
  stdout: JSON.stringify(
    entries.map((entry, index) => {
      const isRefused = isBad(entry, index)

      return { key: entry.key, refusal: isRefused ? refusal : null, isWrongEpic: isRefused && isWrongEpic, problem: null, isNewEpic: false }
    }),
  ),
})
const events = (commands: Command[]) =>
  commands.flatMap(({ entries }) => entries.map(({ record }) => (record.type === 'stop' ? record.event : record.type)))

test('a raise with no clause gives the clause test, then the log action, and raises nothing', async ($, on) => {
  const { commands } = host(on)
  await start($)
  const { deny } = await $.tool.call({
    tool: TOOL,
    action: 'raise',
    items: [stop, { ...oldStop, title: 'Pick a label' }, { ...stop, title: 'Pick a colour', stop: 'z' }],
  })
  expect(deny).toEqual(
    expect.stringMatching(/^Not raised, no stop clause: "Pick a label", "Pick a colour"\. Nothing in this call was raised\./),
  )
  const clause = deny!.indexOf('(c) sends a message, a post or a form to a person or a vendor')
  expect(clause).toBeGreaterThan(0)
  expect(deny!.indexOf('then call this tool with action "log"')).toBeGreaterThan(clause)
  expect(deny).toEqual(expect.stringContaining('Both need epic'))
  expect(commands).toEqual([])
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toBe('The ledger of this worktree is empty.')
})

test('a raise needs a reason and an epic, and one answer names all that is wrong', async ($, on) => {
  const { commands } = host(on)
  await start($)
  const raise = (items: object[], epic?: string) => $.tool.call({ tool: TOOL, action: 'raise', epic, items })
  const { because: _none, ...unexplained } = stop
  expect((await raise([{ ...stop, because: ' ' }, unexplained])).deny).toBe(
    [
      'Not raised. Nothing in this call was raised.',
      'Item 1: because is empty.',
      'Item 2: because is missing: one sentence that says why the clause applies.',
      `The epic is not known. ${EPIC_HELP}`,
    ].join('\n'),
  )
  expect((await raise([{ ...stop, stop: '' }, { ...stop, body: ' ' }], EPIC)).deny).toEqual(
    expect.stringMatching(/^Not raised, no stop clause: "Send the vendor a message"\.[\s\S]*\n\nAlso wrong:\nItem 2: body is empty\.$/),
  )
  expect((await raise([stop], '../out')).deny).toEqual(expect.stringMatching(/^epic is the directory/))
  expect(commands).toEqual([])
})

test('a direction check needs a page and a call of its own', async ($, on) => {
  host(on)
  await start($)
  const { page: _page, ...bare } = direction
  const raise = (items: object[]) => $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items })
  expect((await raise([bare])).deny).toEqual(expect.stringContaining('needs page'))
  expect((await raise([direction, stop])).deny).toBe(
    'Not raised. Nothing in this call was raised.\nItem 1: raise the direction check in a call of its own.',
  )
  expect((await raise([direction])).result).toEqual(expect.stringMatching(/^Raised D1 /))
})

test('a direction check that the log refuses is not in the ledger, and its epic holds', async ($, on) => {
  const { commands } = host(on, {
    answer: command => (commands.length === 1 ? refuse('D4 of other is the direction check of this epic.')(command) : undefined),
  })
  noPanes(on)
  await start($)
  const refused = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [direction] })
  expect(refused.deny).toBe('Not raised: D4 of other is the direction check of this epic.')
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toBe('Epic: shop/previews\n\nThe ledger of this worktree is empty.')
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
  const uids = commands.flatMap(({ entries }) => entries.map(({ record }) => (record.type === 'stop' ? record.uid : null)))
  expect(new Set(uids).size).toBe(2)
  expect(uids).toEqual([uids[0], uids[1], uids[0], uids[0], uids[0], uids[1]])
  expect(commands[2]!.entries[0]).toEqual({
    key: expect.any(String),
    epic: EPIC,
    isRetry: false,
    record: {
      type: 'stop',
      uid: expect.stringMatching(/^[0-9a-f-]{36}$/),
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
      holds: 'nothing',
      refs: [],
    },
  })
})

test('an update checks the whole card and cannot make or end a direction check', async ($, on) => {
  host(on)
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  await $.tool.call({ tool: TOOL, action: 'raise', items: [direction] })
  const update = (item: object) => $.tool.call({ tool: TOOL, action: 'update', items: [item] })
  expect((await update({ id: 'D1', because: '' })).deny).toBe('D1: because is empty.')
  expect((await update({ id: 'D1', stop: '' })).deny).toEqual(expect.stringMatching(/^D1: no stop clause\. It is a stop only if/))
  expect((await update({ id: 'D1', stop: 'direction', page: direction.page })).deny).toEqual(expect.stringContaining('cannot make or end'))
  expect((await update({ id: 'D2', stop: 'a' })).deny).toEqual(expect.stringContaining('cannot make or end'))
  expect((await update({ id: 'D2', page: 'mock.html' })).deny).toBe('D2: page must be a URL.')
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
  expect(commands[0]!.argv[0]).toBe(new URL('../bin/decisions-log', (import.meta as unknown as { url: string }).url).pathname)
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
  const isBandShown = async () => {
    const band = await $.ui.mount({
      plugin: 'decisions',
      surface: 'terminal',
      component: 'AbovePrompt',
      props: { hasSurvey: false } as unknown as RenderPropsOf['AbovePrompt'],
    })
    const found = await band.find({ text: /1 stop/ })
    await band.unmount()

    return Boolean(found)
  }
  expect(await isBandShown()).toBe(false)
  await $.tool.call({ tool: TOOL, action: 'raise', items: [stop] })
  expect(await isBandShown()).toBe(true)
  expect(opened).toEqual(['decisions'])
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
  const { commands } = host(on, { answer: refuseSome((_entry, index) => index === 1, 'screenshot: /x.png is not a file.') })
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
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toEqual(expect.stringContaining('not yet in the log: 1 record.'))
  isMissing = false
  const next = await $.tool.call({ tool: TOOL, action: 'log', items: [{ ...line, did: 'Second' }] })
  expect(next.result).toEqual(expect.stringMatching(/^Logged 1 line in/))
  expect(commands[1]!.entries.map(({ isRetry }) => isRetry)).toEqual([true, false])
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).not.toEqual(expect.stringContaining('not yet in the log'))
})

test('a raise and a ruling hold while the share is missing', async ($, on) => {
  let isMissing = true
  const { commands } = host(on, { answer: () => (isMissing ? missingShare() : undefined) })
  noPanes(on)
  await start($)
  const kept = expect.stringContaining('Kept in this session\'s store, not yet in shop/previews: the share is not mounted')
  const raised = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  expect(raised.result).toEqual(expect.stringMatching(/^Raised D1 /))
  expect(raised.result).toEqual(kept)
  const ruled = await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'D1', ruling: 'D1a' }, { id: 'L14', ruling: 'undo it' }] })
  expect(ruled.result).toEqual(expect.stringMatching(/^Recorded the ruling on D1\. Recorded the ruling on L14\./))
  expect(ruled.result).toEqual(kept)
  isMissing = false
  await $.tool.call({ tool: TOOL, action: 'log', items: [line] })
  expect(events(commands.slice(-1))).toEqual(['raised', 'ruled', 'ruling', 'line'])
})

test('a kept record that the log refuses later is named in the answer of that call', async ($, on) => {
  let isMissing = true
  const { commands } = host(on, {
    answer: command =>
      isMissing ? missingShare() : refuseSome(({ record }) => record.type === 'ruling', 'L99 is not a line of shop/previews.')(command),
  })
  await start($)
  await $.tool.call({ tool: TOOL, action: 'rule', epic: EPIC, items: [{ id: 'L99', ruling: 'undo it' }] })
  isMissing = false
  const next = await $.tool.call({ tool: TOOL, action: 'log', items: [line] })
  expect(next.result).toEqual(
    expect.stringContaining(
      'The log refused what an earlier call kept. the ruling on L99: L99 is not a line of shop/previews. Correct it and send it again.',
    ),
  )
  await $.tool.call({ tool: TOOL, action: 'log', items: [line] })
  expect(commands.at(-1)!.entries).toHaveLength(1)
})

const BAD_EPIC = 'shop/plan.md'
const refuseBadEpic = refuseSome(({ epic }) => epic === BAD_EPIC, 'shop/plan.md cannot be a directory of the log (ENOTDIR).', true)
const entriesOf = ({ entries }: Command) =>
  entries.map(({ epic, record }) => [epic, record.type === 'stop' ? `${record.decision} ${record.event}` : record.type])

test('a call with an epic that can be no directory leaves the epic of the worktree', async ($, on) => {
  const { commands } = host(on, { answer: refuseBadEpic })
  noPanes(on)
  await start($)
  const raised = await $.tool.call({ tool: TOOL, action: 'raise', epic: BAD_EPIC, items: [stop] })
  expect(raised.deny).toBe('Not raised: shop/plan.md cannot be a directory of the log (ENOTDIR).')
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toBe('The ledger of this worktree is empty.')
  await $.tool.call({ tool: TOOL, action: 'log', epic: EPIC, items: [line] })
  await $.tool.call({ tool: TOOL, action: 'log', epic: BAD_EPIC, items: [line] })
  await $.tool.call({ tool: TOOL, action: 'log', items: [line] })
  expect(commands.at(-1)!.entries.map(({ epic }) => epic)).toEqual([EPIC])
})

test('a kept decision whose epic can be no directory goes to the log after an update with the right one', async ($, on) => {
  let isMissing = true
  const { commands } = host(on, { answer: command => (isMissing ? missingShare() : refuseBadEpic(command)) })
  noPanes(on)
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: BAD_EPIC, items: [stop] })
  isMissing = false
  const logged = await $.tool.call({ tool: TOOL, action: 'log', epic: EPIC, items: [line] })
  expect(logged.result).toEqual(expect.stringContaining('(ENOTDIR). Update D1 with the right epic.'))
  const updated = await $.tool.call({ tool: TOOL, action: 'update', epic: EPIC, items: [{ id: 'D1' }] })
  expect(updated.result).toEqual(expect.stringMatching(/^Updated D1\./))
  expect(entriesOf(commands.at(-1)!)).toEqual([[EPIC, 'D1 updated']])
  const moved = await $.tool.call({ tool: TOOL, action: 'update', epic: BAD_EPIC, items: [{ id: 'D1' }] })
  expect(moved.deny).toEqual(expect.stringMatching(/Not in the log: .* Update D1 with the right epic\.$/))
  await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'D1', ruling: 'D1a' }] })
  expect(entriesOf(commands.at(-1)!)).toEqual([[EPIC, 'D1 ruled']])
})

test('an update that names another epic moves the decision, and closes it in the first one', async ($, on) => {
  const { commands } = host(on)
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: 'shop/typo', items: [stop] })
  await $.tool.call({ tool: TOOL, action: 'raise', items: [direction] })
  await $.tool.call({ tool: TOOL, action: 'update', epic: EPIC, items: [{ id: 'D1' }] })
  expect(entriesOf(commands.at(-1)!)).toEqual([[EPIC, 'D1 updated'], ['shop/typo', 'D1 withdrawn']])
  const [here, there] = commands.at(-1)!.entries.map(({ record }) => (record.type === 'stop' ? record.uid : null))
  expect(here).not.toBe(there)
  const check = await $.tool.call({ tool: TOOL, action: 'update', epic: EPIC, items: [{ id: 'D2' }] })
  expect(check.deny).toBe('D2: it is the direction check of shop/typo. Withdraw it and raise it in shop/previews.')
})

test('an epic in an item is refused, also for a line, and nothing is written', async ($, on) => {
  const { commands } = host(on)
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  const count = commands.length
  for (const [action, item] of [['update', { id: 'D1' }], ['log', line]] as const) {
    const answer = await $.tool.call({ tool: TOOL, action, items: [{ ...item, epic: 'shop/other' }] })
    expect(answer.deny).toBe('epic goes beside items, not in an item. Nothing in this call was done.')
  }
  expect(commands.length).toBe(count)
})

test('a refused raise takes back its own decision only, while another call writes', async ($, on) => {
  const release: (() => void)[] = []
  const { commands } = host(on, {
    answer: command =>
      new Promise(resolve => {
        const isCheck = command.entries.some(({ record }) => record.type === 'stop' && record.stop === 'direction')
        release.push(() => resolve(isCheck ? refuse('D4 of other is the direction check of this epic.')(command) : undefined))
        if (release.length === 2) for (const end of release) end()
        if (release.length > 2) resolve(undefined)
      }),
  })
  noPanes(on)
  await start($)
  const [refused, logged] = await Promise.all([
    $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [direction] }),
    $.tool.call({ tool: TOOL, action: 'log', epic: EPIC, items: [line] }),
  ])
  expect(refused.deny).toEqual(expect.stringMatching(/^Not raised: D4 of other/))
  expect(logged.result).toEqual(expect.stringMatching(/^Logged 1 line in/))
  await $.tool.call({ tool: TOOL, action: 'log', items: [line] })
  expect(commands.at(-1)!.entries.map(({ epic }) => epic)).toEqual([EPIC])
})

test('two calls at once each write their own record once', async ($, on) => {
  const release: (() => void)[] = []
  const { commands } = host(on, {
    answer: () =>
      new Promise(resolve => {
        release.push(() => resolve(undefined))
        if (release.length === 2) for (const end of release) end()
      }),
  })
  await start($)
  const log = (did: string) => $.tool.call({ tool: TOOL, action: 'log', epic: EPIC, items: [{ ...line, did }] })
  for (const { result } of await Promise.all([log('First'), log('Second')])) expect(result).toEqual(expect.stringMatching(/^Logged 1 line in/))
  const written = commands.map(({ entries }) => entries.map(({ record }) => (record.type === 'line' ? record.did : record.type)))
  expect(written.sort()).toEqual([['First'], ['Second']])
})

test('a record of a process that stopped is written after 5 minutes, not before', async ($, on) => {
  const orphan = { key: 'call:0', epic: EPIC, isKept: false, record: { type: 'line', at: 1_000, session: 'worktree', ...line } }
  const { clock, commands } = host(on, { stored: { [KEY]: { next: 1, epic: EPIC, decisions: [], pending: [orphan] } } })
  await start($)
  await $.tool.call({ tool: TOOL, action: 'log', items: [line] })
  expect(commands.at(-1)!.entries).toHaveLength(1)
  await clock.advance(5 * 60 * 1000 + 1)
  await $.tool.call({ tool: TOOL, action: 'log', items: [line] })
  expect(commands.at(-1)!.entries.map(({ key, isRetry }) => [key === 'call:0', isRetry])).toEqual([[true, true], [false, false]])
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

test('a refused ruling names the lines whose ruling is recorded', async ($, on) => {
  host(on, { answer: refuseSome(({ record }) => record.type === 'ruling' && record.line === 'L99', 'L99 is not a line of shop/previews.') })
  await start($)
  const items = [{ id: 'L14', ruling: 'keep it' }, { id: 'L99', ruling: 'undo it' }]
  const { deny } = await $.tool.call({ tool: TOOL, action: 'rule', epic: EPIC, items })
  expect(deny).toEqual(expect.stringMatching(/^Recorded the ruling on L14\. .* Not in the log: L99 is not a line of shop\/previews\.$/))
})

test('list reads a line from the log', async ($, on) => {
  const { commands } = host(on, { answer: ({ argv }) => (argv[1] === 'show' ? { stdout: 'L14 [naming] Kept it\n' } : undefined) })
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  const { result } = await $.tool.call({ tool: TOOL, action: 'list', ids: ['L14', 'D1'] })
  expect(commands.at(-1)!.argv.slice(1)).toEqual(['show', '--epic', EPIC, 'L14'])
  expect(result).toEqual(expect.stringMatching(/^D1 \[open\][\s\S]*\n\nL14 \[naming\] Kept it$/))
})

test('list reads a line of the epic that the call names', async ($, on) => {
  const { commands } = host(on, { answer: () => ({ stdout: 'L14 [naming] Kept it\n' }) })
  await start($)
  expect((await $.tool.call({ tool: TOOL, action: 'list', ids: ['L14'] })).deny).toEqual(expect.stringMatching(/^L14: the epic is not known\./))
  expect((await $.tool.call({ tool: TOOL, action: 'list', epic: 'shop/other', ids: ['L14'] })).result).toBe('L14 [naming] Kept it')
  expect(commands.map(({ argv }) => argv.slice(1))).toEqual([['show', '--epic', 'shop/other', 'L14']])
})

test('the tool has no digest action', async ($, on) => {
  const { commands } = host(on)
  await start($)
  expect((await $.tool.call({ tool: TOOL, action: 'digest', epic: EPIC })).deny).toEqual(expect.stringMatching(/^action must be one of/))
  expect(commands).toEqual([])
})

test('list gives the clause test once for the open decisions of an earlier version', async ($, on) => {
  const decisions = [oldDecision, { ...oldDecision, id: 'D2', title: 'Old two' }]
  const { commands } = host(on, { stored: { [KEY]: { next: 3, decisions } } })
  noPanes(on)
  await start($)
  const list = async (ids?: string[]) => (await $.tool.call({ tool: TOOL, action: 'list', ids })).result as string
  for (const text of [await list(), await list(['D1', 'D2'])]) {
    expect(text).toEqual(expect.stringMatching(/^No stop clause: D1, D2\. It is a stop only if the change:\n\(a\)/))
    expect(text).toEqual(expect.stringContaining('The update needs epic too.'))
    expect(text).toEqual(expect.stringContaining('D1 [open] Old one\nNo stop clause: see the test above.'))
    expect(text.split('(c) sends a message')).toHaveLength(2)
  }
  const update = (item: object, epic?: string) => $.tool.call({ tool: TOOL, action: 'update', epic, items: [{ id: 'D1', ...item }] })
  expect((await update({ body: 'x' }, EPIC)).deny).toEqual(expect.stringMatching(/^D1: no stop clause\. It is a stop only if/))
  expect((await update({ stop: 'c', because: 'It sends.' })).deny).toBe(`D1: the epic is not known. ${EPIC_HELP}`)
  expect(commands).toEqual([])
  expect((await update({ stop: 'c', because: 'It sends.' }, EPIC)).result).toBe('Updated D1.')
  expect(commands[0]!.entries[0]!.record).toEqual(expect.objectContaining({ event: 'updated', uid: expect.any(String), stop: 'c' }))
  expect((await $.tool.call({ tool: TOOL, action: 'withdraw', items: [{ id: 'D2', ruling: 'Logged' }] })).result).toBe('Withdrew D2.')
  expect(commands).toHaveLength(1)
})

const GONE = '/tmp/gone'
const goneLedger = {
  next: 2,
  epic: EPIC,
  pending: [],
  decisions: [{ ...oldDecision, stop: 'c', because: 'It sends.', page: null, epic: EPIC, uid: 'u1' }],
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

test('a record of a deleted worktree that the log refuses is named in a toast', async ($, on) => {
  const kept = { key: 'call:0', epic: EPIC, isKept: true, record: { type: 'ruling', at: 1, session: 'gone', line: 'L99', ruling: 'undo it' } }
  const { clock, store } = host(on, {
    answer: refuseSome(({ record }) => record.type === 'ruling', 'L99 is not a line of shop/previews.'),
    stored: { ['ledger:' + GONE]: { ...goneLedger, pending: [kept] } },
  })
  const toasts: unknown[] = []
  on('ui.toast', (_$, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  onlyMissing(on, [GONE])
  await start($)
  await clock.advance(0)
  expect(toasts).toEqual(['Not in the log, from the deleted worktree gone: the ruling on L99: L99 is not a line of shop/previews.'])
  expect(store.has('ledger:' + GONE)).toBe(false)
})

test('the sweep goes on after a ledger that the log does not take', async ($, on) => {
  const gone = (root: string) => ({ ['ledger:' + root]: goneLedger })
  const { clock, commands, store } = host(on, {
    answer: () => (commands.length === 1 ? { exitCode: 1, stdout: '', stderr: 'EACCES' } : undefined),
    stored: { ...gone(GONE), ...gone('/tmp/gone-too') },
  })
  onlyMissing(on, [GONE, '/tmp/gone-too'])
  await start($)
  await clock.advance(0)
  expect(commands).toHaveLength(2)
  expect(store.has('ledger:' + GONE)).toBe(true)
  expect(store.has('ledger:/tmp/gone-too')).toBe(false)
})

test('a raise keeps the decision that another session wrote at the same time', async ($, on) => {
  const { store } = host(on)
  await start($)
  const rival = { ...goneLedger.decisions[0], title: 'Of the other session', uid: 'u2' }
  store.beat(() => ({ next: 2, epic: EPIC, pending: [], decisions: [rival] }))
  const { result } = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  expect(result).toEqual(expect.stringMatching(/^Raised D2 /))
  const list = (await $.tool.call({ tool: TOOL, action: 'list' })).result
  expect(list).toEqual(expect.stringContaining('D1 [open] Of the other session'))
  expect(list).toEqual(expect.stringContaining('D2 [open] Send the vendor a message'))
})

const toolRow = (input: object) =>
  ({ tool_use_id: 'row-1', tool: TOOL, input, isRunning: false, isErrored: false, isInterrupted: false }) as unknown as RenderPropsOf['ToolUse']

test('the card and the pane show the clause, and log draws one line', async ($, on) => {
  host(on)
  on('ui.toast', () => ({ value: undefined }))
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [stop] })
  const clause = 'Stop (c) Outward message: It sends a message to a vendor.'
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
  }
})
