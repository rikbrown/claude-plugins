import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, PromptOrigin, RenderPropsOf } from 'claude-code'

import {
  EMPTY_MESSAGES,
  RECAP,
  addReply,
  answersOf,
  arrive,
  dismiss,
  endTurn,
  isRulingOnly,
  markRead,
  messagesText,
  nextAnswer,
  parseReply,
  resolveTo,
  setLater,
  statusOf,
  trackRow,
  trim,
} from '../hooks/replies'
import { segments } from '../hooks/replyText'
import type { Messages } from '../types'
import { TOOL, host, start } from './host'
import type { HostOptions } from './host'

const REPLY_TOOL = 'mcp__decisions__reply'

test('trackRow marks the text that a tool call follows, and not the text that ends a turn', async () => {
  const text = (uuid: string) => ({ uuid, door: 'response', content: [{ type: 'text', text: 'words' }] })
  const toolUse = (uuid: string) => ({ uuid, door: 'response', content: [{ type: 'tool_use' }] })

  let state = trackRow([], { uuid: 'p1', door: 'prompt', content: [] })
  state = trackRow(state.pending, text('t1'))
  expect(state.narration).toEqual([])
  state = trackRow(state.pending, text('t2'))
  state = trackRow(state.pending, toolUse('u1'))
  expect(state.narration).toEqual(['t1', 't2'])
  state = trackRow(state.pending, { uuid: 'r1', door: 'tool-result', content: [] })
  state = trackRow(state.pending, text('t3'))
  expect(state.narration).toEqual([])
  expect(state.pending).toEqual(['t3'])
  state = trackRow(state.pending, { uuid: 'p2', door: 'prompt', content: [] })
  expect(state.pending).toEqual([])
})

const arrived = (messages: Messages, id: string, text: string, isStarter = true) => arrive(messages, { id, text, row: `row-${id}`, isStarter, at: 0 })
const targetIds = (messages: Messages, ...to: string[]) => {
  const targets = resolveTo(messages, to)

  return 'error' in targets ? targets.error : targets.map(({ id }) => id)
}

test('parseReply takes text or later, treats a blank field as absent and ignores question', async () => {
  expect(parseReply({ text: ' Yes. ', to: '', later: ' ', question: 7 })).toEqual({ to: [], text: 'Yes.' })
  expect(parseReply({ text: 'Yes.', to: 'm7' })).toEqual({ to: ['M7'], text: 'Yes.' })
  expect(parseReply({ text: 'Yes.', to: ['M7', 'M8', 'M7'] })).toEqual({ to: ['M7', 'M8'], text: 'Yes.' })
  expect(parseReply({ text: 'Yes.', to: 'M7, M8' })).toEqual({ to: ['M7', 'M8'], text: 'Yes.' })
  expect(parseReply({ later: 'the build', to: 'M7' })).toEqual({ to: ['M7'], later: 'the build' })

  const error = (input: Record<string, unknown>) => (parseReply(input) as { error?: string }).error ?? ''
  expect(error({ text: '  ' })).toContain('reply needs text')
  expect(error({ text: 'Yes.', later: 'the build' })).toContain('not both')
  expect(error({ text: 'Yes.', to: 'D3' })).toContain('to is the ID of a message')
  expect(error({ text: 'Yes.', to: [3] })).toContain('to is the ID of a message')
  expect(error({ later: 'Which one do you want?' })).toContain('never a question')
  expect(error({ later: 'one\ntwo' })).toContain('one line')
})

test('a message that holds only option names is a ruling', async () => {
  for (const text of ['D22a D23a', 'd288a', 'D1a, D2b, and D3c.', 'D3a1', 'D1ab']) expect(isRulingOnly(text)).toBe(true)
  for (const text of ['D22', 'D22a but why?', 'yes', '', 'and']) expect(isRulingOnly(text)).toBe(false)
})

