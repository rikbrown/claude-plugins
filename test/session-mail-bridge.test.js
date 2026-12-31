import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createHub, machineStore } from '../plugins/session-mail/hub/hub.mjs';

const BRIDGE = fileURLToPath(new URL('../plugins/session-mail/bridge/bridge.mts', import.meta.url));
const CLI = fileURLToPath(new URL('../plugins/session-mail/bin/session-mail', import.meta.url));
const ALICE = 'aaaaaaaa-0000-4000-8000-000000000001';
// Two threads that started in the same minute.
const LOGIN = '01a2cbf1-f3d0-7f43-9935-ddd854e3e5fc';
const OTHER = '01a2cbf1-ee1b-7503-b64f-30f4d77ed29f';
const LOGIN_ADDRESS = 'laptop/Fix login [ddd854e3]';

const row = (id, more = {}) => ({ id, source: 'cli', kind: 'user', name: 'Fix login', cwd: '/work/orders', ...more });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, what) {
  for (let left = 200; left > 0; left -= 1) {
    const found = await check();
    if (found) {
      return found;
    }
    await pause(100);
  }
  throw new Error(`no ${what}`);
}

async function withBridge(run) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'session-mail-bridge-')));
  const [bin, home, hubDir, client] = ['bin', 'codex', 'hub', 'client'].map(name => join(dir, name));
  for (const path of [bin, join(home, 'thread-writer-locks'), client]) {
    mkdirSync(path, { recursive: true });
  }
  const tokens = { desk: machineStore(hubDir).add('desk'), laptop: machineStore(hubDir).add('laptop') };
  const server = createHub({ dir: hubDir, holdMs: 200 }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: dir, SESSION_MAIL_CONFIG: join(client, 'env') };
  writeFileSync(env.SESSION_MAIL_CONFIG, `SESSION_MAIL_HUB=${base}\nSESSION_MAIL_TOKEN=${tokens.laptop}\n`);

  const program = join(bin, 'codex');
  const script = (path, text) => writeFileSync(path, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  script(join(bin, 'lsof'), `[ -s '${dir}/lsof' ] && cat '${dir}/lsof'`);
  script(join(bin, 'ps'), `cat '${dir}/ps'`);
  script(program, `[ ! -e '${dir}/refuse' ] || { echo refused >&2; exit 1; }\nprintf '%s\\0' "$CODEX_HOME" "$@" >> '${dir}/queued'`);

  const path = join(home, 'state_5.sqlite');
  const database = new DatabaseSync(path);
  database.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, source TEXT, thread_source TEXT, name TEXT, cwd TEXT)');
  const know = ({ id, source, kind, name, cwd }) => database.prepare('INSERT OR REPLACE INTO threads VALUES (?, ?, ?, ?, ?)').run(id, source, kind, name, cwd);
  // A process has threads, the one that it switched to last at the end.
  const show = (...processes) => {
    const replace = (name, text) => {
      writeFileSync(join(dir, `${name}.new`), text);
      renameSync(join(dir, `${name}.new`), join(dir, name));
    };
    replace('ps', processes.map(({ pid, tty = 'ttys001', terminal = 'term_1' }) =>
      `${pid} ${tty} Thu Dec 31 11:52:40 2026     codex -c x.ORCA_TERMINAL_HANDLE='term_0' HOME=/me ORCA_TERMINAL_HANDLE=${terminal} A=b\n`).join(''));
    replace('lsof', processes.map(({ pid, threads }) => {
      const locks = threads.map((id, at) => {
        const lock = join(home, 'thread-writer-locks', `${id}.lock`);
        writeFileSync(lock, '');
        utimesSync(lock, 1000 + at, 1000 + at);

        return lock;
      });
      // The order of the open files says nothing, because a process uses a number again.
      const files = [path, ...locks.reverse()].map((name, at) => `f${20 + at}\nn${name}\n`).join('');

      return `p${pid}\nfcwd\nn/work\nftxt\nn${program}\nftxt\nn/usr/lib/dyld\n${files}`;
    }).join(''));
  };

  const call = async (machine, route, body) => {
    const response = await fetch(`${base}/v1/${route}`, { method: body ? 'POST' : 'GET', body, headers: { authorization: `Bearer ${tokens[machine]}` } });

    return response.json();
  };
  const send = (to, text, more = {}) => call('desk', 'send', new URLSearchParams({ to, text, ...more }));
  const poll = (more = {}) => call('desk', 'poll', JSON.stringify({ session: ALICE, listener: ALICE, name: 'Plan', ...more }));
  const rows = async () => (await call('desk', 'sessions')).sessions.filter(({ machine }) => machine === 'laptop');
  const listed = address => until(async () => (await rows()).find(found => found.address === address && found.isOnline), address);
  const queued = () => {
    const words = existsSync(join(dir, 'queued')) ? readFileSync(join(dir, 'queued'), 'utf8').split('\0').slice(0, -1) : [];

    return Array.from({ length: words.length / 6 }, (_, at) => words.slice(at * 6, at * 6 + 6)).map(
      ([codexHome, command, , thread, , text]) => ({ codexHome, command, thread, text, letters: [...text.matchAll(/^<mail .*>\n(.*)\n<\/mail>$/gm)].map(([, body]) => body) }),
    );
  };
  const letters = () => queued().flatMap(({ thread, letters }) => letters.map(letter => [thread, letter]));
  const shell = async (args, more) => {
    const child = spawn(CLI, args, { env: { ...env, ...more }, stdio: ['ignore', 'pipe', 'inherit'] });
    await once(child, 'close');
  };

  let bridge;
  let output = '';
  const start = () => {
    bridge = spawn(process.execPath, [BRIDGE], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    bridge.stderr.on('data', chunk => { output += chunk; });
  };
  const stop = async () => {
    bridge.kill('SIGKILL');
    await once(bridge, 'close');
  };
  show();
  start();
  try {
    await run({ dir, home, state: join(client, 'bridge'), show, know, send, poll, rows, listed, queued, letters, shell, start, stop, output: () => output });
  } catch (error) {
    throw new Error(`${error.message}\nThe bridge said: ${output}`, { cause: error });
  } finally {
    await stop();
    server.closeAllConnections();
    server.close();
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a Codex session gets mail, answers, and gets the answer to that', () => withBridge(async ({ home, state, show, know, send, poll, listed, queued, letters, shell }) => {
  know(row(LOGIN));
  know(row(OTHER, { name: null, cwd: '/' }));
  show({ pid: 1, threads: [LOGIN] }, { pid: 2, threads: [OTHER], terminal: 'term_2' });
  assert.equal((await listed(LOGIN_ADDRESS)).agent, 'codex');
  await listed('laptop/unnamed [30f4d77e]');

  await poll();
  await send(LOGIN_ADDRESS, 'ping', { from: 'Plan', session: ALICE, listener: ALICE });
  const [first] = await until(() => queued().length > 0 && queued(), 'mail');
  assert.deepEqual([first.codexHome, first.command, first.thread, first.letters], [home, 'queue', LOGIN, ['ping']]);
  assert.match(first.text, /session-mail send .*<mail from="desk\/Plan \[aaaaaaaa\]" sent=/s);
  assert.doesNotMatch(first.text, /SendMessage/);

  await shell(['send', 'desk/Plan', '--from', 'x', 'pong'], { CODEX_THREAD_ID: LOGIN });
  await shell(['send', 'desk/Plan', '--from', 'x', 'from a subagent'], { CODEX_THREAD_ID: '01a2cbf6-723e-7621-9b30-7f238f163eb8' });
  const { mail } = await poll();
  assert.deepEqual(mail.map(({ text, from, canReply }) => [text, from, canReply]), [['pong', LOGIN_ADDRESS, true], ['from a subagent', 'laptop/x', false]]);
  await send(mail[0].from, 'thanks');
  await until(() => letters().length === 2, 'answer');
  assert.deepEqual(letters(), [[LOGIN, 'ping'], [LOGIN, 'thanks']]);
  for (const path of [state, ...readdirSync(state).map(name => join(state, name))]) {
    assert.equal(statSync(path).mode & 0o077, 0);
  }
}));

