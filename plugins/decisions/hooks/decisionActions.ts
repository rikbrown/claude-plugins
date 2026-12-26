import type { EngineInterface } from 'claude-code'

import { EPIC_HELP } from '../log/contract.ts'
import type { Decision } from '../types'
import { DIGEST_TIMEOUT_MS, baseName, flush, runLog } from './epicLog'
import {
  apply,
  enqueue,
  listText,
  loggedText,
  movedText,
  parseLines,
  placeText,
  resultText,
  rulingText,
  splitRulings,
  stopEntries,
  unraise,
} from './ledger'
import type { ChangeRequest, DigestRequest, ListQuery, LogRequest } from './ledger'
import { change, load, storeKey } from './ledgerStore'
import { openPane } from './navigation'

type Answer = { result: string } | { deny: string }

// `mention`: null for a call that the main transcript does not draw (a subagent's).
export type Call = { id: string; mention: string | null }

async function common($: EngineInterface) {
  return { at: await $.clock.now(), session: baseName(await $.session.root()) }
}

const join = (sentences: (string | null)[]) => sentences.filter(Boolean).join(' ')

export async function answerList($: EngineInterface, query: ListQuery): Promise<Answer> {
  const ledger = await load($)
  if (query.ids === null) return { result: listText(ledger, query) }
  const lines = query.ids.filter(id => id.startsWith('L'))
  const decisions = query.ids.filter(id => !id.startsWith('L'))
  const parts = decisions.length === 0 ? [] : [listText(ledger, { ...query, ids: decisions })]
  if (lines.length > 0 && ledger.epic === null) return { deny: `${lines.join(', ')}: the epic is not known. ${EPIC_HELP}` }
  if (lines.length > 0) {
    const ran = await runLog($, ['show', '--epic', ledger.epic!, ...lines])
    parts.push('problem' in ran ? `${lines.join(', ')}: ${ran.problem}` : ran.stdout)
  }

  return { result: parts.join('\n\n') }
}

export async function answerLog($: EngineInterface, request: LogRequest, call: Call): Promise<Answer> {
  const parsed = parseLines(request, await common($))
  if ('error' in parsed) return { deny: parsed.error }
  const kept = await change<{ epic: string; before: string | null }>($, stored => {
    const epic = request.epic ?? stored.epic
    if (epic === null) return { error: `Not logged: the epic is not known. ${EPIC_HELP}` }
    const entries = parsed.lines.map(record => ({ epic, record }))

    return { ledger: enqueue({ ...stored, epic }, call.id, entries), epic, before: stored.epic }
  })
  if ('error' in kept) return { deny: kept.error }
  const written = await flush($, await storeKey($), call.id)
  const logged = loggedText(kept.epic, parsed.lines.length, written)
  const moved = movedText(kept.before, kept.epic)

  return 'result' in logged ? { result: join([logged.result, moved]) } : { deny: join([logged.deny, moved]) }
}

export async function answerChange($: EngineInterface, request: ChangeRequest, call: Call): Promise<Answer> {
  const { action } = request
  const { at, session } = await common($)
  const split = action === 'rule' ? splitRulings(request.items, { at, session }) : { rulings: [], rest: request.items }
  if ('error' in split) return { deny: split.error }
  const { rulings, rest } = split
  const changed = await change<{ touched: Decision[]; epic: string | null; before: string | null }>($, stored => {
    const applied =
      rulings.length > 0 && rest.length === 0
        ? { ledger: { ...stored, epic: request.epic ?? stored.epic }, touched: [] }
        : apply(stored, { ...request, items: rest }, call.mention, at)
    if ('error' in applied) return applied
    const { epic } = applied.ledger
    if (rulings.length > 0 && epic === null) return { error: `Not recorded: the epic is not known. ${EPIC_HELP}` }
    const entries = [
      ...stopEntries(applied.touched, action, session),
      ...rulings.map(record => ({ epic: epic!, record })),
    ]

    return { ledger: enqueue(applied.ledger, call.id, entries), touched: applied.touched, epic, before: stored.epic }
  })
  if ('error' in changed) return { deny: changed.error }

  const { touched, epic, before } = changed
  const written = await flush($, await storeKey($), call.id)
  const refusals = [...written.refusals.values()].join(' ')
  if (refusals !== '' && action === 'raise') {
    const ids = touched.map(decision => decision.id)
    await change($, stored => ({ ledger: unraise(stored, ids) }))

    return { deny: `Not raised: ${refusals}` }
  }
  const done = touched.length === 0 ? null : resultText(action, touched)
  if (refusals !== '') return { deny: join([done, `Not recorded: ${refusals}`]) }
  if (action === 'raise') await openPane($, false)

  return { result: join([done, rulings.length === 0 ? null : rulingText(rulings), epic && placeText(epic, written), movedText(before, epic)]) }
}

export async function answerDigest($: EngineInterface, { epic: named, published }: DigestRequest): Promise<Answer> {
  const kept = await change<{ epic: string }>($, stored => {
    const epic = named ?? stored.epic
    if (epic === null) return { error: `No digest: the epic is not known. ${EPIC_HELP}` }

    return { ledger: { ...stored, epic }, epic }
  })
  if ('error' in kept) return { deny: kept.error }
  const written = await flush($, await storeKey($), null)
  const args = ['digest', '--epic', kept.epic, ...(published === null ? [] : ['--published', published])]
  const ran = await runLog($, args, '', DIGEST_TIMEOUT_MS)
  if ('problem' in ran) return { deny: `No digest: ${ran.problem}` }

  return { result: [ran.stdout, placeText(kept.epic, written)].filter(Boolean).join('\n') }
}
