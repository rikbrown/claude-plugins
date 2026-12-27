import { expect, test } from 'claude-code/testing'

import type { OpenStop } from '../log/contract.ts'
import type { Command } from './host'
import { EPIC, KEY, TOOL, host, missingShare, start } from './host'

const card = { title: 'Merge #12 with no walk?', body: 'Why.', holds: 'nothing', stop: 'c', because: 'It sends a message.' }
const theirs = {
  id: 'D9', title: 'May #12 merge?', body: 'Text.', options: [], recommendation: null, status: 'open', ruling: null, mentions: [], raisedAt: 500, changedAt: 500,
  stop: 'c', because: 'It sends.', page: null, epic: 'shop/other', uid: 'u9',
}
const OTHER = '/tmp/other-work'
const other = (...decisions: object[]) => ({ ['ledger:' + OTHER]: { next: 10, epic: 'shop/other', pending: [], decisions } })
const onShare = (fields: Partial<OpenStop> = {}): OpenStop => ({
  uid: 'u7', id: 'D7', session: 'far', epic: 'shop/far/deep', title: 'Arm #12?', raisedAt: 400, refs: ['#12'], ...fields,
})
const share = (...stops: OpenStop[]) => ({ argv }: Command) => (argv[1] === 'stops' ? { stdout: JSON.stringify(stops) } : undefined)
const isThere = (on: Parameters<typeof host>[0], gone: string[] = []) =>
  on('fs.stat', (_$, e) => (gone.includes(e.path) ? { deny: 'ENOENT' } : { value: { kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false } }))

const HEADING = 'Open stops of other sessions name the same work:'
const RULE =
  'One question gets one card. Where theirs stays: tell that session what waits here, then withdraw yours and do not ring for it. ' +
  'If you cannot reach that session, keep yours and ring. Where yours stays: keep it, and tell that session to withdraw its card if it has not done so. For another question about the same work, keep both.'
const linesOf = (result: unknown) => String(result).split('\n').filter(row => row.startsWith('- '))

test('a raise lists the open card of another worktree, and which one stays', async ($, on) => {
  const { commands } = host(on, { stored: other(theirs) })
  isThere(on)
  await start($)
  const raise = (item: object) => $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [item] })
  expect((await raise(card)).result).toBe(
    [
      'Raised D1 (Merge #12 with no walk?). Use only these IDs. Continue the work that they do not block.',
      [HEADING, '- D1 (#12): D9 of other-work in shop/other, "May #12 merge?", raised 0 minutes ago. If it is the same question, theirs stays.', RULE].join('\n'),
    ].join('\n\n'),
  )
  expect(commands.at(-1)!.argv.slice(1)).toEqual(['stops', '#12'])
  const live = (await raise({ ...card, live: true })).result as string
  expect(linesOf(live)).toEqual(['- D2 (#12): D9 of other-work in shop/other, "May #12 merge?", raised 0 minutes ago. If it is the same question, yours stays.'])
  expect(live.indexOf(HEADING)).toBeLessThan(live.indexOf('D2 is live in production. Ring for it now'))
})

test('two worktrees that raise at once keep the same card', async ($, on) => {
  let root = '/tmp/one'
  const results: Record<string, string> = {}
  const raise = async () => {
    const here = root
    results[here] = (await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [card] })).result as string
  }
  let isFirst = true
  host(on, {
    root: () => root,
    answer: async () => {
      if (!isFirst) return undefined
      isFirst = false
      root = '/tmp/two'
      await raise()
      root = '/tmp/one'

      return undefined
    },
  })
  isThere(on)
  await start($)
  await raise()
  const stays = Object.values(results).map(result => /same question, (\w+) stays/.exec(result)?.[1])
  expect(stays.toSorted()).toEqual(['theirs', 'yours'])
})

test('a batch with a live duplicate, another question and an unrelated stop', async ($, on) => {
  host(on, { stored: other({ ...theirs, title: 'LIVE: Checks are off since #12' }, { ...theirs, id: 'D10', uid: 'u10', title: 'Who tests #13?', raisedAt: 2000 }) })
  isThere(on)
  await start($)
  const items = [{ ...card, live: true }, { ...card, title: 'Ship #13 today?' }, { ...card, title: 'Email the vendor?' }]
  const result = (await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items })).result as string
  expect(linesOf(result)).toEqual([
    '- D1 (#12): D9 of other-work in shop/other, "LIVE: Checks are off since #12", raised 0 minutes ago. If it is the same question, theirs stays.',
    '- D2 (#13): D10 of other-work in shop/other, "Who tests #13?", raised 0 minutes ago. If it is the same question, yours stays.',
  ])
  expect(result.split('\n\n').at(-1)).toEqual(expect.stringMatching(/^D1 is live in production\. If you keep it, ring for it now, in a ring of its own, /))
})

test('a card from before the clauses matches, with no epic', async ($, on) => {
  const { stop: _stop, because: _because, page: _page, epic: _epic, uid: _uid, ...old } = theirs
  host(on, { stored: other(old) })
  isThere(on)
  await start($)
  const { result } = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [card] })
  expect(linesOf(result)).toEqual(['- D1 (#12): D9 of other-work, "May #12 merge?", raised 0 minutes ago. If it is the same question, theirs stays.'])
})

