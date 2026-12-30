import type { EngineInterface } from 'claude-code'

import { EPIC_HELP, isLive } from '../log/contract.ts'
import type { Decision } from '../types'
import { actsText, applyActs } from './acts'
import type { ActRequest } from './acts'
import { baseName, flush, runLog } from './epicLog'
import type { Flushed } from './epicLog'
import {
  apply,
  enqueue,
  listText,
  movedText,
  parseItems,
  placeText,
  resultText,
  rulingText,
  splitRulings,
  stopEntries,
  takeBack,
  writtenText,
} from './ledger'
import type { ChangeRequest, ListQuery, LinkRequest, LogEntry, LogRequest } from './ledger'
import { change, changeActs, load, storeKey } from './ledgerStore'
import { readPages, refreshEpic } from './lookStore'
import { readMessages } from './messageStore'
import { openPane } from './navigation'
import { pagesText } from './pages'
import { messagesText } from './replies'
import { liveText, raisedTexts } from './sameWork'

type Answer = { result: string } | { deny: string }

// `mention`: null for a call that the main transcript does not draw (a subagent's).
export type Call = { id: string; mention: string | null }

async function common($: EngineInterface) {
  return { at: await $.clock.now(), session: baseName(await $.session.root()) }
}

const join = (sentences: (string | null)[]) => sentences.filter(Boolean).join(' ')

type Epics = { before: string | null; after: string | null }

// Writes the records of a call. A log that refuses them takes back the raised decisions, and the epic when that is the
// reason.
async function send($: EngineInterface, call: Call, entries: LogEntry[], raised: string[], epic: Epics): Promise<Flushed & { isRefused: boolean }> {
  const written = await flush($, await storeKey($), call.id)
  const isRefused = entries.length > 0 && written.refusals.size === entries.length
  const isRestored = written.isWrongEpic && epic.before !== epic.after
  if (isRefused || isRestored) {
    await change($, stored => {
      const ledger = isRefused ? takeBack(stored, raised) : stored

      return { ledger: isRestored ? { ...ledger, epic: ledger.epic ?? epic.before } : ledger }
    })
  }

  return { ...written, isRefused }
}

export async function answerList($: EngineInterface, { epic: named, ...query }: ListQuery, isSubagent: boolean): Promise<Answer> {
  const { ledger, acts } = await load($)
  if (query.ids === null) {
    const isFirstPage = query.before === null
    const yours = isFirstPage ? actsText(acts, null) : null
    const pages = isFirstPage ? pagesText(await readPages($, ledger.epic)) : null
    const messages = isFirstPage && !isSubagent ? messagesText(await readMessages($)) : null

    return { result: [listText(ledger, query), pages, yours, messages].filter(Boolean).join('\n\n') }
  }
  const [decisions, lines, yours] = ['D', 'L', 'Y'].map(prefix => query.ids!.filter(id => id.startsWith(prefix))) as [string[], string[], string[]]
  const epic = named ?? ledger.epic
  const parts = decisions.length === 0 ? [] : [listText(ledger, { ...query, ids: decisions })]
  if (yours.length > 0) parts.push(actsText(acts, yours)!)
  if (lines.length > 0 && epic === null) return { deny: `${lines.join(', ')}: the epic is not known. ${EPIC_HELP}` }
  if (lines.length > 0) {
    const ran = await runLog($, ['show', '--epic', epic!, ...lines])
    parts.push('problem' in ran ? `${lines.join(', ')}: ${ran.problem}` : ran.stdout)
  }

  return { result: parts.join('\n\n') }
}

export async function answerActs($: EngineInterface, request: ActRequest, call: Call): Promise<Answer> {
  const now = await $.clock.now()
  const changed = await changeActs<{ text: string; isListed: boolean }>($, stored => applyActs(stored, request, call.id, now))
  if ('error' in changed) return { deny: changed.error }
  // The act is listed: a pane that does not open must not make the session list it again.
  if (changed.isListed) await openPane($, false).catch(() => undefined)

  return { result: changed.text }
}

