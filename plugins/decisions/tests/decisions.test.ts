import { expect, test } from 'claude-code/testing'

import { CLOSED_TTL_MS } from '../hooks/constants'
import {
  EMPTY_LEDGER,
  apply as applyRequest,
  decisionText,
  listText,
  parseDecisionId,
  parseRequest,
  prune,
} from '../hooks/ledger'
import type { ChangeRequest, ListQuery } from '../hooks/ledger'
import type { Ledger } from '../types'
import { EPIC, TOOL, host, start } from './host'

const raise = (titles: string[]) => ({
  action: 'raise' as const,
  epic: EPIC,
  items: titles.map(title => ({
    title,
    body: `Why ${title} matters.`,
    options: [
      { key: 'a', label: 'Yes' },
      { key: 'b', label: 'No' },
    ],
    recommendation: 'a',
    holds: 'nothing',
    stop: 'd' as const,
    because: `${title} costs more than the run has.`,
  })),
})

type Request = Omit<ChangeRequest, 'epic'> & { epic?: string }
const apply = (ledger: Ledger, request: Request, mention: string | null, now: number) =>
  applyRequest(ledger, { epic: null, ...request }, mention, now)

const applied = (ledger: Ledger, request: Request, mention: string | null = 'call', now = 0) => {
  const result = apply(ledger, request, mention, now)
  if ('error' in result) throw new Error(result.error)

  return result
}

test('raise gives consecutive IDs and keeps the raising call', async () => {
  const first = applied(EMPTY_LEDGER, raise(['One', 'Two']), 'call-1')
  expect(first.touched.map(decision => decision.id)).toEqual(['D1', 'D2'])
  expect(first.touched[0]?.mentions).toEqual(['call-1'])

  const second = applied(first.ledger, raise(['Three']), null)
  expect(second.touched[0]?.id).toBe('D3')
  expect(second.touched[0]?.mentions).toEqual([])
})

test('update, rule and withdraw change the named decision and add their call', async () => {
  const { ledger } = applied(EMPTY_LEDGER, raise(['One', 'Two']), 'call-1')
  const updated = applied(ledger, { action: 'update', items: [{ id: 'd1', title: 'One, refined' }] }, 'call-2')
  expect(updated.touched[0]).toEqual(expect.objectContaining({ title: 'One, refined', mentions: ['call-1', 'call-2'] }))

  const ruled = applied(updated.ledger, { action: 'rule', items: [{ id: 'D1', ruling: 'D1b' }] }, 'call-3')
  expect(ruled.touched[0]).toEqual(expect.objectContaining({ status: 'ruled', ruling: 'D1b' }))

  const withdrawn = applied(ruled.ledger, { action: 'withdraw', items: [{ id: 'D2', ruling: 'No longer needed' }] })
  expect(withdrawn.touched[0]?.status).toBe('withdrawn')
})

test('refuses an unknown ID, a ruling with no text and an ID on raise', async () => {
  const { ledger } = applied(EMPTY_LEDGER, raise(['One']))
  expect(apply(ledger, { action: 'update', items: [{ id: 'D9', body: 'x' }] }, null, 0)).toEqual({
    error: expect.stringMatching(/^D9 is not in/),
  })
  expect(apply(ledger, { action: 'rule', items: [{ id: 'D1' }] }, null, 0)).toEqual({
    error: 'D1: rule needs the ruling.',
  })
  expect(apply(ledger, { ...raise(['t']), items: [{ ...raise(['t']).items[0], id: 'D2' }] }, null, 0)).toEqual({
    error: 'Not raised. Nothing in this call was raised.\nItem 1: raise gives the IDs: leave id out.',
  })
})

test('raise checks each field and names every item that is wrong', async () => {
  const item = raise(['One']).items[0]!
  const items = [{ ...item, page: 123, title: ' ' }, item, { ...item, recommendation: ['a'], options: 'a' }]
  expect(apply(EMPTY_LEDGER, { action: 'raise', epic: EPIC, items }, null, 0)).toEqual({
    error: [
      'Not raised. Nothing in this call was raised.',
      'Item 1: title is empty.',
      'Item 1: page must be text.',
      'Item 3: recommendation must be text.',
      'Item 3: options must be an array.',
    ].join('\n'),
  })
})

test('rule and withdraw change only the status and the ruling', async () => {
  const { ledger, touched } = applied(EMPTY_LEDGER, raise(['One']))
  const extra = { id: 'D1', ruling: ' a ', title: 'Other', stop: 'b' as const, because: 'Other.', body: 'Other.' }
  for (const [action, status] of [['rule', 'ruled'], ['withdraw', 'withdrawn']] as const) {
    expect(applied(ledger, { action, items: [extra] }).touched[0]).toEqual({ ...touched[0], status, ruling: 'a' })
  }
})

test('prune drops old closed decisions and restarts the IDs when the ledger empties', async () => {
  const { ledger } = applied(EMPTY_LEDGER, raise(['One']))
  const ruled = applied(ledger, { action: 'rule', items: [{ id: 'D1', ruling: 'a' }] }).ledger
  expect(prune(ruled, CLOSED_TTL_MS - 1).decisions).toHaveLength(1)
  expect(prune(ruled, CLOSED_TTL_MS)).toEqual({ next: 1, decisions: [], epic: EPIC, pending: [] })
})

test('list text names the options and the recommendation of an open decision', async () => {
  const { touched } = applied(EMPTY_LEDGER, raise(['One']))
  expect(decisionText(touched[0]!)).toBe('D1 [open] One\nStop (d) Over budget: One costs more than the run has.\nWhy One matters.\n\nHolds: nothing\n- D1a: Yes\n- D1b: No\nRecommendation: D1a (Yes)')
  expect(parseDecisionId(' d12 ')).toBe('D12')
  expect(parseDecisionId('D1a')).toBe(null)
})

