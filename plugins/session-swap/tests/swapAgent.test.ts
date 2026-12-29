import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Answer, Inspection, Operation, Request, Restored, Schedule } from '../hooks/contract'

const SESSION = '11111111-2222-3333-4444-555555555555'
const MAILBOX = '/home/me/.local/state/session-swap'
const REQUEST = `${MAILBOX}/77.request.json`
const ANSWER = `${MAILBOX}/77.answer.json`
const HELD = `${MAILBOX}/77.held.json`
const NOW = Date.UTC(2026, 0, 5, 12, 0, 0)
const HOUR = 3_600_000

type Call = { tool: string; [input: string]: unknown }

function host(on: On, { jobs = [], draft = '', status = 'idle' }: { jobs?: Schedule[]; draft?: string; status?: 'idle' | 'busy' } = {}) {
  const files = new Map<string, string>()
  const calls: Call[] = []
  const notes: string[] = []
  const prompts: string[] = []
  mock.env(on, { HOME: '/home/me', ORCA_PANE_KEY: 'tab:leaf' })
  const clock = mock.clock(on, { now: NOW })
  on('process.hookEnv', () => ({ value: { CLAUDE_PID: '77' } }))
  on('process.run', () => ({
    value: { exitCode: 0, stdout: 'PATH\nHOME\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('fs.exists', (_, { path }) => ({ value: files.has(path) }))
  on('fs.read', (_, { path }) => ({ value: files.get(path) ?? '' }))
  on('fs.write', (_, { path, text }) => {
    files.set(path, text)
    return { value: undefined }
  })
  on('fs.remove', (_, { path }) => {
    files.delete(path)
    return { value: undefined }
  })
  on('fs.rename', (_, { from, to }) => {
    files.set(to, files.get(from) ?? '')
    files.delete(from)
    return { value: undefined }
  })
  on('session.start', (_, { cwd }) => ({ cwd }))
  on('session.info', () => ({ value: { transcriptPath: `/home/me/.claude/projects/-work/${SESSION}.jsonl`, state: { status } } }))
  on('session.append', (_, { message }) => {
    notes.push(JSON.stringify(message))
    return { message, uuid: 'u' }
  })
  on('prompt.read', () => ({ value: { text: draft, cursor: 0 } }))
  on('prompt.submit', (_, { text }) => {
    prompts.push(text)
    return { text }
  })
  on('agent.list', () => ({ value: [] }))
  on('config.list', () => ({
    value: [{ key: 'model', label: 'Model', kind: 'choice', value: 'haiku', provider: { plugin: 'engine', tier: 'core' }, isLocked: false }],
  }))
  on('tool.list', () => ({ value: [{ name: 'mcp__self-compact__compact', description: '', mcp: true }] }))
  on('classic.Stop', () => ({}))
  on('tool.call', (_, e) => {
    calls.push(e as unknown as Call)
    if (e.tool === 'CronList') return { result: { jobs } }
    if (e.tool === 'Monitor') return { result: { taskId: 'm1', timeoutMs: 1000 } }
    if (e.tool === 'mcp__self-compact__compact') return { result: 'Compaction started.' }
    return { result: {} }
  })
  return { files, calls, notes, prompts, clock }
}

type Host = ReturnType<typeof host>

const settle = async () => {
  for (let i = 0; i < 100; i++) await Promise.resolve()
}

const begin = ($: Engine) => $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
const type = ($: Engine, text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })

async function ask<T>({ files, clock }: Host, operation: Operation, input: Partial<Request> = {}) {
  files.delete(ANSWER)
  files.set(REQUEST, JSON.stringify({ id: 'r1', session: SESSION, operation, ...input }))
  await clock.advance(1000)
  await settle()
  const text = files.get(ANSWER)
  return text === undefined ? undefined : (JSON.parse(text) as Answer & { result: T })
}

const stop = ($: Engine, input: object) => $.classic.Stop({ stop_hook_active: false, ...input })

const toolsOf = ({ calls }: Host) => calls.filter(call => call.tool !== 'CronList').map(({ tool_use_id: _, ...call }) => call)

const daily: Schedule = { id: 'a', cron: '17 3 * * *', prompt: "Nightly: it's 3 am", recurring: true, durable: false, nextFireAt: NOW + HOUR }

test('inspect gives the schedules, the monitors, the effort and the names of the variables', async ($, on) => {
  const h = host(on, { jobs: [daily] })
  await begin($)
  await $.tool.call({ tool: 'Monitor', description: 'watch', timeout_ms: 5000, command: 'tail -f log' })
  await stop($, {
    effort: { level: 'high' },
    permission_mode: 'plan',
    background_tasks: [
      { id: 'm1', type: 'monitor', status: 'running', description: 'watch', command: 'tail -f log' },
      { id: 'b1', type: 'shell', status: 'running', description: 'build' },
      { id: 'w1', type: 'workflow', status: 'running', description: 'sweep' },
    ],
  })
  const answer = await ask<Inspection>(h, 'inspect')
  expect(answer?.result.saved).toEqual({
    schedules: [daily],
    monitors: [{ description: 'watch', timeout_ms: 5000, command: 'tail -f log' }],
  })
  expect(answer?.result.tasks).toEqual(['build'])
  expect(answer?.result.otherTasks).toEqual(['sweep'])
  expect(answer?.result.permissionMode).toBe('plan')
  expect(answer?.result.blindSince).toBeUndefined()
  expect(answer?.result.effort).toBe('high')
  expect(answer?.result.model).toBe('haiku')
  expect(answer?.result.paneKey).toBe('tab:leaf')
  expect(answer?.result.environmentNames).toEqual(['HOME', 'PATH'])
  expect(answer?.result.hasSelfCompact).toBe(true)
})

test('a monitor from before the mod loaded is known by its task, unless its command is cut', async ($, on) => {
  const h = host(on)
  await begin($)
  await stop($, {
    background_tasks: [
      { id: 'm8', type: 'monitor', status: 'running', description: 'short', command: 'tail -f log' },
      { id: 'm9', type: 'monitor', status: 'running', description: 'long', command: 'x'.repeat(1000) },
    ],
  })
  const answer = await ask<Inspection>(h, 'inspect')
  expect(answer?.result.saved.monitors).toEqual([{ description: 'short', timeout_ms: 1_800_000, command: 'tail -f log' }])
  expect(answer?.result.unknownMonitors).toEqual(['long'])
})

test('a request for another session gets no answer', async ($, on) => {
  const h = host(on)
  await begin($)
  expect(await ask(h, 'inspect', { session: 'other' })).toBeUndefined()
  expect(h.files.has(REQUEST)).toBe(false)
})

test('compact calls self-compact with the instructions', async ($, on) => {
  const h = host(on)
  await begin($)
  expect((await ask(h, 'compact', { instructions: 'Keep the plan.' }))?.error).toBeUndefined()
  expect(toolsOf(h)).toEqual([{ tool: 'mcp__self-compact__compact', instructions: 'Keep the plan.' }])
})

test('compact starts nothing while a turn runs', async ($, on) => {
  const h = host(on, { status: 'busy' })
  await begin($)
  expect((await ask(h, 'compact'))?.error).toContain('runs a turn')
  expect(toolsOf(h)).toEqual([])
})

test('until a turn ends, inspect says since when the mod knows nothing', async ($, on) => {
  const h = host(on)
  await begin($)
  expect((await ask<Inspection>(h, 'inspect'))?.result.blindSince).toBe(NOW)
})

test('a sealed session refuses prompts until it is unsealed or four minutes pass', async ($, on) => {
  const h = host(on)
  await begin($)
  await ask(h, 'seal')
  expect((await type($, 'hello')).drop).toContain('Send the prompt again')
  expect((await ask(h, 'seal'))?.error).toContain('Another swap')
  await ask(h, 'unseal')
  expect((await type($, 'hello')).drop).toBeUndefined()
  await h.clock.advance(30_000)
  await ask(h, 'seal')
  // The timer of the first seal would end here.
  await h.clock.advance(215_000)
  expect((await type($, 'too soon')).drop).toBeDefined()
  await h.clock.advance(30_000)
  await settle()
  expect((await type($, 'again')).drop).toBeUndefined()
  expect(h.prompts).toEqual(['hello', 'again'])
})

test('a sealed session keeps the prompts that no person can send again', async ($, on) => {
  const h = host(on, { jobs: [daily] })
  await begin($)
  await ask(h, 'seal')
  await $.prompt.submit({ text: 'Nightly.', origin: { kind: 'scheduled-trigger' }, wait: false })
  await $.prompt.submit({ text: 'A letter.', origin: { kind: 'peer-send-message' }, wait: false })
  await type($, 'typed')
  for (const text of ['From a plugin.', 'From a plugin.', 'From a plugin. And more.']) await $.prompt.submit({ text, origin: { kind: 'plugin', name: 'mail' }, wait: false })
  const held = JSON.parse(h.files.get(HELD) ?? '[]')
  expect(held).toEqual([
    { text: 'Nightly.', from: 'scheduled-trigger' },
    { text: 'A letter.', from: 'peer-send-message' },
    { text: 'From a plugin. And more.', from: 'plugin' },
  ])
  expect(h.prompts).toEqual([])
  await ask(h, 'unseal')
  await settle()
  expect(h.files.has(HELD)).toBe(false)
  expect(h.prompts[0]).toBe('Nightly.')
  expect(h.prompts[1]).toContain('It is not from the user (source: peer-send-message).\n\nA letter.')
  expect(h.prompts.length).toBe(2)
})

test('restore sets only the schedules that are not there', async ($, on) => {
  const h = host(on, { jobs: [{ ...daily, id: 'z' }] })
  await begin($)
  const once: Schedule = { id: 'b', cron: '30 15 5 1 *', prompt: 'Once.', recurring: false, durable: false, nextFireAt: NOW + HOUR }
  const wakeup: Schedule = { id: 'c', cron: '40 12 * * *', prompt: '/loop check it', recurring: false, durable: false, nextFireAt: NOW + 2_400_000 }
  const answer = await ask<Restored>(h, 'restore', { saved: { schedules: [daily, once, wakeup], monitors: [] } })
  expect(answer?.result).toEqual({ schedules: 3, monitors: 0, problems: [] })
  const [first, second, ...others] = toolsOf(h)
  expect(others).toEqual([])
  expect(first).toEqual({ tool: 'CronCreate', cron: '30 15 5 1 *', prompt: 'Once.', recurring: false, durable: false })
  expect(second?.tool).toBe('ScheduleWakeup')
  expect(second?.prompt).toBe('/loop check it')
  expect(Math.abs(Number(second?.delaySeconds) - 2400) <= 2).toBe(true)
})

test('a run that was due during the restart comes soon after it', async ($, on) => {
  const h = host(on, { jobs: [{ ...daily, id: 'z' }] })
  await begin($)
  const missed: Schedule = { id: 'c', cron: '59 11 * * *', prompt: '/loop check it', recurring: false, durable: false, nextFireAt: NOW - 1000 }
  await ask(h, 'restore', { saved: { schedules: [{ ...daily, nextFireAt: NOW - 1000 }, missed], monitors: [] } })
  const calls = toolsOf(h)
  expect(calls.map(call => [call.tool, call.prompt, call.recurring])).toEqual([
    ['CronCreate', daily.prompt, false],
    ['ScheduleWakeup', '/loop check it', undefined],
  ])
  expect(calls[0]?.cron).toMatch(/^\d+ \d+ \d+ \d+ \*$/)
})

test('a durable schedule is left to Claude Code when its run was missed', async ($, on) => {
  const h = host(on, { jobs: [{ ...daily, id: 'z', durable: true }] })
  await begin($)
  await ask(h, 'restore', { saved: { schedules: [{ ...daily, durable: true, nextFireAt: NOW - 1000 }], monitors: [] } })
  expect(toolsOf(h)).toEqual([])
})

test('two schedules that are the same are both set', async ($, on) => {
  const h = host(on, { jobs: [{ ...daily, id: 'z' }] })
  await begin($)
  await ask(h, 'restore', { saved: { schedules: [daily, { ...daily, id: 'b' }], monitors: [] } })
  expect(toolsOf(h).length).toBe(1)
})

test('restore starts the monitors, and a second swap still knows them', async ($, on) => {
  const h = host(on)
  await begin($)
  const monitor = { description: 'watch', timeout_ms: 5000, command: 'tail -f log' }
  const answer = await ask<Restored>(h, 'restore', { saved: { schedules: [], monitors: [monitor] } })
  expect(answer?.result.monitors).toBe(1)
  expect(toolsOf(h)).toEqual([{ tool: 'Monitor', ...monitor }])
  expect((await ask<Inspection>(h, 'inspect'))?.result.saved.monitors).toEqual([monitor])
})

test('mail says when a prompt with the token entered', async ($, on) => {
  const h = host(on)
  await begin($)
  expect((await ask<{ hasArrived: boolean }>(h, 'mail', { token: 'tok-1' }))?.result.hasArrived).toBe(false)
  await type($, 'A letter with tok-1 in it.')
  expect((await ask<{ hasArrived: boolean }>(h, 'mail', { token: 'tok-1' }))?.result.hasArrived).toBe(true)
  expect((await ask<{ hasArrived: boolean }>(h, 'mail', { token: 'tok-2' }))?.result.hasArrived).toBe(false)
  expect(h.prompts).toEqual(['A letter with tok-1 in it.'])
})
