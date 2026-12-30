import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, closeSync, constants, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { SHARE_MISSING_EXIT, groupOpen, isLook, isPageUrl, parseLine, parseLineId, refsOf } from '../plugins/decisions/log/contract.ts';
import { endRun, startRun } from '../plugins/decisions/log/digests.ts';
import { currentStops, readEpic, stateHash, writeEntries } from '../plugins/decisions/log/store.ts';

const PLUGIN = fileURLToPath(new URL('../plugins/decisions/', import.meta.url));
const CLI = join(PLUGIN, 'bin/decisions-log');
const EPIC = 'shop/previews';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const rows = fields =>
  Object.entries(fields).filter(([, value]) => value !== undefined && value !== null).map(([name, value]) => name + ': ' + value).join('\n');

function withRoot(run) {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), 'decisions-log-'));
    writeFileSync(join(root, '.agent-share-ready'), '');
    // `onStart` gets the process of the command.
    const log = (args, { stdin, env, onStart } = {}) =>
      new Promise(resolve => {
        const child = execFile(CLI, args, { env: { ...process.env, DECISIONS_LOG_ROOT: root, ...env } }, (error, stdout, stderr) =>
          resolve({ code: error ? error.code : 0, stdout: stdout.trim(), stderr: stderr.trim() }));
        child.stdin.end(stdin ?? '');
        onStart?.(child);
      });
    const add = ({ epic = EPIC, ...fields } = {}) => {
      const all = { kind: 'naming', did: 'Kept the label', why: 'Short', other: 'Long', undo: 'Revert #1', ref: '#1', visible: false, ...fields };

      return log(['add', ...(epic === null ? ['--session', 'one'] : ['--epic', epic])], { stdin: rows(all) });
    };
    const rule = (id, stdin) => log(['rule', '--epic', EPIC, id], { stdin });
    let published = 0;
    // Publishes to a directory of the test, and gives the page.
    const digest = async () => {
      published += 1;
      const directory = join(root, 'pages-' + published);
      const ran = await log(['digest', '--epic', EPIC, '--publish', `cp -R "$1" '${directory}'`]);
      const page = join(directory, 'index.html');

      return { ...ran, directory, html: existsSync(page) ? readFileSync(page, 'utf8') : null };
    };
    const files = () => (existsSync(join(root, EPIC, 'acted')) ? readdirSync(join(root, EPIC, 'acted')).sort() : []);
    try {
      await run({ root, log, add, rule, digest, files, acted: join(root, EPIC, 'acted') });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
}

const line = (fields = {}) => ({
  type: 'line', at: 1000, session: 'one', kind: 'naming', did: 'Kept it', why: 'Short', other: 'Long', undo: 'Revert', ref: '#1', visible: false, ...fields,
});
const stop = (fields = {}) => ({
  type: 'stop', uid: 'u1', event: 'raised', at: 1000, session: 'one', decision: 'D1', raisedAt: 1000, stop: 'c', because: 'It sends a message.', page: null,
  title: 'Send it', recommendation: 'D1a (Yes)', ruling: null, ...fields,
});
const entry = (record, isRetry = false) => ({ key: 'k', epic: EPIC, record, isRetry });
const refusalOf = async (root, record, isRetry = false) => (await writeEntries(root, [entry(record, isRetry)]))[0].refusal;
const longAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const numbersIn = html => [...html.matchAll(/<article id="(L\d+)"/g)].map(([, id]) => id);

test('add writes one file and says when the epic is new', withRoot(async ({ add, files }) => {
  const first = await add();
  assert.deepEqual([first.code, first.stdout], [0, 'Logged in shop/previews (a new directory: check the name).']);
  assert.equal((await add({ did: 'Second' })).stdout, 'Logged in shop/previews.');
  assert.equal(files().length, 2);
  assert.match(files()[0], /^line-[0-9a-f]{16}\.json$/);
}));

test('add refuses a missing or a wrong field, and writes nothing', withRoot(async ({ root, log, add }) => {
  for (const field of ['did', 'why', 'other', 'undo', 'ref']) {
    const { code, stderr } = await add({ [field]: null });
    assert.deepEqual([code, stderr], [2, 'a log line needs ' + field + '.']);
  }
  const cases = [
    [{ kind: 'colour' }, /^kind must be one of gate, /],
    [{ visible: undefined }, /^visible must be true or false/],
    [{ visible: 'yes' }, /^visible must be true or false/],
    [{ visible: true }, /^a visible line needs screenshot/],
    [{ visible: true, screenshot: '/nowhere.png' }, /^screenshot: \/nowhere\.png is not a file/],
    [{ visible: true, screenshot: CLI }, /is not a PNG or a JPEG/],
    [{ visible: true, screenshot: '/x.png', noScreenshot: 'Words only' }, /^a visible line needs screenshot/],
    [{ visible: true, noScreenshot: 'x'.repeat(1001) }, /^noScreenshot has at most 1000 characters/],
    [{ noScreenshot: 'Words only' }, /go with visible: true/],
    [{ alarm: 'loud' }, /^alarm must be one of/],
    [{ why: ' ' }, /^a log line needs why\.$/],
    [{ did: 'x'.repeat(1001) }, /^did has at most 1000 characters/],
    [{ epic: null }, /^epic is the directory/],
    [{ epic: 'shop' }, /^epic is the directory/],
    [{ epic: '../shop/x' }, /^epic is the directory/],
    [{ epic: '/shop/x' }, /^epic is the directory/],
  ];
  for (const [fields, expected] of cases) {
    const { code, stderr } = await add(fields);
    assert.equal(code, 2, JSON.stringify(fields));
    assert.match(stderr, expected);
  }
  assert.equal((await log(['remove'])).code, 2);
  const inputs = [
    ['', /^Give the fields on stdin/],
    ['{ "did": "x" }', /^"\{ "did": "x" \}" does not start with a field/],
    ['did: One\nand more', /^"and more" does not start with a field/],
    ['did: One\nscreenshots: /x.png', /^"screenshots: \/x\.png" does not start with a field/],
    ['did: One\ndid: Two', /^did is given twice/],
  ];
  for (const [stdin, expected] of inputs) {
    const { code, stderr } = await log(['add', '--epic', EPIC], { stdin });
    assert.equal(code, 2);
    assert.match(stderr, expected);
    assert.match(stderr, /<<'EOF'/);
  }
  assert.equal((await log(['add', '--epic', EPIC, '--did', 'x'])).code, 2);
  assert.match((await log(['digest', '--epic', EPIC])).stderr, /^digest needs --publish/);
  assert.deepEqual(readdirSync(root), ['.agent-share-ready']);
}));

test('without the marker each command ends at once with 75 and makes nothing', withRoot(async ({ root, log, add, digest }) => {
  rmSync(join(root, '.agent-share-ready'));
  const started = Date.now();
  const ran = [await add(), await digest(), await log(['show', '--epic', EPIC, 'L1']), await log(['write'], { stdin: JSON.stringify({ entries: [entry(line())] }) })];
  assert.deepEqual(ran.map(({ code }) => code), [75, 75, 75, 75]);
  assert.match(ran[0].stderr, /log again later/);
  assert.ok(Date.now() - started < 10_000);
  assert.deepEqual(readdirSync(root), []);
}));

test('a share that does not answer ends the command with 75', withRoot(async ({ add, log, acted }) => {
  await add();
  mkdirSync(join(acted, 'numbers'));
  execFileSync('mkfifo', [join(acted, 'numbers', '1')]);
  const { code, stderr } = await log(['show', '--epic', EPIC, 'L1'], { env: { DECISIONS_LOG_TIMEOUT_MS: '400' } });
  assert.equal(code, SHARE_MISSING_EXIT);
  assert.match(stderr, /did not answer in 0\.4 seconds/);
}));

test('50 writers at once lose no line, and leave no temporary file', withRoot(async ({ add, files, digest }) => {
  const ran = await Promise.all(Array.from({ length: 50 }, (_, index) => add({ did: 'Line ' + index })));
  assert.ok(ran.every(({ code }) => code === 0));
  assert.equal(files().length, 50);
  const { html } = await digest();
  assert.equal(new Set(numbersIn(html)).size, 50);
}));

test('a retry gives the same file, and another session its own', withRoot(async ({ root, files }) => {
  await writeEntries(root, [entry(line())]);
  await writeEntries(root, [entry(line({ at: 9000 }), true)]);
  assert.equal(files().length, 1);
  assert.equal((await readEpic(root, EPIC)).lines[0].at, 1000);
  await writeEntries(root, [entry(line({ session: 'two' }))]);
  assert.equal(files().length, 2);
}));