test('with no to, the reply goes to the message that started the turn', async () => {
  let value = arrived(EMPTY_MESSAGES, 'M1', 'One?')
  value = arrived(value, 'M2', 'Two?', false)
  expect(targetIds(value)).toEqual(['M1'])

  value = addReply(value, ['M1'], 'Yes.', 'c1', 1)
  expect(targetIds(value)).toContain('M1, which started this turn, is not open.')
  expect(targetIds(value)).toContain('M1 ("One?"): has a reply')
  expect(targetIds(value)).toContain('M2 ("Two?"): open')
  expect(targetIds(value, 'M1')).toEqual(['M1'])
})

test('with no to, a later message that started the turn takes the reply only while no other is open', async () => {
  let value = setLater(arrived(EMPTY_MESSAGES, 'M1', 'One?'), ['M1'], 'the build', 'c1')
  expect(targetIds(value)).toEqual(['M1'])
  value = arrived(value, 'M2', 'Two?', false)
  expect(targetIds(value)).toContain('M1, which started this turn, is not open.')
  expect(targetIds(dismiss(value, 'M1'))).toContain('M1 ("One?"): no reply')
})

test('with no to, a turn that the person did not start replies to the only open message', async () => {
  let value = arrived(EMPTY_MESSAGES, 'M1', 'One?', false)
  expect(targetIds(value)).toEqual(['M1'])
  value = arrived(value, 'M2', 'Two?', false)
  expect(targetIds(value)).toContain('Several messages of the person are open.')
})

test('with no to, a reply in a turn that two waiting prompts started together is refused', async () => {
  let value = arrived(arrived(EMPTY_MESSAGES, 'M1', 'One?'), 'M2', 'Two?')
  expect(value.items.map(({ state }) => state)).toEqual(['open', 'open'])
  expect(targetIds(value)).toContain('Several messages of the person are open.')
  value = addReply(value, ['M1'], 'Yes.', 'c1', 1)
  expect(targetIds(value)).toEqual(['M2'])
})

test('with no to, a turn that the person did not start replies to the only later message', async () => {
  let value = endTurn(setLater(arrived(EMPTY_MESSAGES, 'M1', 'One?'), ['M1'], 'the build', 'c1'), 'last')
  expect(targetIds(value)).toEqual(['M1'])

  const own = arrived(value, 'M2', 'Two?')
  expect(targetIds(own)).toEqual(['M2'])
  expect(targetIds(addReply(own, ['M2'], 'Yes.', 'c2', 1))).toContain('M1 ("One?"): later')

  value = endTurn(setLater(own, ['M2'], 'the test', 'c3'), 'last')
  expect(targetIds(value)).toContain('Several messages have later.')
  expect(targetIds(endTurn(arrived(EMPTY_MESSAGES, 'M1', 'One?'), null))).toContain('No message of the person is open.')
  expect(targetIds(EMPTY_MESSAGES)).toContain('no message of the person that takes a reply')
})

test('a message that holds only rulings takes no reply', async () => {
  const value = arrived(EMPTY_MESSAGES, 'M1', 'D22a D23a')
  expect(targetIds(value)).toContain('holds only rulings')
  expect(targetIds(value, 'M1')).toContain('Record them with action "rule"')
  expect(targetIds(value, 'M9')).toContain('M9: not a message of the person')
  expect(messagesText(value)).toBeNull()
})

test('the end of a turn closes an open message and keeps a later one', async () => {
  let value = arrived(EMPTY_MESSAGES, 'M1', 'One?')
  value = setLater(arrived(value, 'M2', 'Two?', false), ['M2'], 'the build', 'c1')
  value = endTurn(value, 'last')
  expect(value.items.map(statusOf)).toEqual(['none', 'later'])
  expect(value.items.map(({ row }) => row)).toEqual(['last', 'row-M2'])
  expect(value.items[1]?.laterCalls).toEqual(['c1'])
  expect(messagesText(value)).toContain('Latest 2 messages of the person: 0 with a reply, 1 with later, 1 with neither.')
})

