import type { EngineInterface } from 'claude-code'

import { SHARE_MISSING_EXIT } from '../log/contract.ts'
import type { Entry, Outcome } from '../log/contract.ts'
import { adviceOn, closeAll, dequeue, forgetEpics, isOfCall, keep, recordName } from './ledger'
import type { Written } from './ledger'
import { ACTS_PREFIX, STORE_PREFIX, changeStored, readStored } from './ledgerStore'

// Longer than the command's own limit, so that its message arrives first.
const COMMAND_TIMEOUT_MS = 30_000
// No call takes this long: a record that is older and has no answer is from a process that stopped.
const ORPHAN_MS = 5 * 60 * 1000

export type Ran = { stdout: string } | { problem: string; isShareMissing: boolean }

export const baseName = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path

export async function runLog($: EngineInterface, args: string[], stdin = ''): Promise<Ran> {
  try {
    const argv = [`${$.plugin.root}/bin/decisions-log`, ...args]
    const { exitCode, stdout, stderr } = await $.process.run(argv, { stdin, timeoutMs: COMMAND_TIMEOUT_MS })
    if (exitCode === 0) return { stdout: stdout.trim() }
    if (exitCode === SHARE_MISSING_EXIT) return { problem: 'the share is not mounted, or does not answer.', isShareMissing: true }

    return { problem: stderr.trim() || `decisions-log ended with ${exitCode}.`, isShareMissing: false }
  } catch (error) {
    return { problem: `decisions-log did not run: ${error instanceof Error ? error.message : String(error)}.`, isShareMissing: false }
  }
}

export async function runJson<T>($: EngineInterface, args: string[], stdin = ''): Promise<{ value: T } | Extract<Ran, { problem: string }>> {
  const ran = await runLog($, args, stdin)
  if ('problem' in ran) return ran
  try {
    return { value: JSON.parse(ran.stdout) }
  } catch {
    return { problem: 'decisions-log gave no answer.', isShareMissing: false }
  }
}

export type Flushed = Written & { isShareMissing: boolean }

// Writes pending records of a stored ledger to the log: those of `call`, and those that an earlier call answered as kept.
// A record of another call that still runs is that call's to write, because only that call can tell the model of a
// refusal.
export async function flush($: EngineInterface, key: string, call: string | null): Promise<Flushed> {
  const { pending } = await readStored($, key)
  const now = await $.clock.now()
  const entries = pending
    .filter(entry => isOfCall(entry.key, call) || entry.isKept || now - entry.record.at > ORPHAN_MS)
    .map(({ key: entryKey, epic, record }) => ({ key: entryKey, epic, record, isRetry: !isOfCall(entryKey, call) }))
  const own = entries.filter(entry => !entry.isRetry).map(entry => entry.key)
  const flushed: Flushed = {
    problem: null,
    looks: [],
    refusals: new Map(),
    isWrongEpic: false,
    dropped: [],
    isNewEpic: false,
    isShareMissing: false,
  }
  if (entries.length === 0) return flushed
  const written = await runJson<Outcome[]>($, ['write'], JSON.stringify({ entries }))
  if ('problem' in written) {
    if (own.length > 0) await changeStored($, key, stored => ({ ledger: keep(stored, own) }))

    return { ...flushed, ...written }
  }
  const outcomeOf = new Map(written.value.map(outcome => [outcome.key, outcome]))
  const refused = entries.filter(entry => entry.isRetry && outcomeOf.get(entry.key)?.refusal)
  // With no call there is nobody to tell: the record waits for the next call.
  const waiting = new Set(call === null ? refused.map(entry => entry.key) : [])
  const settled = written.value.filter(outcome => outcome.problem === null && !waiting.has(outcome.key))
  const done = new Set(settled.map(outcome => outcome.key))
  const wrongEpics = new Set(entries.filter(entry => done.has(entry.key) && outcomeOf.get(entry.key)!.isWrongEpic).map(entry => entry.epic))
  await changeStored($, key, stored => ({ ledger: forgetEpics(keep(dequeue(stored, done), own), wrongEpics) }))
  const outcomes = own.flatMap(entryKey => outcomeOf.get(entryKey) ?? [])

  return {
    ...flushed,
    problem: written.value.find(({ key: entryKey, problem }) => problem !== null && (call === null || own.includes(entryKey)))?.problem ?? null,
    refusals: new Map(outcomes.flatMap(({ refusal }, index) => (refusal === null ? [] : [[index, refusal] as const]))),
    looks: outcomes.flatMap(({ lineId }) => lineId ?? []),
    isWrongEpic: outcomes.some(outcome => outcome.isWrongEpic),
    dropped: refused.map(({ key: entryKey, record }) => {
      const { refusal, isWrongEpic } = outcomeOf.get(entryKey)!

      return { reason: `${recordName(record)}: ${refusal}`, advice: adviceOn(record, isWrongEpic) }
    }),
    isNewEpic: outcomes.some(outcome => outcome.isNewEpic),
  }
}

function isThere($: EngineInterface, path: string) {
  return $.fs.stat(path).then(
    () => true,
    () => false,
  )
}

export const rootOf = (key: string) => key.slice(STORE_PREFIX.length)

// A worktree whose parent is missing too can be on a disk that is not mounted: it is not gone.
export async function isGone($: EngineInterface, root: string): Promise<boolean> {
  return !(await isThere($, root)) && (await isThere($, root.slice(0, root.lastIndexOf('/')) || '/'))
}

export async function keysOf($: EngineInterface, prefix: string): Promise<string[]> {
  return (await $.store.keys()).filter(key => key.startsWith(prefix))
}

async function sweepLedger($: EngineInterface, key: string): Promise<{ isShareMissing: boolean }> {
  const root = rootOf(key)
  const isDeleted = await isGone($, root)
  const now = await $.clock.now()
  if (isDeleted) await changeStored($, key, stored => ({ ledger: closeAll(stored, baseName(root), now) }))
  const { problem, dropped, isShareMissing } = await flush($, key, null)
  if (isDeleted && problem === null) {
    // No later call can correct these records.
    if (dropped.length > 0) await $.ui.toast(`Not in the log, from the deleted worktree ${baseName(root)}: ${dropped.map(({ reason }) => reason).join(' ')}`)
    await $.store.delete(key)
  }

  return { isShareMissing }
}

// The acts of a worktree that no longer exists, also when an older version deleted its ledger.
async function sweepActs($: EngineInterface) {
  for (const key of await keysOf($, ACTS_PREFIX)) {
    if (await isGone($, key.slice(ACTS_PREFIX.length))) await $.store.delete(key)
  }
}

// Writes what earlier sessions of this machine kept, closes the decisions of worktrees that no longer exist, and deletes
// the ledgers of those.
export async function sweep($: EngineInterface) {
  await sweepActs($).catch(() => undefined)
  for (const key of await keysOf($, STORE_PREFIX)) {
    const { isShareMissing } = await sweepLedger($, key).catch(() => ({ isShareMissing: false }))
    if (isShareMissing) return
  }
}
