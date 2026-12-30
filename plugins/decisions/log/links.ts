import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import type { LinkRecord } from '../types/index.d.ts'
import { parseRecord } from './contract.ts'
import { acted, createNext, listNumbers, readAll, readJson } from './files.ts'

// `links/<n>` holds one change of a link. Only one writer can make each number, so no change replaces another, and the
// numbers give the order: the clocks of two machines differ.
const linksOf = (root: string, epic: string) => join(acted(root, epic), 'links')

const keyOf = ({ name }: { name: string }) => name.toLowerCase()

// `changes`: the last change of each name. `links`: those that are not removed, in the order of their registration.
type Links = { last: number; changes: Map<string, LinkRecord>; links: Map<string, LinkRecord> }

async function readChanges(root: string, epic: string): Promise<Links> {
  const directory = linksOf(root, epic)
  const numbers = await listNumbers(directory)
  // The file of a change appears before its content.
  const records = await readAll(numbers, async number => parseRecord(await readJson(join(directory, String(number)))))
  const changes = new Map<string, LinkRecord>()
  const links = new Map<string, LinkRecord>()
  for (const record of records) {
    if ('error' in record || record.type !== 'link') continue
    changes.set(keyOf(record), record)
    if (record.url === null) links.delete(keyOf(record))
    else links.set(keyOf(record), record)
  }

  return { last: numbers.at(-1) ?? 0, changes, links }
}

export async function readLinks(root: string, epic: string): Promise<{ name: string; url: string }[]> {
  return [...(await readChanges(root, epic)).links.values()].map(({ name, url }) => ({ name, url: url! }))
}

// Writes the change, or gives why it is refused. `isRetry`: an earlier call kept it. It does not replace a later change.
export async function writeLink(root: string, epic: string, record: LinkRecord, isRetry: boolean): Promise<string | null> {
  const { last, changes, links } = await readChanges(root, epic)
  const current = changes.get(keyOf(record))
  if (isRetry && current && current.at > record.at) return null
  if (current?.name === record.name && current.url === record.url) return null
  if (record.url === null && !links.has(keyOf(record))) {
    const names = [...links.values()].map(({ name }) => name).join(', ')

    return isRetry ? null : `${record.name} is not a registered link of ${epic}. ${names === '' ? 'It has none.' : `Registered: ${names}.`}`
  }
  await mkdir(linksOf(root, epic), { recursive: true })
  await createNext(linksOf(root, epic), last, JSON.stringify(record))

  return null
}
