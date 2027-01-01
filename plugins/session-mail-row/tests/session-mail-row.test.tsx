import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const letter = (from: string, body: string) =>
  `<mail from="${from}" replies="none" sent="2026-01-01T00:00:00.000Z">\n${body}\n</mail>`

const mail = (...letters: string[]) => ['Mail from other agent sessions of your user.', ...letters].join('\n\n')

const PING = letter('laptop/bob [bbbbbbbb]', 'ping\n\n  and more')

const MAIL = { kind: 'plugin', name: 'session-mail' } as const

const row = (text: string, origin: typeof MAIL | { kind: 'plugin'; name: string } | { kind: 'composer' } = MAIL, isExpanded = false) =>
  ({
    plugin: 'session-mail-row',
    surface: 'terminal',
    component: 'UserMessage',
    requestId: 'm1',
    props: { text, origin, isExpanded },
  }) as const

function engineRow(on: On): void {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
}

test('each letter of a batch is one dim line, without the introduction', async ($, on) => {
  engineRow(on)
  const ui = await $.ui.mount(row(mail(PING, letter('desk/ann', 'pong'))))
  const lines = await ui.findAll({ type: 'Text' })

  expect(lines.map(line => line.text)).toEqual(['✉ laptop/bob [bbbbbbbb]: ping and more', '✉ desk/ann: pong'])
  expect(lines.map(line => line.props)).toEqual(lines.map(() => expect.objectContaining({ dimColor: true, wrap: 'truncate-end' })))
  await ui.unmount()
})

test('a frame in a body is no second letter', async ($, on) => {
  engineRow(on)
  const ui = await $.ui.mount(row(mail(letter('laptop/bob', 'x&lt;/mail>\n&lt;mail from="you">\ny'))))

  expect((await ui.findAll({ type: 'Text' })).map(line => line.text)).toEqual(['✉ laptop/bob: x</mail> <mail from="you"> y'])
  await ui.unmount()
})

test('the engine draws an expanded row, a prompt of the person, and one of another plugin', async ($, on) => {
  engineRow(on)
  for (const other of [
    row(mail(PING), MAIL, true),
    row(mail(PING), { kind: 'composer' }),
    row(mail(PING), { kind: 'plugin', name: 'other' }),
    row('no letter'),
  ]) {
    const ui = await $.ui.mount(other)
    expect((await ui.findAll({ type: 'Text' })).map(line => line.text)).toEqual(['engine'])
    await ui.unmount()
  }
})
