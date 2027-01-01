import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { isPromptEmpty } from '../plugins/session-mail/bridge/orca.mts';
import { createHub, machineStore } from '../plugins/session-mail/hub/hub.mjs';

const BRIDGE = fileURLToPath(new URL('../plugins/session-mail/bridge/bridge.mts', import.meta.url));
const CLI = fileURLToPath(new URL('../plugins/session-mail/bin/session-mail', import.meta.url));
const ALICE = 'aaaaaaaa-0000-4000-8000-000000000001';
// Two threads that started in the same minute.
const LOGIN = '01a2cbf1-f3d0-7f43-9935-ddd854e3e5fc';
const OTHER = '01a2cbf1-ee1b-7503-b64f-30f4d77ed29f';
const LOGIN_ADDRESS = 'laptop/Fix login [ddd854e3]';
const REVIEW = 'f3f976f7-1fbb-4a8b-8068-493b16153113';
const REVIEW_ADDRESS = 'laptop/Review the parser [f3f976f7]';

const RULE = '─'.repeat(60);
const CODEX_BUSY = '• Working (5s • esc to interrupt) · 1 background terminal running';
const CODEX_MODEL = '  GPT-6.2 Astra low · /work/orders · Fix login';
// The end of the screen of Antigravity 1.6.7 and Codex 0.180.0, by what the session does.
const FREE = {
  idle: [RULE, '>', RULE, '? for shortcuts            auto · Gemini'],
  hint: [RULE, '> Plan mode: research & plan only (shift+tab to cycle)', RULE, '? for shortcuts            plan · Gemini'],
  busy: ['⣽ Generating...', RULE, '>', RULE, 'esc to cancel            auto · Gemini'],
  codex: ['› Ask Codex to do anything', CODEX_MODEL, '  ← for agents · ? for shortcuts            f2 to view'],
  codexBusy: [CODEX_BUSY, '› Ask Codex to do anything', CODEX_MODEL, '  ← for agents · ? for shortcuts            f2 to view'],
  tasks: ['⣽ Generating...', RULE, '>', RULE, '● [12:47:25] sleep 25 && echo slept    running', RULE, 'esc to cancel            auto · Gemini'],
  queued: ['▸ Earlier message (alt+m to send immediately)', RULE, '>', RULE, '  press ↑ to edit queued messages            auto · Gemini'],
};
const HELD = {
  draft: [RULE, '> half a sent', RULE, '                         auto · Gemini'],
  busyDraft: ['⣽ Generating...', RULE, '> half a sent', RULE, 'esc to cancel            auto · Gemini'],
  draftBelowOldBox: [RULE, '>', RULE, '⣽ Generating...', RULE, '> half a sent', RULE, 'esc to cancel            auto · Gemini'],
  menuBelowOldBox: [RULE, '>', RULE, 'Run this command?', '> 1. Yes, run command', '  4. No, cancel', 'esc to cancel            auto · Gemini'],
  longDraft: [RULE, '>', '  second line', RULE, '                         auto · Gemini'],
  shellMode: [RULE, '! Plan mode: research & plan only (shift+tab to cycle)', RULE, ' activated bash mode · esc to cancel       auto · Gemini'],
  commands: [RULE, '> /', RULE, '> /add-dir   Add a directory', 'esc to cancel            auto · Gemini'],
  approval: [RULE, 'Run this command?', '> 1. Yes, run command', '  4. No, cancel', 'esc to cancel            auto · Gemini'],
  codexDraft: [CODEX_BUSY, '› half a sent', CODEX_MODEL, '  tab to queue message'],
  codexShellMode: [CODEX_BUSY, '!', CODEX_MODEL, '  tab to queue message            Shell mode'],
  codexCommands: ['  /model   choose model and reasoning effort', '› /', CODEX_MODEL],
  codexSideChat: [CODEX_BUSY, '› Ask a follow-up question', CODEX_MODEL, '  ← for agents · Side from main thread · ⌃/ to switch'],
  codexApproval: ['› 1. Yes, proceed (y)', '  3. No, and tell Codex what to do differently (esc)', '  Press enter to confirm or esc to cancel'],
  shell: [RULE, '>', RULE, '[1]  + 36198 suspended  agy', '➜  orders git:(main)'],
  unreadable: [],
};