test('a stop closes by its uid, and two stops with one ID stay two', withRoot(async ({ root, digest }) => {
  await writeEntries(root, [entry(stop()), entry(stop({ uid: 'u2', session: 'two', title: 'Send another' }))]);
  await writeEntries(root, [entry(stop({ event: 'ruled', at: 2000, ruling: 'D1a' }))]);
  const { html } = await digest();
  assert.match(html, /Open stops \(1\)[^]*Send another/);
  assert.doesNotMatch(html, /Send it/);
  assert.match(html, /Outward message 2/);
}));

test('the shell runs nothing that is in the text of a line', withRoot(async ({ root, log }) => {
  const command = [
    "'" + CLI + "' add --epic " + EPIC + " <<'EOF'",
    'kind: naming', 'visible: false', 'why: $HOME', 'other: $(touch ' + join(root, 'one') + ')', "ref: it's: here",
    'did: Kept "it"', '', '  undo: Run `touch ' + join(root, 'two') + '`',
    'EOF',
  ].join('\n');
  execFileSync('/bin/sh', ['-c', command], { env: { ...process.env, DECISIONS_LOG_ROOT: root } });
  const [stored] = (await readEpic(root, EPIC)).lines;
  assert.deepEqual([stored.why, stored.ref, stored.did, stored.undo], ['$HOME', "it's: here", 'Kept "it"', 'Run `touch ' + join(root, 'two') + '`']);
  assert.ok(!existsSync(join(root, 'one')) && !existsSync(join(root, 'two')));
}));

test('an entry that can never be written is refused, and does not stop the others', withRoot(async ({ root }) => {
  const picture = join(root, 'locked.png');
  writeFileSync(picture, PNG);
  chmodSync(picture, 0);
  mkdirSync(join(root, 'shop'));
  writeFileSync(join(root, 'shop', 'plan.md'), '');
  const inEpic = epic => ({ ...entry(line()), epic });
  const outcomes = await writeEntries(root, [
    entry(line({ visible: true, screenshot: picture })),
    inEpic('shop/plan.md'),
    inEpic('shop/' + 'x'.repeat(300)),
    entry(line({ did: 'Good' })),
  ]);
  const expected = [/cannot be read \(EACCES\)/, /^shop\/plan\.md cannot be a directory/, /cannot be a directory of the log \(ENAMETOOLONG\)/];
  for (const [index, reason] of expected.entries()) assert.match(outcomes[index].refusal, reason);
  assert.deepEqual(outcomes.map(({ problem }) => problem), [null, null, null, null]);
  assert.deepEqual(outcomes.map(({ isWrongEpic }) => isWrongEpic), [false, true, true, false]);
  assert.equal(outcomes[3].refusal, null);
  assert.equal(await refusalOf(root, line({ visible: true, screenshot: picture, did: 'Kept' }), true), null);
  assert.deepEqual((await readEpic(root, EPIC)).lines.map(({ did }) => did).sort(), ['Good', 'Kept']);
}));

test('an entry that fails for now is a problem, and does not stop the others', withRoot(async ({ root }) => {
  mkdirSync(join(root, 'shop', 'locked'), { recursive: true });
  chmodSync(join(root, 'shop', 'locked'), 0o500);
  const outcomes = await writeEntries(root, [{ ...entry(line()), epic: 'shop/locked' }, entry(line())]);
  assert.match(outcomes[0].problem, /EACCES/);
  assert.equal(outcomes[0].refusal, null);
  assert.deepEqual([outcomes[1].problem, outcomes[1].refusal], [null, null]);
}));

test('the page has look lines first, then visible, gate and product lines, then the other kinds', withRoot(async ({ root, digest }) => {
  const kinds = ['naming', 'database', 'merge', 'eval', 'other', 'architecture', 'process', 'scope', 'product-ux', 'gate'];
  await writeEntries(root, kinds.map((kind, index) => entry(line({ kind, did: 'A ' + kind, at: index + 1 }))));
  await writeEntries(root, [
    entry(line({ kind: 'gate', did: 'Newer gate', at: 50 })),
    entry(line({ visible: true, noScreenshot: 'Words of a message', did: 'Visible naming' })),
    entry(line({ alarm: 'waiver', did: 'Used a waiver' })),
    entry(stop()),
  ]);
  const { html, stdout } = await digest();
  const order = [...html.matchAll(/<h2>([^<]+)|<strong>([^<]+)/g)].map(([, heading, did]) => heading ?? did);
  assert.deepEqual(order, [
    'Look (1)', 'Used a waiver',
    'Most likely to change (4)', 'Visible naming', 'Newer gate', 'A gate', 'A product-ux',
    'Routine (8)', 'A scope', 'A process', 'A architecture', 'A other', 'A eval', 'A merge', 'A database', 'A naming',
    'Open stops (1)', 'Send it',
  ]);
  assert.deepEqual(numbersIn(html), Array.from({ length: 13 }, (_, index) => 'L' + (index + 1)));
  assert.match(html, /Raised in this epic: Stop \(c\) Outward message 1/);
  assert.match(html, /No screenshot: Words of a message/);
  assert.match(stdout, /^New lines: 13\. Look: 1\. Red: 1\. Open stops: 1\.$/m);
  assert.match(stdout, /^Red L1: Used a waiver$/m);
  assert.match(stdout, /^Published\.$/m);
}));

test('a line stays new until a publish succeeds, and keeps its number', withRoot(async ({ add, digest, log, acted, root }) => {
  await add({ did: 'First' });
  const failed = await log(['digest', '--epic', EPIC, '--publish', 'exit 3']);
  assert.equal(failed.code, 1);
  assert.equal(failed.stderr, 'The publish command ended with 3. The lines stay new. Run digest again later.');
  await add({ did: 'Second' });
  const first = await digest();
  assert.match(first.stdout, /^Digest 1 [^]*New lines: 2\./);
  assert.match(first.html, /<article id="L1"[^]*First/);
  await add({ did: 'Third' });
  const second = await digest();
  assert.match(second.stdout, /^Digest 2 [^]*New lines: 1\./);
  assert.match(second.html, /<h2>Routine \(1\)<\/h2><article id="L3">/);
  assert.match(second.html, /<details><summary>Digest 1 · [^<]* · 2 lines<\/summary><article id="L[12]">/);
  const called = join(root, 'called');
  const quiet = await log(['digest', '--epic', EPIC, '--publish', `touch '${called}'`]);
  assert.match(quiet.stdout, /^Nothing changed in shop\/previews since digest 2, .*No page was built\.$/);
  assert.ok(!existsSync(called));
  assert.equal(readdirSync(join(acted, 'digests')).filter(name => /^\d+$/.test(name)).length, 3);
}));

test('a digest waits for no other: a second one ends at once while the first publishes', withRoot(async ({ add, log, digest, root }) => {
  await add();
  const [flag, go] = [join(root, 'started'), join(root, 'go')];
  const first = log(['digest', '--epic', EPIC, '--publish', `touch '${flag}'; until [ -e '${go}' ]; do sleep 0.05; done`]);
  while (!existsSync(flag)) await new Promise(resolve => setTimeout(resolve, 20));
  const second = await digest();
  assert.equal(second.code, 1);
  assert.equal(second.stderr, 'Another digest of shop/previews is running. If it stopped, a new one can start in 15 minutes. Run digest again later.');
  assert.equal(second.html, null);
  writeFileSync(go, '');
  assert.equal((await first).code, 0);
  assert.match((await digest()).stdout, /^Nothing changed/);
}));

test('digests that start together publish once, and give each line one number', withRoot(async ({ add, digest, acted }) => {
  await Promise.all(Array.from({ length: 12 }, (_, index) => add({ did: 'Line ' + index })));
  const ran = await Promise.all([digest(), digest(), digest()]);
  const pages = ran.flatMap(({ html }) => (html === null ? [] : [html]));
  assert.equal(pages.length, 1);
  assert.deepEqual(numbersIn(pages[0]), Array.from({ length: 12 }, (_, index) => 'L' + (index + 1)));
  assert.equal(readdirSync(join(acted, 'numbers')).length, 12);
}));

