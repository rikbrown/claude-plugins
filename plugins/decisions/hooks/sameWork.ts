import type { EngineInterface } from 'claude-code'

import { isLive, isPullRequest, plural } from '../log/contract.ts'
import type { OpenStop } from '../log/contract.ts'
import type { Decision } from '../types'
import { baseName, isGone, keysOf, rootOf, runJson } from './epicLog'
import type { Flushed } from './epicLog'
import { decisionRefs } from './ledger'
import { STORE_PREFIX, readStored, storeKey } from './ledgerStore'
import { truncate } from './text'

const SHOWN_MAX = 5
const SUMMARY_MAX = 80

// The open cards of the other worktrees of this machine. `known`: each card whose state a ledger here has, which can be
// newer than the log's.
async function readLedgers($: EngineInterface): Promise<{ stops: OpenStop[]; known: Set<string | null> }> {
  const own = await storeKey($)
  const stops: OpenStop[] = []
  const known = new Set<string | null>()
  for (const key of await keysOf($, STORE_PREFIX)) {
    const { decisions, pending } = await readStored($, key)
    for (const { uid } of decisions) known.add(uid)
    for (const { record } of pending) if (record.type === 'stop') known.add(record.uid)
    const open = decisions.filter(decision => decision.status === 'open')
    const root = rootOf(key)
    if (key === own || open.length === 0 || (await isGone($, root))) continue
    for (const decision of open) {
      const { uid, id, epic, title, raisedAt } = decision
      stops.push({ uid, id, session: baseName(root), epic, title, raisedAt, refs: decisionRefs(decision) })
    }
  }

  return { stops, known }
}

type Card = Pick<OpenStop, 'uid' | 'title' | 'raisedAt'>

const compareText = (left: string, right: string) => (left === right ? 0 : left < right ? -1 : 1)

// Which of two cards for one question stays. Each of the two sessions gets the same answer.
const byStay = (left: Card, right: Card) =>
  Number(isLive(right.title)) - Number(isLive(left.title)) ||
  left.raisedAt - right.raisedAt ||
  compareText(left.uid ?? '', right.uid ?? '')

type Match = { mine: Decision; theirs: OpenStop; refs: string[]; isMineKept: boolean }

const matchesOf = (raised: Decision[], stops: OpenStop[]): Match[] =>
  raised
    .flatMap(mine => {
      const named = decisionRefs(mine)

      return stops.flatMap(theirs => {
        const refs = named.filter(ref => theirs.refs.includes(ref))

        return refs.length === 0 ? [] : [{ mine, theirs, refs, isMineKept: byStay(mine, theirs) < 0 }]
      })
    })
    .sort(
      (left, right) =>
        Number(right.refs.some(isPullRequest)) - Number(left.refs.some(isPullRequest)) || byStay(left.theirs, right.theirs),
    )

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export function ageText(ms: number): string {
  if (ms < HOUR_MS) return plural(Math.max(0, Math.floor(ms / MINUTE_MS)), 'minute')

  return ms < 2 * DAY_MS ? plural(Math.floor(ms / HOUR_MS), 'hour') : plural(Math.floor(ms / DAY_MS), 'day')
}

function matchText(matches: Match[], now: number): string | null {
  if (matches.length === 0) return null
  const lines = matches.slice(0, SHOWN_MAX).map(({ mine, theirs, refs, isMineKept }) => {
    const place = theirs.epic === null ? theirs.session : `${theirs.session} in ${theirs.epic}`

    return (
      `- ${mine.id} (${refs.join(', ')}): ${theirs.id} of ${place}, "${theirs.title}", raised ${ageText(now - theirs.raisedAt)} ago. ` +
      `If it is the same question, ${isMineKept ? 'yours' : 'theirs'} stays.`
    )
  })
  const hidden = matches.length - lines.length

  return [
    'Open stops of other sessions name the same work:',
    ...lines,
    ...(hidden > 0 ? [`- ${hidden} more ${hidden === 1 ? 'is' : 'are'} not shown.`] : []),
    'One question gets one card. Where theirs stays: tell that session what waits here, then withdraw yours and do not ' +
      'ring for it. If you cannot reach that session, keep yours and ring. Where yours stays: keep it, and tell that session to withdraw its card if it has not done so. For another ' +
      'question about the same work, keep both.',
  ].join('\n')
}

// The session puts it in a shell command, between quotes.
function ringSummary(title: string): string {
  return truncate(title.replace(/["`$\\]/g, ''), SUMMARY_MAX)
}

export const liveText = ({ id, title, stop }: Decision, isContested: boolean) =>
  `${id} is live in production. ${isContested ? 'If you keep it, ring' : 'Ring'} for it now, in a ring of its own, with reason ${stop} ` +
  `and this text: "${ringSummary(title)}". Then build the fix before other work. Only the part that clause (${stop}) covers waits for the ruling.`

function missedText(where: string, problem: string, raised: Decision[]): string {
  const ids = raised.map(({ id }) => id).join(', ')
  const state = raised.length === 1 ? 'is raised: do not raise it again' : 'are raised: do not raise them again'

  return `The stops of other ${where} were not searched: ${problem} ${ids} ${state}.`
}

async function search($: EngineInterface, raised: Decision[], written: Flushed): Promise<{ matches: Match[]; missed: string | null }> {
  const refs = [...new Set(raised.flatMap(decisionRefs))]
  if (refs.length === 0) return { matches: [], missed: null }
  const { stops, known } = await readLedgers($)
  const isShareMissing = written.isShareMissing && written.problem !== null
  const found = isShareMissing ? { problem: written.problem! } : await runJson<OpenStop[]>($, ['stops', ...refs])
  if ('problem' in found) return { matches: matchesOf(raised, stops), missed: missedText('machines', found.problem, raised) }

  return { matches: matchesOf(raised, [...stops, ...found.value.filter(({ uid }) => !known.has(uid))]), missed: null }
}

// What a raise adds to its result: the cards of other sessions that can ask the same question, and the ring for each
// live card. The cards are raised by now, so no failure here can refuse the call.
export async function raisedTexts($: EngineInterface, raised: Decision[], written: Flushed): Promise<string[]> {
  const { matches, missed } = await search($, raised, written).catch((error: unknown) => ({
    matches: [],
    missed: missedText('sessions', `${error instanceof Error ? error.message : String(error)}.`, raised),
  }))
  const isContested = ({ id }: Decision) => matches.some(({ mine, isMineKept }) => mine.id === id && !isMineKept)
  const live = raised.filter(({ title }) => isLive(title)).map(decision => liveText(decision, isContested(decision)))

  return [matchText(matches, await $.clock.now()), ...live, missed].filter(text => text !== null)
}
