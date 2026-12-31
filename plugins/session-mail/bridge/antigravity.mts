import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { readScreen, type } from './orca.mts'
import { type Conversation, type OpenFiles, type Running, nameOf } from './shared.mts'

const LOCK = /^(.*)\/presence\/([0-9a-f-]{36})\.lock$/

type Summary = { title: string; workspaces: string; isNested: number }

// Antigravity holds a lock file open for the conversation that it shows, from the first turn on.
export function readAntigravity({ files }: OpenFiles, { isForeground, orca }: Running): Conversation | undefined {
  const [, home, id] = files.map(file => LOCK.exec(file)).find(lock => lock !== null) ?? []
  // Behind a suspended session there is a shell, which would run the mail as commands.
  if (!home || !id || !orca || !isForeground) {
    return undefined
  }
  const summary = readSummary(home, id)

  // A run of `agy -p` counts as nested.
  return summary && !summary.isNested ? {
    id,
    name: nameOf(summary.title, decodeURIComponent(JSON.parse(summary.workspaces)[0] ?? '')),
    deliver: async (text, attempt) => type(orca, await readScreen(orca), text, attempt),
  } : undefined
}

function readSummary(home: string, id: string): Summary | undefined {
  const database = new DatabaseSync(join(home, 'conversation_summaries.db'), { readOnly: true })
  try {
    return database
      .prepare('SELECT title, workspace_uris AS workspaces, non_top_level AS isNested FROM conversation_summaries WHERE conversation_id = ?')
      .get(id) as Summary | undefined
  } finally {
    database.close()
  }
}
