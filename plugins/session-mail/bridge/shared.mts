import { execFile } from 'node:child_process'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'

export const run = promisify(execFile)

export const RUN_TIMEOUT_MS = 30_000
const MAX_OUTPUT = 64 * 1024 * 1024

export type OpenFiles = { pid: string; program: string; files: string[] }

// A terminal of Orca with the agent process in it, and the command line program of the Orca that runs it.
export type Terminal = { program: string; handle: string; process: string }

// An interactive agent in a terminal. Its conversation is absent while it cannot take mail.
export type AgentProcess = { agent: string; key: string; terminal?: string; conversation?: Conversation }

// `deliver` answers false when it left the text out, because a person's draft or a menu is in the way.
export type Conversation = { id: string; name: string; deliver: (text: string, attempt: Attempt) => Promise<boolean> }

// Text that a terminal may already have is typed again, and goes in no other way. `setPending` keeps that on disk.
export type Attempt = { isRepeat: boolean; setPending: (isPending: boolean) => void }

export type Running = { start: string; isForeground: boolean; terminal?: string; orca?: Terminal }

export async function readOpenFiles(programs: readonly string[]): Promise<OpenFiles[]> {
  const names = programs.flatMap(program => ['-c', program])
  const { stdout } = await run('lsof', ['-w', '-nP', ...names, '-Fn'], { timeout: RUN_TIMEOUT_MS, maxBuffer: MAX_OUTPUT }).catch(error => {
    // This is also how lsof says that one of the programs does not run.
    if (error.code === 1 && !error.stderr) {
      return error as { stdout: string }
    }
    throw error
  })

  return stdout.split(/^p/m).slice(1).map(text => {
    const [pid = '', ...lines] = text.split('\n')

    return {
      pid,
      program: lines[lines.indexOf('ftxt') + 1]?.slice(1) ?? '',
      files: lines.filter(line => line.startsWith('n/')).map(line => line.slice(1)),
    }
  })
}

// The shared servers of Codex and Antigravity have no terminal, and hold the conversations of other programs.
export async function readTerminalProcesses(pids: string[]): Promise<Map<string, Running>> {
  const { stdout } = await run('ps', ['eww', '-o', 'pid=,tty=,stat=,lstart=,command=', '-p', pids.join(',')], {
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT,
  })

  return new Map(
    stdout.split('\n').flatMap(line => {
      const [, pid = '', tty = '?', state = '', start = '', rest = ''] =
        /^\s*(\d+)\s+(\S+)\s+(\S+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s(.*)$/.exec(line) ?? []
      // The environment follows the arguments, so the last match is the variable.
      const variable = (name: string) => new RegExp(`.* ${name}=(.*?)(?= \\w+=|$)`).exec(rest)?.[1]
      const terminal = /^term_[\w-]+/.exec(variable('ORCA_TERMINAL_HANDLE') ?? '')?.[0]
      const bin = variable('ORCA_CLI_BIN_DIR')
      const orca = terminal && bin ? { program: join(bin, 'orca'), handle: terminal, process: `${pid} ${start}` } : undefined

      return tty.startsWith('?') ? [] : [[pid, { start, isForeground: state.includes('+'), terminal, orca }] as const]
    }),
  )
}

export function nameOf(title: string | null, directory: string): string {
  return (title || basename(directory)).replace(/\s+/g, ' ').trim() || 'unnamed'
}
