// Exercise the actual predownload and range update code against the local
// compact preview. No upstream game files or external services are needed.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { once } from 'node:events';
import { attachUpdates } from '../client/tools/downloadCatalog.ts';

const compact = fileURLToPath(new URL('../compact.py', import.meta.url));
const check = fileURLToPath(new URL('./check-downloads.mjs', import.meta.url));
const file = 'example.glb';
const dir = './game-assets/Player/';

function build(root, raw) {
  mkdirSync(join(root, dir), { recursive: true });
  const gz = gzipSync(raw, { level: 0 });
  writeFileSync(join(root, dir, file), raw);
  writeFileSync(join(root, dir, file + '.gz'), gz);
  const group = { kind: 'core', id: 'core', dirs: [[dir, [[file, raw.length, gz.length]]]] };
  const out = join(root, 'assets-index.json');
  attachUpdates(root, out, group);
  writeFileSync(out, JSON.stringify({ sidecars: true, variants: [], groups: [group] }));
  return gz;
}

test('compact preview serves gzip and original URLs and updates only changed blocks',
  { timeout: 30000 }, async t => {
    const work = mkdtempSync('./compact-test-');
    const old = join(work, 'old'), dist = join(work, 'dist'), output = join(work, 'compact');
    t.after(() => rmSync(work, { recursive: true, force: true }));
    const raw = randomBytes(512 * 1024 + 4096);
    build(old, raw);
    raw[raw.length - 42] ^= 1;
    const gz = build(dist, raw);
    const script = 'console.log("startup");\n'.repeat(300);
    writeFileSync(join(dist, 'boot.js'), script);
    execFileSync('python3', ['-B', compact, 'pack', dist, output]);
    const server = spawn('python3', ['-B', compact, 'serve', output, '--port', '0']);
    t.after(() => server.kill());
    const [line] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
    const address = line.toString().trim().split(' ').at(-1);
    assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const url = new URL('boot.js', address);
    const encoded = await fetch(url, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(encoded.headers.get('content-encoding'), 'gzip');
    assert.equal(encoded.headers.get('vary'), 'Accept-Encoding');
    assert.ok(Number(encoded.headers.get('content-length')) < script.length * 0.9);
    assert.equal(await encoded.text(), script);
    const plain = await fetch(url, { headers: {
      'Accept-Encoding': 'gzip;q=0', 'If-None-Match': encoded.headers.get('etag'),
    } });
    assert.equal(plain.status, 200);
    assert.equal(plain.headers.get('content-encoding'), null);
    assert.notEqual(plain.headers.get('etag'), encoded.headers.get('etag'));
    assert.equal(await plain.text(), script);
    const range = await fetch(url, { headers: { 'Accept-Encoding': 'gzip', Range: 'bytes=2-14' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-encoding'), null);
    assert.equal(await range.text(), script.slice(2, 15));
    for (const [name, expected] of [[file, raw], [file + '.gz', gz]]) {
      const response = await fetch(new URL(dir + name, address));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-encoding'), null);
      assert.ok(expected.equals(Buffer.from(await response.arrayBuffer())));
    }
    const measured = execFileSync(process.execPath, [check, 'Eng', '--origin', address,
      '--dist', dist, '--from', old], { encoding: 'utf8', timeout: 12000 });
    assert.match(measured, /ranges: 1,/);
    assert.doesNotMatch(measured, /repeatPayloadRequests: [1-9]/);
  });