test('a digest that stopped is taken over, and its late end does not mark its lines', withRoot(async ({ root, add, digest, acted }) => {
  await add({ did: 'First' });
  const { number } = await startRun(root, EPIC);
  const now = Date.now;
  try {
    // The clock of this machine does not decide.
    Date.now = () => now() + 24 * 60 * 60 * 1000;
    assert.ok((await startRun(root, EPIC)).freeInMs > 0);
  } finally {
    Date.now = now;
  }
  const old = await readEpic(root, EPIC);
  utimesSync(join(acted, 'digests', String(number)), longAgo, longAgo);
  await add({ did: 'Second' });
  assert.match((await digest()).stdout, /New lines: 2\./);
  const lines = old.lines.map(({ id }) => id);
  assert.equal(await endRun(root, EPIC, number, { outcome: 'published', lines, rulings: [], state: stateHash(old) }), false);
  const after = await digest();
  assert.match(after.stdout, /^Digest 2 [^]*New lines: 0\./);
  assert.match(after.html, /Digest 1 · [^<]* · 2 lines/);
  assert.match((await digest()).stdout, /^Nothing changed/);
}));

test('a publish past its time limit is ended with its children', withRoot(async ({ add, log, root }) => {
  await add();
  const [late, where] = [join(root, 'late'), join(root, 'where')];
  const publish = `printf '%s' "$1" > '${where}'; (sleep 8; touch '${late}') & wait`;
  const { code, stderr } = await log(['digest', '--epic', EPIC, '--publish', publish], { env: { DECISIONS_LOG_TIMEOUT_MS: '500' } });
  assert.equal(code, 1);
  assert.match(stderr, /^The publish command ended with SIGKILL\. The lines stay new\./);
  assert.ok(!existsSync(readFileSync(where, 'utf8')));
  await wait(3000);
  assert.ok(!existsSync(late));
}));

test('a signal ends the publish with its children, and the next digest runs at once', withRoot(async ({ add, log, digest, root }) => {
  await add();
  const [started, late] = [join(root, 'started'), join(root, 'late')];
  let command;
  const publish = `(sleep 1; touch '${late}') & touch '${started}'; wait`;
  const ran = log(['digest', '--epic', EPIC, '--publish', publish], { onStart: child => (command = child) });
  while (!existsSync(started)) await wait(20);
  command.kill('SIGTERM');
  assert.match((await ran).stderr, /^The publish command ended with SIGKILL/);
  await wait(1200);
  assert.ok(!existsSync(late));
  assert.match((await digest()).stdout, /^Digest 1 [^]*New lines: 1\./);
}));

// Opens the pipe for a write, or gives null while no process reads it. The reader waits until this one closes.
function writerOf(pipe) {
  try {
    return openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK);
  } catch {
    return null;
  }
}

async function reached(pipe) {
  for (;;) {
    const writer = writerOf(pipe);
    if (writer !== null) return writer;
    await wait(10);
  }
}

// The command waits at a pipe among the number files until someone writes to it.
function pipeIn(acted) {
  mkdirSync(join(acted, 'numbers'), { recursive: true });
  const pipe = join(acted, 'numbers', '99');
  execFileSync('mkfifo', [pipe]);

  return pipe;
}

test('a signal in the build stops the digest before its publish, and the next digest runs at once', withRoot(async ({ add, log, digest, acted, root }) => {
  await add();
  const pipe = pipeIn(acted);
  const published = join(root, 'published');
  let [command, isDone] = [null, false];
  const ran = log(['digest', '--epic', EPIC, '--publish', `touch '${published}'`], { onStart: child => (command = child) });
  ran.then(() => (isDone = true));
  const writer = await reached(pipe);
  command.kill('SIGTERM');
  closeSync(writer);
  while (!isDone) {
    const next = writerOf(pipe);
    if (next !== null) closeSync(next);
    await wait(10);
  }
  assert.equal((await ran).stderr, 'The publish command did not start: a signal stopped the digest. The lines stay new. Run digest again later.');
  assert.ok(!existsSync(published));
  rmSync(pipe);
  assert.match((await digest()).stdout, /^Digest 1 [^]*New lines: 1\./);
}));

test('a digest that read the epic before another one published it builds no second page', withRoot(async ({ add, log, digest, acted, root }) => {
  await add();
  const pipe = pipeIn(acted);
  const [aside, published] = [join(root, 'pipe'), join(root, 'published')];
  linkSync(pipe, aside);
  const ran = log(['digest', '--epic', EPIC, '--publish', `touch '${published}'`]);
  const writer = await reached(aside);
  rmSync(pipe);
  assert.equal((await digest()).code, 0);
  closeSync(writer);
  assert.match((await ran).stdout, /^Nothing changed/);
  assert.ok(!existsSync(published));
  assert.equal((await readEpic(root, EPIC)).runs.at(-1).end.outcome, 'unchanged');
}));

test('a digest that fails in its build does not hold the epic', withRoot(async ({ add, log, digest, root }) => {
  await add();
  const failed = await log(['digest', '--epic', EPIC, '--publish', 'true'], { env: { TMPDIR: join(root, 'none') } });
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /ENOENT/);
  assert.match((await digest()).stdout, /^Digest 1 [^]*New lines: 1\./);
}));

test('an empty epic makes no page', withRoot(async ({ digest, root }) => {
  assert.equal((await digest()).stdout, 'shop/previews has no line and no stop. No page was built.');
  assert.deepEqual(readdirSync(root), ['.agent-share-ready']);
}));

test('a number file that is empty is passed over, and takes no ruling', withRoot(async ({ add, acted, digest, rule }) => {
  await add();
  mkdirSync(join(acted, 'numbers'));
  writeFileSync(join(acted, 'numbers', '1'), '');
  assert.deepEqual(numbersIn((await digest()).html), ['L2']);
  assert.match((await rule('L1', 'undo it')).stderr, /^L1 is not a line/);
  assert.equal((await rule('L2', 'undo it')).code, 0);
}));

test('a ruling strikes the line through and brings a new page', withRoot(async ({ add, rule, digest, log }) => {
  await add();
  await digest();
  assert.match((await rule('L9', 'undo it')).stderr, /^L9 is not a line of shop\/previews/);
  assert.match((await rule('L1', ' \n')).stderr, /^Give what the person said on stdin/);
  assert.equal((await rule('first', 'x')).code, 2);
  assert.equal((await rule('l1', 'undo it: "all"\nof it\n')).stdout, 'Recorded the ruling on L1.');
  const { html } = await digest();
  assert.match(html, /<details open><summary>Digest 1 · [^<]* · 1 changed by you<\/summary><article id="L1" class="changed">[^]*<s><strong>Kept the label<\/strong><\/s><br><em>Changed by you:<\/em> undo it/);
  const shown = await log(['show', '--epic', EPIC, 'L1', 'L7']);
  assert.match(shown.stdout, /^L1 \[naming\] Kept the label\n[^]*Changed by the person: undo it: "all"\nof it\n\nL7 is not a line of shop\/previews\.$/);
}));

test('a stop leaves the page when it is ruled, and a stop alone brings a new page', withRoot(async ({ root, digest }) => {
  await writeEntries(root, [entry(stop())]);
  assert.match((await digest()).html, /Open stops \(1\)/);
  await writeEntries(root, [entry(stop({ event: 'updated', at: 2000, title: 'Send it today' }))]);
  assert.match((await digest()).html, /Send it today/);
  await writeEntries(root, [entry(stop({ event: 'ruled', at: 3000, ruling: 'D1a' }))]);
  const { html } = await digest();
  assert.doesNotMatch(html, /Open stops/);
  assert.match(html, /Outward message 1/);
}));

test('the order of the events of a stop decides, not the clock', withRoot(async ({ root }) => {
  await writeEntries(root, [
    entry(stop()),
    entry(stop({ event: 'updated', at: 900 })),
    entry(stop({ event: 'ruled', at: 1000, ruling: 'D1a' })),
    entry(stop({ uid: 'u2', event: 'withdrawn', at: 500 })),
    entry(stop({ uid: 'u2' })),
    entry(stop({ uid: 'u3' })),
    entry(stop({ uid: 'u3', event: 'updated', at: 1000 })),
  ]);
  const events = currentStops((await readEpic(root, EPIC)).stops).map(({ uid, event }) => uid + ' ' + event);
  assert.deepEqual(events.sort(), ['u1 ruled', 'u2 withdrawn', 'u3 updated']);
}));

test('a stop that opens and closes between two digests brings a new page, and a digest with no line makes no fold', withRoot(async ({ root, digest }) => {
  await writeEntries(root, [entry(stop())]);
  await digest();
  await writeEntries(root, [entry(stop({ uid: 'u2' })), entry(stop({ uid: 'u2', event: 'withdrawn', at: 2000 }))]);
  const { html } = await digest();
  assert.match(html, /Outward message 2/);
  assert.doesNotMatch(html, /<details/);
}));