test('a card of another machine matches, and one that this machine knows takes its state from the ledger', async ($, on) => {
  const known = [onShare({ uid: 'u9', id: 'D9' }), onShare({ uid: 'closed', id: 'D8' }), onShare({ uid: 'kept', id: 'D6' })]
  const pending = { key: 'call:0', epic: EPIC, isKept: true, record: { type: 'stop', uid: 'kept', event: 'withdrawn', at: 1 } }
  const ledger = other(theirs, { ...theirs, id: 'D8', uid: 'closed', status: 'ruled', ruling: 'Yes', changedAt: 900 })
  host(on, { stored: { ['ledger:' + OTHER]: { ...Object.values(ledger)[0]!, pending: [pending] } }, answer: share(onShare(), ...known) })
  isThere(on)
  await start($)
  const { result } = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [card] })
  expect(linesOf(result)).toEqual([
    '- D1 (#12): D7 of far in shop/far/deep, "Arm #12?", raised 0 minutes ago. If it is the same question, theirs stays.',
    '- D1 (#12): D9 of other-work in shop/other, "May #12 merge?", raised 0 minutes ago. If it is the same question, theirs stays.',
  ])
})

test('own cards and those of a deleted worktree do not match', async ($, on) => {
  host(on, { stored: { ...other(theirs), [KEY]: { next: 4, epic: EPIC, pending: [], decisions: [{ ...theirs, id: 'D3', uid: 'u3' }] } }, answer: share(onShare({ uid: 'u3' })) })
  isThere(on, [OTHER])
  await start($)
  const { result } = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [card] })
  expect(result).toBe('Raised D4 (Merge #12 with no walk?). Use only these IDs. Continue the work that they do not block.')
})

test('the list has 5 matches, pull requests before tickets, and counts the others', async ($, on) => {
  const tickets = Array.from({ length: 6 }, (_, index) => onShare({ uid: 't' + index, id: 'D' + index, title: 'Part ' + index, refs: ['ENG-100'], raisedAt: index }))
  host(on, { answer: share(...tickets, onShare()) })
  await start($)
  const { result } = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [{ ...card, body: 'Part of ENG-100.' }] })
  const lines = linesOf(result)
  expect(lines).toHaveLength(6)
  expect(lines[0]).toEqual(expect.stringContaining('D7 of far'))
  expect(lines[5]).toBe('- 2 more are not shown.')
})

test('a raise that names no work searches nothing, and other actions do not search', async ($, on) => {
  const { commands } = host(on)
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [{ ...card, title: 'Email the vendor?' }] })
  await $.tool.call({ tool: TOOL, action: 'update', items: [{ id: 'D1', title: 'Email about #14?' }] })
  expect(commands.map(({ argv }) => argv[1])).toEqual(['write', 'write'])
})

test('a search that fails leaves the raise and the matches of this machine', async ($, on) => {
  const { opened } = host(on, { stored: other(theirs), answer: ({ argv }) => (argv[1] === 'stops' ? { exitCode: 1, stdout: '', stderr: 'EIO.' } : undefined) })
  isThere(on)
  await start($)
  const result = (await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [card, card] })).result as string
  expect(linesOf(result)).toHaveLength(2)
  expect(result.split('\n\n').at(-1)).toBe('The stops of other machines were not searched: EIO. D1, D2 are raised: do not raise them again.')
  expect(opened).toEqual(['decisions'])
})

test('a search that breaks leaves the raise, and says what stands', async ($, on) => {
  host(on, { stored: { 'ledger:/tmp/odd': { next: 2, decisions: [{ ...theirs, title: null, body: null, pending: 1 }], pending: 3 } } })
  isThere(on)
  await start($)
  const { result } = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [card] })
  expect(result).toEqual(expect.stringMatching(/\n\nThe stops of other sessions were not searched: .* D1 is raised: do not raise it again\.$/))
})

test('a raise whose write found the share missing does not search the share', async ($, on) => {
  const { commands } = host(on, { stored: other(theirs), answer: missingShare })
  isThere(on)
  await start($)
  const result = (await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [card] })).result as string
  expect(commands.map(({ argv }) => argv[1])).toEqual(['write'])
  expect(linesOf(result)).toHaveLength(1)
  expect(result).toEqual(expect.stringContaining('The stops of other machines were not searched: the share is not mounted, or does not answer. D1 is raised: do not raise it again.'))
})

test('a match says how old the card is', async ($, on) => {
  const HOUR = 60 * 60 * 1000
  const aged = [59 * 60 * 1000, HOUR, 47 * HOUR, 90 * 24 * HOUR].map((age, index) => onShare({ uid: 'a' + index, raisedAt: 1000 - age }))
  host(on, { answer: share(...aged) })
  await start($)
  const { result } = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [card] })
  expect(linesOf(result).map(line => /raised (.*) ago/.exec(line)?.[1])).toEqual(['90 days', '47 hours', '1 hour', '59 minutes'])
})

test('the pane opens before the search', async ($, on) => {
  const openedAtSearch: number[] = []
  const { opened } = host(on, {
    answer: ({ argv }) => {
      if (argv[1] === 'stops') openedAtSearch.push(opened.length)

      return undefined
    },
  })
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [card] })
  expect(openedAtSearch).toEqual([1])
})
