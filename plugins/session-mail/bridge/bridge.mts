#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { type Mail, SHELL_ANSWER, frameMail, parseSettings } from '../hooks/mail.ts'
import { findAntigravity } from './antigravity.mts'
import { findCodex } from './codex.mts'
import { UnprovedError } from './orca.mts'
import { type OpenFiles, readOpenFiles } from './shared.mts'

const SCAN_MS = 3_000
const RETRY_MS = 3_000
const POLL_TIMEOUT_MS = 65_000
const CALL_TIMEOUT_MS = 15_000
const MAX_BACKOFF_MS = 30_000

// An interactive agent in a terminal. Its conversation is absent while it cannot take mail.
export type AgentProcess = { agent: string; key: string; terminal?: string; conversation?: Conversation }

// `deliver` answers false when it left the text out, because a person's draft or a menu is in the way. After an
// UnprovedError, it gets the same text again as a repeat.
type Conversation = { id: string; name: string; deliver: (text: string, isRepeat: boolean) => Promise<boolean> }

type Saved = { session: string; name: string; entered: string[] }

type Mailbox = Saved & { listener: string; process?: AgentProcess; unproved?: readonly Mail[] }

const PROGRAMS = ['codex', 'agy']
const FINDERS: readonly ((open: readonly OpenFiles[]) => Promise<AgentProcess[]>)[] = [findCodex, findAntigravity]

const config = process.env.SESSION_MAIL_CONFIG ?? join(homedir(), '.config/session-mail/env')
// One file for each mailbox, with the listener as its name. bin/session-mail reads them too.
const dir = join(dirname(config), 'bridge')
const mailboxes = new Map<string, Mailbox>()

const backoff = (failures: number): number => Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** (failures - 1))
const listenerOf = ({ agent, key }: AgentProcess): string => createHash('sha256').update(`${agent} ${key}`).digest('hex').slice(0, 32)

function report(error: unknown): void {
  const { message, cause } = error as Error
  console.error(`session-mail bridge: ${message}${cause instanceof Error ? ` (${cause.message})` : ''}`)
}

function load(): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const listener of readdirSync(dir).filter(name => !name.startsWith('.'))) {
    const { SESSION: session = '', NAME: name = '', ENTERED: entered = '' } = parseSettings(readFileSync(join(dir, listener), 'utf8'))
    mailboxes.set(listener, { listener, session, name, entered: entered.split(' ').filter(Boolean) })
  }
}

function save(mailbox: Mailbox, change: Partial<Saved>): void {
  const { listener, session, name, entered } = Object.assign(mailbox, change)
  const draft = join(dir, `.${listener}`)
  writeFileSync(draft, `SESSION=${session}\nNAME=${name}\nENTERED=${entered.join(' ')}\n`, { mode: 0o600, flush: true })
  renameSync(draft, join(dir, listener))
}

async function callHub<T>(route: string, body: object, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
  const { SESSION_MAIL_HUB: url, SESSION_MAIL_TOKEN: token } = parseSettings(readFileSync(config, 'utf8'))
  const response = await fetch(`${url}/v1/${route}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    throw new Error(response.status === 401 ? 'the hub refused the token' : `the hub answered ${response.status}`)
  }

  return (await response.json()) as T
}

async function findProcesses(): Promise<Map<string, AgentProcess>> {
  const open = await readOpenFiles(PROGRAMS)
  const found = await Promise.all(FINDERS.map(find => find(open)))

  return new Map(found.flat().map(process => [listenerOf(process), process]))
}

async function scan(): Promise<void> {
  const found = await findProcesses()
  for (const [listener, process] of found) {
    const { conversation } = process
    const mailbox = mailboxes.get(listener) ?? (conversation && { listener, session: '', name: '', entered: [] })
    if (!mailbox) {
      continue
    }
    if (conversation && (mailbox.session !== conversation.id || mailbox.name !== conversation.name)) {
      save(mailbox, { session: conversation.id, name: conversation.name })
    }
    const isServed = mailbox.process !== undefined
    mailbox.process = process
    mailboxes.set(listener, mailbox)
    if (!isServed) {
      void serve(mailbox)
    }
  }
  for (const mailbox of mailboxes.values()) {
    if (!found.has(mailbox.listener)) {
      await close(mailbox)
    }
  }
}

async function close({ listener, session, name, entered }: Mailbox): Promise<void> {
  // First, because a poll after the leave puts the session online again.
  mailboxes.delete(listener)
  try {
    await callHub('leave', { listener, session, entered })
  } catch (error) {
    mailboxes.set(listener, { listener, session, name, entered })
    throw error
  }
  rmSync(join(dir, listener), { force: true })
}

async function serve(mailbox: Mailbox): Promise<void> {
  let failures = 0
  while (mailboxes.get(mailbox.listener) === mailbox) {
    try {
      const { listener, session, name, entered, process } = mailbox
      const body = { listener, session, name, terminal: process?.terminal, agent: process?.agent, entered }
      const { mail } = await callHub<{ mail: Mail[] }>('poll', body, POLL_TIMEOUT_MS)
      if (mailboxes.get(listener) !== mailbox) {
        return
      }
      if (entered.length > 0) {
        save(mailbox, { entered: [] })
      }
      // Mail that does not enter stays at the hub, and comes again with the next poll.
      if (mail.length > 0 && !(await enter(mailbox, mail))) {
        await sleep(RETRY_MS)
      }
      failures = 0
    } catch (error) {
      failures += 1
      if (failures === 1) {
        report(error)
      }
      await sleep(backoff(failures))
    }
  }
}

async function enter(mailbox: Mailbox, mail: readonly Mail[]): Promise<boolean> {
  // The last scan can be older than a /new in that terminal.
  const conversation = (await findProcesses()).get(mailbox.listener)?.conversation
  // Mail that came later waits, because it would change the text of the repeat.
  const batch = mailbox.unproved ?? mail
  try {
    if (!(await conversation?.deliver(frameMail(batch, SHELL_ANSWER), mailbox.unproved !== undefined))) {
      return false
    }
  } catch (error) {
    if (error instanceof UnprovedError) {
      mailbox.unproved = batch
    }
    throw error
  }
  mailbox.unproved = undefined
  save(mailbox, { entered: batch.map(({ id }) => id) })

  return true
}

load()
let isFailing = false
while (true) {
  try {
    await scan()
    isFailing = false
  } catch (error) {
    if (!isFailing) {
      report(error)
    }
    isFailing = true
  }
  await sleep(SCAN_MS)
}
