import { expect, test } from 'claude-code/testing'

import { EMPTY_LEDGER, apply, groupDecisions, listText } from '../hooks/ledger'
import type { Item } from '../hooks/ledger'
import { parseRecord } from '../log/contract.ts'
import type { Decision, Ledger } from '../types'
import { EPIC, KEY, TOOL, host, start } from './host'

const card = { title: 'Send it', body: 'Why it matters.', holds: '#12 and the fix on it', stop: 'c', because: 'It sends a message.' }
const { holds: _holds, ...unheld } = card
const live = { ...card, title: 'Checks are off', live: true }

const change = (ledger: Ledger, action: 'raise' | 'update', items: Item[], now = 0) => apply(ledger, { action, epic: EPIC, items }, null, now)
const done = (ledger: Ledger, action: 'raise' | 'update', items: Item[], now = 0) => {
  const result = change(ledger, action, items, now)
  if ('error' in result) throw new Error(result.error)

  return result
}
const textOf = ({ title, body }: Decision) => [title, body]
const raised = (item: Item) => textOf(done(EMPTY_LEDGER, 'raise', [item]).touched[0]!)
const updated = (from: Item, item: Item) => textOf(done(done(EMPTY_LEDGER, 'raise', [from]).ledger, 'update', [{ id: 'D1', ...item }]).touched[0]!)

const LIVE_TEXT = ['LIVE: Checks are off', 'Why it matters.\n\nHolds: #12 and the fix on it']

test('the fields and the text forms give the same card', async () => {
  const forms = [
    live,
    { ...unheld, title: 'LIVE: Checks are off', body: 'Why it matters.\n\nHolds: #12 and the fix on it\n' },
    { ...unheld, title: 'LIVE:Checks are off', body: 'Why it matters.\n**Holds:** #12 and the fix on it' },
    { ...unheld, title: 'LIVE: Checks are off', body: 'Why it matters.\n**Holds: #12 and the fix on it**' },
    { ...live, title: 'LIVE: Checks are off', body: 'Why it matters.\nHolds: #12 and the fix on it' },
  ]
  for (const form of forms) expect(raised(form)).toEqual(LIVE_TEXT)
  expect(raised({ ...card, live: false })[0]).toBe('Send it')
})

test('a raise refuses a missing, a wrong and a contradictory mark', async () => {
  const cases: [Item, string][] = [
    [unheld, 'holds is missing: one line that names the pull requests and the work that wait on the ruling, or "nothing".'],
    [{ ...card, holds: ' ' }, 'holds is empty.'],
    [{ ...unheld, body: 'Why.\nHolds:' }, 'holds is empty.'],
    [{ ...card, holds: 3 }, 'holds must be text.'],
    [{ ...card, holds: '#1\n#2' }, 'holds must be one line.'],
    [{ ...card, title: 'One\rTwo' }, 'title must be one line.'],
    [{ ...card, holds: 'x'.repeat(501) }, 'holds has at most 500 characters.'],
    [{ ...unheld, body: 'Why.\nHolds: ' + 'x'.repeat(501) }, 'holds has at most 500 characters.'],
    [{ ...card, live: 'yes' }, 'live must be true or false.'],
    [{ ...card, title: 'LIVE: x', live: false }, 'live is false, but the title starts with "LIVE:". Make them agree.'],
    [{ ...card, body: 'Why.\nHolds: #13' }, 'holds and the last body line "Holds:" differ. Give one of them.'],
    [{ ...card, title: 'LIVE: LIVE: x' }, 'title has "LIVE:" twice.'],
    [{ ...unheld, body: 'Why.\nHolds: #1\n\nHolds: #2' }, 'body ends with two "Holds:" lines. Keep one.'],
    [{ ...card, title: 'LIVE:' }, 'title is empty.'],
    [{ ...unheld, body: 'Holds: #12' }, 'body is empty.'],
    [{ ...live, title: 'x'.repeat(195) }, 'title has at most 200 characters, "LIVE:" included.'],
    [{ ...card, body: 'x'.repeat(19_990) }, 'body has at most 20000 characters, its "Holds:" line included.'],
  ]
  for (const [item, reason] of cases) {
    expect(change(EMPTY_LEDGER, 'raise', [item])).toEqual({ error: `Not raised. Nothing in this call was raised.\nItem 1: ${reason}` })
  }
  expect(raised({ ...live, title: 'x'.repeat(194) })[0]).toHaveLength(200)
})

