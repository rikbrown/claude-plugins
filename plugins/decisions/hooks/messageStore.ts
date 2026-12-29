import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Messages } from '../types'
import { EMPTY_MESSAGES, trim } from './replies'

// The engine reads an atom only from a const of the file that uses it: every other file goes through these two. A
// conversation can hold the value of another version of the plugin: change `shape` when the type of the value changes.
const messages = atom({ plugin: 'decisions', key: 'messages' } as const, EMPTY_MESSAGES, { shape: 'messages-1' })

export async function readMessages($: EngineInterface): Promise<Messages> {
  return read($, messages)
}

// Kept with the transcript: a resume, a fork and a compaction keep the messages, and `/clear` starts without them.
export async function changeMessages($: EngineInterface, change: (value: Messages) => Messages) {
  await update($, messages, value => trim(change(value)), { lasts: 'transcript' })
}