const check = (uid, fields = {}) => stop({ uid, session: uid, stop: 'direction', page: 'https://example.com', ...fields });

test('an epic gets one direction check, from any session or machine', withRoot(async ({ root }) => {
  const sessions = ['one', 'two', 'three', 'four'];
  const claims = await Promise.all(sessions.map(uid => refusalOf(root, check(uid))));
  assert.equal(claims.filter(refusal => refusal === null).length, 1);
  const holder = sessions[claims.indexOf(null)];
  assert.equal(await refusalOf(root, check(holder)), null);
  assert.match(await refusalOf(root, check('five')), new RegExp('^D1 of ' + holder + ' is the direction check of this epic'));
  assert.match(await refusalOf(root, check('five'), true), /is the direction check of this epic/);
  assert.match(await refusalOf(root, check('five', { event: 'updated', at: 2000 })), /is the direction check of this epic/);
}));

test('a direction check that was withdrawn makes way for one other, and a ruled one never does', withRoot(async ({ root }) => {
  await writeEntries(root, [entry(check('one')), entry(check('one', { event: 'withdrawn', at: 2000 }))]);
  const claims = await Promise.all(['two', 'three', 'four'].map(uid => refusalOf(root, check(uid))));
  assert.equal(claims.filter(refusal => refusal === null).length, 1);
  const holder = ['two', 'three', 'four'][claims.indexOf(null)];
  await writeEntries(root, [entry(check(holder, { event: 'ruled', at: 3000, ruling: 'Yes' })), entry(check(holder, { event: 'withdrawn', at: 4000 }))]);
  assert.match(await refusalOf(root, check('five')), new RegExp('^D1 of ' + holder));
}));

test('a picture is copied to the log and to the page, also when the picture is gone later', withRoot(async ({ root, add, digest }) => {
  const picture = join(root, 'shot.png');
  writeFileSync(picture, PNG);
  assert.equal((await add({ visible: true, screenshot: picture })).code, 0);
  rmSync(picture);
  const { html, directory } = await digest();
  const [, shot] = /<img src="shots\/([0-9a-f]+\.png)" alt="Screenshot of L1"/.exec(html);
  assert.deepEqual(readFileSync(join(directory, 'shots', shot)), PNG);
  const kept = line({ visible: true, screenshot: picture, did: 'Kept while away' });
  assert.match(await refusalOf(root, kept), /is not a file/);
  assert.equal(await refusalOf(root, kept, true), null);
  assert.match((await digest()).html, /The picture was gone when the share came back/);
}));

test('a page has the pictures of the new and the changed lines only', withRoot(async ({ root, add, rule, digest }) => {
  const picture = join(root, 'shot.png');
  writeFileSync(picture, PNG);
  const addVisible = did => add({ did, visible: true, screenshot: picture });
  const pictures = ({ html, directory }) => [
    [...html.matchAll(/alt="Screenshot of (L\d+)"/g)].map(([, id]) => id).sort(),
    readdirSync(join(directory, 'shots')).length,
  ];
  await addVisible('First');
  await addVisible('Second');
  assert.deepEqual(pictures(await digest()), [['L1', 'L2'], 2]);
  await addVisible('Third');
  assert.deepEqual(pictures(await digest()), [['L3'], 1]);
  await rule('L2', 'undo it');
  await addVisible('Fourth');
  assert.deepEqual(pictures(await digest()), [['L2', 'L4'], 2]);
}));

test('a JPEG is a picture, and one above 10 MB is refused', withRoot(async ({ root, add, digest }) => {
  const picture = join(root, 'shot');
  writeFileSync(picture, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  assert.equal((await add({ visible: true, screenshot: picture })).code, 0);
  assert.match((await digest()).html, /<img src="shots\/[0-9a-f]{16}\.jpg"/);
  truncateSync(picture, 10 * 1024 * 1024 + 1);
  assert.equal(await refusalOf(root, line({ visible: true, screenshot: picture })), 'screenshot: the picture is larger than 10 MB.');
}));

test('write takes no epic outside the root and no record that add refuses', withRoot(async ({ root, log }) => {
  const outside = basename(root) + '-escaped';
  const records = [
    [{ epic: '../' + outside }, /^epic is the directory/],
    [{ epic: 'shop/../../' + outside }, /^epic is the directory/],
    [{ record: line({ kind: '../x' }) }, /^kind must be one of/],
    [{ record: { ...line(), type: '../x' } }, /^type must be/],
    [{ record: { type: 'ruling', at: 1, session: 'one', line: '../L1', ruling: 'x' } }, /^line must be an ID/],
    [{ record: stop({ page: 123 }) }, /^page must be a URL/],
    [{ record: stop({ because: 'x'.repeat(1001) }) }, /^because has at most/],
    [{ record: null }, /^a record is an object/],
  ];
  const entries = records.map(([fields], index) => ({ ...entry(line()), ...fields, key: String(index) }));
  const { code, stdout } = await log(['write'], { stdin: JSON.stringify({ entries }) });
  assert.equal(code, 0);
  for (const [index, { refusal }] of JSON.parse(stdout).entries()) assert.match(refusal, records[index][1]);
  assert.ok(!existsSync(join(root, '..', outside)));
  assert.deepEqual(readdirSync(root), ['.agent-share-ready']);
}));

test('a record of the share that a page cannot show is named, and copies no file', withRoot(async ({ root, add, acted, digest }) => {
  await add({ did: 'Good' });
  const [good] = (await readEpic(root, EPIC)).lines;
  const store = (type, id, fields) => writeFileSync(join(acted, type + '-' + id + '.json'), JSON.stringify({ ...fields, id }));
  writeFileSync(join(acted, 'secret.json'), 'x');
  store('line', '0000000000000001', { ...good, visible: true, shot: '../secret.json' });
  store('line', '0000000000000002', { ...good, visible: true, shot: '0000000000000002.png/../../secret.json' });
  store('line', '0000000000000003', { ...good, at: 1e300 });
  store('stop', '0000000000000004', stop({ page: 123 }));
  store('stop', '0000000000000005', stop({ title: 'x'.repeat(201) }));
  store('ruling', '0000000000000006', { type: 'ruling', at: 1, session: 'one', line: 'L1', ruling: 7 });
  const { html, directory, code } = await digest();
  assert.equal(code, 0);
  assert.deepEqual(numbersIn(html), ['L1']);
  assert.match(html, /Not readable: line-0000000000000001\.json, [^<]*, stop-0000000000000005\.json</);
  assert.deepEqual(readdirSync(directory).sort(), ['index.html', 'shots']);
  assert.deepEqual(readdirSync(join(directory, 'shots')), []);
}));

test('help prints the usage', withRoot(async ({ log }) => {
  for (const args of [['--help'], ['add', '--help'], ['digest', '-h']]) {
    const { code, stdout } = await log(args);
    assert.equal(code, 0);
    assert.match(stdout, /^usage:\n {2}decisions-log add/);
  }
  assert.match((await log(['add'])).stderr, /^usage:/);
}));

test('the text of a line cannot add markup', withRoot(async ({ root, digest }) => {
  const bad = '<script>alert("x")</script>&\'';
  await writeEntries(root, [
    entry(line({ did: bad, why: bad, other: bad, undo: bad, ref: 'https://example.com/"><script>', session: bad })),
    entry(stop({ title: bad, because: bad, recommendation: bad, session: bad })),
  ]);
  const { html } = await digest();
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/);
}));

test('a damaged file and a temporary file do not stop the page', withRoot(async ({ add, acted, digest }) => {
  await add();
  writeFileSync(join(acted, 'line-00000000deadbeef.json'), '{"type":"li');
  writeFileSync(join(acted, '.tmp-line-0000.json-1-ab'), '{');
  writeFileSync(join(acted, '.DS_Store'), 'x');
  const { html } = await digest();
  assert.deepEqual(numbersIn(html), ['L1']);
  assert.match(html, /Not readable: line-00000000deadbeef\.json</);
}));

test('write answers each entry in order', withRoot(async ({ log }) => {
  const entries = [entry(line()), { ...entry(line({ visible: true, screenshot: '/nowhere.png' })), key: 'j' }];
  const { stdout } = await log(['write'], { stdin: JSON.stringify({ entries }) });
  assert.deepEqual(JSON.parse(stdout), [
    { key: 'k', refusal: null, problem: null, isNewEpic: true, isWrongEpic: false, lineId: null },
    { key: 'j', refusal: 'screenshot: /nowhere.png is not a file.', problem: null, isNewEpic: false, isWrongEpic: false, lineId: null },
  ]);
}));