test('trim drops the oldest closed messages and never a later one', async () => {
  let value = endTurn(setLater(arrived(EMPTY_MESSAGES, 'M1', 'Later?'), ['M1'], 'the build', 'c1'), null)
  for (let index = 2; index <= 40; index++) value = trim(endTurn(arrived(value, `M${index}`, 'Closed?'), null))
  expect(value.items).toHaveLength(30)
  expect(value.items[0]?.id).toBe('M1')
  expect(value.items[1]?.id).toBe('M12')

  const long = 'x'.repeat(9_000)
  for (let index = 41; index <= 60; index++) value = trim(endTurn(arrived(value, `M${index}`, long), null))
  expect(JSON.stringify(value).length).toBeLessThan(60_000)
  expect(value.items[0]).toMatchObject({ id: 'M1', text: 'Later?' })
  expect(value.items.at(-1)?.id).toBe('M60')
})

test('trim keeps a late answer to an old message, and an unread one before a read one', async () => {
  const long = 'x'.repeat(4_000)
  let value = endTurn(setLater(arrived(EMPTY_MESSAGES, 'M1', 'Old?'), ['M1'], 'the build', 'c0'), null)
  for (let index = 2; index <= 40; index++) value = trim(markRead(addReply(arrived(value, `M${index}`, 'New?'), [`M${index}`], long, `c${index}`, index), [`c${index}`]))
  value = trim(addReply(value, ['M1'], long, 'late', 41))
  value = trim(addReply(arrived(value, 'M41', 'Newer?'), ['M41'], long, 'c41', 42))
  expect(value.items[0]).toMatchObject({ id: 'M1', replies: [{ mention: 'late', isRead: false }] })
  expect(value.items.at(-1)?.id).toBe('M41')

  for (let index = 42; index <= 90; index++) value = trim(arrived(value, `M${index}`, 'D1a'))
  expect(answersOf(value).some(({ mention }) => mention === 'late')).toBe(true)
})

test('trim shortens texts only past the limit of the engine, and never drops the answer that was just given', async () => {
  const text = 'x'.repeat(9_900)
  let value = EMPTY_MESSAGES
  const add = (count: number) => {
    for (; count > 0; count--) {
      const id = `M${value.items.length + 1}`
      value = trim(endTurn(setLater(arrived(value, id, text), [id], 'the build', `c-${id}`), null))
    }
  }
  add(8)
  expect(value.items.every(message => message.text === text)).toBe(true)
  add(4)
  expect(value.items).toHaveLength(12)
  expect(JSON.stringify(value).length).toBeLessThan(100_000)

  const quotes = '"'.repeat(20_000)
  const answered = trim(addReply(arrived(EMPTY_MESSAGES, 'M1', '"'.repeat(10_000)), ['M1'], quotes, 'c1', 1))
  expect(answersOf(answered)[0]?.text).toBe(quotes)
})

test('nextAnswer goes to the oldest unread answer, then from the newest one back, wrapping round', async () => {
  let value = EMPTY_MESSAGES
  for (const id of ['M1', 'M2', 'M3', 'M4']) value = arrived(value, id, 'Can it?')
  value = addReply(value, ['M1', 'M2'], 'a', 'c1', 1)
  value = addReply(value, ['M3'], 'b', 'c2', 2)
  value = addReply(value, ['M4'], 'c', 'c3', 3)
  expect(answersOf(value).map(({ ids }) => ids)).toEqual([['M1', 'M2'], ['M3'], ['M4']])

  value = markRead(value, ['c1'])
  expect(nextAnswer(answersOf(value), null)?.mention).toBe('c2')
  value = markRead(value, ['c2', 'c3'])
  expect(nextAnswer(answersOf(value), null)?.mention).toBe('c3')
  expect(nextAnswer(answersOf(value), 'c3')?.mention).toBe('c2')
  expect(nextAnswer(answersOf(value), 'c1')?.mention).toBe('c3')
  expect(nextAnswer([], null)).toBeNull()
})

type Door = 'prompt' | 'command' | 'delivery' | 'response' | 'hook-context' | 'compaction'
type Submit = { door?: Door; origin?: PromptOrigin; turnId?: string; isMeta?: true; attachments?: unknown[] }

