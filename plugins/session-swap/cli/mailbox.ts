import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { MAILBOX, answerFile, requestFile } from '../hooks/contract.ts'
import type { Answer, Answers, Operation, Request } from '../hooks/contract.ts'
import { readUntil } from './wait.ts'

export type Address = { pid: number; sessionId: string }

export class NoAnswer extends Error {}

export const mailbox = () => join(homedir(), MAILBOX)

export async function ask<Name extends Operation>(
  { pid, sessionId }: Address,
  operation: Name,
  { timeoutMs = 20_000, ...input }: Omit<Request, 'id' | 'session' | 'operation'> & { timeoutMs?: number } = {},
): Promise<Answers[Name]> {
  const id = randomUUID()
  const request = join(mailbox(), requestFile(pid))
  const answer = join(mailbox(), answerFile(pid))
  await mkdir(mailbox(), { recursive: true, mode: 0o700 })
  await rm(answer, { force: true })
  await writeFile(`${request}.${id}`, JSON.stringify({ id, session: sessionId, operation, ...input } satisfies Request), { mode: 0o600 })
  await rename(`${request}.${id}`, request)
  const found = await readUntil(timeoutMs, 200, async () => {
    const text = await readFile(answer, 'utf8').catch(() => undefined)
    if (text === undefined) return undefined
    const parsed = JSON.parse(text) as Answer
    return parsed.id === id ? parsed : undefined
  })
  await Promise.all([rm(request, { force: true }), rm(answer, { force: true })])
  if (found === undefined) {
    throw new NoAnswer('The session-swap mod does not answer in this session. Run /reload-plugins there, then try again.')
  }
  if (found.error !== undefined) throw new Error(found.error)
  return found.result as Answers[Name]
}