// D1–D8 ruled with rulings `a1`–`a8`, D9 open.
const longLedger = () => {
  let { ledger } = applied(EMPTY_LEDGER, raise(['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']))
  for (let index = 1; index <= 8; index += 1) {
    ledger = applied(ledger, { action: 'rule', items: [{ id: `D${index}`, ruling: `a${index}` }] }).ledger
  }

  return ledger
}

const query = (input: Record<string, unknown>): ListQuery => {
  const request = parseRequest({ action: 'list', ...input })
  if ('error' in request || request.action !== 'list') throw new Error('not a list request')

  return request.query
}

test('list shows the open decisions in full and the 5 latest closed ones in one line', async () => {
  expect(listText(longLedger(), query({}))).toBe(
    [
      `Epic: ${EPIC}`,
      'D9 [open] Nine\nStop (d) Over budget: Nine costs more than the run has.\nWhy Nine matters.\n\nHolds: nothing\n- D9a: Yes\n- D9b: No\nRecommendation: D9a (Yes)',
      'Latest closed (5 of 8):\nD8 [ruled] Eight · Ruling: a8\nD7 [ruled] Seven · Ruling: a7\n' +
        'D6 [ruled] Six · Ruling: a6\nD5 [ruled] Five · Ruling: a5\nD4 [ruled] Four · Ruling: a4',
      '3 older closed: list with before: "D4". To read a decision in full: list with ids, such as ids: ["D4"].',
    ].join('\n\n'),
  )
})

test('list with before pages through the older closed decisions', async () => {
  const ledger = longLedger()
  expect(listText(ledger, query({ before: 'D4', limit: 2 }))).toBe(
    'Closed before D4 (2 of 8):\nD3 [ruled] Three · Ruling: a3\nD2 [ruled] Two · Ruling: a2\n\n' +
      '1 older closed: list with before: "D2". To read a decision in full: list with ids, such as ids: ["D2"].',
  )
  expect(listText(ledger, query({ before: 'd2' }))).toBe('Closed before D2 (1 of 8):\nD1 [ruled] One · Ruling: a1')
  expect(listText(ledger, query({ before: 'D1' }))).toBe('No closed decisions before D1.')
})

test('list with ids gives each decision in full and names the missing ones', async () => {
  expect(listText(longLedger(), query({ ids: ['D2', 'D40'] }))).toBe(
    'D2 [ruled] Two\nStop (d) Over budget: Two costs more than the run has.\nWhy Two matters.\n\nHolds: nothing\n- D2a: Yes\n- D2b: No\nRecommendation: D2a (Yes)\nRuling: a2\n\n' +
      "D40 is not in this worktree's ledger. A closed decision leaves it 7 days after its last change.",
  )
  expect(listText(EMPTY_LEDGER, query({ ids: ['D1'] }))).toEqual(expect.stringMatching(/^D1 is not in/))
  expect(listText(EMPTY_LEDGER, query({}))).toBe('The ledger of this worktree is empty.')
})

test('list without open decisions says so and refuses bad arguments', async () => {
  const { ledger } = applied(EMPTY_LEDGER, raise(['One']))
  const withdrawn = applied(ledger, { action: 'withdraw', items: [{ id: 'D1', ruling: 'superseded' }] }).ledger
  expect(listText(withdrawn, query({}))).toBe(
    `Epic: ${EPIC}\n\n` +
      'No open decisions.\n\nLatest closed (1 of 1):\nD1 [withdrawn] One · Reason: superseded',
  )
  expect(parseRequest({ action: 'list', ids: [] })).toEqual({ error: expect.stringMatching(/^ids must be/) })
  expect(parseRequest({ action: 'list', ids: ['D1a'] })).toEqual({ error: expect.stringMatching(/^ids must be/) })
  expect(parseRequest({ action: 'list', ids: ['D1'], before: 'D3' })).toEqual({ error: expect.stringMatching(/not both/) })
  expect(parseRequest({ action: 'list', before: 'soon' })).toEqual({ error: expect.stringMatching(/^before must be/) })
  expect(parseRequest({ action: 'list', limit: 0 })).toEqual({ error: expect.stringMatching(/^limit must be/) })
  expect(parseRequest({ action: 'list', limit: 2.5 })).toEqual({ error: expect.stringMatching(/^limit must be/) })
})

test('the tool stores the ledger of the session root', async ($, on) => {
  host(on)

  await start($)
  const raised = await $.tool.call({ tool: TOOL, ...raise(['One', 'Two']) })
  expect(raised.result).toBe(
    'Raised D1 (One), D2 (Two). Use only these IDs. Continue the work that they do not block.',
  )

  const listed = await $.tool.call({ tool: TOOL, action: 'list' })
  expect(listed.result).toEqual(expect.stringMatching(/^Epic: shop\/previews\n\nD1 \[open\] One\n[\s\S]*\n\nD2 \[open\] Two\n/))
  const one = await $.tool.call({ tool: TOOL, action: 'list', ids: ['D2'] })
  expect(one.result).toEqual(expect.stringMatching(/^D2 \[open\] Two\n/))
  const wrong = await $.tool.call({ tool: TOOL, action: 'list', limit: 0 })
  expect(wrong).toEqual(expect.objectContaining({ deny: expect.stringMatching(/^limit must be/) }))

  const refused = await $.tool.call({ tool: TOOL, action: 'rule', items: [{ id: 'D7', ruling: 'a' }] })
  expect(refused).toEqual(expect.objectContaining({ deny: expect.stringMatching(/^D7 is not in/) }))
})
