import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { SHARE_MISSING_EXIT, normaliseLineId, parseLine } from '../plugins/decisions/log/contract.ts';
import { giveNumbers, readEpic, writeEntries } from '../plugins/decisions/log/store.ts';

const PLUGIN = fileURLToPath(new URL('../plugins/decisions/', import.meta.url));
const CLI = join(PLUGIN, 'bin/decisions-log');
const EPIC = 'shop/previews';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function withRoot(run) {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), 'decisions-log-'));
    writeFileSync(join(root, '.agent-share-ready'), '');
    const log = (args, { stdin, env } = {}) =>
      new Promise(resolve => {
        const child = execFile(CLI, args, { env: { ...process.env, DECISIONS_LOG_ROOT: root, ...env } }, (error, stdout, stderr) =>
          resolve({ code: error ? error.code : 0, stdout: stdout.trim(), stderr: stderr.trim() }));
        child.stdin.end(stdin ?? '');
      });
    const add = (fields = {}) => {
      const all = { epic: EPIC, kind: 'naming', did: 'Kept the label', why: 'Short', other: 'Long', undo: 'Revert #1', ref: '#1', visible: 'no', ...fields };

      return log(['add', ...Object.entries(all).filter(([, value]) => value !== null).flatMap(([name, value]) => ['--' + name, value])]);
    };
    const digest = async (...args) => {
      const ran = await log(['digest', '--epic', EPIC, ...args]);
      const directory = / of \S+: (\S+)$/m.exec(ran.stdout)?.[1];
      const build = directory?.split('/').at(-1);
      if (directory) directories.push(directory);

      return { ...ran, directory, build, html: directory ? readFileSync(join(directory, 'index.html'), 'utf8') : null };
    };
    const publish = build => log(['digest', '--epic', EPIC, '--published', build]);
    const files = () => (existsSync(join(root, EPIC, 'acted')) ? readdirSync(join(root, EPIC, 'acted')).sort() : []);
    const directories = [];
    try {
      await run({ root, log, add, digest, publish, files, acted: join(root, EPIC, 'acted') });
    } finally {
      for (const directory of [root, ...directories]) rmSync(directory, { recursive: true, force: true });
    }
  };
}

const line = (fields = {}) => ({
  type: 'line', at: 1000, session: 'one', kind: 'naming', did: 'Kept it', why: 'Short', other: 'Long', undo: 'Revert', ref: '#1', visible: false, ...fields,
});
const stop = (fields = {}) => ({
  type: 'stop', event: 'raised', at: 1000, session: 'one', decision: 'D1', raisedAt: 1000, stop: 'c', because: 'It sends a message.', page: null,
  title: 'Send it', recommendation: 'D1a (Yes)', ruling: null, ...fields,
});
const entry = (record, isRetry = false) => ({ key: 'k', epic: EPIC, record, isRetry });
const refusalOf = async (root, record, host = 'desk', isRetry = false) => (await writeEntries(root, [entry(record, isRetry)], host))[0].refusal;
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
    [{ visible: null }, /^visible must be true or false/],
    [{ visible: 'maybe' }, /^visible must be true or false/],
    [{ visible: 'yes' }, /^a visible line needs screenshot/],
    [{ visible: 'yes', screenshot: '/nowhere.png' }, /^screenshot: \/nowhere\.png is not a file/],
    [{ visible: 'yes', screenshot: CLI }, /is not a PNG or a JPEG/],
    [{ 'no-screenshot': 'Words only' }, /go with visible: true/],
    [{ alarm: 'loud' }, /^alarm must be one of/],
    [{ did: 'x'.repeat(1001) }, /^did has at most 1000 characters/],
    [{ epic: null }, /^epic is the directory/],
    [{ epic: 'shop' }, /^epic is the directory/],
    [{ epic: '../shop/x' }, /^epic is the directory/],
    [{ epic: '/shop/x' }, /^epic is the directory/],
    [{ colour: 'red' }, /colour/],
  ];
  for (const [fields, expected] of cases) {
    const { code, stderr } = await add(fields);
    assert.equal(code, 2, JSON.stringify(fields));
    assert.match(stderr, expected);
  }
  assert.equal((await log(['remove'])).code, 2);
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

test('a retry gives the same file, and another machine or session its own', withRoot(async ({ root, files }) => {
  await writeEntries(root, [entry(line())], 'desk');
  await writeEntries(root, [entry(line({ at: 9000 }), true)], 'desk');
  assert.equal(files().length, 1);
  assert.equal((await readEpic(root, EPIC)).lines[0].at, 1000);
  await writeEntries(root, [entry(line())], 'laptop');
  await writeEntries(root, [entry(line({ session: 'two' }))], 'desk');
  assert.equal(files().length, 3);
}));

