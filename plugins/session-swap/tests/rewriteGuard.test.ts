import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const KB = 1024
const FILES: Record<string, { size: number; realPath: string }> = {
  '/home/me/.shared/notes.md': { size: 300 * KB, realPath: '/volumes/share/notes.md' },
  '/home/me/.shared/small.md': { size: 256 * KB, realPath: '/volumes/share/small.md' },
  '/home/me/link.md': { size: 300 * KB, realPath: '/volumes/share/notes.md' },
  '/home/me/.shared/book.ipynb': { size: 3 * KB * KB, realPath: '/volumes/share/book.ipynb' },
  '/home/me/.shared-copy/notes.md': { size: 300 * KB, realPath: '/volumes/share-copy/notes.md' },
  '/work/large.ts': { size: 300 * KB, realPath: '/work/large.ts' },
}
const DIRECTORIES: Record<string, string> = { '/home/me/.shared': '/volumes/share', '/work': '/work' }

function host(on: On) {
  const ran: string[] = []
  mock.env(on, { HOME: '/home/me' })
  on('fs.stat', async (_, { path }) => {
    const file = FILES[path]
    if (file !== undefined) return { value: { kind: 'file', mtimeMs: 1, isLink: false, ...file } }
    const directory = DIRECTORIES[path]
    if (directory === undefined) return { deny: 'fs.stat failed: ENOENT' }
    return { value: { kind: 'dir', size: 0, mtimeMs: 1, isLink: true, realPath: directory } }
  })
  on('tool.call', async (_, e) => {
    ran.push(e.tool)
    return { result: 'ok' }
  })
  return ran
}

const edit = (file_path: string) => ({ tool: 'Edit', file_path, old_string: 'a', new_string: 'b' }) as const
const write = (file_path: string) => ({ tool: 'Write', file_path, content: 'a' }) as const
const editNotebook = (notebook_path: string) => ({ tool: 'NotebookEdit', notebook_path, new_source: 'a' }) as const

test('a Write of a large file is refused, and the refusal names the size, Edit and the shell', async ($, on) => {
  const ran = host(on)
  const { deny } = await $.tool.call(write('/home/me/.shared/notes.md'))
  expect(deny).toContain('/home/me/.shared/notes.md is 300 KB, and each Write stores the whole file')
  expect(deny).toContain('change lines with Edit')
  expect(deny).toContain('cat >>')
  expect(ran).toEqual([])
})

test('a NotebookEdit of a large notebook is refused, and the refusal names a script', async ($, on) => {
  const ran = host(on)
  const { deny } = await $.tool.call(editNotebook('/home/me/.shared/book.ipynb'))
  expect(deny).toContain('is 3.0 MB, and each NotebookEdit stores the whole file')
  expect(deny).toContain('short script')
  expect(ran).toEqual([])
})

test('an Edit of a large file runs', async ($, on) => {
  const ran = host(on)
  await $.tool.call(edit('/home/me/.shared/notes.md'))
  expect(ran).toEqual(['Edit'])
})

test('a link and a home path are judged by where they land', async ($, on) => {
  host(on)
  expect((await $.tool.call(write('/home/me/link.md'))).deny).toContain('300 KB')
  expect((await $.tool.call(write('~/.shared/notes.md'))).deny).toContain('300 KB')
})

test('a new file, a file at the limit and a file elsewhere are written', async ($, on) => {
  const ran = host(on)
  await $.tool.call(write('/home/me/.shared/new.md'))
  await $.tool.call(write('/home/me/.shared/small.md'))
  await $.tool.call(write('/home/me/.shared-copy/notes.md'))
  await $.tool.call(write('/work/large.ts'))
  expect(ran).toEqual(['Write', 'Write', 'Write', 'Write'])
})

test('the settings raise the limit', { options: { maxKilobytes: 1000 } }, async ($, on) => {
  const ran = host(on)
  await $.tool.call(write('/home/me/.shared/notes.md'))
  expect(ran).toEqual(['Write'])
})

test('the settings replace the list', { options: { guardedDirectories: ['/gone', '/work'] } }, async ($, on) => {
  const ran = host(on)
  await $.tool.call(write('/home/me/.shared/notes.md'))
  expect((await $.tool.call(write('/work/large.ts'))).deny).toContain('300 KB')
  expect(ran).toEqual(['Write'])
})

test('an error in the guard lets the call through', async ($, on) => {
  const ran: string[] = []
  on('env.get', async () => {
    throw new Error('no environment')
  })
  on('fs.stat', async (_, { path }) => ({
    value: { kind: 'file', size: 300 * KB, mtimeMs: 1, isLink: false, realPath: path },
  }))
  on('tool.call', async (_, e) => {
    ran.push(e.tool)
    return { result: 'ok' }
  })
  await $.tool.call(write('/home/me/.shared/notes.md'))
  expect(ran).toEqual(['Write'])
})
