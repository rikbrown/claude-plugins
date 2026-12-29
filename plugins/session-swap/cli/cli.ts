import { spawn } from 'node:child_process'
import { mkdir, open } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { NoAnswer, ask, mailbox } from './mailbox.ts'
import { isAncestor, listProcesses } from './processes.ts'
import { findSession, listSessions } from './sessions.ts'
import { Refusal, Stopped, labelOf, makePlan, printPlan, swap, waitForTurnEnd } from './swap.ts'
import type { SwapOptions } from './swap.ts'

const USAGE = `Usage: session-swap <session name or ID> [--dry-run] [--instructions <text>] [--prompt <text>]

Compacts a Claude Code session on this machine, then starts it again in a new process in the same Orca tab, with a new
ID and a small transcript. The session keeps its name, directory, model, effort, permission mode, scheduled prompts and
monitors. The old transcript stays as it is.

  --dry-run              print the plan and change nothing
  --instructions <text>  what the summary of the compaction keeps and drops
  --prompt <text>        a prompt that the new session starts with

A session can swap itself: the swap then starts when its turn ends, and writes to a log file.

Exit codes: 0 done, 1 refused and still in its old process, 2 wrong use, 3 started again with problems,
4 ended and not started again: the output says how to start it.`

const options = {
  'dry-run': { type: 'boolean' },
  instructions: { type: 'string' },
  prompt: { type: 'string' },
  // The command starts itself with this flag, outside the session's process.
  'after-turn': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const

async function startHelper(sessionId: string, { instructions, prompt }: SwapOptions) {
  await mkdir(mailbox(), { recursive: true, mode: 0o700 })
  const path = join(mailbox(), `${sessionId}.log`)
  const log = await open(path, 'w', 0o600)
  const args = [
    '--after-turn',
    ...(instructions === undefined ? [] : [`--instructions=${instructions}`]),
    ...(prompt === undefined ? [] : [`--prompt=${prompt}`]),
    '--',
    sessionId,
  ]
  spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
    detached: true,
    stdio: ['ignore', log.fd, log.fd],
  }).unref()
  await log.close()
  return path
}

async function main(args: string[]): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args, options, allowPositionals: true })
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`)
    return 2
  }
  const { values, positionals } = parsed
  if (values.help) {
    console.log(USAGE)
    return 0
  }
  const [wanted] = positionals
  if (wanted === undefined || positionals.length > 1) {
    console.error(`Give one session name or ID. Put a name with spaces in quotes.\n\n${USAGE}`)
    return 2
  }
  const processes = await listProcesses()
  const session = findSession(await listSessions(processes), wanted)
  if (typeof session === 'string') {
    console.error(session)
    return 1
  }
  const isOwnTurn = !values['after-turn'] && isAncestor(processes, session.pid, process.pid)
  try {
    if (values['after-turn']) await waitForTurnEnd(session)
    const plan = await makePlan(session, { isOwnTurn })
    if (values['dry-run']) {
      printPlan(plan)
      return 0
    }
    if (isOwnTurn) {
      const log = await startHelper(session.sessionId, values)
      console.log(`The swap of ${labelOf(session)} starts when this turn ends. End the turn now. Log: ${log}`)
      return 0
    }
    return (await swap(plan, values)) === 0 ? 0 : 3
  } catch (error) {
    if (error instanceof Stopped) {
      console.error(error.message)
      return 4
    }
    if (!(error instanceof Refusal || error instanceof NoAnswer)) throw error
    console.error(error.message)
    if (values['after-turn']) await ask(session, 'note', { text: `session-swap: ${error.message}` }).catch(() => undefined)
    return 1
  }
}

process.exitCode = await main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error)
  return 1
})