test('the page has red lines first, then visible, gate and product lines, then the other kinds', withRoot(async ({ root, digest, publish }) => {
  const kinds = ['naming', 'database', 'merge', 'eval', 'other', 'architecture', 'process', 'scope', 'product-ux', 'gate'];
  await writeEntries(root, kinds.map((kind, index) => entry(line({ kind, did: 'A ' + kind, at: index + 1 }))));
  await writeEntries(root, [
    entry(line({ kind: 'gate', did: 'Newer gate', at: 50 })),
    entry(line({ visible: true, noScreenshot: 'Words of a message', did: 'Visible naming' })),
    entry(line({ alarm: 'waiver', did: 'Used a waiver' })),
    entry(stop()),
  ]);
  const { html, stdout, build } = await digest();
  const order = [...html.matchAll(/<h2>([^<]+)|<strong>([^<]+)/g)].map(([, heading, did]) => heading ?? did);
  assert.deepEqual(order, [
    'Red (1)', 'Used a waiver',
    'Most likely to change (4)', 'Visible naming', 'Newer gate', 'A gate', 'A product-ux',
    'Routine (8)', 'A scope', 'A process', 'A architecture', 'A other', 'A eval', 'A merge', 'A database', 'A naming',
    'Open stops (1)', 'Send it',
  ]);
  assert.deepEqual(numbersIn(html), Array.from({ length: 13 }, (_, index) => 'L' + (index + 1)));
  assert.match(html, /Raised in this epic: Stop \(c\) an outward message 1/);
  assert.match(html, /No screenshot: Words of a message/);
  assert.match(stdout, /^New lines: 13\. Red: 1\. Open stops: 1\.$/m);
  assert.match(stdout, /^Red L1: Used a waiver$/m);
  assert.ok(stdout.includes(build));
  assert.match((await publish(build)).stdout, /^Marked build/);
}));

test('a line stays new until a build that held it is published, and keeps its number', withRoot(async ({ add, digest, publish }) => {
  await add({ did: 'First' });
  const unpublished = await digest();
  await add({ did: 'Second' });
  const second = await digest();
  assert.match(second.stdout, /^Digest 1 /);
  assert.match(second.stdout, /New lines: 2\./);
  assert.match(second.html, /<article id="L1"[^]*First/);
  await publish(unpublished.build);
  const third = await digest();
  assert.match(third.stdout, /^Digest 2 [^]*New lines: 1\./);
  assert.match(third.html, /<h2>Routine \(1\)<\/h2><article id="L2">/);
  assert.match(third.html, /<details><summary>Digest 1 · [^<]* · 1 line<\/summary><article id="L1">/);
  await publish(third.build);
  assert.match((await digest()).stdout, /^Nothing changed in shop\/previews since digest 2, .*publish nothing\.$/);
  assert.equal((await publish('00000000')).code, 2);
  assert.equal((await publish('../../x')).code, 2);
}));

test('an empty epic makes no page', withRoot(async ({ digest, root }) => {
  assert.equal((await digest()).stdout, 'shop/previews has no line and no stop. No page was built.');
  assert.deepEqual(readdirSync(root), ['.agent-share-ready']);
}));

test('digest --publish marks the build only when the publish command succeeds', withRoot(async ({ add, digest, files, root }) => {
  await add();
  const failed = await digest('--publish', 'exit 3');
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /The publish command ended with 3\. The lines of [0-9a-f]{8} stay new/);
  assert.equal(files().filter(name => name.startsWith('published-')).length, 0);
  const copy = join(root, 'copy.html');
  const done = await digest('--publish=cp "$1/index.html" ' + copy);
  assert.match(done.stdout, /Published, and marked as build [0-9a-f]{8}\.$/);
  assert.match(readFileSync(copy, 'utf8'), /Kept the label/);
  const quiet = await digest('--publish', 'touch ' + join(root, 'called'));
  assert.match(quiet.stdout, /^Nothing changed/);
  assert.ok(!existsSync(join(root, 'called')));
}));

test('two digests at once give the same numbers', withRoot(async ({ root, add, digest }) => {
  await Promise.all(Array.from({ length: 12 }, (_, index) => add({ did: 'Line ' + index })));
  const pages = await Promise.all([digest(), digest(), digest()]);
  const numberOf = ({ html }) => Object.fromEntries([...html.matchAll(/<article id="(L\d+)"[^]*?<strong>([^<]+)/g)].map(([, id, did]) => [did, id]));
  assert.equal(new Set(Object.values(numberOf(pages[0]))).size, 12);
  assert.deepEqual(numberOf(pages[1]), numberOf(pages[0]));
  assert.deepEqual(numberOf(pages[2]), numberOf(pages[0]));
  const ids = (await readEpic(root, EPIC)).lines.map(({ id }) => id);
  assert.equal((await giveNumbers(root, EPIC, ids)).size, 12);
}));

