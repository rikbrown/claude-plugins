import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { listBlockers, matchShells } from '../plugins/session-swap/cli/blockers.ts';
import { hideJson, quote, readStartFlags, startCommand } from '../plugins/session-swap/cli/flags.ts';
import { addressOf } from '../plugins/session-swap/cli/mailCheck.ts';
import { isInteractiveShell, readArguments } from '../plugins/session-swap/cli/processes.ts';
import { findSession, hasReplyBetween, isResumableFrom, lastPermissionMode, queuedPrompts } from '../plugins/session-swap/cli/sessions.ts';
import { isMissedRun } from '../plugins/session-swap/cli/swap.ts';

const CLI = fileURLToPath(new URL('../plugins/session-swap/bin/session-swap', import.meta.url));
const ID = '11111111-2222-3333-4444-555555555555';

const run = (args, env) =>
  new Promise(resolve =>
    execFile(CLI, args, { env: { ...process.env, ...env } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })));

const idle = {
  status: 'idle', hasDraft: false, agents: [], tasks: [], otherTasks: [], unknownMonitors: [], hasSelfCompact: true, shells: 0, queue: [], isBlind: false,
};

test('start flags: keeps configuration, drops the prompt and what the swap sets itself', () => {
  assert.deepEqual(
    readStartFlags([
      '--dangerously-skip-permissions', '--model', 'opus[1m]', '--effort=high', '--name', 'old name', '--plugin-dir', '/a', '--plugin-dir', '/b',
      '--resume', 'abc', '--fork-session', '--debug', '--add-dir', '/x', '/y', '--settings={"a":1}', '--verbose', 'Fix the bug --now',
    ]),
    {
      kept: ['--plugin-dir', '/a', '--plugin-dir', '/b', '--debug', '--add-dir', '/x', '/y', '--settings={"a":1}', '--verbose'],
      hasBypass: true, unknown: [], model: 'opus[1m]', effort: 'high', permissionMode: 'bypassPermissions',
    },
  );
});

test('start flags: the permission mode of the flags is used when the session gives none', () => {
  const command = args => startCommand({ cwd: '/work', program: 'claude', flags: readStartFlags(args), sessionId: ID }, { isFork: false });
  assert.match(command(['--permission-mode', 'plan']), / --permission-mode plan /);
  assert.match(command(['--dangerously-skip-permissions']), / --permission-mode bypassPermissions --allow-dangerously-skip-permissions /);
  assert.doesNotMatch(command(['--allow-dangerously-skip-permissions']), /--permission-mode/);
});

test('start flags: inline JSON is hidden in what is printed', () => {
  const flags = readStartFlags(['--settings', '{"env":{"TOKEN":"secret"}}', '--mcp-config={"a":"secret"}', '--settings=/a/b.json']);
  assert.deepEqual(hideJson(flags).kept, ['--settings', '<JSON>', '--mcp-config=<JSON>', '--settings=/a/b.json']);
});

test('start flags: names a flag that it does not know, and reads nothing after --', () => {
  assert.deepEqual(readStartFlags(['--brand-new', 'x', '-p', '--', '--other']).unknown, ['--brand-new', '-p']);
});

test('start flags: --resume takes a value only when one follows', () => {
  assert.deepEqual(readStartFlags(['-r', '--verbose']).kept, ['--verbose']);
  assert.deepEqual(readStartFlags(['-c', '-r', 'abc', '--verbose']).kept, ['--verbose']);
});

test('quote: a shell reads each value back', () => {
  const values = ['plain', 'two words', "it's", 'opus[1m]', '$HOME `id` !!', 'a\nb\t"c"\\d\'e', '=x', '~', ''];
  const words = values.map(quote).join(' ');
  assert.ok(!words.includes('\n'));
  assert.equal(execFileSync('bash', ['-c', `printf '%s\\0' ${words}`], { encoding: 'utf8' }), values.map(value => value + '\0').join(''));
});

test('start command: the settings of the running session win over its start flags', () => {
  const start = {
    cwd: '/work/my app', program: 'claude', flags: readStartFlags(['--model', 'haiku', '--effort', 'low']), model: 'opus',
    permissionMode: 'plan', name: 'Fix the login', sessionId: ID,
  };
  assert.equal(
    startCommand(start, { isFork: true }),
    `cd '/work/my app' && command claude --model opus --effort low --permission-mode plan --name 'Fix the login' --resume ${ID} --fork-session`,
  );
  assert.ok(startCommand(start, { isFork: false }).endsWith(`--resume ${ID}`));
  assert.ok(startCommand({ ...start, permissionMode: 'bypassPermissions' }, { isFork: true }).includes('--allow-dangerously-skip-permissions'));
  assert.ok(startCommand({ ...start, program: '/opt/bin/claude' }, { isFork: true }).includes('&& /opt/bin/claude '));
});

