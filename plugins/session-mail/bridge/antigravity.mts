import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type { AgentProcess } from './bridge.mts'
import { type } from './orca.mts'
import { type OpenFiles, nameOf, readTerminalProcesses } from './shared.mts'

const LOCK = /^(.*)\/presence\/([0-9a-f-]{36})\.lock$/

type Conversation = { title: string; workspaces: string; isNested: number }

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
    const { start, isForeground, terminal, orca } = running.get(pid) ?? {}
    const known = orca ? readConversation(home, id) : undefined
    // A run of `agy -p` counts as nested.
    if (!orca || known?.isNested) {
      return []
    }
    // Behind a suspended session there is a shell, which would run the mail as commands.
    const conversation = known && isForeground ? {
      id,
      name: nameOf(known.title, decodeURIComponent(JSON.parse(known.workspaces)[0] ?? '')),
      deliver: (text: string) => type(orca, text),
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