test('an update keeps the marks that it does not name, and changes those that it does', async () => {
  expect(updated(live, { title: 'Checks are off on two sites' })).toEqual(['LIVE: Checks are off on two sites', LIVE_TEXT[1]])
  expect(updated(live, { body: 'More.' })).toEqual([LIVE_TEXT[0], 'More.\n\nHolds: #12 and the fix on it'])
  expect(updated(live, { live: false, holds: 'nothing' })).toEqual(['Checks are off', 'Why it matters.\n\nHolds: nothing'])
  expect(updated(card, { live: true })).toEqual(['LIVE: Send it', LIVE_TEXT[1]])
  expect(updated(card, { title: 'LIVE: Send it', body: 'More.\nHolds: #13' })).toEqual(['LIVE: Send it', 'More.\n\nHolds: #13'])
  const { ledger } = done(EMPTY_LEDGER, 'raise', [card])
  expect(change(ledger, 'update', [{ id: 'D1', holds: '' }])).toEqual({ error: 'D1: holds is empty.' })
})

test('open cards are in the order live, work waits, nothing waits, each oldest first', async () => {
  let { ledger } = done(EMPTY_LEDGER, 'raise', [{ ...card, holds: 'nothing' }], 1)
  for (const [at, item] of [[2, { ...card, holds: 'Nothing.' }], [3, card], [4, live], [5, card], [6, live]] as const) {
    ledger = done(ledger, 'raise', [item], at).ledger
  }
  ledger = done(ledger, 'update', [{ id: 'D3', title: 'Changed last' }], 9).ledger
  const ids = (decisions: Decision[]) => decisions.map(({ id }) => id)
  const { live: urgent, work, nothing } = groupDecisions(ledger.decisions)
  expect([ids(urgent), ids(work), ids(nothing)]).toEqual([['D4', 'D6'], ['D3', 'D5'], ['D1', 'D2']])
  expect(ids(ledger.decisions)).toEqual(['D1', 'D2', 'D3', 'D4', 'D5', 'D6'])
  const query = { ids: null, before: null, limit: 5 }
  expect([...listText(ledger, query).matchAll(/^(D\d) \[open\]/gm)].map(([, id]) => id)).toEqual(['D4', 'D6', 'D3', 'D5', 'D1', 'D2'])
  expect([...listText(ledger, { ...query, ids: ['D1', 'D4'] }).matchAll(/^(D\d) \[open\]/gm)].map(([, id]) => id)).toEqual(['D1', 'D4'])
})

test('a card that an old session changed waits as work, and an update marks it again', async () => {
  const { ledger } = done(EMPTY_LEDGER, 'raise', [{ ...live, holds: 'nothing' }])
  const old = { ...ledger, decisions: ledger.decisions.map(decision => ({ ...decision, title: 'Renamed', body: 'Replaced.' })) }
  expect(groupDecisions(old.decisions).work).toHaveLength(1)
  const { touched } = done(old, 'update', [{ id: 'D1', live: true, holds: '#12' }])
  expect(textOf(touched[0]!)).toEqual(['LIVE: Renamed', 'Replaced.\n\nHolds: #12'])
})

