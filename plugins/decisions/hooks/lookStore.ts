import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Look } from '../types'
import { runJson, runLog } from './epicLog'
import { EMPTY_LEDGER } from './ledger'
import { EMPTY_LOOKS, isDrained, lookText, markLookRead, mergeLooks } from './looks'

const REFRESH_MS = 60 * 1000

// The engine reads an atom only from a const of the file that uses it.
const ledger = atom({ plugin: 'decisions', key: 'ledger' } as const, EMPTY_LEDGER)
const looks = atom({ plugin: 'decisions', key: 'looks' } as const, EMPTY_LOOKS)

// The number of the last refresh that read the log. Two can start in one millisecond.
let latest = 0

function markInLog($: EngineInterface, epic: string, ids: string[]) {
  return runLog($, ['read', '--epic', epic, ...ids])
}

async function refresh($: EngineInterface, isForced: boolean) {
  const [{ epic }, before, checkedAt] = await Promise.all([read($, ledger), read($, looks), $.clock.now()])
  if (epic === null && before.epic === null) return
  if (epic === before.epic && !isForced && Math.abs(checkedAt - before.checkedAt) < REFRESH_MS) return
  latest += 1
  const run = latest
  await update($, looks, list => ({ ...(list.epic === epic ? list : EMPTY_LOOKS), epic, checkedAt }))
  if (epic === null) return
  const found = await runJson<{ count: number; lines: Look[] }>($, ['looks', '--epic', epic])
  // The next refresh tries again.
  if ('problem' in found) return
  let lost: string[] = []
  await update($, looks, list => {
    // A later refresh started, or the worktree has another epic: this answer is old.
    if (list.epic !== epic || latest !== run) return list
    // The log did not take the read mark of these lines.
    lost = found.value.lines.filter(({ id }) => list.lines.some(line => line.id === id && line.isRead)).map(({ id }) => id)

    return mergeLooks(list, found.value)
  })
  if (lost.length > 0) await markInLog($, epic, lost)
}

// The log can be on a slow share: nothing waits for it.
export function refreshLooks($: EngineInterface, isForced: boolean) {
  $.clock.after(0, () => refresh($, isForced).catch(() => undefined))
}

export async function readLook($: EngineInterface, id: string) {
  const { epic, lines } = await read($, looks)
  if (epic === null || !lines.some(line => line.id === id && !line.isRead)) return
  let hasMore = false
  await update($, looks, list => {
    const next = markLookRead(list, id)
    hasMore = isDrained(next)

    return next
  })
  $.clock.after(0, async () => {
    await markInLog($, epic, [id])
    if (hasMore) await refresh($, true).catch(() => undefined)
  })
}

// The line in one row, and in full. Undefined for one that this session does not have.
export async function findLook($: EngineInterface, id: string): Promise<{ title: string; text: string } | undefined> {
  const { epic, lines } = await read($, looks)
  const line = lines.find(candidate => candidate.id === id)

  return line && { title: `${id}: ${line.did}`, text: lookText(line, epic) }
}
