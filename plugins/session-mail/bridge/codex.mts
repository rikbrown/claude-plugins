import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { basename } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'

import type { AgentProcess } from './bridge.mts'

const run = promisify(execFile)

const RUN_TIMEOUT_MS = 30_000
const LOCK = /^(.*)\/thread-writer-locks\/([0-9a-f-]{36})\.lock$/
const DATABASE = /\/state_\d+\.sqlite$/

type OpenFiles = { pid: string; program: string; files: string[] }

type Running = { start: string; terminal?: string }

type Thread = { isMain: number; name: string | null; cwd: string }

// Codex holds a lock file open for each thread that it has loaded, so its open files show which thread a process has.
export async function findCodex(): Promise<AgentProcess[]> {
  const holders = (await readOpenFiles()).filter(({ files }) => files.some(file => LOCK.test(file)))
  if (holders.length === 0) {
    return []
  }
  const running = await readTerminalProcesses(holders.map(({ pid }) => pid))

  return holders.flatMap(holder => {
    const known = running.get(holder.pid)

    return known ? readProcess(holder, known) : []
  })
}

function readProcess({ pid, program, files }: OpenFiles, { start, terminal }: Running): AgentProcess[] {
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
    name: (thread.name || basename(thread.cwd)).replace(/\s+/g, ' ').trim() || 'unnamed',
    deliver: (text: string) => queue({ program, home, id, text }),
  }

  return [{ agent: 'codex', key: `${pid} ${start}`, terminal, conversation }]
}

async function queue({ program, home, id, text }: { program: string; home: string; id: string; text: string }): Promise<void> {
  try {
    await run(program, ['queue', '--thread', id, '--message', text], {
      env: { ...process.env, CODEX_HOME: home },
      timeout: RUN_TIMEOUT_MS,
    })
  } catch (error) {
    // The message of this error has the whole command, and so the mail.
    const { code, stderr } = error as { code?: unknown; stderr?: string }
    throw new Error(`codex queue failed (${code}): ${stderr?.trim()}`)
  }
}

async function readOpenFiles(): Promise<OpenFiles[]> {
  const { stdout } = await run('lsof', ['-w', '-nP', '-c', 'codex', '-Fn'], { timeout: RUN_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 }).catch(error => {
    // This is also how lsof says that no such process runs.
    if (error.code === 1 && !error.stderr) {
      return error as { stdout: string }
    }
    throw error
  })

  return stdout.split(/^p/m).slice(1).map(text => {
    const [pid = '', ...lines] = text.split('\n')

    return {
      pid,
      program: lines[lines.indexOf('ftxt') + 1]?.slice(1) ?? '',
      files: lines.filter(line => line.startsWith('n/')).map(line => line.slice(1)),
    }
  })
}

// The app server of Codex has no terminal, and holds the threads of other programs.
async function readTerminalProcesses(pids: string[]): Promise<Map<string, Running>> {
  const { stdout } = await run('ps', ['eww', '-o', 'pid=,tty=,lstart=,command=', '-p', pids.join(',')], {
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  })

  return new Map(
    stdout.split('\n').flatMap(line => {
      const [, pid = '', tty = '?', start = '', rest = ''] = /^\s*(\d+)\s+(\S+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s(.*)$/.exec(line) ?? []

      return tty.startsWith('?') ? [] : [[pid, { start, terminal: / ORCA_TERMINAL_HANDLE=(term_[\w-]+)/.exec(rest)?.[1] }] as const]
    }),
  )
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
