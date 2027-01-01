import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { readScreen, type } from './orca.mts'
import { type Conversation, type OpenFiles, RUN_TIMEOUT_MS, type Running, nameOf, run } from './shared.mts'

const LOCK = /^(.*)\/thread-writer-locks\/([0-9a-f-]{36})\.lock$/
const DATABASE = /(^|\/)state_\d+\.sqlite$/

type Thread = { isMain: number; name: string | null; cwd: string }

// Codex holds a lock file open for each thread that it has loaded, so its open files show which thread a process has.
export function readCodex({ program, files }: OpenFiles, { isForeground, orca }: Running): Conversation | undefined {
  const locks = files.flatMap(file => {
    const [, home = '', id = ''] = LOCK.exec(file) ?? []

    return id ? [{ home, id, openedAt: statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }] : []
  })
  const [lock] = locks
  if (!lock) {
    return undefined
  }
  // Codex closes the database when the session is idle for some minutes, and keeps the lock file open.
  const threads = readThreads(files.find(file => DATABASE.test(file)) ?? findDatabase(lock.home), locks.map(({ id }) => id))
  // After /new, the lock of the earlier thread stays for about a minute. A switch to a thread renews the time of its lock.
  const [current] = locks
    .filter(({ id }) => threads.get(id)?.isMain !== 0)
    .sort((a, b) => b.openedAt - a.openedAt)
  const thread = current && threads.get(current.id)
  // A thread is in the database from its first turn. Before that, `codex queue` refuses it.
  if (!thread) {
    return undefined
  }
  const { home, id } = current

  return {
    // The ID starts with the time, so threads of the same minute differ only in the last group.
    id: id.split('-').at(-1) ?? id,
    name: nameOf(thread.name, thread.cwd),
    // `codex queue` holds the text until the turn ends. Text that is typed joins the turn after the tool call that runs.
    deliver: async (text, attempt) => {
      const screen = orca && isForeground ? await readScreen(orca).catch(() => []) : []
      if (orca && screen.length > 0) {
        return type(orca, screen, text, attempt)
      }

      return !attempt.isRepeat && queue({ program, home, id, text })
    },
  }
}

function findDatabase(home: string): string {
  const { compare } = new Intl.Collator('en', { numeric: true })
  const latest = readdirSync(home).filter(name => DATABASE.test(name)).sort(compare).at(-1)
  if (!latest) {
    throw new Error(`no state database in ${home}`)
  }

  return join(home, latest)
}

async function queue({ program, home, id, text }: { program: string; home: string; id: string; text: string }): Promise<boolean> {
  try {
    await run(program, ['queue', '--thread', id, '--message', text], {
      env: { ...process.env, CODEX_HOME: home },
      timeout: RUN_TIMEOUT_MS,
    })

    return true
  } catch (error) {
    // The message of this error has the whole command, and so the mail.
    const { code, stderr } = error as { code?: unknown; stderr?: string }
    throw new Error(`codex queue failed (${code}): ${stderr?.trim()}`)
  }
}

function readThreads(path: string, ids: string[]): Map<string, Thread> {
  const database = new DatabaseSync(path, { readOnly: true })
  try {
    // The others are runs of `codex exec`, subagents and side chats.
    const isMain = "source = 'cli' AND coalesce(thread_source, 'user') = 'user'"
    const read = database.prepare(`SELECT ${isMain} AS isMain, name, cwd FROM threads WHERE id = ?`)

    return new Map(ids.flatMap(id => {
      const thread = read.get(id) as Thread | undefined

      return thread ? [[id, thread] as const] : []
    }))
  } finally {
    database.close()
  }
}