// A session of the main thread: what the engine raises for a prompt, a response and the end of a turn.
async function session($: Engine, on: On, options: HostOptions = {}) {
  const engine = host(on, options)
  const contexts: (readonly string[])[] = []
  on('prompt.submit', (_$, e) => {
    contexts.push(e.context ?? [])

    return { text: e.text }
  })
  on('turn.complete', (_$, e) => ({ text: e.answer }) as never)
  // The test host draws no transcript to scroll: each jump ends in a toast.
  on('ui.toast', () => ({ value: undefined }) as never)
  // The engine's own drawing of a site that the plugin passes on.
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text key="engine">engine</Text>
  })
  await start($)

  let rows = 0
  const append = async (door: Door, content: unknown[], uuid = `row-${++rows}`) => {
    const role = door === 'response' ? 'assistant' : 'user'
    const origin = door === 'response' ? { kind: 'model', model: 'test' } : { kind: 'composer' }
    await $.session.append({ uuid, door, origin, message: { type: role, role, content } } as never)
  }
  const text = (words: string, uuid?: string) => append('response', [{ type: 'text', text: words }], uuid)
  const submit = async (words: string, { origin = { kind: 'composer' }, door: _door, ...rest }: Submit = {}) => {
    await $.prompt.submit({ text: words, wait: false, origin, ...rest } as never)

    return contexts.at(-1) ?? []
  }
  const deliver = async (words: string, context: readonly string[], door: Door = 'prompt') => {
    await append(door, [{ type: 'text', text: words }])
    for (const part of context) await append('hook-context', [{ type: 'text', text: `<system-reminder>${part}</system-reminder>` }])
  }

  return {
    ...engine,
    append,
    text,
    submit,
    deliver,
    contexts,
    // A prompt of the person, or of `origin`, that starts a turn, or reaches the running one by the door `delivery`.
    prompt: async (words: string, options: Submit = {}) => {
      const context = await submit(words, options)
      await deliver(words, context, options.door)

      return context
    },
    reply: async (input: Record<string, unknown>) => {
      const id = `call-${++rows}`
      await append('response', [{ type: 'tool_use', id, name: REPLY_TOOL, input }])
      const answer = JSON.stringify(await $.tool.call({ tool: REPLY_TOOL, tool_use_id: id, ...input } as never))

      return { id, answer }
    },
    work: () => append('response', [{ type: 'tool_use', id: `call-${++rows}`, name: 'Bash', input: {} }]),
    complete: () => $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'turn', reason: 'answer' } as never),
    list: async () => JSON.stringify(await $.tool.call({ tool: TOOL, action: 'list' } as never)),
  }
}

const mountPane = ($: Engine) =>
  $.ui.mount({
    plugin: 'decisions',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'decisions',
    props: { title: 'Decisions', isFocused: false, bodyColumns: 80, placement: 'dock' } as unknown as RenderPropsOf['Pane'],
  })
const mountBand = ($: Engine) =>
  $.ui.mount({ plugin: 'decisions', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: false } as unknown as RenderPropsOf['AbovePrompt'] })
const mountCall = ($: Engine, id: string, input: Record<string, unknown>, rest: Record<string, unknown> = {}) =>
  $.ui.mount({
    plugin: 'decisions',
    surface: 'terminal',
    component: 'ToolUse',
    requestId: id,
    props: { tool_use_id: id, tool: REPLY_TOOL, input, isRunning: false, isErrored: false, isInterrupted: false, ...rest } as unknown as RenderPropsOf['ToolUse'],
  })
const mountText = ($: Engine, requestId: string, text: string) =>
  $.ui.mount({
    plugin: 'decisions',
    surface: 'terminal',
    component: 'AssistantMessage',
    requestId,
    props: { text, isFirstOfReply: true } as unknown as RenderPropsOf['AssistantMessage'],
  })

async function unread($: Engine) {
  const band = await mountBand($)
  const found = await band.find({ type: 'Text', text: /\d+ unread/ })
  await band.unmount()

  return found ? 'unread' : 'none'
}