test('blockers: an idle session has none, and each activity has its own reason', () => {
  assert.deepEqual(listBlockers(idle), []);
  const reasons = fields => listBlockers({ ...idle, ...fields }).join(' ');
  assert.match(reasons({ status: 'busy', queue: ['and the docs', ''] }), /runs a turn.*2 queued prompt\(s\): and the docs\./);
  assert.match(reasons({ status: 'waiting', waitingFor: 'permission prompt' }), /waits for an answer \(permission prompt\)/);
  assert.match(reasons({ agents: ['read the code'] }), /runs a subagent: read the code/);
  assert.match(reasons({ shells: 1, tasks: ['the build'] }), /runs a background command: the build/);
  assert.match(reasons({ hasDraft: true }), /not sent/);
  assert.match(reasons({ unknownMonitors: ['logs'], shells: 1 }), /^It runs a monitor whose full command is not known.*logs/);
  assert.match(reasons({ hasSelfCompact: false }), /self-compact/);
  assert.match(reasons({ otherTasks: ['the sweep'] }), /runs a background task: the sweep/);
  assert.match(reasons({ isBlind: true }), /loaded in it after a turn/);
});

test('blockers: a task that ended blocks nothing', () => {
  assert.deepEqual(listBlockers({ ...idle, tasks: ['ended'] }), []);
});

test('shells: each is matched to its monitor, and a monitor without one has ended', () => {
  const monitor = command => ({ description: 'logs', timeout_ms: 1, command });
  const shell = command => `/bin/zsh -c source /home/me/.claude/shell-snapshots/a.sh 2>/dev/null || true && eval ${command} < /dev/null && pwd -P >| /tmp/cwd`;
  const [short, long, socket] = [monitor('tail -f log'), monitor("tail -f log | grep 'a b'"), { description: 'ws', timeout_ms: 1, ws: { url: 'ws://x' } }];
  const quoted = shell(`'tail -f log | grep '"'"'a b'"'"''`);
  assert.deepEqual(matchShells([short, long, socket], [shell("'tail -f log'"), quoted]), { running: [short, long, socket], others: 0 });
  assert.deepEqual(matchShells([short, long], [quoted]), { running: [long], others: 0 });
  assert.deepEqual(matchShells([long], [shell("'npm run build'")]), { running: [], others: 1 });
  assert.deepEqual(matchShells([short], [shell("'tail -f log | tee copy'")]), { running: [], others: 1 });
});

test('held prompts: a run that the restore makes up for is not given again', () => {
  const saved = fields => ({ monitors: [], schedules: [{ id: 'a', cron: '0 3 * * *', prompt: 'Nightly.', nextFireAt: 10, ...fields }] });
  const run = { text: 'Nightly.', from: 'scheduled-trigger' };
  assert.ok(isMissedRun(run, saved(), 10));
  assert.ok(!isMissedRun(run, saved(), 9));
  assert.ok(!isMissedRun(run, saved({ durable: true }), 10));
  assert.ok(!isMissedRun({ ...run, from: 'peer' }, saved(), 10));
  assert.ok(!isMissedRun(run, saved({ prompt: 'Other.' }), 10));
});

test('shell: only a zsh or bash that shows a prompt is accepted', () => {
  for (const args of [['-/bin/zsh', '-l'], ['zsh'], ['/bin/bash', '--rcfile', '/x/rc', '-i'], ['bash', '-o', 'vi']]) assert.ok(isInteractiveShell(args));
  for (const args of [['/bin/bash', '/x/run.sh'], ['bash', '-lc', 'claude'], ['zsh', '-c', 'claude'], ['fish'], ['dash'], []]) assert.ok(!isInteractiveShell(args));
});