test('parseLine keeps only the fields of a line, and a line ID is L and a number', () => {
  const { type: _type, at, session, ...fields } = line();
  assert.deepEqual(parseLine({ ...fields, did: ' Kept it ', colour: 'red' }, { at, session }), line());
  assert.deepEqual(['l14', ' L014 ', '14', 'D14', 'L1x'].map(parseLineId), ['L14', 'L14', null, null, null]);
});

test('a line in the format before 0.6.0, which has no look, is read as it is', withRoot(async ({ root, files }) => {
  const formats = [{}, { visible: true, noScreenshot: 'Words only' }, { alarm: 'drift' }];
  for (const [index, fields] of formats.entries()) {
    const { type: _type, at, session, ...given } = line({ did: 'Kept ' + index, ...fields });
    const parsed = parseLine(given, { at, session });
    assert.deepEqual(parsed, line({ did: 'Kept ' + index, ...fields }));
    assert.equal(isLook(parsed), 'alarm' in fields);
    await writeEntries(root, [entry(parsed)]);
  }
  assert.equal(files().filter(name => name.startsWith('line-')).length, 3);
  const { lines, damaged } = await readEpic(root, EPIC);
  assert.deepEqual(damaged, []);
  assert.deepEqual(lines.map(({ id: _id, ...fields }) => fields).sort((left, right) => (left.did < right.did ? -1 : 1)),
    formats.map((fields, index) => line({ did: 'Kept ' + index, ...fields })));
}));

test('a kept ruling on a line that does not exist is refused', withRoot(async ({ root }) => {
  await writeEntries(root, [entry(line())]);
  assert.equal(await refusalOf(root, { type: 'ruling', at: 1, session: 'one', line: 'L99', ruling: 'undo it' }, true), 'L99 is not a line of shop/previews.');
}));

test('a claim with no content goes free after the hold time, not before', withRoot(async ({ root, acted }) => {
  mkdirSync(join(acted, 'directions'), { recursive: true });
  const claim = join(acted, 'directions', '1');
  writeFileSync(claim, '');
  assert.match(await refusalOf(root, check('one')), /^Another decision is the direction check/);
  utimesSync(claim, longAgo, longAgo);
  assert.equal(await refusalOf(root, check('one')), null);
}));

test('a file that cannot be read for now is no damaged file', withRoot(async ({ root, add, acted, digest }) => {
  await writeEntries(root, [entry(check('one')), entry(check('one', { event: 'ruled', at: 2000, ruling: 'Yes' }))]);
  const claim = join(acted, 'directions', '1');
  utimesSync(claim, longAgo, longAgo);
  chmodSync(claim, 0);
  const [second] = await writeEntries(root, [entry(check('two'))]);
  assert.equal(second.refusal, null);
  assert.match(second.problem, /EACCES/);
  await add();
  await digest();
  for (const name of [join('digests', '1-end.json'), readdirSync(acted).find(file => file.startsWith('line-'))]) {
    chmodSync(join(acted, name), 0);
    const { code, stderr } = await digest();
    assert.equal(code, 1);
    assert.match(stderr, /EACCES/);
    chmodSync(join(acted, name), 0o600);
  }
  assert.match((await digest()).stdout, /^Nothing changed/);
}));

test('a picture on the share that is a link or no picture is not on the page', withRoot(async ({ root, acted, digest }) => {
  const [picture, secret] = [join(root, 'shot.png'), join(root, 'secret.png')];
  writeFileSync(picture, PNG);
  writeFileSync(secret, Buffer.concat([PNG, Buffer.from('secret')]));
  await writeEntries(root, ['Link', 'Text', 'Good'].map(did => entry(line({ did, visible: true, screenshot: picture }))));
  const shotOf = Object.fromEntries((await readEpic(root, EPIC)).lines.map(({ did, shot }) => [did, join(acted, 'shots', shot)]));
  rmSync(shotOf.Link);
  symlinkSync(secret, shotOf.Link);
  writeFileSync(shotOf.Text, 'text');
  const { html, stdout, directory } = await digest();
  assert.deepEqual(readdirSync(join(directory, 'shots')), [basename(shotOf.Good)]);
  assert.equal(html.match(/Picture not available/g).length, 2);
  assert.equal(stdout.match(/^The picture of L\d is not available\.$/gm).length, 2);
}));

test('a record that is damaged after a digest is named by the next one', withRoot(async ({ add, acted, digest }) => {
  await add();
  await digest();
  writeFileSync(join(acted, 'line-00000000deadbeef.json'), '{"type":"li');
  assert.match((await digest()).stdout, /^Not readable: line-00000000deadbeef\.json$/m);
  assert.match((await digest()).stdout, /^Nothing changed/);
}));

test('a file with a huge number or a long hold does not stop a digest', withRoot(async ({ add, acted, digest }) => {
  await add();
  for (const name of ['numbers', 'digests']) {
    mkdirSync(join(acted, name));
    writeFileSync(join(acted, name, '9007199254740993'), JSON.stringify({ at: 1, holdMs: 8e15 }));
  }
  assert.deepEqual(numbersIn((await digest()).html), ['L1']);
}));

test('the references of a text are its pull requests and its tickets, each once', () => {
  const text = 'After #34, https://example.com/o/r/pull/12#discussion_r7, some-org/shop.js#56 and ENG-78 (ENG-78, #34). Not UTF-8, &#39;, #19a, a#9 or https://example.com/a/b#9.';
  assert.deepEqual(refsOf(text), ['#34', '#12', '#56', 'ENG-78']);
});

test('open cards are in the order of their times, and those of one time in the order of their IDs', () => {
  const cards = [['D2', 6], ['D10', 5], ['D9', 5]].map(([id, raisedAt]) => ({ id, title: id, holds: '#1', raisedAt }));
  assert.deepEqual(groupOpen(cards, card => card).work.map(({ id }) => id), ['D9', 'D10', 'D2']);
});

const DAY = 24 * 60 * 60 * 1000;
const inEpic = (epic, ...records) => records.map(record => ({ ...entry(record), epic }));
const stopsOf = async (log, ...refs) => {
  const { code, stdout, stderr } = await log(['stops', ...refs]);
  assert.equal(code, 0, stderr);

  return JSON.parse(stdout).sort((left, right) => (left.uid < right.uid ? -1 : 1));
};

test('stops gives the open stops of every epic that name the work, of any age and depth', withRoot(async ({ root, log }) => {
  const old = Date.now() - 8 * DAY;
  await writeEntries(root, [
    ...inEpic('shop/a', stop({ uid: 'a', title: 'Arm #12?', raisedAt: old, at: old })),
    ...inEpic('shop/a/b', stop({ uid: 'b', title: 'Arm it?', holds: '#12', refs: ['#12', 'ENG-10'] })),
    ...inEpic('shop/a/b/c', stop({ uid: 'c', title: 'LIVE: #12 is off' })),
    ...inEpic('shop/a', stop({ uid: 'd', title: 'Arm #13?' })),
    ...inEpic('shop/a', stop({ uid: 'e', title: 'Arm #12?' }), stop({ uid: 'e', event: 'updated', at: 2000, title: 'Arm #13?' })),
    ...inEpic('shop/a', stop({ uid: 'f', title: 'Arm #12?' }), stop({ uid: 'f', event: 'ruled', at: 500, ruling: 'Yes' })),
  ]);
  const found = await stopsOf(log, '#12');
  assert.deepEqual(found.map(({ uid, epic }) => [uid, epic]), [['a', 'shop/a'], ['b', 'shop/a/b'], ['c', 'shop/a/b/c']]);
  assert.deepEqual(found[1], { uid: 'b', id: 'D1', session: 'one', epic: 'shop/a/b', title: 'Arm it?', raisedAt: 1000, refs: ['#12', 'ENG-10'] });
  assert.deepEqual((await stopsOf(log, 'ENG-10', '#99')).map(({ uid }) => uid), ['b']);
  assert.equal((await log(['stops'])).code, 2);
  assert.equal((await log(['stops', '#12', '12'])).code, 2);
}));

test('stops reads the open cards only, and passes over a damaged file and a closed directory', withRoot(async ({ root, log, acted, files }) => {
  const closed = stop({ uid: 'closed', title: 'Arm #12?' });
  await writeEntries(root, [entry(closed), entry({ ...closed, event: 'updated', at: 1500 }), entry({ ...closed, event: 'withdrawn', at: 2000 })]);
  assert.equal(files().length, 3);
  // A read of one of them would give an open stop.
  for (const file of files()) {
    writeFileSync(join(acted, file), JSON.stringify({ id: file.slice(5, -5), ...stop({ uid: 'read', title: 'Arm #12?' }) }));
  }
  await writeEntries(root, [entry(stop({ title: 'Arm #12?' })), entry(line({ ref: '#12' }))]);
  writeFileSync(join(acted, 'stop-0123456789abcdef.json'), '{');
  assert.deepEqual((await stopsOf(log, '#12')).map(({ uid }) => uid), ['u1']);
}));

