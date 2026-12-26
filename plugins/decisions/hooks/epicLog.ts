import type { EngineInterface } from 'claude-code'

import { SHARE_MISSING_EXIT } from '../log/contract.ts'
import type { Outcome } from '../log/contract.ts'
import { closeAll, dequeue, isOfCall } from './ledger'
import type { Written } from './ledger'
import { STORE_PREFIX, changeStored, readStored } from './ledgerStore'

// Longer than the command's own limit, so that its message arrives first.
const COMMAND_TIMEOUT_MS = 30_000
export const DIGEST_TIMEOUT_MS = 150_000

export type Ran = { stdout: string } | { problem: string }

export const baseName = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path

export async function runLog(
  $: EngineInterface,
  args: string[],
  stdin = '',
  timeoutMs = COMMAND_TIMEOUT_MS,
): Promise<Ran> {
  try {
    const argv = [`${$.plugin.root}/bin/decisions-log`, ...args]
    const { exitCode, stdout, stderr } = await $.process.run(argv, { stdin, timeoutMs })
    if (exitCode === 0) return { stdout: stdout.trim() }
    if (exitCode === SHARE_MISSING_EXIT) return { problem: 'the share is not mounted, or does not answer.' }

    return { problem: stderr.trim() || `decisions-log ended with ${exitCode}.` }
  } catch (error) {
    return { problem: `decisions-log did not run: ${error instanceof Error ? error.message : String(error)}.` }
  }
}

// Writes the pending records of a stored ledger to the log. The records of `call` are new: a refusal of one goes to the
// model. An earlier call already told the model that its records are kept, so the command writes those in any case.
export async function flush($: EngineInterface, key: string, call: string | null): Promise<Written> {
  const { pending } = await readStored($, key)
  const nothing: Written = { problem: null, refusals: new Map(), isNewEpic: false }
  if (pending.length === 0) return nothing
  const entries = pending.map(entry => ({ ...entry, isRetry: !isOfCall(entry.key, call) }))
  const ran = await runLog($, ['write'], JSON.stringify({ entries }))
  if ('problem' in ran) return { ...nothing, problem: ran.problem }
  const outcomes = JSON.parse(ran.stdout) as Outcome[]
  const keys = new Set(outcomes.map(outcome => outcome.key))
  await changeStored($, key, stored => ({ ledger: dequeue(stored, keys) }))
  const own = outcomes.filter(outcome => isOfCall(outcome.key, call))

  return {
    problem: null,
    refusals: new Map(own.flatMap(({ refusal }, index) => (refusal === null ? [] : [[index, refusal] as const]))),
    isNewEpic: own.some(outcome => outcome.isNewEpic),
  }
}

function isThere($: EngineInterface, path: string) {
  return $.fs.stat(path).then(
    () => true,
    () => false,
  )
}

// Writes what earlier sessions of this machine kept, closes the decisions of worktrees that no longer exist, and deletes
// the ledgers of those. A worktree whose parent is missing too can be on a disk that is not mounted: it stays.
export async function sweep($: EngineInterface) {
  for (const key of await $.store.keys()) {
    if (!key.startsWith(STORE_PREFIX)) continue
    const root = key.slice(STORE_PREFIX.length)
    const isGone = !(await isThere($, root)) && (await isThere($, root.slice(0, root.lastIndexOf('/')) || '/'))
    const now = await $.clock.now()
    if (isGone) await changeStored($, key, stored => ({ ledger: closeAll(stored, baseName(root), now) }))
    const { problem } = await flush($, key, null)
    if (problem !== null) return
    if (isGone) await $.store.delete(key)
  }
}
