#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { type Mail, SHELL_ANSWER, frameMail, parseSettings } from '../hooks/mail.ts'
import { readAntigravity } from './antigravity.mts'
import { readCodex } from './codex.mts'
import { type AgentProcess, readOpenFiles, readTerminalProcesses } from './shared.mts'

const SCAN_MS = 3_000
const RETRY_MS = 3_000
const POLL_TIMEOUT_MS = 65_000
const CALL_TIMEOUT_MS = 15_000
const MAX_BACKOFF_MS = 30_000

// The IDs of mail that entered, and of mail that a terminal may have without a proof.
type Saved = { session: string; name: string; entered: string[]; pending: string[] }

type Mailbox = Saved & { listener: string; process?: AgentProcess; isEntering?: boolean }

const PROGRAMS = ['codex', 'agy']
const READERS = { codex: readCodex, antigravity: readAntigravity }

const config = process.env.SESSION_MAIL_CONFIG ?? join(homedir(), '.config/session-mail/env')
// One file for each mailbox, with the listener as its name. bin/session-mail reads them too.
const dir = join(dirname(config), 'bridge')
const mailboxes = new Map<string, Mailbox>()
const unreadable = new Set<string>()

const backoff = (failures: number): number => Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** (failures - 1))
const listenerOf = ({ agent, key }: AgentProcess): string => createHash('sha256').update(`${agent} ${key}`).digest('hex').slice(0, 32)

function report(error: unknown): void {
  const { message, cause } = error as Error
  console.error(`session-mail bridge: ${message}${cause instanceof Error ? ` (${cause.message})` : ''}`)
}

function load(): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const listener of readdirSync(dir).filter(name => !name.startsWith('.'))) {
    const { SESSION: session = '', NAME: name = '', ENTERED, PENDING } = parseSettings(readFileSync(join(dir, listener), 'utf8'))
    const [entered = [], pending = []] = [ENTERED, PENDING].map(ids => ids?.split(' ').filter(Boolean))
    mailboxes.set(listener, { listener, session, name, entered, pending })
  }
}

function save(mailbox: Mailbox, change: Partial<Saved>): void {
  const { listener, session, name, entered, pending } = Object.assign(mailbox, change)
  const draft = join(dir, `.${listener}`)
  const text = `SESSION=${session}\nNAME=${name}\nENTERED=${entered.join(' ')}\nPENDING=${pending.join(' ')}\n`
  writeFileSync(draft, text, { mode: 0o600, flush: true })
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
  const running = open.length > 0 ? await readTerminalProcesses(open.map(({ pid }) => pid)) : undefined
  const found = new Map<string, AgentProcess>()
  for (const holder of open) {
    const known = running?.get(holder.pid)
    if (!known) {
      continue
    }
    for (const [agent, read] of Object.entries(READERS)) {
      const process: AgentProcess = { agent, key: `${holder.pid} ${known.start}`, terminal: known.terminal }
      const listener = listenerOf(process)
      found.set(listener, process)
      // A database that cannot be read holds up the mail of its own session only.
      try {
        process.conversation = read(holder, known)
        unreadable.delete(listener)
      } catch (cause) {
        if (!unreadable.has(listener)) {
          report(new Error(`cannot read a session of ${agent}`, { cause }))
        }
        unreadable.add(listener)
      }
    }
  }

  return found
}

async function scan(): Promise<void> {
  const found = await findProcesses()
  for (const [listener, process] of found) {
    const { conversation } = process
    const mailbox = mailboxes.get(listener) ?? (conversation && { listener, session: '', name: '', entered: [], pending: [] })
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
    // The next scan closes a mailbox whose mail enters now, so that the hub hears about that mail.
    if (!found.has(mailbox.listener) && !mailbox.isEntering) {
      await close(mailbox)
    }
  }
}

async function close({ listener, session, name, entered, pending }: Mailbox): Promise<void> {
  // First, because a poll after the leave puts the session online again.
  mailboxes.delete(listener)
  try {
    await callHub('leave', { listener, session, entered })
  } catch (error) {
    mailboxes.set(listener, { listener, session, name, entered, pending })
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
  // Mail that came later waits, because it would change the text of the repeat.
  const repeat = mail.filter(({ id }) => mailbox.pending.includes(id))
  const batch = repeat.length > 0 ? repeat : mail
  const ids = batch.map(({ id }) => id)
  // A terminal takes control characters as keys.
  const text = frameMail(batch, SHELL_ANSWER).replace(/[\0-\x08\x0b-\x1f\x7f-\x9f]/g, '')
  mailbox.isEntering = true
  try {
    // The last scan can be older than a /new in that terminal.
    const conversation = (await findProcesses()).get(mailbox.listener)?.conversation
    const setPending = (isPending: boolean): void => save(mailbox, { pending: isPending ? ids : [] })
    if (!(await conversation?.deliver(text, { isRepeat: repeat.length > 0, setPending }))) {
      return false
    }
    save(mailbox, { entered: ids, pending: [] })

    return true
  } finally {
    mailbox.isEntering = false
  }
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