test('the last text of a turn makes no reply: the message has none, and is not unread', async ($, on) => {
  const { prompt, text, complete } = await session($, on)
  const context = await prompt('Can it?')
  expect(context.join()).toContain('This is message M1 of the person.')
  await text('Yes, it can.')
  await complete()

  expect(await unread($)).toBe('none')
  const pane = await mountPane($)
  expect((await pane.find({ type: 'Text', text: /Can it\?/ }))?.props).toMatchObject({ dimColor: true })
  expect(await pane.find({ type: 'Text', text: /Replies · 0 of 1 message/ })).toBeTruthy()
})

test('a reply draws a box with the message of the person, counts as unread, and the pane lists it', async ($, on) => {
  const { prompt, reply, opened } = await session($, on)
  await prompt('Can it?\nAnd how?')
  const input = { text: 'Yes, **it can**.' }
  const { id, answer } = await reply(input)
  expect(answer).toContain('the answer to M1')

  const row = await mountCall($, id, input)
  expect(await row.find({ type: 'Text', text: /M1\s+Can it\?/ })).toBeTruthy()
  const band = await mountBand($)
  expect(await band.find({ type: 'Text', text: /1 unread/ })).toBeTruthy()
  await band.press({ key: 'band-unread' })
  expect(opened).toEqual(['decisions'])

  const pane = await mountPane($)
  await pane.press({ key: 'row-M1' })
  expect(await pane.find({ type: 'Markdown', text: /it can/ })).toBeTruthy()
  expect(await unread($)).toBe('none')
})

test('a turn that a notification starts can answer an earlier message', async ($, on) => {
  const { prompt, reply, text, complete } = await session($, on)
  await prompt('What blocks it?')
  const later = await reply({ later: 'the web lead builds the mock' })
  expect(later.answer).toContain('Do not wait for the person: reply to M1 when it is ready.')
  await complete()

  expect(await prompt('<task-notification>', { origin: { kind: 'task-notification' }, isMeta: true })).not.toContain('This is message')
  await text('The mock is ready.')
  const { id, answer } = await reply({ text: 'Nothing blocks it.' })
  expect(answer).toContain('the answer to M1')
  expect(await (await mountCall($, id, {})).find({ type: 'Text', text: /What blocks it\?/ })).toBeTruthy()
})

test('later draws one dim line, is not unread, and the person can dismiss it', async ($, on) => {
  const { prompt, reply, complete, clock, list } = await session($, on)
  await prompt('Is there a mock?')
  const input = { later: 'the web lead builds the mock' }
  const { id } = await reply(input)
  await complete()
  expect(await unread($)).toBe('none')
  expect((await (await mountCall($, id, input)).find({ type: 'Text', text: /M1 later: the web lead/ }))?.props).toMatchObject({ dimColor: true })
  expect(await list()).toContain('1 with later')

  await clock.advance(2 * 60 * 60 * 1000)
  const pane = await mountPane($)
  expect(await pane.find({ type: 'Text', text: /later, 2 hours: the web lead builds the mock/ })).toBeTruthy()
  await pane.press({ key: 'row-M1' })
  await pane.press({ key: 'dismiss-M1' })
  expect(await pane.find({ type: 'Text', text: /later,/ })).toBeUndefined()
  expect(await list()).toContain('0 with later, 1 with neither')
})

test('a call that is refused or that still runs draws no box and no line', async ($, on) => {
  const { prompt, reply, complete } = await session($, on)
  await prompt('D22a D23a')
  const refused = await reply({ text: 'Recorded.' })
  expect(refused.answer).toContain('holds only rulings')
  await complete()
  for (const [input, props] of [
    [{ text: 'Recorded.' }, { isErrored: true }],
    [{ text: 'Recorded.' }, {}],
    [{ later: 'the build' }, { isRunning: true }],
    [{ later: 'the build' }, {}],
  ] as const) {
    const row = await mountCall($, refused.id, input, props)
    expect(await row.find({ type: 'Text', text: 'engine' })).toBeTruthy()
    await row.unmount()
  }
  expect(await unread($)).toBe('none')
})