test('stops passes over what this user cannot read', withRoot(async ({ root, log }) => {
  const other = join(root, 'shop', 'other', 'acted');
  await writeEntries(root, [
    entry(stop({ title: 'Arm #12?' })),
    ...inEpic('shop/other', stop({ uid: 'file', title: 'Arm #12?' })),
    ...inEpic('shop/shut', stop({ uid: 'directory', title: 'Arm #12?' })),
  ]);
  mkdirSync(join(root, 'locked'));
  const locked = [join(root, 'locked'), join(root, 'shop', 'shut', 'acted'), join(other, readdirSync(other)[0])];
  for (const path of locked) chmodSync(path, 0);
  try {
    assert.deepEqual((await stopsOf(log, '#12')).map(({ uid }) => uid), ['u1']);
  } finally {
    for (const path of locked) chmodSync(path, 0o700);
  }
}));

test('a record of version 0.3.0 has a random name and no holds: stops and the digest read it', withRoot(async ({ root, log, acted, digest }) => {
  mkdirSync(acted, { recursive: true });
  const store = (id, record) => writeFileSync(join(acted, 'stop-' + id + '.json'), JSON.stringify({ id, ...record }));
  store('aaaaaaaa0aaaaaaa', stop({ uid: 'open', title: 'Arm #12?' }));
  store('bbbbbbbb2bbbbbbb', stop({ uid: 'odd', title: 'Move #12?' }));
  store('cccccccc0ccccccc', stop({ uid: 'done', title: 'Stop #12?' }));
  store('dddddddd0ddddddd', stop({ uid: 'done', event: 'ruled', at: 2000, title: 'Stop #12?', ruling: 'Yes' }));
  // Raised by this version and closed by the old one.
  await writeEntries(root, [entry(stop({ uid: 'mixed', title: 'Turn #12?' }))]);
  store('eeeeeeee0eeeeeee', stop({ uid: 'mixed', event: 'withdrawn', at: 2000, title: 'Turn #12?' }));
  // Closed by this version, after both versions wrote an opening event.
  store('ffffffff0fffffff', stop({ uid: 'old first', title: 'Drop #12?' }));
  store('0123456701234567', stop({ uid: 'new first', event: 'updated', at: 1500, title: 'Drop #12?' }));
  await writeEntries(root, [
    entry(stop({ uid: 'old first', event: 'updated', at: 1500, title: 'Drop #12?' })),
    entry(stop({ uid: 'old first', event: 'ruled', at: 2000, title: 'Drop #12?', ruling: 'Yes' })),
    entry(stop({ uid: 'new first', title: 'Drop #12?' })),
    entry(stop({ uid: 'new first', event: 'withdrawn', at: 2000, title: 'Drop #12?' })),
  ]);
  assert.deepEqual((await stopsOf(log, '#12')).map(({ uid }) => uid), ['odd', 'open']);
  const { stops } = await readEpic(root, EPIC);
  assert.deepEqual([stops[0].holds, stops[0].refs], [null, []]);
  assert.match((await digest()).html, /Open stops \(2\)/);
}));

test('a stop with a wrong holds is refused, and a reference of an unknown form is left out', withRoot(async ({ root }) => {
  assert.equal(await refusalOf(root, stop({ holds: 3 })), 'holds must be text.');
  await writeEntries(root, [entry(stop({ uid: 'a', refs: ['<b>', '#1', 3] })), entry(stop({ uid: 'b', refs: '#1' }))]);
  const { stops } = await readEpic(root, EPIC);
  assert.deepEqual(stops.sort((left, right) => (left.uid < right.uid ? -1 : 1)).map(({ refs }) => refs), [['#1'], []]);
}));

