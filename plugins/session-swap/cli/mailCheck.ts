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

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

// A row of `session-mail list` is `<machine>/<name> [<start of the session ID>]`.
export function addressOf(list: string, sessionId: string, name: string) {
  for (const line of list.split('\n')) {
    const [, address, start] = /^\s*(\S+?\/.+?) \[([0-9a-f]+)\]/.exec(line) ?? []
    if (address === undefined || !sessionId.startsWith(start!)) continue
    if (address.slice(address.indexOf('/') + 1) === name) return address
  }
  return undefined
}

export async function checkMail(session: Address, name: string | undefined): Promise<MailCheck> {
  if (name === undefined) return { text: 'not checked: the session has no name' }
  try {
    const address = await readUntil(60_000, 2000, async () =>
      addressOf((await run('session-mail', ['list'])).stdout, session.sessionId, name),
    )
    if (address === undefined) return { isReached: false, text: `session-mail does not list the new session as "${name}"` }
    const token = randomUUID()
    await ask(session, 'mail', { token })
    await run('session-mail', ['send', address, '--from', 'session-swap', letter(token)])
    const arrived = await readUntil(60_000, 1000, async () => ((await ask(session, 'mail', { token })).hasArrived ? true : undefined))
    return arrived
      ? { isReached: true, text: `a test letter to ${address} arrived` }
      : { isReached: false, text: `a test letter to ${address} did not arrive in a minute` }
  } catch (error) {
    if (isMissing(error)) return { text: 'not checked: the command session-mail is not on PATH' }
    return { isReached: false, text: (error as Error).message.trim().split('\n').at(-1)! }
  }
}