test('a prompt that no person wrote opens no message', async ($, on) => {
  const { prompt, submit, reply } = await session($, on)
  const others: PromptOrigin[] = [
    { kind: 'plugin', name: 'mail' },
    { kind: 'plugin', name: 'mail', asUser: true },
    { kind: 'peer' },
    { kind: 'task-notification' },
    { kind: 'scheduled-trigger' },
    { kind: 'unclassified' },
  ]
  for (const origin of others) expect(await prompt('Continue.', { origin })).toEqual([])
  expect(await submit('Continue.', { isMeta: true })).toEqual([])
  expect((await reply({ text: 'Done.' })).answer).toContain('no message of the person that takes a reply')

  for (const kind of ['composer', 'bridge', 'sdk', 'slack-ping'] as const) {
    expect((await submit('Can it?', { origin: { kind } })).join()).toContain('This is message M')
  }
})

test('a prompt that the person takes back opens no message, and one typed during a turn does', async ($, on) => {
  const { prompt, submit, reply, complete, list } = await session($, on)
  await prompt('One?')
  await submit('Taken back?', { turnId: 'turn' })
  expect(await list()).not.toContain('Taken back?')

  await prompt('Two?', { turnId: 'turn', door: 'delivery' })
  expect((await reply({ text: 'Yes.' })).answer).toContain('M1 (')
  expect((await reply({ text: 'Yes.' })).answer).toContain('M3 (\\"Two?\\"): open')
  expect((await reply({ to: 'M3', text: 'Yes.' })).answer).toContain('the answer to M3')
  await complete()
  expect(await list()).toContain('2 with a reply, 0 with later, 0 with neither')
})

test('a prompt with only an image is a message', async ($, on) => {
  const { prompt, list } = await session($, on)
  await prompt('', { attachments: [{ type: 'image' }] })
  expect(await list()).toContain('(an attachment)')
})

test('one answer to two messages counts once, and one jump reads it', async ($, on) => {
  const { prompt, reply } = await session($, on)
  await prompt('One?')
  await prompt('Two?', { turnId: 'turn', door: 'delivery' })
  const { id, answer } = await reply({ to: ['M1', 'M2'], text: 'Both.' })
  expect(answer).toContain('M1 (\\"One?\\") and M2 (\\"Two?\\")')
  expect(await (await mountCall($, id, {})).find({ type: 'Text', text: /M1 M2\s+One\?/ })).toBeTruthy()
  expect(await (await mountBand($)).find({ type: 'Text', text: /1 unread/ })).toBeTruthy()

  await $.command.run({ command: 'next-reply', args: '' } as never)
  expect(await unread($)).toBe('none')
})

test('the next prompt reads a reply at the bottom of the transcript, and no other', async ($, on) => {
  const { prompt, submit, reply, text, work, complete } = await session($, on)
  await prompt('One?')
  await reply({ text: 'Yes.' })
  await text('Nothing else.')
  await complete()
  await submit('Next', { origin: { kind: 'plugin', name: 'mail' } })
  await submit('Typed during a turn', { turnId: 'turn' })
  expect(await unread($)).toBe('unread')
  await prompt('Two?')
  expect(await unread($)).toBe('none')

  await reply({ text: 'Yes.' })
  await work()
  await complete()
  await prompt('Three?')
  expect(await unread($)).toBe('unread')
  await $.command.run({ command: 'next-reply', args: '' } as never)

  await reply({ text: 'Yes.' })
  await text('Other news. '.repeat(100))
  await complete()
  await prompt('Four?')
  expect(await unread($)).toBe('unread')
  await $.command.run({ command: 'next-reply', args: '' } as never)

  await reply({ text: 'Yes.' })
  await complete()
  await prompt('<task-notification>', { origin: { kind: 'task-notification' } })
  await complete()
  await prompt('Five?')
  expect(await unread($)).toBe('unread')
})

