import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import { acted, list, writeOnce } from './files.ts'

// `looks/` has one empty file `<line ID>-<number>` for each look line, and `<line ID>-read` when the person has seen it.
// One listing then gives the unread lines: to read each line of a long log takes many seconds on a network share.
const MARK = /^([0-9a-f]{16})-(?:(\d{1,9})|read)$/

export type Mark = { id: string; number: number; isRead: boolean }

const looksOf = (root: string, epic: string) => join(acted(root, epic), 'looks')

// Newest number first. One mark for each line, with its lowest number: two writers of one line can each make one.
export async function listLooks(root: string, epic: string): Promise<Mark[]> {
  const numbers = new Map<string, number>()
  const read = new Set<string>()
  for (const name of await list(looksOf(root, epic))) {
    const [, id, number] = MARK.exec(name) ?? []
    if (id === undefined) continue
    if (number === undefined) read.add(id)
    else numbers.set(id, Math.min(Number(number), numbers.get(id) ?? Infinity))
  }

  return [...numbers]
    .map(([id, number]) => ({ id, number, isRead: read.has(id) }))
    .sort((left, right) => right.number - left.number)
}

export async function markLook(root: string, epic: string, id: string, mark: number | 'read') {
  await mkdir(looksOf(root, epic), { recursive: true })
  await writeOnce(looksOf(root, epic), `${id}-${mark}`, '')
}
