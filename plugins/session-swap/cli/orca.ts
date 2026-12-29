import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const program = () => process.env.ORCA_CLI_COMMAND || (process.platform === 'linux' ? 'orca-ide' : 'orca')

type Terminal = { handle: string; tabId: string; leafId: string; connected: boolean; writable: boolean }

// Without --environment, a variable of the caller can send the command to another machine's Orca.
const terminal = async (command: string, ...args: string[]) => {
  try {
    return (await run(program(), ['terminal', command, '--environment', 'local', ...args], { maxBuffer: 16 * 1024 * 1024, timeout: 30_000 })).stdout
  } catch (error) {
    // The message of execFile repeats the arguments, and a typed command can hold a secret.
    const { code, stderr } = error as { code?: unknown; stderr?: string }
    throw new Error(`${program()} terminal ${command} failed: ${stderr?.trim() || code}`)
  }
}

export async function findTerminal(paneKey: string): Promise<string | undefined> {
  const { result } = JSON.parse(await terminal('list', '--json')) as { result: { terminals: Terminal[] } }
  return result.terminals.find(
    ({ tabId, leafId, connected, writable }) => `${tabId}:${leafId}` === paneKey && connected && writable,
  )?.handle
}

export const typeLine = (handle: string, text: string) => terminal('send', '--terminal', handle, '--text', text, '--enter')
export const typeInterrupt = (handle: string) => terminal('send', '--terminal', handle, '--text', '\x03')