test('the model gets the later messages again after a compaction and after a restart, once', async ($, on) => {
  const { prompt, submit, deliver, reply, complete, append } = await session($, on)
  await prompt('Is there a mock?\nFor the long page.')
  await reply({ later: 'the web lead' })
  await complete()
  // The first prompt of a process gets it: the plugin cannot tell a new session from a resumed one.
  await prompt('Continue.', { origin: { kind: 'plugin', name: 'mail' } })
  expect(await submit('Continue.', { origin: { kind: 'plugin', name: 'mail' } })).toEqual([])

  await append('compaction', [{ type: 'text', text: 'Summary.' }])
  const dropped = await submit('Continue.', { origin: { kind: 'plugin', name: 'mail' } })
  expect(dropped.join()).toContain(RECAP)
  const context = await submit('Continue.', { origin: { kind: 'plugin', name: 'mail' } })
  expect(context.join()).toContain('M1, later: the web lead')
  expect(context.join()).toContain('For the long page.')
  await deliver('Continue.', context)
  expect(await submit('Continue.', { origin: { kind: 'plugin', name: 'mail' } })).toEqual([])
})

test('a ledger that cannot be read does not cost the prompt its cue', async ($, on) => {
  const { prompt, reply } = await session($, on, {
    root: () => {
      throw new Error('no root')
    },
  })
  expect((await prompt('Can it?')).join()).toContain('This is message M1 of the person.')
  expect((await reply({ text: 'Yes.' })).answer).toContain('the answer to M1')
})

test('a prompt from an idle session closes the messages of a turn that never completed', async ($, on) => {
  const { prompt, reply } = await session($, on)
  await prompt('One?')
  await prompt('Two?')
  expect((await reply({ text: 'Yes.' })).answer).toContain('the answer to M2')
})

test('a skill that the person runs is a message', async ($, on) => {
  const { prompt, reply } = await session($, on)
  await prompt('/review the page', { door: 'command' })
  expect((await reply({ text: 'Done.' })).answer).toContain('the answer to M1')
})

test('a message says later twice: each line keeps its ID', async ($, on) => {
  const { prompt, reply } = await session($, on)
  await prompt('Is there a mock?')
  for (const later of ['the build', 'the test']) {
    const { id } = await reply({ later })
    const others = await reply({ later: 'the deploy' })
    expect(others.answer).toContain('reply to M1')
    expect(await (await mountCall($, id, { later })).find({ type: 'Text', text: `… M1 later: ${later}` })).toBeTruthy()
  }
})

test('one click on a message reads each of its replies', async ($, on) => {
  const { prompt, reply } = await session($, on)
  await prompt('Can it?')
  await reply({ text: 'Yes.' })
  await reply({ to: 'M1', text: 'Also on Monday.' })
  const pane = await mountPane($)
  await pane.press({ key: 'row-M1' })
  expect(await unread($)).toBe('none')
})

test('/next-reply leaves a reply unread when neither the transcript nor the pane shows it', async ($, on) => {
  const { prompt, reply } = await session($, on, { hasPane: false })
  await prompt('Can it?')
  await reply({ text: 'Yes.' })
  await $.command.run({ command: 'next-reply', args: '' } as never)
  expect(await unread($)).toBe('unread')
})

test('a subagent cannot reply, and its list has no messages', async ($, on) => {
  const { prompt, list } = await session($, on)
  await $.tool.call({ tool: TOOL, action: 'yours', items: [{ title: 'Pay', step: '$5', holds: 'nothing', only: 'payment' }] } as never)
  await prompt('Can it?')
  expect(await list()).toMatch(/Y1 \[open\] Pay.*Can it\?/)
  expect(JSON.stringify(await $.tool.call({ tool: TOOL, action: 'list', agentId: 'a1' } as never))).not.toContain('Can it?')
  const result = await $.tool.call({ tool: REPLY_TOOL, text: 'Yes.', agentId: 'a1' } as never)
  expect(JSON.stringify(result)).toContain('Only the session that the person talks to replies')
})

