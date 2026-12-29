import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

import { ask } from './mailbox.ts'
import type { Address } from './mailbox.ts'
import { readUntil } from './wait.ts'

const run = promisify(execFile)

export type MailCheck = { isReached?: boolean; text: string }

const letter = (token: string) =>
  `This is a test letter from session-swap (${token}). It shows that mail reaches this session after its restart. Do nothing for it. Reply only "ok".`

const lastLine = (error: unknown) => (error as Error).message.trim().split('\n').at(-1)!
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

// The hub lists a name without these characters.
const listed = (name: string) => name.replace(/[\s\p{C}<>"]+/gu, ' ').trim().slice(0, 200).trim()

// A row of `session-mail list` is `<machine>/<name> [<start of the session ID>]`, then `(away)` when it does not poll.
export function addressOf(list: string, sessionId: string, name: string) {
  for (const line of list.split('\n')) {
    const [, address, start] = /^\s*(\S+?\/.+?) \[([0-9a-f]+)\]$/.exec(line) ?? []
    if (address === undefined || !sessionId.startsWith(start!)) continue
    if (address.slice(address.indexOf('/') + 1) === listed(name)) return address
  }
  return undefined
}

const findAddress = async (sessionId: string, name: string) => addressOf((await run('session-mail', ['list'])).stdout, sessionId, name)

// Says why the mail of the session cannot be checked, before the swap.
export async function whyNoMail({ sessionId, name }: { sessionId: string; name?: string }): Promise<string | undefined> {
  if (name === undefined) return 'the session has no name'
  try {
    return (await findAddress(sessionId, name)) === undefined ? 'session-mail did not list the session before the swap' : undefined
  } catch (error) {
    return isMissing(error) ? 'the command session-mail is not on PATH' : lastLine(error)
  }
}

export async function checkMail(session: Address, name: string): Promise<MailCheck> {
  try {
    const address = await readUntil(60_000, 2000, () => findAddress(session.sessionId, name))
    if (address === undefined) return { isReached: false, text: `session-mail does not list the new session as "${name}"` }
    const token = randomUUID()
    await ask(session, 'mail', { token })
    await run('session-mail', ['send', address, '--from', 'session-swap', letter(token)])
    const arrived = await readUntil(60_000, 1000, async () => ((await ask(session, 'mail', { token })).hasArrived ? true : undefined))
    return arrived
      ? { isReached: true, text: `a test letter to ${address} arrived` }
      : { isReached: false, text: `a test letter to ${address} did not arrive in a minute` }
  } catch (error) {
    return { isReached: false, text: lastLine(error) }
  }
}
