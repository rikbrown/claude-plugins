import { createHash } from 'node:crypto'

import { type Attempt, RUN_TIMEOUT_MS, type Terminal, run } from './shared.mts'

const RULE = /^─{10,}$/
// How long Orca looks for the start of a turn. In a busy session, the text joins the turn or waits for its end.
const SUBMIT_WAIT_S = 2

// The request IDs that Orca did not accept. It gives the same answer to a repeat of them.
const refused = new Set<string>()

type Answer<T> = { result?: T; error?: { code?: string; data?: { effectsApplied?: boolean } } }

type Sent = { send: { accepted?: boolean; prompt?: { stages: string[] } } }

// Types a prompt for the agent in the terminal with this screen. The answer is false when this typed nothing.
export async function type(terminal: Terminal, screen: readonly string[], text: string, { isRepeat, setPending }: Attempt): Promise<boolean> {
  if (!isPromptEmpty(screen)) {
    return false
  }
  setPending(true)
  const request = requestOf(terminal, text)
  const { result, error } = await call<Sent>(terminal, 'send', ['--text', text, '--enter', '--wait-submit', String(SUBMIT_WAIT_S), '--retry-request', request])
  if (result?.send.accepted === false) {
    refused.add(request)
  }
  if (error?.data?.effectsApplied === false || result?.send.accepted === false) {
    // A refused repeat says nothing about the first time.
    if (!isRepeat) {
      setPending(false)
    }

    return false
  }
  if (result?.send.prompt?.stages.includes('turn_started')) {
    return true
  }
  // Without a new turn, an empty prompt box shows that the agent took the text. After `operation_unknown`, Orca typed it
  // earlier and had no result, for example because a menu opened before its Enter.
  if ((result || error?.code === 'operation_unknown') && isPromptEmpty(await readScreen(terminal))) {
    return true
  }
  throw new Error(`orca terminal send gave no proof (${error?.code ?? (result ? 'the prompt box is not empty' : 'no answer')})`)
}

// Orca types the text of one request ID once, so a repeat only reads the receipt. An agent that is resumed in the same
// terminal is another process, and gets the text again.
function requestOf({ process }: Terminal, text: string): string {
  for (let attempt = 0; ; attempt += 1) {
    const hash = createHash('sha256').update(`${process} ${attempt} ${text}`).digest('hex')
    const request = hash.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5')
    if (!refused.has(request)) {
      return request
    }
  }
}

// The last line of the screen tells what has the keyboard. A line that is not known here can mean a draft or a menu.
export function isPromptEmpty(screen: readonly string[]): boolean {
  const lines = screen.map(line => line.trim())
  const last = lines.findLast(line => line !== '') ?? ''
  // Antigravity has another last line while it works. Its background tasks are between that line and the prompt box.
  const at = lines.findLastIndex(line => /^[>!]/.test(line))
  const isBoxEmpty = lines[at] === '>' && RULE.test(lines[at - 1] ?? '') && RULE.test(lines[at + 1] ?? '')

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