test('a live raise says to ring for each live card, and the record has what the card holds and names', async ($, on) => {
  const { commands } = host(on)
  await start($)
  const long = `The "checks" of \`#34\` are off ${'x'.repeat(90)}`
  const { result } = await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [live, card, { ...live, title: long, stop: 'e' }] })
  const [first, ...rest] = (result as string).split('\n\n')
  expect(first).toBe(`Raised D1 (LIVE: Checks are off), D2 (Send it), D3 (LIVE: ${long}). Use only these IDs. Continue the work that they do not block.`)
  expect(rest[0]).toBe(
    'D1 is live in production. Ring for it now, in a ring of its own, with reason c and this text: "LIVE: Checks are off". ' +
      'Then build the fix before other work. Only the part that clause (c) covers waits for the ruling.',
  )
  const [, text] = /with reason e and this text: "([^"]*)"\./.exec(rest[1]!)!
  expect(text).toHaveLength(80)
  expect(text).toEqual(expect.stringMatching(/^LIVE: The checks of #34 are off x+…$/))
  expect(rest).toHaveLength(2)
  const { record } = commands[0]!.entries[2]!
  expect(record).toEqual(expect.objectContaining({ holds: '#12 and the fix on it', refs: ['#34', '#12'] }))
})

test('a card from before the clauses takes an update of its marks', async ($, on) => {
  const old = { id: 'D1', title: 'Old', body: 'Text.', options: [], recommendation: null, status: 'open', ruling: null, mentions: [], raisedAt: 1, changedAt: 1 }
  host(on, { stored: { [KEY]: { next: 2, decisions: [old] } } })
  await start($)
  const update = { id: 'D1', stop: 'c', because: 'It sends.' }
  expect((await $.tool.call({ tool: TOOL, action: 'update', epic: EPIC, items: [update] })).result).toBe('Updated D1.')
  expect((await $.tool.call({ tool: TOOL, action: 'update', items: [{ id: 'D1', holds: '#12' }] })).result).toBe('Updated D1.')
  expect((await $.tool.call({ tool: TOOL, action: 'list' })).result).toEqual(expect.stringContaining('Text.\n\nHolds: #12'))
})

test('a card that becomes live by an update is rung for once', async ($, on) => {
  host(on)
  await start($)
  await $.tool.call({ tool: TOOL, action: 'raise', epic: EPIC, items: [card] })
  const update = async (item: object) => (await $.tool.call({ tool: TOOL, action: 'update', items: [{ id: 'D1', ...item }] })).result
  expect(await update({ live: true })).toEqual(expect.stringMatching(/^Updated D1\.\n\nD1 is live in production\. Ring for it now, .* with reason c and this text: "LIVE: Send it"\./))
  expect(await update({ live: true, body: 'More.' })).toBe('Updated D1.')
  expect((await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'D1', ruling: 'Yes' }] })).result).not.toEqual(expect.stringContaining('Ring'))
})

test('the end of an old card cannot keep its ruling out of the log', async ($, on) => {
  const old = (id: string, end: string) => ({
    id, title: 'Old', body: 'Text.\nHolds:' + end, options: [], recommendation: null, status: 'open', ruling: null, mentions: [], raisedAt: 1, changedAt: 1,
    stop: 'c', because: 'It sends.', page: null, epic: EPIC, uid: id,
  })
  const { commands } = host(on, { stored: { [KEY]: { next: 3, epic: EPIC, pending: [], decisions: [old('D1', ' ' + 'x'.repeat(600)), old('D2', ''), old('D3', '')] } } })
  await start($)
  await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'D1', ruling: 'Yes' }, { id: 'D2', ruling: 'Yes' }] })
  await $.tool.call({ tool: TOOL, action: 'update', items: [{ id: 'D3', body: 'New.' }] })
  expect((await $.tool.call({ tool: TOOL, action: 'list', ids: ['D3'] })).result).not.toEqual(expect.stringContaining('Holds:'))
  const records = commands.flatMap(({ entries }) => entries.map(({ record }) => parseRecord(record))).slice(0, 2)
  expect(records).toEqual([expect.objectContaining({ event: 'ruled', holds: 'x'.repeat(500) }), expect.objectContaining({ event: 'ruled', holds: null })])
})