test('find a session: by name, ID and start of an ID, and never by a name that two have', () => {
  const sessions = [{ pid: 1, sessionId: ID, name: 'my app' }, { pid: 2, sessionId: 'aaaaaaaa-1', name: 'twin' }, { pid: 3, sessionId: 'bbbbbbbb-1', name: 'twin' }];
  assert.equal(findSession(sessions, 'my app').pid, 1);
  assert.equal(findSession(sessions, ID).pid, 1);
  assert.equal(findSession(sessions, 'aaaaaaaa').pid, 2);
  assert.match(findSession(sessions, 'twin'), /2 sessions.*aaaaaaaa-1, bbbbbbbb-1/);
  assert.match(findSession(sessions, 'my'), /No session/);
});

test('transcript: gives the last permission mode and the prompts that still wait', () => {
  const row = fields => JSON.stringify(fields);
  const at = '2026-01-05T12:00:00Z';
  const lines = [
    row({ type: 'permission-mode', permissionMode: 'plan' }),
    row({ type: 'user', text: '"permission-mode"' }),
    row({ type: 'permission-mode', permissionMode: 'acceptEdits' }),
    row({ type: 'queue-operation', operation: 'enqueue', content: 'from an earlier process', timestamp: '2026-01-04T12:00:00Z' }),
    row({ type: 'queue-operation', operation: 'enqueue', content: 'one', timestamp: at }),
    row({ type: 'queue-operation', operation: 'enqueue', content: 'two', timestamp: at }),
    row({ type: 'queue-operation', operation: 'enqueue', content: 'three', timestamp: at }),
    row({ type: 'queue-operation', operation: 'remove', content: 'two', timestamp: at }),
    row({ type: 'queue-operation', operation: 'remove', content: 'from before the part that was read', timestamp: at }),
    row({ type: 'queue-operation', operation: 'dequeue', timestamp: at }),
    '{"type":"queue-operation","oper',
  ];
  assert.equal(lastPermissionMode(lines), 'acceptEdits');
  assert.deepEqual(queuedPrompts(lines, Date.parse('2026-01-05T00:00:00Z')), ['three']);
});

test('transcript: tells if a turn of this process came before the mod loaded', () => {
  const lines = [JSON.stringify({ type: 'assistant', timestamp: '2026-01-05T12:00:00Z' })];
  const at = hour => Date.parse(`2026-01-05T${hour}:00:00Z`);
  assert.ok(hasReplyBetween(lines, at(11), at(13)));
  assert.ok(!hasReplyBetween(lines, at(13), at(14)));
  assert.ok(!hasReplyBetween(lines, at(10), at(11)));
});

test('transcript folder: tells if --resume finds it from a directory', () => {
  assert.ok(isResumableFrom('/work/my.app', `/home/me/.claude/projects/-work-my-app/${ID}.jsonl`));
  assert.ok(!isResumableFrom('/work/other', `/home/me/.claude/projects/-work-my-app/${ID}.jsonl`));
});

test('mail address: takes the row of the session ID, unless it is away', () => {
  const list = '  laptop/twin [99999999]\n  laptop/my app [11111111]\n  laptop/other [22222222]\n';
  assert.equal(addressOf(list, ID), 'laptop/my app');
  assert.equal(addressOf(list, 'aaaaaaaa-1'), undefined);
  assert.equal(addressOf('laptop/my app [11111111]  (away)', ID), undefined);
});

test('process arguments: keeps spaces, empty values and line breaks apart', async () => {
  const args = ['two words', '', 'a\nb', '--flag=x y'];
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)', ...args], { stdio: 'ignore' });
  try {
    await new Promise(resolve => child.once('spawn', resolve));
    assert.deepEqual((await readArguments(child.pid)).slice(3), args);
  } finally {
    child.kill();
  }
});

test('command: wrong use exits 2, and an unknown or ended session exits 1', async () => {
  const home = mkdtempSync(join(tmpdir(), 'session-swap-'));
  try {
    mkdirSync(join(home, '.claude/sessions'), { recursive: true });
    writeFileSync(join(home, '.claude/sessions/99999999.json'), JSON.stringify({ pid: 99999999, sessionId: ID, name: 'ended', cwd: home }));
    const env = { HOME: home, CLAUDE_CONFIG_DIR: '' };
    assert.equal((await run([], env)).code, 2);
    assert.equal((await run(['two', 'names'], env)).code, 2);
    assert.equal((await run(['x', '--force'], env)).code, 2);
    const ended = await run(['ended'], env);
    assert.equal(ended.code, 1);
    assert.match(ended.stderr, /No session with the name or ID "ended"/);
    assert.equal((await run(['--help'], env)).code, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
