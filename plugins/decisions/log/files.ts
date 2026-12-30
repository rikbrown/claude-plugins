import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { access, open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const MARKER = '.agent-share-ready'
const READ_POOL = 32
// Far above the largest record, and above the end of a digest with 20,000 lines.
const JSON_MAX_BYTES = 1024 * 1024

export class ShareMissing extends Error {}

export const ACTED = 'acted'
export const acted = (root: string, epic: string) => join(root, epic, ACTED)

export const exists = (path: string) =>
  access(path, constants.F_OK).then(
    () => true,
    () => false,
  )

// The marker tells a mounted share from an empty mount point and from a local directory of the same name.
export async function requireShare(root: string) {
  if (!(await exists(join(root, MARKER)))) {
    throw new ShareMissing(
      `${root} has no ${MARKER}: the share is not mounted. Do not make the marker or the directory.`,
    )
  }
}

const temporaryName = (name: string) => `.tmp-${name}-${process.pid}-${randomBytes(4).toString('hex')}`

// Readers never see a half-written file: they skip temporary names, and a rename is one step. The first writer wins, so
// a retry keeps the time of the first try.
export async function placeOnce(directory: string, name: string, fill: (temporary: string) => Promise<void>) {
  if (await exists(join(directory, name))) return
  const temporary = join(directory, temporaryName(name))
  try {
    await fill(temporary)
    await rename(temporary, join(directory, name))
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

export const writeOnce = (directory: string, name: string, body: string) =>
  placeOnce(directory, name, temporary => writeFile(temporary, body, { flag: 'wx' }))

// How long ago a file of the share was written, by the clock of the share: the clocks of two machines can differ by more
// than the limits here.
export async function ageOf(directory: string, name: string): Promise<number> {
  const probe = join(directory, temporaryName('now'))
  try {
    await writeFile(probe, '-', { flag: 'wx' })
    const [now, then] = await Promise.all([stat(probe), stat(join(directory, name))])

    return now.mtimeMs - then.mtimeMs
  } finally {
    await rm(probe, { force: true }).catch(() => undefined)
  }
}

// Makes a file that only one process on any machine can make. False: it exists.
export async function createOnce(path: string, body: string): Promise<boolean> {
  try {
    const handle = await open(path, 'wx')
    try {
      await handle.writeFile(body)
    } finally {
      await handle.close()
    }

    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

// Makes the file of the next free number after `last`. Many writers can do it at once, and each gets its own number.
export async function createNext(directory: string, last: number, body: string): Promise<number> {
  let next = last + 1
  while (!(await createOnce(join(directory, String(next)), body))) next += 1

  return next
}

// A file of another machine is data. A link is not followed: it could name any file of this machine. A pipe does not
// block the open.
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const NOT_A_FILE = ['ENOENT', 'ENOTDIR', 'ELOOP']
const NO_ACCESS = ['EACCES', 'EPERM']

// For a search across epics: what this user cannot read is passed over. Any other error stays one.
export const passLocked =
  <T>(instead: T) =>
  (error: NodeJS.ErrnoException): T => {
    if (NO_ACCESS.includes(error.code ?? '')) return instead
    throw error
  }

// The content of a regular file, or why the log does not take it. An error of the read is an error here too: a share
// that fails for a moment does not make a file a damaged one.
export async function readBytes(path: string, maxBytes: number): Promise<Buffer | 'no file' | 'too large'> {
  const handle = await open(path, OPEN_FLAGS).catch((error: NodeJS.ErrnoException) => {
    if (NOT_A_FILE.includes(error.code ?? '')) return null
    throw error
  })
  if (handle === null) return 'no file'
  try {
    const found = await handle.stat()
    if (!found.isFile()) return 'no file'

    return found.size > maxBytes ? 'too large' : await handle.readFile()
  } finally {
    await handle.close()
  }
}

// Null for a file that holds no JSON, such as an empty one whose writer stopped.
export async function readJson(path: string): Promise<unknown> {
  const bytes = await readBytes(path, JSON_MAX_BYTES)
  if (typeof bytes === 'string') return null
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    return null
  }
}

export async function readAll<I, T>(items: I[], read: (item: I) => Promise<T>, pool = READ_POOL): Promise<T[]> {
  const results: T[] = []
  for (let start = 0; start < items.length; start += pool) {
    results.push(...(await Promise.all(items.slice(start, start + pool).map(read))))
  }

  return results
}

export const list = (directory: string) =>
  readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [] as string[]
    throw error
  })

// None for a directory that this user cannot read: a share holds other things than epics.
export async function listDirectories(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (['ENOENT', 'ENOTDIR', ...NO_ACCESS].includes(error.code ?? '')) return []
    throw error
  })

  return entries.filter(entry => entry.isDirectory()).map(({ name }) => name)
}

// The files of a directory whose names are numbers, in order. Another machine wrote the names: a longer number would be
// above what `+ 1` can count.
export const listNumbers = async (directory: string) =>
  (await list(directory))
    .filter(name => /^\d{1,9}$/.test(name))
    .map(Number)
    .sort((left, right) => left - right)
