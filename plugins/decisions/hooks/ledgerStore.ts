import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Ledger } from '../types'
import { PANE } from './constants'
import { EMPTY_LEDGER, isLedger, prune } from './ledger'

// One store key a worktree: `ledger:<session root>`.
const STORE_PREFIX = 'ledger:'

// The engine reads an atom only from a const of the file that uses it.
const ledger = atom({ plugin: 'decisions', key: 'ledger' } as const, EMPTY_LEDGER)

async function storeKey($: EngineInterface) {
  return STORE_PREFIX + (await $.session.root())
}

const hasOpen = (value: Ledger) => value.decisions.some(decision => decision.status === 'open')

// The pane closes when the last open decision closes. A pane opened while nothing is open stays.
async function setLedger($: EngineInterface, value: Ledger) {
  const before = await read($, ledger)
  await update($, ledger, () => value)
  if (hasOpen(before) && !hasOpen(value) && (await $.ui.panes()).some(pane => pane.id === PANE)) {
    await $.ui.close({ id: PANE })
  }
}

// The stored ledger, which another session in the same worktree can also change.
export async function load($: EngineInterface): Promise<Ledger> {
  const stored = await $.store.get(await storeKey($))
  const value = prune(isLedger(stored) ? stored : EMPTY_LEDGER, await $.clock.now())
  await setLedger($, value)

  return value
}

export async function save($: EngineInterface, value: Ledger) {
  const key = await storeKey($)
  if (value.decisions.length === 0) {
    await $.store.delete(key)
  } else {
    await $.store.set(key, value)
  }
  await setLedger($, value)
}

// Deletes the ledgers of worktrees that no longer exist.
export async function sweep($: EngineInterface) {
  for (const key of await $.store.keys()) {
    if (!key.startsWith(STORE_PREFIX)) continue
    const exists = await $.fs.stat(key.slice(STORE_PREFIX.length)).then(
      () => true,
      () => false,
    )
    if (!exists) await $.store.delete(key)
  }
}