test('runs of codex exec, subagents, side chats and the app server get no mailbox', () => withBridge(async ({ show, know, rows, listed }) => {
  const EXEC = '01a2cbf7-6b92-7d13-81dd-9268303f0b06';
  const AGENT = '01a2cbf6-723e-7621-9b30-7f238f163eb8';
  const SIDE = '01a2cc08-7eea-72e2-9833-164288b71a8d';
  const SERVER = '01a2cbf8-da30-7d01-965b-14e0b20f5631';
  know(row(EXEC, { source: 'exec' }));
  know(row(AGENT, { source: '{"subagent":{}}', kind: 'subagent' }));
  know(row(SIDE, { kind: 'tui_side_chat' }));
  know(row(SERVER));
  know(row(LOGIN, { kind: null }));
  show({ pid: 1, threads: [EXEC] }, { pid: 2, threads: [SERVER], tty: '??' }, { pid: 3, threads: [LOGIN, AGENT, SIDE] });
  await listed(LOGIN_ADDRESS);
  assert.equal((await rows()).length, 1);
}));

test('mail that Codex refuses stays, and a restart neither loses nor repeats mail', () => withBridge(async ({ dir, state, show, know, send, listed, letters, start, stop, output }) => {
  know(row(LOGIN));
  show({ pid: 1, threads: [LOGIN] });
  await listed(LOGIN_ADDRESS);
  writeFileSync(join(dir, 'refuse'), '');
  await send(LOGIN_ADDRESS, 'one');
  await until(() => output().includes('codex queue failed (1): refused'), 'report of the refusal');
  assert.ok(!output().includes('one\n'), 'the log has no mail');
  await stop();
  await send(LOGIN_ADDRESS, 'two');
  rmSync(join(dir, 'refuse'));
  start();
  await until(() => letters().length > 0, 'mail');
  await until(() => readdirSync(state).every(name => /^ENTERED=$/m.test(readFileSync(join(state, name), 'utf8'))), 'report to the hub');
  await stop();

  // A crash after the mail entered, and before the hub knew.
  await send(LOGIN_ADDRESS, 'three');
  const [{ mail }] = Object.values(JSON.parse(readFileSync(join(dir, 'hub', 'state.json'), 'utf8')));
  const [file] = readdirSync(state).map(name => join(state, name));
  writeFileSync(file, readFileSync(file, 'utf8').replace(/ENTERED=.*/, `ENTERED=${mail[0].id}`));
  start();
  await listed(LOGIN_ADDRESS);
  await send(LOGIN_ADDRESS, 'four');
  await until(() => letters().some(([, letter]) => letter === 'four'), 'last mail');
  assert.deepEqual(letters().map(([, letter]) => letter), ['one', 'two', 'four']);
}));

