import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Acts, Ledger } from '../types'
import { EMPTY_ACTS, openActs, pruneActs, restoreActs } from './acts'
import { PANE } from './constants'
import { EMPTY_LEDGER, isEmpty, prune, restore } from './ledger'
import { EMPTY_LOOKS, unreadCount } from './looks'
import { readMessages } from './messageStore'

// One store key a worktree: `ledger:<session root>`.
export const STORE_PREFIX = 'ledger:'
// The acts have a key of their own, because a version before 0.6.0 rewrites and deletes the ledger.
export const ACTS_PREFIX = 'acts:'

const ledger = atom({ plugin: 'decisions', key: 'ledger' } as const, EMPTY_LEDGER)
const acts = atom({ plugin: 'decisions', key: 'acts' } as const, EMPTY_ACTS)
const looks = atom({ plugin: 'decisions', key: 'looks' } as const, EMPTY_LOOKS)

// The ledger as the pane shows it: `load` reads the stored one.
export async function readLedger($: EngineInterface): Promise<Ledger> {
  return read($, ledger)
}

export async function storeKey($: EngineInterface, prefix = STORE_PREFIX) {
  return prefix + (await $.session.root())
}

async function hasOpen($: EngineInterface) {
  const [stops, yours] = await Promise.all([read($, ledger), read($, acts)])

  return stops.decisions.some(decision => decision.status === 'open') || openActs(yours).length > 0
}

async function closeDonePane($: EngineInterface) {
  const [seen, { items }] = await Promise.all([read($, looks), readMessages($)])
  if (unreadCount(seen) > 0 || items.some(({ state, replies }) => state === 'later' || replies.length > 0)) return
  if ((await $.ui.panes()).some(pane => pane.id === PANE)) await $.ui.close({ id: PANE })
}

// The pane closes when the last open decision or act closes and it has no other row for the person. A pane opened while
// nothing is open stays.
async function setAtoms($: EngineInterface, value: { ledger?: Ledger; acts?: Acts }) {
  const wasOpen = await hasOpen($)
  if (value.ledger) await update($, ledger, () => value.ledger!)
  if (value.acts) await update($, acts, () => value.acts!)
  // The change is stored: a pane that does not close must not refuse the call.
  if (wasOpen && !(await hasOpen($))) await closeDonePane($).catch(() => undefined)
}

export async function readStored($: EngineInterface, key: string): Promise<Ledger> {
  return prune(restore(await $.store.get(key)), await $.clock.now())
}

async function readActs($: EngineInterface): Promise<Acts> {
  return pruneActs(restoreActs(await $.store.get(await storeKey($, ACTS_PREFIX))), await $.clock.now())
}

// The stored ledger and acts, which another session in the same worktree can also change.
export async function load($: EngineInterface): Promise<{ ledger: Ledger; acts: Acts }> {
  const [value, yours] = await Promise.all([readStored($, await storeKey($)), readActs($)])
  await setAtoms($, { ledger: value, acts: yours })

  return { ledger: value, acts: yours }
}

// Applies `edit` to a stored value. Two sessions in one worktree write the same key, so a write that another one beat
// reads and edits again. An `error` writes nothing, and a `stored` of null deletes the key.
async function editKey<T extends object>(
  $: EngineInterface,
  key: string,
  edit: (value: unknown, now: number) => ({ stored: unknown } & T) | { error: string },
): Promise<({ stored: unknown } & T) | { error: string }> {
  for (;;) {
    const { value, version } = await $.store.get(key, { isVersioned: true })
    const edited = edit(value, await $.clock.now())
    if ('error' in edited) return edited
    const isStored =
      edited.stored === null
        ? (await $.store.delete(key, { ifVersion: version })).isDeleted || version === 0
        : (await $.store.set(key, edited.stored, { ifVersion: version })).isSet
    if (isStored) return edited
  }
}

type Edited<T> = ({ ledger: Ledger } & T) | { error: string }

export async function changeStored<T>($: EngineInterface, key: string, edit: (stored: Ledger) => Edited<T>): Promise<Edited<T>> {
  return editKey($, key, (value, now) => {
    const edited = edit(prune(restore(value), now))

    return 'error' in edited ? edited : { ...edited, stored: isEmpty(edited.ledger) ? null : edited.ledger }
  })
}

export async function changeActs<T>(
  $: EngineInterface,
  edit: (stored: Acts) => ({ acts: Acts } & T) | { error: string },
): Promise<({ acts: Acts } & T) | { error: string }> {
  const changed = await editKey($, await storeKey($, ACTS_PREFIX), (value, now) => {
    const edited = edit(pruneActs(restoreActs(value), now))

    return 'error' in edited ? edited : { ...edited, stored: edited.acts }
  })
  if (!('error' in changed)) await setAtoms($, { acts: changed.acts })

  return changed
}

export async function change<T>($: EngineInterface, edit: (stored: Ledger) => Edited<T>): Promise<Edited<T>> {
  const edited = await changeStored($, await storeKey($), edit)
  if (!('error' in edited)) await setAtoms($, { ledger: edited.ledger })

  return edited
}