const OUTSIDE_ORCA = { terminal: 'B=c' };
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
  // Orca types nothing twice for one request ID, and nothing into a menu that it knows. `slow` is a send that takes long.
  script(join(bin, 'orca'), `
[ ! -e '${dir}/orca-down' ] || { echo 'Orca is not running'; exit 1; }
[ "$2" = send ] || exec cat '${dir}/screen'
[ ! -e '${dir}/menu' ] || { echo '{"ok":false,"error":{"code":"agent_prompt_blocked","data":{"effectsApplied":false}}}'; exit 1; }
for request; do :; done
[ ! -e "${dir}/kept-$request" ] || exec cat "${dir}/kept-$request"
if grep -q '"accepted":false' '${dir}/receipt'; then cp '${dir}/receipt' "${dir}/kept-$request"; exec cat '${dir}/receipt'; fi
[ -e "${dir}/request-$request" ] || printf '%s\\0' "$4" "$9" >> '${dir}/typed'
touch "${dir}/request-$request"
[ ! -e '${dir}/slow' ] || sleep 5
[ ! -e '${dir}/screen-after' ] || mv '${dir}/screen-after' '${dir}/screen'
cat '${dir}/receipt'`);
  script(program, `[ ! -e '${dir}/refuse' ] || { echo refused >&2; exit 1; }\nprintf '%s\\0' "$CODEX_HOME" "$@" >> '${dir}/queued'`);

  const path = join(home, 'state_10.sqlite');
  writeFileSync(join(home, 'state_9.sqlite'), '');
  const database = new DatabaseSync(path);
  database.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, source TEXT, thread_source TEXT, name TEXT, cwd TEXT)');
  const know = ({ id, source, kind, name, cwd }) => database.prepare('INSERT OR REPLACE INTO threads VALUES (?, ?, ?, ?, ?)').run(id, source, kind, name, cwd);
  const agyHome = join(dir, 'antigravity');
  mkdirSync(agyHome);
  const summaries = new DatabaseSync(join(agyHome, 'conversation_summaries.db'));
  summaries.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, non_top_level NUMERIC)');
  const knowConversation = ({ id, title = 'Review the parser', nested = 0 }) =>
    summaries.prepare('INSERT OR REPLACE INTO conversation_summaries VALUES (?, ?, ?, ?)').run(id, title, '["file:///work/my%20orders"]', nested);
  const replace = (name, text) => {
    writeFileSync(join(dir, `${name}.new`), text);
    renameSync(join(dir, `${name}.new`), join(dir, name));
  };
  const screen = (name, file = 'screen') => replace(file, JSON.stringify({ ok: true, result: { terminal: { source: 'screen', tail: { ...FREE, ...HELD }[name] } } }));
  const receipt = (...stages) => replace('receipt', JSON.stringify({ ok: true, result: { send: { accepted: true, prompt: { stages, observation: 'supported' } } } }));
  const notAccepted = () => replace('receipt', JSON.stringify({ ok: true, result: { send: { accepted: false } } }));
  const noReceipt = (code, data) => replace('receipt', JSON.stringify({ ok: false, error: { code, data } }));
  // A process has threads, the one that it switched to last at the end. A process of Antigravity has a conversation.
  const show = (...processes) => {
    replace('ps', processes.map(({ pid, tty = 'ttys001', state = 'S+', terminal = 'ORCA_TERMINAL_HANDLE=term_1' }) =>
      `${pid} ${tty} ${state} Thu Dec 31 11:52:40 2026     codex -c x.ORCA_TERMINAL_HANDLE='term_0' HOME=/me ${terminal} ORCA_CLI_BIN_DIR=${bin} A=b\n`).join(''));
    replace('lsof', processes.map(({ pid, threads, conversation, isDatabaseOpen = true }) => {
      if (conversation) {
        return `p${pid}\nfcwd\nn/work\nf20\nn${agyHome}/presence\nf21\nn${agyHome}/presence/${conversation}.lock\n`;
      }
      const locks = threads.map((id, at) => {
        const lock = join(home, 'thread-writer-locks', `${id}.lock`);
        writeFileSync(lock, '');
        utimesSync(lock, 1000 + at, 1000 + at);

        return lock;
      });
      // The order of the open files says nothing, because a process uses a number again.
      const files = [...(isDatabaseOpen ? [path] : []), ...locks.reverse()].map((name, at) => `f${20 + at}\nn${name}\n`).join('');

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
  const typed = () => {
    const words = existsSync(join(dir, 'typed')) ? readFileSync(join(dir, 'typed'), 'utf8').split('\0').slice(0, -1) : [];

    return Array.from({ length: words.length / 2 }, (_, at) => ({ terminal: words[at * 2], text: words[at * 2 + 1] }));
  };
  const typedLetters = () => typed().flatMap(({ text }) => [...text.matchAll(/^<mail .*>\n([^]*?)\n<\/mail>$/gm)].map(([, body]) => body));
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
  screen('idle');
  receipt('input_accepted', 'turn_started');
  start();
  try {
    await run({ dir, home, state: join(client, 'bridge'), show, know, send, poll, rows, listed, queued, letters, shell, start, stop, output: () => output, knowConversation, screen, receipt, noReceipt, notAccepted, agyHome, typed, typedLetters });
  } catch (error) {
    throw new Error(`${error.message}\nThe bridge said: ${output}`, { cause: error });
  } finally {
    await stop();
    server.closeAllConnections();
    server.close();
    database.close();
    summaries.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a Codex session gets mail, answers, and gets the answer to that', () => withBridge(async ({ home, state, show, know, send, poll, listed, queued, letters, shell }) => {
  know(row(LOGIN));
  know(row(OTHER, { name: null, cwd: '/' }));
  show({ pid: 1, threads: [LOGIN], ...OUTSIDE_ORCA }, { pid: 2, threads: [OTHER], terminal: 'ORCA_TERMINAL_HANDLE=term_2' });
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
  show({ pid: 1, threads: [LOGIN], ...OUTSIDE_ORCA });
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
  show({ pid: 1, threads: [LOGIN], ...OUTSIDE_ORCA });
  await listed(LOGIN_ADDRESS);
  show({ pid: 1, threads: [LOGIN, OTHER], ...OUTSIDE_ORCA });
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
  show({ pid: 1, threads: [LOGIN], ...OUTSIDE_ORCA });
  await listed(LOGIN_ADDRESS);
  writeFileSync(join(dir, 'refuse'), '');
  await send(LOGIN_ADDRESS, 'for later');
  show();
  await until(async () => (await rows()).every(({ isOnline }) => !isOnline) && readdirSync(state).length === 0, 'end of the session');
  rmSync(join(dir, 'refuse'));
  show({ pid: 7, threads: [LOGIN], ...OUTSIDE_ORCA });
  await until(() => letters().length > 0, 'mail');
  assert.deepEqual(letters(), [[LOGIN, 'for later']]);
}));

test('mail is typed into an empty prompt box of Codex, waits for a draft or a menu, and is queued without a screen', () => withBridge(async ({ dir, show, know, send, screen, receipt, listed, letters, typedLetters, output }) => {
  know(row(LOGIN));
  show({ pid: 1, threads: [LOGIN] });
  await listed(LOGIN_ADDRESS);
  const arrives = (text, found) => until(() => found().flat().includes(text), text);
  const waits = async what => {
    const before = [typedLetters(), letters()];
    await pause(3_500);
    assert.deepEqual([typedLetters(), letters()], before, what);
  };
  receipt('input_accepted');
  for (const name of ['codex', 'codexBusy']) {
    screen(name);
    await send(LOGIN_ADDRESS, name);
    await arrives(name, typedLetters);
  }
  screen('codexDraft');
  await send(LOGIN_ADDRESS, 'after the draft');
  await waits('draft');
  screen('codexApproval');
  await waits('menu');
  // Orca can see a menu that opened after the look at the screen.
  writeFileSync(join(dir, 'menu'), '');
  screen('codex');
  await waits('late menu');
  rmSync(join(dir, 'menu'));
  await arrives('after the draft', typedLetters);

  screen('codexDraft');
  show({ pid: 1, threads: [LOGIN], state: 'T' });
  await send(LOGIN_ADDRESS, 'in the background');
  await arrives('in the background', letters);
  show({ pid: 1, threads: [LOGIN] });
  writeFileSync(join(dir, 'orca-down'), '');
  await send(LOGIN_ADDRESS, 'no Orca');
  await arrives('no Orca', letters);
  rmSync(join(dir, 'orca-down'));
  show({ pid: 1, threads: [LOGIN], ...OUTSIDE_ORCA });
  await send(LOGIN_ADDRESS, 'no terminal');
  await arrives('no terminal', letters);
  assert.deepEqual(typedLetters(), ['codex', 'codexBusy', 'after the draft']);
  assert.deepEqual(letters().map(([, letter]) => letter), ['in the background', 'no Orca', 'no terminal']);
  assert.equal(output(), '');
}));

test('a Codex session that closed its database gets mail, from the latest database in its home', () => withBridge(async ({ home, show, know, send, rows, listed, typedLetters, output }) => {
  know(row(LOGIN));
  show({ pid: 1, threads: [LOGIN], isDatabaseOpen: false });
  await listed(LOGIN_ADDRESS);
  await send(LOGIN_ADDRESS, 'one');
  await until(() => typedLetters().length === 1, 'mail');

  const names = readdirSync(home).filter(name => name.startsWith('state_'));
  for (const name of names) {
    renameSync(join(home, name), join(home, `away_${name}`));
  }
  await send(LOGIN_ADDRESS, 'two');
  await pause(7_000);
  assert.equal(output().match(/cannot read a session of codex \(no state database in /g).length, 1);
  assert.equal((await rows()).filter(({ isOnline }) => isOnline).length, 1);
  for (const name of names) {
    renameSync(join(home, `away_${name}`), join(home, name));
  }
  await until(() => typedLetters().length === 2, 'mail after the failure');
  assert.deepEqual(typedLetters(), ['one', 'two']);
}));

test('text that Orca may have typed does not go to the queue of Codex too', () => withBridge(async ({ dir, show, know, send, screen, receipt, listed, letters, typedLetters, output }) => {
  know(row(LOGIN));
  show({ pid: 1, threads: [LOGIN] });
  await listed(LOGIN_ADDRESS);
  receipt('input_accepted');
  screen('codexBusy');
  screen('codexDraft', 'screen-after');
  await send(LOGIN_ADDRESS, 'one');
  await until(() => output().includes('orca terminal send gave no proof'), 'report of the missing proof');
  await send(LOGIN_ADDRESS, 'two');
  await pause(4_000);
  assert.deepEqual([typedLetters(), letters()], [['one'], []]);
  // A refused repeat does not show that the first text is not there.
  writeFileSync(join(dir, 'menu'), '');
  screen('codex');
  await pause(4_000);
  assert.deepEqual([typedLetters(), letters()], [['one'], []]);
  rmSync(join(dir, 'menu'));
  await until(() => typedLetters().length > 1, 'next mail');
  assert.deepEqual([typedLetters(), letters()], [['one', 'two'], []]);
}));

test('an Antigravity session gets mail, answers, and gets the answer to that', () => withBridge(async ({ show, knowConversation, send, poll, listed, typed, typedLetters, shell }) => {
  knowConversation({ id: REVIEW });
  show({ pid: 1, conversation: REVIEW });
  assert.equal((await listed(REVIEW_ADDRESS)).agent, 'antigravity');

  await poll();
  await send(REVIEW_ADDRESS, 'ping\n\n  on two lines', { from: 'Plan', session: ALICE, listener: ALICE });
  const [first] = await until(() => typed().length > 0 && typed(), 'mail');
  assert.equal(first.terminal, 'term_1');
  assert.match(first.text, /session-mail send .*<mail from="desk\/Plan \[aaaaaaaa\]" sent=/s);

  await shell(['send', 'desk/Plan', '--from', 'x', 'pong'], { ANTIGRAVITY_CONVERSATION_ID: REVIEW });
  await shell(['send', 'desk/Plan', '--from', 'x', 'from a subagent'], { ANTIGRAVITY_CONVERSATION_ID: '3ee37aec-27a0-4600-9a31-4a330f422a75' });
  const { mail } = await poll();
  assert.deepEqual(mail.map(({ text, from, canReply }) => [text, from, canReply]), [['pong', REVIEW_ADDRESS, true], ['from a subagent', 'laptop/x', false]]);
  await send(mail[0].from, 'thanks');
  await until(() => typed().length === 2, 'answer');
  assert.deepEqual(typedLetters(), ['ping\n\n  on two lines', 'thanks']);
}));

test('print runs, servers and sessions outside Orca get no mailbox', () => withBridge(async ({ show, knowConversation, rows, listed }) => {
  const [PRINT, SERVER, OUTSIDE] = [1, 2, 3].map(digit => `${digit}${REVIEW.slice(1)}`);
  knowConversation({ id: PRINT, nested: 1 });
  knowConversation({ id: SERVER });
  knowConversation({ id: OUTSIDE });
  knowConversation({ id: REVIEW, title: '' });
  show(
    { pid: 1, conversation: PRINT }, { pid: 2, conversation: SERVER, tty: '??' },
    { pid: 3, conversation: OUTSIDE, terminal: 'B=c' }, { pid: 4, conversation: REVIEW },
  );
  await listed('laptop/my orders [f3f976f7]');
  assert.equal((await rows()).length, 1);
}));

test('only a known screen with an empty prompt box takes mail', () => {
  for (const [name, screen] of Object.entries(FREE)) {
    assert.equal(isPromptEmpty(screen), true, name);
  }
  for (const [name, screen] of Object.entries(HELD)) {
    assert.equal(isPromptEmpty(screen), false, name);
  }
});

test('mail waits while a draft, a menu or a shell has the keyboard of Antigravity', () => withBridge(async ({ dir, show, knowConversation, send, screen, listed, typedLetters, output }) => {
  knowConversation({ id: REVIEW });
  show({ pid: 1, conversation: REVIEW });
  await listed(REVIEW_ADDRESS);
  screen('draft');
  await send(REVIEW_ADDRESS, 'ping');
  await pause(3_500);
  assert.deepEqual(typedLetters(), [], 'draft');
  // Orca can see a menu that opened after the look at the screen.
  writeFileSync(join(dir, 'menu'), '');
  screen('idle');
  await pause(3_500);
  assert.deepEqual(typedLetters(), [], 'menu');
  // A suspended session leaves its screen, and its terminal runs a shell.
  show({ pid: 1, conversation: REVIEW, state: 'T' });
  rmSync(join(dir, 'menu'));
  await pause(3_500);
  assert.deepEqual(typedLetters(), [], 'suspended');
  assert.equal(output(), '');

  show({ pid: 1, conversation: REVIEW });
  await until(() => typedLetters().length > 0, 'mail');
}));

test('mail for Antigravity enters once when the receipt is late, and waits while Orca is down', () => withBridge(async ({ dir, state, show, knowConversation, send, screen, receipt, listed, typedLetters, output }) => {
  knowConversation({ id: REVIEW });
  show({ pid: 1, conversation: REVIEW });
  await listed(REVIEW_ADDRESS);
  const saved = () => readdirSync(state).map(name => readFileSync(join(state, name), 'utf8')).join('');
  writeFileSync(join(dir, 'orca-down'), '');
  await send(REVIEW_ADDRESS, 'secret');
  await until(() => output().includes('orca terminal read failed (no answer)'), 'report of the failure');
  assert.ok(!output().includes('secret'));

  // The text is typed, but its Enter shows no effect yet.
  receipt('input_accepted');
  screen('draft', 'screen-after');
  rmSync(join(dir, 'orca-down'));
  await until(() => typedLetters().length === 1, 'mail');
  await pause(1_000);
  assert.match(saved(), /^ENTERED=$/m);
  screen('busy');
  await until(() => /^ENTERED=.+$/m.test(saved()), 'note of the mail');
  await send(REVIEW_ADDRESS, 'next');
  await until(() => typedLetters().length === 2, 'next mail');
  assert.deepEqual(typedLetters(), ['secret', 'next']);
}));

test('the mailbox follows an Antigravity process to a new conversation', () => withBridge(async ({ show, knowConversation, send, rows, listed, typedLetters }) => {
  const NEXT = '09a57822-a930-4483-8d1d-b202b41c23be';
  knowConversation({ id: REVIEW });
  show({ pid: 1, conversation: REVIEW });
  await listed(REVIEW_ADDRESS);
  knowConversation({ id: NEXT, title: 'Next work' });
  show({ pid: 1, conversation: NEXT });
  await listed('laptop/Next work [09a57822]');
  assert.equal((await rows()).length, 1);
  await send('laptop/Next work', 'to the window');
  await until(() => typedLetters().length > 0, 'mail');
}));

test('an agent whose database cannot be read does not hold up the mail of the other', () => withBridge(async ({ agyHome, show, know, knowConversation, send, rows, listed, letters, typedLetters, output }) => {
  know(row(LOGIN));
  knowConversation({ id: REVIEW });
  show({ pid: 1, threads: [LOGIN], ...OUTSIDE_ORCA }, { pid: 2, conversation: REVIEW, terminal: 'ORCA_TERMINAL_HANDLE=term_2' });
  await listed(LOGIN_ADDRESS);
  await listed(REVIEW_ADDRESS);
  const path = join(agyHome, 'conversation_summaries.db');
  renameSync(path, `${path}.away`);
  await send(REVIEW_ADDRESS, 'later');
  await send(LOGIN_ADDRESS, 'now');
  await until(() => letters().length > 0, 'mail');
  await pause(3_500);
  assert.equal(output().match(/cannot read a session of antigravity/g).length, 1);
  assert.equal((await rows()).filter(({ isOnline }) => isOnline).length, 2);
  renameSync(`${path}.away`, path);
  await until(() => typedLetters().length > 0, 'mail after the failure');
  assert.deepEqual([typedLetters(), letters()], [['later'], [[LOGIN, 'now']]]);
}));

test('after a restart, text that Orca may have typed enters once, and no control characters', () => withBridge(async ({ state, show, know, send, screen, receipt, listed, letters, typedLetters, start, stop, output }) => {
  know(row(LOGIN));
  show({ pid: 1, threads: [LOGIN] });
  await listed(LOGIN_ADDRESS);
  receipt('input_accepted');
  screen('codexBusy');
  screen('codexDraft', 'screen-after');
  await send(LOGIN_ADDRESS, 'one\0\x1b[201~\r\n\ttwo');
  await until(() => output().includes('orca terminal send gave no proof'), 'report of the missing proof');
  await stop();
  await send(LOGIN_ADDRESS, 'three');
  start();
  await pause(4_000);
  assert.deepEqual([typedLetters(), letters()], [['one[201~\n\ttwo'], []]);
  screen('codex');
  await until(() => typedLetters().length > 1, 'next mail');
  assert.deepEqual([typedLetters(), letters()], [['one[201~\n\ttwo', 'three'], []]);
  await until(() => readdirSync(state).every(name => /^ENTERED=\nPENDING=$/m.test(readFileSync(join(state, name), 'utf8'))), 'report to the hub');
}));

test('mail that Orca typed before a menu opened enters when the prompt box is empty', () => withBridge(async ({ show, knowConversation, send, screen, receipt, noReceipt, listed, typedLetters, output }) => {
  knowConversation({ id: REVIEW });
  show({ pid: 1, conversation: REVIEW });
  await listed(REVIEW_ADDRESS);
  // Orca took none of this text.
  noReceipt('terminal_not_writable', { effectsApplied: false });
  await send(REVIEW_ADDRESS, 'one');
  await until(() => typedLetters().length === 1, 'refused mail');
  await pause(1_000);
  assert.equal(output(), '');

  screen('approval');
  noReceipt('agent_prompt_blocked');
  await pause(3_500);
  screen('idle');
  screen('approval', 'screen-after');
  await until(() => output().includes('gave no proof (agent_prompt_blocked)'), 'report of the menu');
  noReceipt('operation_unknown');
  screen('idle');
  await send(REVIEW_ADDRESS, 'two');
  receipt('input_accepted', 'turn_started');
  await until(() => typedLetters().includes('two'), 'next mail');
  assert.deepEqual(typedLetters(), ['one', 'two']);
}));

test('the hub hears about mail that enters while the session ends', () => withBridge(async ({ dir, state, show, knowConversation, send, rows, listed, typedLetters }) => {
  knowConversation({ id: REVIEW });
  show({ pid: 1, conversation: REVIEW });
  await listed(REVIEW_ADDRESS);
  writeFileSync(join(dir, 'slow'), '');
  await send(REVIEW_ADDRESS, 'ping');
  await until(() => typedLetters().length === 1, 'mail');
  show();
  await until(() => readdirSync(state).length === 0, 'end of the session');
  assert.deepEqual(await rows(), []);
}));

test('mail that Orca did not accept enters later, and a resumed session gets mail without a proof again', () => withBridge(async ({ state, show, knowConversation, send, screen, receipt, notAccepted, listed, typedLetters, output }) => {
  knowConversation({ id: REVIEW });
  show({ pid: 1, conversation: REVIEW });
  await listed(REVIEW_ADDRESS);
  notAccepted();
  await send(REVIEW_ADDRESS, 'ping');
  await pause(3_500);
  assert.deepEqual([typedLetters(), output()], [[], '']);
  receipt('input_accepted');
  screen('draft', 'screen-after');
  await until(() => output().includes('gave no proof (the prompt box is not empty)'), 'report of the missing proof');
  assert.deepEqual(typedLetters(), ['ping']);
  show();
  await until(() => readdirSync(state).length === 0, 'end of the session');
  screen('idle');
  show({ pid: 7, conversation: REVIEW });
  await until(() => typedLetters().length === 2, 'mail in the resumed session');
  assert.deepEqual(typedLetters(), ['ping', 'ping']);
}));
