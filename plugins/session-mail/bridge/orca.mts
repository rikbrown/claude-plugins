import { createHash } from 'node:crypto'

import { RUN_TIMEOUT_MS, type Terminal, run } from './shared.mts'

const RULE = /^─{10,}$/
// How long Orca looks for the start of a turn. In a busy session, the text joins the turn or waits for its end.
const SUBMIT_WAIT_S = 2

type Answer<T> = { result?: T; error?: { code?: string; data?: { effectsApplied?: boolean } } }

type Sent = { send: { prompt?: { stages: string[]; observation: string } } }

// Orca may have typed the text. To type the same text again is safe, and any other way to deliver it is not.
export class UnprovedError extends Error {}

// Types a prompt for the agent in this terminal. The answer is false when nothing was typed.
export async function type(terminal: Terminal, text: string): Promise<boolean> {
  if (!isPromptEmpty(await readScreen(terminal))) {
    return false
  }
  // Orca types the text of one request ID once, so a repeat only reads the receipt.
  const request = createHash('sha256').update(`${terminal.handle} ${text}`).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5')
  const { result, error } = await call<Sent>(terminal, 'send', ['--text', text, '--enter', '--wait-submit', String(SUBMIT_WAIT_S), '--retry-request', request])
  if (error?.data?.effectsApplied === false) {
    return false
  }
  const { stages = [], observation } = result?.send.prompt ?? {}
  // Without a new turn, an empty prompt box shows that the agent took the text.
  if (stages.includes('turn_started') || observation === 'permission' || (result && isPromptEmpty(await readScreen(terminal).catch(() => [])))) {
    return true
  }
  throw new UnprovedError(`orca terminal send gave no proof (${error?.code ?? 'no answer'})`)
}

// The last line of the screen tells what has the keyboard. A line that is not known here can mean a draft or a menu.
export function isPromptEmpty(screen: readonly string[]): boolean {
  const lines = screen.map(line => line.trim())
  const last = lines.findLast(line => line !== '') ?? ''
  // Antigravity has another last line while it works.
  const isBoxEmpty = lines.some((line, at) => line === '>' && RULE.test(lines[at - 1] ?? '') && RULE.test(lines[at + 1] ?? ''))

  return /^(← for agents · )?\? for shortcuts/.test(last) || (isBoxEmpty && /^(esc to cancel|press ↑ to edit queued)/.test(last))
}

export async function readScreen(terminal: Terminal): Promise<string[]> {
  const { result, error } = await call<{ terminal: { source?: string; tail: string[] } }>(terminal, 'read', ['--screen'])
  if (!result) {
    throw new Error(`orca terminal read failed (${error?.code ?? 'no answer'})`)
  }

  return result.terminal.source === 'screen' ? result.terminal.tail : []
}

async function call<T>({ program, handle }: Terminal, command: string, args: string[]): Promise<Answer<T>> {
  const { stdout } = await run(program, ['terminal', command, '--terminal', handle, '--environment', 'local', '--json', ...args], {
    timeout: RUN_TIMEOUT_MS,
  }).catch(error => error as { stdout?: string })
  try {
    return JSON.parse(stdout ?? '') as Answer<T>
  } catch {
    return {}
  }
}
