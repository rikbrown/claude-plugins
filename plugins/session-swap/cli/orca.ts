import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const program = () => process.env.ORCA_CLI_COMMAND || (process.platform === 'linux' ? 'orca-ide' : 'orca')

type Terminal = { handle: string; tabId: string; leafId: string; connected: boolean; writable: boolean }

export async function findTerminal(paneKey: string): Promise<string | undefined> {
  const { stdout } = await run(program(), ['terminal', 'list', '--json'], { maxBuffer: 16 * 1024 * 1024 })
  const { result } = JSON.parse(stdout) as { result: { terminals: Terminal[] } }
  return result.terminals.find(
    ({ tabId, leafId, connected, writable }) => `${tabId}:${leafId}` === paneKey && connected && writable,
  )?.handle
}

export const typeLine = (handle: string, text: string) =>
  run(program(), ['terminal', 'send', '--terminal', handle, '--text', text, '--enter'])
