import { basename } from 'node:path'

const DROPPED_WITH_VALUE = ['--session-id', '--name', '-n', '--model', '--effort', '--permission-mode']
const DROPPED_WITH_OPTIONAL_VALUE = ['--resume', '-r', '--from-pr', '--worktree', '-w', '--teleport']
const DROPPED = ['--continue', '-c', '--fork-session']
const BYPASS = ['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions']
const KEPT_WITH_VALUE = [
  '--agent',
  '--agents',
  '--append-system-prompt',
  '--append-system-prompt-file',
  '--autocompact',
  '--debug-file',
  '--fallback-model',
  '--plugin-dir',
  '--plugin-url',
  '--remote-control-session-name-prefix',
  '--setting-sources',
  '--settings',
  '--system-prompt',
  '--system-prompt-file',
  '--system-prompt-snapshot',
]
const KEPT_WITH_VALUES = [
  '--add-dir',
  '--allowedTools',
  '--allowed-tools',
  '--disallowedTools',
  '--disallowed-tools',
  '--betas',
  '--mcp-config',
  '--tools',
]
const KEPT_WITH_OPTIONAL_VALUE = ['--debug', '-d', '--remote-control', '--prompt-suggestions']
const KEPT = [
  '--ax-screen-reader',
  '--bare',
  '--brief',
  '--chrome',
  '--no-chrome',
  '--disable-slash-commands',
  '--exclude-dynamic-system-prompt-sections',
  '--ide',
  '--restricted',
  '--safe-mode',
  '--strict-mcp-config',
  '--verbose',
]

type Values = 'none' | 'one' | 'optional' | 'many'
type Rule = { isKept: boolean; values: Values }

const RULES = new Map<string, Rule>(
  (
    [
      [DROPPED, false, 'none'],
      [BYPASS, false, 'none'],
      [DROPPED_WITH_VALUE, false, 'one'],
      [DROPPED_WITH_OPTIONAL_VALUE, false, 'optional'],
      [KEPT, true, 'none'],
      [KEPT_WITH_VALUE, true, 'one'],
      [KEPT_WITH_OPTIONAL_VALUE, true, 'optional'],
      [KEPT_WITH_VALUES, true, 'many'],
    ] as const
  ).flatMap(([flags, isKept, values]) => flags.map(flag => [flag, { isKept, values }] as const)),
)

export type StartFlags = { kept: string[]; model?: string; effort?: string; permissionMode?: string; hasBypass: boolean; unknown: string[] }

const isFlag = (value: string | undefined) => value !== undefined && value.startsWith('-') && value !== '-'

// Reads the arguments after the program name. A prompt among them ran when the session started, so it is left out.
export function readStartFlags(args: readonly string[]): StartFlags {
  const flags: StartFlags = { kept: [], hasBypass: false, unknown: [] }
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!
    if (arg === '--') break
    if (!isFlag(arg)) continue
    const equals = arg.startsWith('--') ? arg.indexOf('=') : -1
    const name = equals === -1 ? arg : arg.slice(0, equals)
    const rule = RULES.get(name)
    if (rule === undefined) {
      flags.unknown.push(name)
      continue
    }
    const values: string[] = equals === -1 ? [] : [arg.slice(equals + 1)]
    if (equals === -1 && rule.values !== 'none') {
      const isOpen = () => values.length === 0 || rule.values === 'many'
      while (isOpen() && at + 1 < args.length && (rule.values === 'one' || !isFlag(args[at + 1]))) {
        at += 1
        values.push(args[at]!)
      }
    }
    if (BYPASS.includes(name)) flags.hasBypass = true
    if (name === '--model') flags.model = values[0]
    if (name === '--effort') flags.effort = values[0]
    if (name === '--permission-mode') flags.permissionMode = values[0]
    if (name === '--dangerously-skip-permissions') flags.permissionMode = 'bypassPermissions'
    if (rule.isKept) flags.kept.push(...(equals === -1 ? [name, ...values] : [arg]))
  }
  return flags
}

// Inline JSON, as in --settings or --mcp-config, can hold a secret.
export const hideJson = (flags: StartFlags): StartFlags => ({
  ...flags,
  kept: flags.kept.map(value => value.replace(/^(--[\w-]+=)?\s*[[{].*$/s, '$1<JSON>')),
})

export function quote(value: string) {
  if (/^[\w@%+:,./-][\w@%+=:,./-]*$/.test(value)) return value
  if (!/[\x00-\x1f\x7f]/.test(value)) return `'${value.replaceAll("'", "'\\''")}'`
  const escaped = value
    .replaceAll('\\', '\\\\')
    .replaceAll("'", "\\'")
    .replaceAll('\n', '\\n')
    .replace(/[\x00-\x1f\x7f]/g, char => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`)
  return `$'${escaped}'`
}

export type Start = {
  cwd: string
  program: string
  flags: StartFlags
  model?: string
  effort?: string
  permissionMode?: string
  name?: string
  sessionId: string
}

export function startCommand(start: Start, { isFork }: { isFork: boolean }) {
  const { cwd, program, flags, name, sessionId } = start
  const permissionMode = start.permissionMode ?? flags.permissionMode
  const model = start.model ?? flags.model
  const effort = start.effort ?? flags.effort
  const args = [
    ...flags.kept,
    ...(model === undefined ? [] : ['--model', model]),
    ...(effort === undefined ? [] : ['--effort', effort]),
    ...(permissionMode === undefined ? [] : ['--permission-mode', permissionMode]),
    ...(flags.hasBypass || permissionMode === 'bypassPermissions' ? ['--allow-dangerously-skip-permissions'] : []),
    ...(name === undefined ? [] : ['--name', name]),
    '--resume',
    sessionId,
    ...(isFork ? ['--fork-session'] : []),
  ]
  // An alias or a function with the program's name would add its flags a second time.
  const words = [...(program.includes('/') ? [] : ['command']), program, ...args]
  return `cd ${quote(cwd)} && ${words.map(quote).join(' ')}`
}

export const isScriptRunner = (program: string) => /^(node|bun)(\.exe)?$/.test(basename(program))
