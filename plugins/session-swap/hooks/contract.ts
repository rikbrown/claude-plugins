// Shared by the mod, which runs in each session, and the command line, which runs under Node.

export type Schedule = {
  id: string
  cron: string
  prompt: string
  recurring?: boolean
  durable?: boolean
  nextFireAt?: number
}

export type MonitorInput = {
  description: string
  timeout_ms: number
  command?: string
  ws?: { url: string; protocols?: string[] }
}

// What ends with the process.
export type Saved = { schedules: Schedule[]; monitors: MonitorInput[] }

export type Compaction = 'none' | 'requested' | 'running' | 'done' | 'failed'

export type SessionStatus = {
  status: 'busy' | 'waiting' | 'idle'
  waitingFor?: string
  hasDraft: boolean
  compaction: Compaction
}

export type Inspection = SessionStatus & {
  saved: Saved
  agents: string[]
  tasks: string[]
  // Background work that is no shell, subagent or monitor, such as a workflow or a task of an MCP server.
  otherTasks: string[]
  // Monitors that run, but whose full input the mod does not know.
  unknownMonitors: string[]
  model?: string
  effort?: string
  permissionMode?: string
  // Set while no turn has ended since the mod loaded. Until then it does not know the tasks and the effort.
  blindSince?: number
  paneKey?: string
  transcriptPath: string
  environmentNames: string[]
  hasSelfCompact: boolean
}

// A prompt that came while the session was sealed. `isSaved`: the saved schedules already hold this run.
export type Held = { text: string; from: string; isSaved: boolean }

export type Restored = { schedules: number; monitors: number; problems: string[] }

export type Answers = {
  status: SessionStatus
  inspect: Inspection
  compact: null
  // The session takes no prompt from here until `unseal`, its end, or SEAL_MS.
  seal: Inspection
  unseal: null
  restore: Restored
  note: null
  deliver: null
  prompt: null
  // Says if a prompt with the token entered since the first call with it.
  mail: { hasArrived: boolean }
}

export type Operation = keyof Answers

export type Request = {
  id: string
  session: string
  operation: Operation
  instructions?: string
  saved?: Saved
  held?: readonly Held[]
  text?: string
  token?: string
}

export type Answer = { id: string; result?: unknown; error?: string }

export const MAILBOX = '.local/state/session-swap'
export const requestFile = (pid: number | string) => `${pid}.request.json`
export const answerFile = (pid: number | string) => `${pid}.answer.json`
export const heldFile = (pid: number | string) => `${pid}.held.json`
