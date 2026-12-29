import { expect, test } from 'claude-code/testing'

import { findOrcaMail, talkSender } from '../hooks/orcaMail'

const BOB = 'term_b0b'
const TO_BOB = [{ to: BOB }]
const MESSAGE = { id: 'msg_1', run_id: 'run_unbound', from_handle: BOB, type: 'status', payload: null }

test('finds a send and a reply in the ways that a shell can write them', async () => {
  const send = `orchestration send --to ${BOB} --subject x --body y`
  for (const script of [
    `orca ${send}`,
    `/opt/tools/bin/orca ${send}`,
    `$ORCA_CLI_COMMAND ${send}`,
    `"$ORCA_CLI_COMMAND" ${send}`,
    `"\${ORCA_CLI_COMMAND:-orca}" ${send}`,
    `cat a.txt | wc -l && FOO=1 orca ${send} 2>&1 | tail -1`,
    `if true; then\n  # it's a note\n  orca ${send}\nfi`,
    `out="$(orca ${send} --json)"; echo "$out"`,
    `cat > body.md <<'EOF'\nit's "open\nEOF\norca ${send}`,
    `orca orchestration send --subject "a (b" \\\n  --to '${BOB}' --body "$(cat body.md)" --type question`,
    `orca orchestration send 2>&1 --to=${BOB} --subject x`,
  ]) {
    expect(findOrcaMail(script)).toEqual(TO_BOB)
  }
  expect(findOrcaMail("orca orchestration reply --id msg_1 --body 'it'\\''s done'")).toEqual([{ replyTo: 'msg_1' }])
  expect(findOrcaMail(`orca ${send}; orca ${send}`).length).toBe(2)
})

test('leaves the mail of a dispatched task, other commands and quoted text alone', async () => {
  for (const script of [
    'orca orchestration send --subject x --body y',
    ...['run:run_1', 'dispatch:d1', 'bot:helper', '@all', '"$TO"', 'orca_session_id:1'].map(to => `orca orchestration send --to ${to} --subject x`),
    ...['--task-id t1', '--dispatch-id d1', '--run run_1', '--type worker_done', '--type escalation', '--type "$TYPE"', '--thread-id m1', '--phase build', '--retry-request r1', '--new-flag', '--help', '-h'].map(
      flag => `orca orchestration send --to ${BOB} --subject x ${flag}`,
    ),
    `orca orchestration check --terminal ${BOB}`,
    'orca orchestration reply --id "$ID" --body x',
    'orca orchestration reply --id msg_1 --body x --run run_1',
    `orca orchestration send --subject x --body "--to=${BOB}"`,
    `other orchestration send --to ${BOB}`,
    `echo "orca orchestration send --to ${BOB}"`,
    `cat > brief.md <<-EOF\n\torca orchestration send --to ${BOB}\n\tEOF`,
    `# orca orchestration send --to ${BOB}`,
  ]) {
    expect(findOrcaMail(script)).toEqual([])
  }
})

test('a script with an open quote cannot be read', async () => {
  expect(() => findOrcaMail(`orca orchestration send --to ${BOB} --body "x`)).toThrow()
})

test('only the sender of talk outside a run is a receiver', async () => {
  expect(talkSender([MESSAGE], 'msg_1')).toBe(BOB)
  expect(talkSender([MESSAGE], 'msg_2')).toBe(undefined)
  for (const change of [{ run_id: 'run_1' }, { payload: '{"taskId":"t1"}' }, { type: 'decision_gate' }, { from_handle: 'dispatch:d1' }]) {
    expect(talkSender([{ ...MESSAGE, ...change }], 'msg_1')).toBe(undefined)
  }
})