test('the digest has live stops above every line, then the others in the order of the pane', withRoot(async ({ root, digest }) => {
  const open = (uid, fields) => entry(stop({ uid, decision: 'D' + uid, raisedAt: Number(uid), ...fields }));
  await writeEntries(root, [
    open('1', { title: 'Idle', holds: 'nothing' }),
    open('2', { title: 'Blocked', holds: '#12 <now>' }),
    open('3', { title: 'LIVE: Checks are off', holds: '#13' }),
    open('4', { title: 'From before' }),
    entry(line({ alarm: 'waiver', did: 'Used a waiver' })),
  ]);
  const { html, stdout } = await digest();
  const order = [...html.matchAll(/<h2>([^<]+)|<strong>([^<]+)/g)].map(([, heading, text]) => heading ?? text);
  assert.deepEqual(order, ['Live in production (1)', 'Checks are off', 'Look (1)', 'Used a waiver', 'Open stops (3)', 'Blocked', 'From before', 'Idle']);
  assert.match(html, /<article class="red"><span>D3<\/span><div><b>LIVE:<\/b> <strong>Checks are off/);
  assert.match(html, /Holds: #12 &lt;now&gt;/);
  assert.match(html, /1 live/);
  assert.match(stdout, /Open stops: 4\.\nLive D3: Checks are off\nRed L1: Used a waiver/);
}));

test('a look line that is a question or waits is refused', withRoot(async ({ root, add }) => {
  const cases = [
    [{ look: 'maybe' }, /^look must be true or false\.$/],
    [{ look: true, did: 'Keep the short label?' }, /^did of a look line says what you did: it is not a question\.\nWhere each thing goes:/],
    [{ look: true, did: 'Which label (short or long?)' }, /^did of a look line/],
  ];
  for (const [fields, expected] of cases) {
    const { code, stderr } = await add(fields);
    assert.equal(code, 2, JSON.stringify(fields));
    assert.match(stderr, expected);
  }
  const { type: _type, at, session, ...fields } = line({ look: true });
  assert.match(parseLine({ ...fields, holds: '#12', options: [] }, { at, session }).error, /^a look line has no holds, options: nothing waits on it\./);
  assert.equal(parseLine({ ...fields, did: 'Kept the title "Why?" of the page' }, { at, session }).look, true);
  assert.match(parseLine({ ...fields, look: undefined, alarm: 'drift', did: 'Accept it?' }, { at, session }).error, /^did of an alarm line says/);
  assert.match(parseLine({ ...fields, look: undefined, alarm: 'drift', holds: '#12' }, { at, session }).error, /^an alarm line has no holds:/);
  assert.equal('look' in parseLine({ ...fields, look: false }, { at, session }), false);
  assert.deepEqual(readdirSync(root), ['.agent-share-ready']);
}));

test('a look line has its number at once, and a digest keeps it', withRoot(async ({ root, add, log, rule, digest, acted }) => {
  await add({ did: 'Routine one' });
  assert.equal((await add({ look: true, did: 'Look one' })).stdout, 'Logged in shop/previews as L1, a look line. Do not wait for an answer.');
  const { stdout } = await log(['looks', '--epic', EPIC]);
  const { count, lines: [{ at: _at, session: _session, ...shown }] } = JSON.parse(stdout);
  assert.deepEqual([count, shown], [1, { id: 'L1', did: 'Look one', why: 'Short', other: 'Long', undo: 'Revert #1', ref: '#1' }]);
  assert.match((await log(['show', '--epic', EPIC, 'L1'])).stdout, /^L1 \[naming\] Look one/);
  assert.equal((await rule('L1', 'undo it')).code, 0);
  assert.deepEqual(numbersIn((await digest()).html), ['L1', 'L2']);
  assert.equal(readdirSync(join(acted, 'numbers')).length, 2);
  assert.equal((await writeEntries(root, [entry(line())]))[0].lineId, null);
}));

test('a retry of a look line keeps its number', withRoot(async ({ root, acted }) => {
  const [first] = await writeEntries(root, [entry(line({ look: true }))]);
  const [again] = await writeEntries(root, [entry(line({ look: true, at: 9000 }), true)]);
  assert.deepEqual([first.lineId, again.lineId], ['L1', 'L1']);
  assert.deepEqual(readdirSync(join(acted, 'numbers')), ['1']);
}));

test('a retry finds the number that a writer gave before it stopped, with and without the mark and the line', withRoot(async ({ root, acted, digest }) => {
  const record = line({ look: true });
  await writeEntries(root, [entry(record)]);
  const id = readFileSync(join(acted, 'numbers', '1'), 'utf8');
  const [mark, file] = [join(acted, 'looks', id + '-1'), join(acted, 'line-' + id + '.json')];
  for (const [gone, isRetry] of [[[mark], true], [[mark], false], [[mark, file], true], [[file], false]]) {
    for (const path of gone) rmSync(path);
    assert.equal((await writeEntries(root, [entry(record, isRetry)]))[0].lineId, 'L1');
    assert.deepEqual([existsSync(mark), existsSync(file), readdirSync(join(acted, 'numbers'))], [true, true, ['1']]);
  }
  assert.deepEqual(numbersIn((await digest()).html), ['L1']);
}));

test('a mark that cannot be written leaves no line and stops no ruling', withRoot(async ({ root, add, rule, files, acted }) => {
  await add({ look: true, did: 'One' });
  chmodSync(join(acted, 'looks'), 0o500);
  const before = files().length;
  assert.equal((await add({ look: true, did: 'Two' })).code, 1);
  assert.equal(files().length, before);
  assert.equal((await rule('L1', 'undo it')).code, 0);
  chmodSync(join(acted, 'looks'), 0o700);
  assert.equal((await readEpic(root, EPIC)).rulings.length, 1);
}));

test('an alarm line with a question that an earlier version stored is still readable', withRoot(async ({ root, acted }) => {
  await writeEntries(root, [entry(line({ alarm: 'drift', did: 'Accept this drift?' }))]);
  const { lines, damaged } = await readEpic(root, EPIC);
  assert.deepEqual([lines.length, damaged], [1, []]);
}));

test('a line with two numbers has the lower one on each page, and a ruling on either is a ruling on it', withRoot(async ({ root, rule, log, digest, acted }) => {
  await writeEntries(root, [entry(line({ look: true }))]);
  const id = readFileSync(join(acted, 'numbers', '1'), 'utf8');
  writeFileSync(join(acted, 'numbers', '2'), id);
  writeFileSync(join(acted, 'looks', id + '-2'), '');
  const unread = JSON.parse((await log(['looks', '--epic', EPIC])).stdout);
  assert.deepEqual([unread.count, unread.lines.map(look => look.id)], [1, ['L1']]);
  await writeEntries(root, [entry(line({ look: true, did: 'Later' }))]);
  assert.deepEqual(JSON.parse((await log(['looks', '--epic', EPIC])).stdout).lines.map(look => look.id), ['L3', 'L1']);
  assert.equal((await log(['read', '--epic', EPIC, 'L3'])).code, 0);
  assert.equal((await rule('L2', 'undo it')).code, 0);
  assert.deepEqual(numbersIn((await digest()).html).sort(), ['L1', 'L3']);
  assert.match((await log(['show', '--epic', EPIC, 'L2'])).stdout, /^L1 \[naming\] Kept it\n[^]*Changed by the person: undo it/);
  assert.equal(JSON.parse((await log(['looks', '--epic', EPIC])).stdout).count, 0);
}));

test('50 look lines at once get 50 numbers, and looks gives the newest 30 and the count', withRoot(async ({ root, log }) => {
  const outcomes = await Promise.all(Array.from({ length: 50 }, (_, index) => writeEntries(root, [entry(line({ look: true, did: 'Line ' + index }))])));
  assert.equal(new Set(outcomes.map(([{ lineId }]) => lineId)).size, 50);
  const { count, lines } = JSON.parse((await log(['looks', '--epic', EPIC])).stdout);
  assert.equal(count, 50);
  assert.deepEqual(lines.map(({ id }) => id), Array.from({ length: 30 }, (_, index) => 'L' + (50 - index)));
}));

test('a look line is unread until read or a ruling names it, and an alarm line is one with no flag', withRoot(async ({ add, log, rule }) => {
  const unread = async () => JSON.parse((await log(['looks', '--epic', EPIC])).stdout).lines.map(({ id, alarm }) => [id, alarm]);
  assert.deepEqual(await unread(), []);
  await add({ look: true, did: 'One' });
  await add({ alarm: 'drift', did: 'Two' });
  await add({ look: true, did: 'Three' });
  assert.deepEqual(await unread(), [['L3', undefined], ['L2', 'drift'], ['L1', undefined]]);
  assert.equal((await log(['read', '--epic', EPIC, 'L1'])).stdout, 'Marked L1 as read.');
  assert.equal((await log(['read', '--epic', EPIC, 'L1'])).code, 0);
  assert.equal((await rule('L2', 'fine')).code, 0);
  assert.deepEqual(await unread(), [['L3', undefined]]);
  assert.match((await log(['read', '--epic', EPIC, 'L3', 'L9'])).stderr, /^L9: not a look line of shop\/previews\./);
  assert.deepEqual(await unread(), [['L3', undefined]]);
  assert.match((await log(['read', '--epic', EPIC])).stderr, /^read needs a line ID/);
}));

test('the page counts the look lines of each session, and those with a ruling', withRoot(async ({ root, rule, digest }) => {
  await writeEntries(root, [
    entry(line({ look: true, did: 'Look one', at: 1 })),
    entry(line({ look: true, did: 'Look two', at: 2 })),
    entry(line({ alarm: 'waiver', did: 'Red one', at: 0 })),
    entry(line({ look: true, session: 'two', kind: 'gate', did: 'Look three', at: 3 })),
    entry(line({ session: 'three', kind: 'gate', did: 'A gate' })),
  ]);
  await rule('L1', 'undo it');
  const { html } = await digest();
  const order = [...html.matchAll(/<h2>([^<]+)|<strong>([^<]+)/g)].map(([, heading, did]) => heading ?? did);
  assert.deepEqual(order, ['Look (4)', 'Red one', 'Look three', 'Look two', 'Look one', 'Most likely to change (1)', 'A gate']);
  assert.match(html, /<p>Look lines of this epic: one 3 \(1 with a ruling\) · two 1<\/p>/);
}));

const LEDGER = 'https://example.test/ledger';
const PLAN = 'https://example.test/plan';
const CHOICES = 'https://example.test/choices';
const linkRecord = (name, url, at = 1000) => ({ type: 'link', at, session: 'one', name, url });
const linker = log => ({
  link: (...given) => log(['link', '--epic', EPIC, ...given]),
  links: async () => JSON.parse((await log(['links', '--epic', EPIC])).stdout),
});
const publishWith = (log, command, options) => log(['digest', '--epic', EPIC, '--publish', command], options);

test('a link keeps its place when its URL changes, and goes last when it was removed', withRoot(async ({ log, acted }) => {
  const { link, links } = linker(log);
  assert.deepEqual(await links(), []);
  assert.equal((await link('Ledger', PLAN)).stdout, 'Linked Ledger in shop/previews (a new directory: check the name).');
  await link('Test plan', PLAN);
  assert.equal((await link('ledger', LEDGER)).stdout, 'Linked ledger in shop/previews.');
  assert.deepEqual(await links(), [{ name: 'ledger', url: LEDGER }, { name: 'Test plan', url: PLAN }]);
  await link('ledger', LEDGER);
  assert.equal(readdirSync(join(acted, 'links')).length, 3);
  assert.equal((await link('LEDGER')).stdout, 'Removed the link LEDGER from shop/previews.');
  assert.deepEqual(await links(), [{ name: 'Test plan', url: PLAN }]);
  await link('Ledger', LEDGER);
  assert.deepEqual((await links()).map(({ name }) => name), ['Test plan', 'Ledger']);
}));

test('a link with a wrong name or URL is refused, and so is the removal of an unknown one', withRoot(async ({ root, log }) => {
  const { link } = linker(log);
  const cases = [
    [[], /^name must be text\.$/],
    [['x'.repeat(21), LEDGER], /^name has at most 20 characters\.$/],
    [['Two\nlines', LEDGER], /^name must be one line of plain text\.$/],
    [['Red\u001b[31m', LEDGER], /^name must be one line of plain text\.$/],
    [['Ledger', 'http://example.test/'], /^url must be an https URL/],
    [['Ledger', ''], /^url must be an https URL/],
    [['Ledger', LEDGER + '\u0007x'], /^url must be an https URL/],
    [['Ledger', LEDGER + '/' + 'x'.repeat(2000)], /^url must be an https URL/],
    [['Test', 'plan', PLAN], /^link needs a name, in quotes/],
    [['Ledger'], /^Ledger is not a registered link of shop\/previews\. It has none\.$/],
  ];
  for (const [given, expected] of cases) {
    const { code, stderr } = await link(...given);
    assert.equal(code, 2, JSON.stringify(given));
    assert.match(stderr, expected);
  }
  assert.deepEqual(readdirSync(root), ['.agent-share-ready']);
  await link('Ledger', LEDGER);
  await link('Plan', PLAN);
  await link('Plan');
  assert.match((await link('Plan')).stderr, /^Plan is not a registered link/);
  assert.match((await link('Ledgr')).stderr, /Registered: Ledger\.$/);
  rmSync(join(root, '.agent-share-ready'));
  assert.deepEqual([(await link('Plan', PLAN)).code, (await log(['links', '--epic', EPIC])).code], [75, 75]);
}));

test('30 writers at once lose no link', withRoot(async ({ log }) => {
  const { link, links } = linker(log);
  const names = Array.from({ length: 30 }, (_, index) => 'Page ' + index);
  await Promise.all(names.map(name => link(name, LEDGER)));
  assert.deepEqual((await links()).map(({ name }) => name).sort(), names.toSorted());
}));

test('a kept change that races with a later one does not replace it', withRoot(async ({ root, log }) => {
  for (let index = 0; index < 20; index += 1) {
    const name = 'Page ' + index;
    await Promise.all([refusalOf(root, linkRecord(name, PLAN, 1000), true), refusalOf(root, linkRecord(name, LEDGER, 2000))]);
  }
  assert.ok((await linker(log).links()).every(({ url }) => url === LEDGER));
}));

test('a URL that the engine cannot draw or open is no page URL', () => {
  const page = path => 'https://example.test/' + path;
  for (const url of [page(''), page('é'.repeat(300)), page('?q=%20#top')]) assert.ok(isPageUrl(url), url);
  const bad = [page('é'.repeat(338)), page('x'.repeat(2000)), 'https://[invalid', 'https://<host>/path', 'https://example.test:99999/', 'http://example.test/', page('a\u202eb')];
  for (const url of bad) assert.ok(!isPageUrl(url), url);
});

test('a long line of the output is no URL, also when it comes in parts', withRoot(async ({ add, log }) => {
  await add();
  const script = `const wait = () => new Promise(done => setTimeout(done, 200));
    process.stdout.write('${CHOICES}\\n');
    for (const line of ${JSON.stringify([PLAN + ' '.repeat(3990) + 'text', ' '.repeat(3990) + PLAN])}) { process.stdout.write(line); await wait(); process.stdout.write('\\n'); await wait() }`;
  const { stdout } = await publishWith(log, `'${process.execPath}' --input-type=module -e "$SCRIPT"`, { env: { SCRIPT: script } });
  assert.ok(stdout.endsWith('The recorded URL of the page: ' + CHOICES));
}));

test('a kept change of a link does not replace a later one, and a damaged file is passed over', withRoot(async ({ root, log, acted }) => {
  const { links } = linker(log);
  const write = (record, isRetry) => refusalOf(root, record, isRetry);
  await write(linkRecord('Ledger', LEDGER, 2000));
  await write(linkRecord('Plan', PLAN, 2000));
  assert.equal(await write(linkRecord('Ledger', PLAN, 1000), true), null);
  assert.equal(await write(linkRecord('Plan', null, 1000), true), null);
  assert.equal(await write(linkRecord('Other', null, 1000), true), null);
  await write(linkRecord('Slow', LEDGER, 5000));
  await write(linkRecord('Slow', PLAN, 4000));
  assert.equal(await write(linkRecord('Slow', LEDGER, 5000), true), null);
  assert.equal((await links()).at(-1).url, PLAN);
  await write(linkRecord('Slow', null));
  writeFileSync(join(acted, 'links', '6'), '');
  writeFileSync(join(acted, 'links', '7'), JSON.stringify(linkRecord('Bad', 'javascript:alert(1)')));
  writeFileSync(join(acted, 'links', '8'), JSON.stringify(line()));
  assert.deepEqual(await links(), [{ name: 'Ledger', url: LEDGER }, { name: 'Plan', url: PLAN }]);
  assert.equal(await write(linkRecord('Plan', null, 3000), true), null);
  assert.deepEqual((await links()).map(({ name }) => name), ['Ledger']);
}));

test('a digest records the last URL line of its publish, and the page is a link with its number and its new lines', withRoot(async ({ add, log, rule }) => {
  const { link, links } = linker(log);
  await link('Ledger', LEDGER);
  await add();
  const publish = `echo 'see ${PLAN} there'; echo '${PLAN}'; printf '\\033[32m${CHOICES}\\033[0m\\r\\n'; echo 'http://example.test/'; echo done`;
  const { code, stdout } = await publishWith(log, publish);
  assert.equal(code, 0);
  assert.match(stdout, /^see https:[^]*^done$[^]*^Digest 1 [^]*^Published\.$\nThe recorded URL of the page: https:\/\/example\.test\/choices$/m);
  const [ledger, choices] = await links();
  assert.deepEqual(ledger, { name: 'Ledger', url: LEDGER });
  assert.deepEqual([choices.name, choices.url, choices.digest.number, choices.digest.fresh], ['Choices', CHOICES, 1, 0]);
  assert.ok(Math.abs(Date.now() - choices.digest.at) < 60_000);

  await add({ did: 'Second' });
  await add({ did: 'Third' });
  assert.equal((await links())[1].digest.fresh, 2);
  assert.equal((await publishWith(log, `echo '${PLAN}'; exit 3`)).code, 1);
  assert.deepEqual([(await links())[1].url, (await links())[1].digest.number], [CHOICES, 1]);
  assert.match((await publishWith(log, 'true')).stdout, /the link of the page stays as it was\.$/);
  const [, kept] = await links();
  assert.deepEqual([kept.url, kept.digest.number, kept.digest.fresh], [CHOICES, 2, 0]);

  await rule('L1', 'undo it');
  await publishWith(log, `printf '%s' '${PLAN}'`);
  assert.equal((await links())[1].url, PLAN);
  await link('choices', LEDGER);
  assert.deepEqual((await links())[1], { name: 'choices', url: LEDGER });
  await link('Choices');
  assert.equal((await links())[1].digest.number, 3);
}));

test('the end of a publish does not wait for a process that left its group and holds its output', withRoot(async ({ add, log, root }) => {
  await add();
  const script = join(root, 'leave.mjs');
  writeFileSync(script, `import { spawn } from 'node:child_process';
    spawn('/bin/sleep', ['15'], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] }).unref();
    console.log('${CHOICES}');`);
  const started = Date.now();
  const { code, stdout } = await publishWith(log, `'${process.execPath}' '${script}'`);
  assert.deepEqual([code, stdout.split('\n').at(-1)], [0, 'The recorded URL of the page: ' + CHOICES]);
  assert.ok(Date.now() - started < 12_000);
}));

test('a digest whose caller stops reading still records its end', withRoot(async ({ add, log, root }) => {
  await add();
  const publish = `for i in 1 2 3 4 5 6; do echo '${CHOICES}'; sleep 0.1; done`;
  await publishWith(log, publish, { onStart: child => child.stdout.destroy() });
  assert.equal((await readEpic(root, EPIC)).runs[0].end?.outcome, 'published');
  assert.equal((await linker(log).links())[0].url, CHOICES);
}));

test('a caller that reads slowly gets each byte of the output', withRoot(async ({ add, log }) => {
  await add();
  const publish = `'${process.execPath}' -e 'process.stdout.write("x".repeat(400000) + "\\n${CHOICES}\\n")'`;
  const onStart = child => setTimeout(() => (child.stdout.pause(), setTimeout(() => child.stdout.resume(), 4000)), 0);
  const { code, stdout } = await publishWith(log, publish, { onStart });
  assert.equal(code, 0);
  assert.equal(stdout.split('\n')[0].length, 400_000);
  assert.ok(stdout.endsWith('The recorded URL of the page: ' + CHOICES));
}));

test('the page of a digest counts the digests of an earlier version, and a damaged one is passed over', withRoot(async ({ add, log, acted }) => {
  const { links } = linker(log);
  await add();
  await publishWith(log, 'true');
  await add({ did: 'Second' });
  await publishWith(log, 'true');
  assert.deepEqual(await links(), []);
  await add({ did: 'Third' });
  await publishWith(log, `echo '${CHOICES}'`);
  writeFileSync(join(acted, 'digests', '10-page.json'), JSON.stringify({ url: 'http://example.test/', number: 9, at: 0, shown: 0 }));
  const [{ url, digest }] = await links();
  assert.deepEqual([url, digest.number, digest.fresh], [CHOICES, 3, 0]);
}));