test('the mailbox follows the process to a new thread, and mail waits for its first turn', () => withBridge(async ({ show, know, send, rows, listed, letters }) => {
  know(row(LOGIN));
  show({ pid: 1, threads: [LOGIN] });
  await listed(LOGIN_ADDRESS);
  show({ pid: 1, threads: [LOGIN, OTHER] });
  await send(LOGIN_ADDRESS, 'to the window');
  await pause(4_000);
  assert.deepEqual(letters(), []);
  know(row(OTHER, { name: 'Next work' }));
  await until(() => letters().length > 0, 'mail');
  assert.deepEqual(letters(), [[OTHER, 'to the window']]);
  await listed('laptop/Next work [30f4d77e]');
  assert.equal((await rows()).length, 1);

  show({ pid: 1, threads: [OTHER, LOGIN] });
  await listed(LOGIN_ADDRESS);
}));

test('a session that ended leaves the list, and gets its mail when it is resumed', () => withBridge(async ({ dir, state, show, know, send, rows, listed, letters }) => {
  know(row(LOGIN));
  show({ pid: 1, threads: [LOGIN] });
  await listed(LOGIN_ADDRESS);
  writeFileSync(join(dir, 'refuse'), '');
  await send(LOGIN_ADDRESS, 'for later');
  show();
  await until(async () => (await rows()).every(({ isOnline }) => !isOnline) && readdirSync(state).length === 0, 'end of the session');
  rmSync(join(dir, 'refuse'));
  show({ pid: 7, threads: [LOGIN] });
  await until(() => letters().length > 0, 'mail');
  assert.deepEqual(letters(), [[LOGIN, 'for later']]);
}));
