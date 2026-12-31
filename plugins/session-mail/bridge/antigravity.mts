import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type { AgentProcess } from './bridge.mts'
import { type OpenFiles, RUN_TIMEOUT_MS, nameOf, readTerminalProcesses, run } from './shared.mts'

const LOCK = /^(.*)\/presence\/([0-9a-f-]{36})\.lock$/
const RULE = /^─{10,}$/
// How long Orca looks for the start of a turn. In a busy session, the text waits for the end of the turn.
const SUBMIT_WAIT_S = 2

type Terminal = { orca: string; handle: string }

type Conversation = { title: string; workspaces: string; isNested: number }

type Answer<T> = { ok: boolean; result?: T; error?: { code?: string } }

type Sent = { send: { prompt?: { stages: string[]; observation: string } } }

// Antigravity holds a lock file open for the conversation that it shows, from the first turn on.
export async function findAntigravity(open: readonly OpenFiles[]): Promise<AgentProcess[]> {
  const holders = open.flatMap(({ pid, files }) => {
    const [, home, id] = files.map(file => LOCK.exec(file)).find(lock => lock !== null) ?? []

    return home && id ? [{ pid, home, id }] : []
  })
  if (holders.length === 0) {
    return []
  }
  const running = await readTerminalProcesses(holders.map(({ pid }) => pid))

  return holders.flatMap(({ pid, home, id }) => {
    const { start, isForeground, terminal, variable } = running.get(pid) ?? {}
    const bin = variable?.('ORCA_CLI_BIN_DIR')
    const known = terminal && bin ? readConversation(home, id) : undefined
    // A run of `agy -p` counts as nested.
    if (!terminal || !bin || known?.isNested) {
      return []
    }
    // Behind a suspended session there is a shell, which would run the mail as commands.
    const conversation = known && isForeground ? {
      id,
      name: nameOf(known.title, decodeURIComponent(JSON.parse(known.workspaces)[0] ?? '')),
      deliver: (text: string) => type({ orca: join(bin, 'orca'), handle: terminal }, text),
    } : undefined

    return [{ agent: 'antigravity', key: `${pid} ${start}`, terminal, conversation }]
  })
}

function readConversation(home: string, id: string): Conversation | undefined {
  const database = new DatabaseSync(join(home, 'conversation_summaries.db'), { readOnly: true })
  try {
    return database
      .prepare('SELECT title, workspace_uris AS workspaces, non_top_level AS isNested FROM conversation_summaries WHERE conversation_id = ?')
      .get(id) as Conversation | undefined
  } finally {
    database.close()
  }
}

async function type(terminal: Terminal, text: string): Promise<boolean> {
  if (!isPromptEmpty(await readScreen(terminal))) {
    return false
  }
  // Orca types the text of one request ID once, so a repeat after a crash or a missing receipt only reads the receipt.
  const request = createHash('sha256').update(`${terminal.handle} ${text}`).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5')
  const sent = await callOrca<Sent>(terminal, 'send', ['--text', text, '--enter', '--wait-submit', String(SUBMIT_WAIT_S), '--retry-request', request])
  if (sent.error?.code === 'agent_prompt_blocked') {
    return false
  }
  const { stages = [], observation } = accept(sent, 'send').send.prompt ?? {}

  // Without a new turn, an empty prompt box shows that the text went into the queue.
  return stages.includes('turn_started') || observation === 'permission' || isPromptEmpty(await readScreen(terminal))
}

// The last line of the screen tells what has the keyboard. A line that is not known here can mean a draft or a menu.
export function isPromptEmpty(screen: readonly string[]): boolean {
  const lines = screen.map(line => line.trim())
  const last = lines.findLast(line => line !== '') ?? ''
  const isBoxEmpty = lines.some((line, at) => line === '>' && RULE.test(lines[at - 1] ?? '') && RULE.test(lines[at + 1] ?? ''))

  return last.startsWith('? for shortcuts') || (isBoxEmpty && /^(esc to cancel|press ↑ to edit queued)/.test(last))
}

async function readScreen(terminal: Terminal): Promise<string[]> {
  const read = await callOrca<{ terminal: { source?: string; tail: string[] } }>(terminal, 'read', ['--screen'])
  const { source, tail } = accept(read, 'read').terminal

  return source === 'screen' ? tail : []
}

async function callOrca<T>({ orca, handle }: Terminal, command: string, args: string[]): Promise<Answer<T>> {
  const { stdout } = await run(orca, ['terminal', command, '--terminal', handle, '--environment', 'local', '--json', ...args], {
    timeout: RUN_TIMEOUT_MS,
  }).catch(error => error as { stdout?: string })
  try {
    return JSON.parse(stdout ?? '') as Answer<T>
  } catch {
    return { ok: false }
  }
}

function accept<T>({ result, error }: Answer<T>, command: string): T {
  if (!result) {
    throw new Error(`orca terminal ${command} failed (${error?.code ?? 'no answer'})`)
  }

  return result
}
