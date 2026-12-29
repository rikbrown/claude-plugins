import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export type Process = { pid: number; parent: number; tty: string; state: string; rssKb: number; command: string }

export async function listProcesses(): Promise<Map<number, Process>> {
  const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,tty=,stat=,rss=,args='], { maxBuffer: 64 * 1024 * 1024 })
  const processes = new Map<number, Process>()
  for (const line of stdout.split('\n')) {
    const [, pid, parent, tty, state, rss, command] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(line) ?? []
    if (pid === undefined) continue
    processes.set(Number(pid), {
      pid: Number(pid),
      parent: Number(parent),
      tty: tty!,
      state: state!,
      rssKb: Number(rss),
      command: command!,
    })
  }
  return processes
}

export const childrenOf = (processes: Map<number, Process>, pid: number) =>
  [...processes.values()].filter(process => process.parent === pid)

export function isAncestor(processes: Map<number, Process>, ancestor: number, of: number) {
  for (let at = processes.get(of); at !== undefined && at.pid > 1; at = processes.get(at.parent)) {
    if (at.pid === ancestor) return true
  }
  return false
}

const SHELL_FLAGS_WITH_VALUE = ['--rcfile', '--init-file', '-o', '+o', '-O', '+O']

// A shell that runs a script or a -c command shows no prompt when the session ends.
export function isInteractiveShell([name = '', ...args]: readonly string[]) {
  if (!/^-?(zsh|bash)$/.test(basename(name))) return false
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!
    if (SHELL_FLAGS_WITH_VALUE.includes(arg)) at += 1
    else if (!/^(--.+|[-+](?!.*c).+)$/.test(arg)) return false
  }
  return true
}

export const hasTerminal = ({ tty }: Process) => !tty.startsWith('?')

// ps joins the arguments with spaces. KERN_PROCARGS2 has them apart, and the environment after them, which stays unread.
const MAC_ARGUMENTS = String.raw`
my $name = pack("i3", 1, 49, $ARGV[0]);
my $size = pack("Q", 1048576);
my $buffer = "\0" x 1048576;
syscall(202, $name, 3, $buffer, $size, 0, 0) == 0 or die "sysctl: $!";
my $count = unpack("i", $buffer);
my $rest = substr($buffer, 4, unpack("Q", $size) - 4);
$rest =~ s/^[^\0]*\0+//;
print join("\0", (split(/\0/, $rest, $count + 1))[0 .. $count - 1]);
`

export async function readArguments(pid: number): Promise<string[]> {
  if (process.platform === 'linux') return (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0').slice(0, -1)
  const { stdout } = await run('/usr/bin/perl', ['-e', MAC_ARGUMENTS, String(pid)], { maxBuffer: 2 * 1024 * 1024 })
  return stdout.split('\0')
}

// A shell that edits a line has the terminal in raw mode. Text that comes earlier can be cut at 1024 characters.
export async function isEditingLine(tty: string) {
  const file = await open(`/dev/${tty}`, constants.O_RDONLY | constants.O_NOCTTY | constants.O_NONBLOCK).catch(() => undefined)
  if (file === undefined) return false
  try {
    const child = spawn('stty', ['-a'], { stdio: [file.fd, 'pipe', 'ignore'] })
    const text = await new Promise<string>(resolve => {
      let out = ''
      child.stdout?.on('data', chunk => (out += chunk))
      child.on('close', () => resolve(out))
      child.on('error', () => resolve(''))
    })
    return text.includes('-icanon')
  } finally {
    await file.close()
  }
}
