import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Ledger } from '../types'
import { PANE } from './constants'
import { EMPTY_LEDGER, isEmpty, prune, restore } from './ledger'
import { readMessages } from './messageStore'

// One store key a worktree: `ledger:<session root>`.
export const STORE_PREFIX = 'ledger:'

const ledger = atom({ plugin: 'decisions', key: 'ledger' } as const, EMPTY_LEDGER)

// The ledger as the pane shows it: `load` reads the stored one.
export async function readLedger($: EngineInterface): Promise<Ledger> {
  return read($, ledger)
}

export async function storeKey($: EngineInterface) {
  return STORE_PREFIX + (await $.session.root())
}

const hasOpen = (value: Ledger) => value.decisions.some(decision => decision.status === 'open')

async function setLedger($: EngineInterface, value: Ledger) {
  const before = await readLedger($)
  await update($, ledger, () => value)
  // The ledger is stored: a pane that does not close must not refuse the call.
  await closeDonePane($, before, value).catch(() => undefined)
}

// The pane closes when the last open decision closes and it lists no reply, and no message with `later`. A pane opened
// while nothing is open stays.
async function closeDonePane($: EngineInterface, before: Ledger, value: Ledger) {
  if (!hasOpen(before) || hasOpen(value)) return
  if ((await readMessages($)).items.some(({ state, replies }) => state === 'later' || replies.length > 0)) return
  if ((await $.ui.panes()).some(pane => pane.id === PANE)) await $.ui.close({ id: PANE })
}

export async function readStored($: EngineInterface, key: string): Promise<Ledger> {
  return prune(restore(await $.store.get(key)), await $.clock.now())
}

// The stored ledger, which another session in the same worktree can also change.
export async function load($: EngineInterface): Promise<Ledger> {
  const value = await readStored($, await storeKey($))
  await setLedger($, value)

  return value
}

type Edited<T> = ({ ledger: Ledger } & T) | { error: string }

// Applies `edit` to the stored ledger. Two sessions in one worktree write the same key, so a write that another one
// beat reads and edits again. An `error` writes nothing.
export async function changeStored<T>(
  $: EngineInterface,
  key: string,
  edit: (stored: Ledger) => Edited<T>,
): Promise<Edited<T>> {
  for (;;) {
    const { value, version } = await $.store.get(key, { isVersioned: true })
    const edited = edit(prune(restore(value), await $.clock.now()))
    if ('error' in edited) return edited
    const isStored = isEmpty(edited.ledger)
      ? (await $.store.delete(key, { ifVersion: version })).isDeleted || version === 0
      : (await $.store.set(key, edited.ledger, { ifVersion: version })).isSet
    if (isStored) return edited
  }
}

export async function change<T>($: EngineInterface, edit: (stored: Ledger) => Edited<T>): Promise<Edited<T>> {
  const edited = await changeStored($, await storeKey($), edit)
  if (!('error' in edited)) await setLedger($, edited.ledger)

  return edited
}