test('a number file of a writer that stopped is passed over', withRoot(async ({ add, acted, digest }) => {
  await add();
  mkdirSync(join(acted, 'numbers'));
  writeFileSync(join(acted, 'numbers', '1'), '');
  assert.deepEqual(numbersIn((await digest()).html), ['L2']);
}));

test('a ruling strikes the line through and brings a new page', withRoot(async ({ add, digest, publish, log }) => {
  await add();
  await publish((await digest()).build);
  const rule = (...args) => log(['rule', '--epic', EPIC, ...args]);
  assert.match((await rule('L9', '--ruling', 'undo it')).stderr, /^L9 is not a line of shop\/previews/);
  assert.equal((await rule('L1')).code, 2);
  assert.equal((await rule('first', '--ruling', 'x')).code, 2);
  assert.equal((await rule('l1', '--ruling', 'undo it')).stdout, 'Recorded the ruling on L1.');
  const { html } = await digest();
  assert.match(html, /<details open><summary>Digest 1 · [^<]* · 1 changed by you<\/summary><article id="L1" class="changed">[^]*<s><strong>Kept the label<\/strong><\/s><br><em>Changed by you:<\/em> undo it/);
  const shown = await log(['show', '--epic', EPIC, 'L1', 'L7']);
  assert.match(shown.stdout, /^L1 \[naming\] Kept the label\n[^]*Changed by the person: undo it\n\nL7 is not a line of shop\/previews\.$/);
}));

test('a stop leaves the page when it is ruled, and a stop alone brings a new page', withRoot(async ({ root, digest, publish }) => {
  await writeEntries(root, [entry(stop())]);
  const open = await digest();
  assert.match(open.html, /Open stops \(1\)/);
  await publish(open.build);
  await writeEntries(root, [entry(stop({ event: 'updated', at: 2000, title: 'Send it today' }))]);
  const updated = await digest();
  assert.match(updated.html, /Send it today/);
  await publish(updated.build);
  await writeEntries(root, [entry(stop({ event: 'ruled', at: 3000, ruling: 'D1a' }))]);
  const { html } = await digest();
  assert.doesNotMatch(html, /Open stops/);
  assert.match(html, /an outward message 1/);
}));

test('an epic gets one direction check, from any session or machine', withRoot(async ({ root }) => {
  const check = (fields = {}) => stop({ stop: 'direction', page: 'https://example.com', ...fields });
  const claims = await Promise.all(['one', 'two', 'three', 'four'].map(session => refusalOf(root, check({ session }))));
  assert.equal(claims.filter(refusal => refusal === null).length, 1);
  const holder = ['one', 'two', 'three', 'four'][claims.indexOf(null)];
  assert.equal(await refusalOf(root, check({ session: holder })), null);
  assert.match(await refusalOf(root, check({ session: 'five' })), new RegExp('^D1 of ' + holder + ' is the direction check of this epic'));
  assert.match(await refusalOf(root, check({ session: holder }), 'laptop'), /is the direction check/);
  assert.equal(await refusalOf(root, check({ session: 'five' }), 'desk', true), null);
}));

test('a picture is copied to the log and to the page', withRoot(async ({ root, add, digest }) => {
  const picture = join(root, 'shot.png');
  writeFileSync(picture, PNG);
  assert.equal((await add({ visible: 'yes', screenshot: picture })).code, 0);
  rmSync(picture);
  const { html, directory } = await digest();
  const [, shot] = /<img src="shots\/([0-9a-f]+\.png)" alt="Screenshot of L1"/.exec(html);
  assert.deepEqual(readFileSync(join(directory, 'shots', shot)), PNG);
  const kept = line({ visible: true, screenshot: picture, did: 'Kept while away' });
  assert.match(await refusalOf(root, kept), /is not a file/);
  assert.equal(await refusalOf(root, kept, 'desk', true), null);
  assert.match((await digest()).html, /The picture was gone when the share came back/);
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
    { key: 'k', refusal: null, isNewEpic: true },
    { key: 'j', refusal: 'screenshot: /nowhere.png is not a file.', isNewEpic: false },
  ]);
}));

test('parseLine keeps only the fields of a line, and a line ID is L and a number', () => {
  const { type: _type, at, session, ...fields } = line();
  assert.deepEqual(parseLine({ ...fields, did: ' Kept it ', colour: 'red' }, { at, session }), line());
  assert.deepEqual(['l14', ' L014 ', '14', 'D14', 'L1x'].map(normaliseLineId), ['L14', 'L14', null, null, null]);
});
