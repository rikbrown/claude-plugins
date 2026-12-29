import { open, readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import type { Process } from './processes.ts'

export type RunningSession = { pid: number; sessionId: string; cwd: string; name?: string; kind?: string; startedAt?: number }

const TAIL_BYTES = 4 * 1024 * 1024
// Claude Code cuts the folder name of a longer path and adds a hash.
const FOLDER_NAME_LENGTH = 200

export async function listSessions(processes: Map<number, Process>): Promise<RunningSession[]> {
  const directory = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions')
  const files = await readdir(directory).catch(() => [])
  const sessions = await Promise.all(
    files
      .filter(file => /^\d+\.json$/.test(file) && processes.has(Number.parseInt(file, 10)))
      .map(async file => {
        try {
          return JSON.parse(await readFile(join(directory, file), 'utf8')) as RunningSession
        } catch {
          return undefined
        }
      }),
  )
  return sessions.filter(session => session !== undefined && (session.kind ?? 'interactive') === 'interactive') as RunningSession[]
}

export function findSession(sessions: readonly RunningSession[], wanted: string): RunningSession | string {
  const byName = sessions.filter(session => session.name === wanted)
  const byId = sessions.filter(session => session.sessionId === wanted)
  const byPrefix = wanted.length >= 8 ? sessions.filter(session => session.sessionId.startsWith(wanted)) : []
  const found = [byName, byId, byPrefix].find(matches => matches.length > 0) ?? []
  if (found.length === 1) return found[0]!
  if (found.length === 0) return `No session with the name or ID "${wanted}" runs on this machine.`
  return `${found.length} sessions have the name "${wanted}". Give an ID: ${found.map(session => session.sessionId).join(', ')}`
}

export async function readTail(path: string) {
  const file = await open(path)
  try {
    const { size } = await file.stat()
    const start = Math.max(0, size - TAIL_BYTES)
    const buffer = Buffer.alloc(size - start)
    await file.read(buffer, 0, buffer.length, start)
    return buffer.toString('utf8').split('\n').slice(start === 0 ? 0 : 1)
  } finally {
    await file.close()
  }
}

type Row = { type?: string; operation?: string; content?: unknown; timestamp?: string; permissionMode?: string }

const readRows = (lines: readonly string[], type: string): Row[] =>
  lines.flatMap(line => {
    if (!line.includes(`"${type}"`)) return []
    try {
      const row = JSON.parse(line) as Row
      return row.type === type ? [row] : []
    } catch {
      return []
    }
  })

export const lastPermissionMode = (lines: readonly string[]) => readRows(lines, 'permission-mode').at(-1)?.permissionMode

export const hasReplyBetween = (lines: readonly string[], from = 0, to: number) =>
  readRows(lines, 'assistant').some(({ timestamp }) => timestamp !== undefined && Date.parse(timestamp) >= from && Date.parse(timestamp) < to)

export function queuedPrompts(lines: readonly string[], startedAt = 0) {
  const queue: string[] = []
  for (const { operation, content, timestamp } of readRows(lines, 'queue-operation')) {
    if (timestamp !== undefined && Date.parse(timestamp) < startedAt) continue
    const text = typeof content === 'string' ? content : ''
    if (operation === 'enqueue') queue.push(text)
    else if (operation === 'dequeue') queue.shift()
    else if (operation === 'popAll') queue.length = 0
    else if (operation === 'remove' && queue.includes(text)) queue.splice(queue.indexOf(text), 1)
  }
  return queue
}

// `--resume` looks for the transcript in the folder of the working directory.
export function isResumableFrom(cwd: string, transcriptPath: string) {
  const folder = basename(dirname(transcriptPath))
  const expected = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  return expected.length > FOLDER_NAME_LENGTH
    ? folder.startsWith(expected.slice(0, FOLDER_NAME_LENGTH))
    : folder === expected
}