// Of a log or a link call: one record for each item.
export async function answerRecords($: EngineInterface, request: LogRequest | LinkRequest, call: Call): Promise<Answer> {
  const { action } = request
  const parsed = parseItems(request, await common($))
  if ('error' in parsed) return { deny: parsed.error }
  const { records } = parsed
  const kept = await change<{ epic: string; before: string | null; entries: LogEntry[] }>($, stored => {
    const epic = request.epic ?? stored.epic
    if (epic === null) return { error: `Not ${action === 'log' ? 'logged' : 'linked'}: the epic is not known. ${EPIC_HELP}` }
    const entries = records.map(record => ({ epic, record }))

    return { ledger: enqueue({ ...stored, epic }, call.id, entries), epic, before: stored.epic, entries }
  })
  if ('error' in kept) return { deny: kept.error }
  const { epic, before, entries } = kept
  const written = await send($, call, entries, [], { before, after: epic })
  if (before !== epic || written.looks.length > 0 || (action === 'link' && written.problem === null)) refreshEpic($, true)
  const answered = writtenText(epic, records, written, action)
  const moved = written.isWrongEpic ? null : movedText(before, epic)

  return 'result' in answered ? { result: join([answered.result, moved]) } : { deny: join([answered.deny, moved]) }
}

const liveIds = (decisions: Decision[]) => new Set(decisions.filter(({ title }) => isLive(title)).map(({ id }) => id))

export async function answerChange($: EngineInterface, request: ChangeRequest, call: Call): Promise<Answer> {
  const { action } = request
  const { at, session } = await common($)
  const split = action === 'rule' ? splitRulings(request.items, { at, session }) : { rulings: [], rest: request.items }
  if ('error' in split) return { deny: split.error }
  const { rulings, rest } = split
  const changed = await change<{ touched: Decision[]; wasLive: Set<string>; epic: string | null; before: string | null; entries: LogEntry[] }>($, stored => {
    const applied =
      rulings.length > 0 && rest.length === 0
        ? { ledger: { ...stored, epic: request.epic ?? stored.epic }, touched: [], left: [] }
        : apply(stored, { ...request, items: rest }, call.mention, at)
    if ('error' in applied) return applied
    const { epic } = applied.ledger
    if (rulings.length > 0 && epic === null) return { error: `Not recorded: the epic is not known. ${EPIC_HELP}` }
    const entries = [
      ...stopEntries(applied.touched, action, session),
      ...stopEntries(applied.left, 'withdraw', session),
      ...rulings.map(record => ({ epic: epic!, record })),
    ]

    return { ledger: enqueue(applied.ledger, call.id, entries), touched: applied.touched, wasLive: liveIds(stored.decisions), epic, before: stored.epic, entries }
  })
  if ('error' in changed) return { deny: changed.error }

  const { touched, wasLive, epic, before, entries } = changed
  const raised = action === 'raise' ? touched.map(decision => decision.id) : []
  const written = await send($, call, entries, raised, { before, after: epic })
  const refusals = [...written.refusals.values()].join(' ')
  const place = epic === null ? null : placeText(epic, written)
  const moved = written.isWrongEpic ? null : movedText(before, epic)
  const firstRuling = entries.length - rulings.length
  const recorded = rulings.filter((_, index) => !written.refusals.has(firstRuling + index))
  if (before !== epic || (recorded.length > 0 && written.problem === null)) refreshEpic($, true)
  if (written.isRefused && action === 'raise') return { deny: join([`Not raised: ${refusals}`, place, moved]) }
  const done = [touched.length === 0 ? null : resultText(action, touched), recorded.length === 0 ? null : rulingText(recorded)]
  if (refusals !== '') {
    const advice = written.isWrongEpic && touched.length > 0 ? `Update ${touched.map(({ id }) => id).join(', ')} with the right epic.` : null

    return { deny: join([...done, `Not in the log: ${refusals}`, advice, place, moved]) }
  }
  const result = join([...done, place, moved])
  if (action === 'raise') {
    // The cards are raised: a pane that does not open must not make the session raise them again.
    await openPane($, false).catch(() => undefined)

    return { result: [result, ...(await raisedTexts($, touched, written))].join('\n\n') }
  }
  const nowLive = touched.filter(({ id, status, title }) => status === 'open' && isLive(title) && !wasLive.has(id))

  return { result: [result, ...nowLive.map(decision => liveText(decision, false))].join('\n\n') }
}
