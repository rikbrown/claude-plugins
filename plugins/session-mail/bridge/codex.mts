import { statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

import type { AgentProcess } from './bridge.mts'
import { readScreen, type } from './orca.mts'
import { type OpenFiles, RUN_TIMEOUT_MS, type Running, type Terminal, nameOf, readTerminalProcesses, run } from './shared.mts'

const LOCK = /^(.*)\/thread-writer-locks\/([0-9a-f-]{36})\.lock$/
const DATABASE = /\/state_\d+\.sqlite$/

type Thread = { isMain: number; name: string | null; cwd: string }

// Codex holds a lock file open for each thread that it has loaded, so its open files show which thread a process has.
export async function findCodex(open: readonly OpenFiles[]): Promise<AgentProcess[]> {
  const holders = open.filter(({ files }) => files.some(file => LOCK.test(file)))
  if (holders.length === 0) {
    return []
  }
  const running = await readTerminalProcesses(holders.map(({ pid }) => pid))

  return holders.flatMap(holder => {
    const known = running.get(holder.pid)

    return known ? readProcess(holder, known) : []
  })
}

function readProcess({ pid, program, files }: OpenFiles, { start, isForeground, terminal, orca }: Running): AgentProcess[] {
  const locks = files.flatMap(file => {
    const [, home = '', id = ''] = LOCK.exec(file) ?? []

    return id ? [{ home, id, openedAt: statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }] : []
  })
  const threads = readThreads(files.find(file => DATABASE.test(file)), locks.map(({ id }) => id))
  // After /new, the lock of the earlier thread stays for about a minute. A switch to a thread renews the time of its lock.
  const [current] = locks
    .filter(({ id }) => threads.get(id)?.isMain !== 0)
    .sort((a, b) => b.openedAt - a.openedAt)
  if (!current) {
    return []
  }
  const { home, id } = current
  const thread = threads.get(id)
  // A thread is in the database from its first turn. Before that, `codex queue` refuses it.
  const conversation = thread && {
    // The ID starts with the time, so threads of the same minute differ only in the last group.
    id: id.split('-').at(-1) ?? id,
    name: nameOf(thread.name, thread.cwd),
    deliver: async (text: string, isRepeat: boolean) =>
      (await steer(isForeground ? orca : undefined, text, isRepeat)) || (!isRepeat && queue({ program, home, id, text })),
  }

  return [{ agent: 'codex', key: `${pid} ${start}`, terminal, conversation }]
}

// `codex queue` holds the text until the turn ends. Text that is typed joins the turn after the tool call that runs.
async function steer(orca: Terminal | undefined, text: string, isRepeat: boolean): Promise<boolean> {
  if (!orca) {
    return false
  }
  const screen = await readScreen(orca).catch(() => [])

  return (isRepeat || screen.some(line => line.includes('esc to interrupt'))) && type(orca, text)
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

function readThreads(path: string | undefined, ids: string[]): Map<string, Thread> {
  if (!path) {
    return new Map()
  }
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