test('the pane stays open at the last ruling while it lists a reply or a later message', async ($, on) => {
  const closed: string[] = []
  on('ui.panes', () => ({ value: [{ id: 'decisions', isShown: true }] }) as never)
  on('ui.close', (_$, e) => {
    closed.push(e.id)

    return { value: undefined } as never
  })
  const { prompt, reply } = await session($, on)
  const stop = { title: 'Open it?', body: 'Text.', options: [{ key: 'a', label: 'Yes' }, { key: 'b', label: 'No' }], recommendation: 'a', stop: 'a', because: 'It reaches users.', holds: 'nothing' }
  const decide = (input: Record<string, unknown>) => $.tool.call({ tool: TOOL, epic: 'shop/previews', ...input } as never)
  await decide({ action: 'raise', items: [stop] })
  await decide({ action: 'rule', items: [{ id: 'D1', ruling: 'a' }] })
  expect(closed).toEqual(['decisions'])

  await prompt('Can it?')
  for (const [index, input] of [{ later: 'the build' }, { text: 'Yes.' }].entries()) {
    await reply(input)
    await decide({ action: 'raise', items: [stop] })
    await decide({ action: 'rule', items: [{ id: `D${index + 2}`, ruling: 'a' }] })
    expect(closed).toEqual(['decisions'])
  }
})

test('/decisions M1 shows the message and reads its reply', async ($, on) => {
  const { prompt, reply, opened } = await session($, on)
  await prompt('Can it?')
  await reply({ text: 'Yes.' })
  const run = async (args: string) => JSON.stringify(await $.command.run({ command: 'decisions', args } as never))
  expect(await run('m1')).toContain('M1: Can it?')
  expect(await unread($)).toBe('none')
  expect(opened).toEqual(['decisions'])
  expect(await run('M9')).toContain('not among')
  expect(await run('what')).toContain('[D3 | L14 | Y3 | M7]')
})

test('text that a tool call follows draws dim, also under its zeroed message id', async ($, on) => {
  const { prompt, text, work } = await session($, on)
  await prompt('Question?')
  await text('Looking.', 'cf3654ef-4d99-40be-a077-75ff17ca0caa')
  await work()
  await text('The answer.', '9c2a0ccf-5fa2-4924-818d-ad0a4c0ea650')
  for (const id of ['cf3654ef-4d99-40be-a077-75ff17ca0caa', 'cf3654ef-4d99-40be-a077-000000000000']) {
    const narration = await mountText($, id, 'Looking.')
    expect((await narration.find({ type: 'Markdown' }))?.props).toMatchObject({ dimColor: true })
    await narration.unmount()
  }
  expect(await (await mountText($, '9c2a0ccf-5fa2-4924-818d-000000000000', 'The answer.')).find({ type: 'Text', text: 'engine' })).toBeTruthy()
})

test('the prompt hint gets a ctrl+x r button once the session has a reply', async ($, on) => {
  const { prompt, reply } = await session($, on)
  const hint = () =>
    $.ui.mount({ plugin: 'decisions', surface: 'terminal', component: 'PromptHint', props: {} as unknown as RenderPropsOf['PromptHint'] })
  await prompt('Can it?')
  const before = await hint()
  expect(await before.find({ key: 'next-reply' })).toBeUndefined()
  await before.unmount()

  await reply({ text: 'Yes.' })
  const after = await hint()
  expect((await after.find({ key: 'next-reply' }))?.props).toMatchObject({ action: 'diff:nextFile' })
  expect((await after.find({ type: 'Text', text: /ctrl\+x r/ }))?.props).toMatchObject({ color: 'cyan' })
})

test('segments keeps code blocks and tables as markdown and splits the prose into bright lines', async () => {
  const parts = segments(
    ['# Title', '', 'Use **this** and `that`, see [docs](https://x.y).', '- item', '', '```ts', 'const a = 1', '```', '| a | b |', '| - | - |'].join('\n'),
  )
  expect(parts).toEqual([
    { kind: 'line', spans: [{ text: 'Title' }], isHeading: true },
    { kind: 'blank' },
    {
      kind: 'line',
      spans: [
        { text: 'Use ' },
        { text: 'this', isBold: true },
        { text: ' and ' },
        { text: 'that', isCode: true },
        { text: ', see ' },
        { text: 'docs' },
        { text: '.' },
      ],
    },
    { kind: 'line', spans: [{ text: '• item' }] },
    { kind: 'blank' },
    { kind: 'markdown', text: '```ts\nconst a = 1\n```' },
    { kind: 'markdown', text: '| a | b |\n| - | - |' },
  ])
})
