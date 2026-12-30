import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Look, Page, PageList } from '../types'
import { runJson, runLog } from './epicLog'
import { readLedger } from './ledgerStore'
import { EMPTY_LOOKS, isDrained, lookText, markLookRead, mergeLooks } from './looks'
import { EMPTY_PAGES } from './pages'

const REFRESH_MS = 60 * 1000

// The engine reads an atom only from a const of the file that uses it.
const looks = atom({ plugin: 'decisions', key: 'looks' } as const, EMPTY_LOOKS)
const pages = atom({ plugin: 'decisions', key: 'pages' } as const, EMPTY_PAGES)

// The number of the last refresh that read the log. Two can start in one millisecond.
let latest = 0

function markInLog($: EngineInterface, epic: string, ids: string[]) {
  return runLog($, ['read', '--epic', epic, ...ids])
}

async function refresh($: EngineInterface, isForced: boolean) {
  const [{ epic }, before, checkedAt] = await Promise.all([readLedger($), read($, looks), $.clock.now()])
  if (epic === null && before.epic === null) return
  if (epic === before.epic && !isForced && Math.abs(checkedAt - before.checkedAt) < REFRESH_MS) return
  latest += 1
  const run = latest
  await update($, looks, list => ({ ...(list.epic === epic ? list : EMPTY_LOOKS), epic, checkedAt }))
  await update($, pages, list => (list.epic === epic ? list : { ...EMPTY_PAGES, epic }))
  if (epic === null) return
  await Promise.all([refreshLooks($, epic, run), refreshPages($, epic, run)])
}

async function refreshLooks($: EngineInterface, epic: string, run: number) {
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

async function refreshPages($: EngineInterface, epic: string, run: number) {
  const found = await runJson<Page[]>($, ['links', '--epic', epic])
  if ('problem' in found) return
  await update($, pages, list => (list.epic !== epic || latest !== run ? list : { epic, items: found.value }))
}

// The page links of the epic, as the last refresh read them. None for another epic.
export async function readPages($: EngineInterface, epic: string | null): Promise<PageList> {
  const list = await read($, pages)

  return list.epic === epic ? list : EMPTY_PAGES
}

// Reads what the band and the pane show of the epic. The log can be on a slow share: nothing waits for it.
export function refreshEpic($: EngineInterface, isForced: boolean) {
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
