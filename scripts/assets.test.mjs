import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { obtain, speechFiles } from './fetch-assets.mjs';

const contents = 'local test data';
const url = 'https://example.invalid/item.txt';
const pin = { path: 'models/item.txt', url, bytes: contents.length,
  sha256: createHash('sha256').update(contents).digest('hex') };
const serve = text => async () => ({ status: 200, url, body: Readable.from([Buffer.from(text)]) });

async function storage(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'kewas-assets-'));
  t.after(async () => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('the recorder fetches both engines at fixed revisions', async () => {
  const spec = JSON.parse(await readFile(new URL('../public/models/manifest.json', import.meta.url)));
  const files = speechFiles(spec);
  assert.equal(files.length, 5);
  assert.equal(files.reduce((a, f) => a + f.bytes, 0), 696530505);
  assert.ok(files.slice(0,3).every(f => f.url.includes('/resolve/' + spec.revision + '/')));
  assert.throws(() => speechFiles({ ...spec, revision: 'main' }));
  assert.ok(files.slice(3).every(f => /dkaraush\/tinyasr\/[0-9a-f]{40}\/models\//.test(f.url)));
  assert.throws(() => speechFiles({...spec, files:{...spec.files, tiny:null}}));
  spec.files.tokenizer.path = 'models/../manifest.json';
  assert.throws(() => speechFiles(spec));
});

test('verified files work offline and never need a second download', async t => {
  const root = await storage(t);
  await assert.rejects(obtain(root, pin, null), /Missing/);
  await obtain(root, pin, serve(contents));
  await obtain(root, pin, null);
  assert.equal(await readFile(path.join(root, pin.path), 'utf8'), contents);
});

test('a short, oversized, damaged or insecure download leaves no file', async t => {
  const root = await storage(t);
  for (const bad of [contents.slice(1), contents + '!', contents.toUpperCase()]) {
    await assert.rejects(obtain(root, pin, serve(bad)));
  }
  await assert.rejects(obtain(root, pin, async () => ({ ...(await serve(contents)()), url: 'http://example.invalid/' })));
  assert.deepEqual(await readdir(path.join(root, 'models')), []);
});

test('unexpected local content or symlinks are left untouched', async t => {
  const root = await storage(t);
  await obtain(root, pin, serve(contents));
  const file = path.join(root, pin.path);
  await writeFile(file, contents.toUpperCase());
  await assert.rejects(obtain(root, pin, serve(contents)), /Checksum/);
  assert.equal(await readFile(file, 'utf8'), contents.toUpperCase());
  await symlink(file, path.join(root, 'models/link'));
  await assert.rejects(obtain(root, { ...pin, path: 'models/link' }, serve(contents)));
  await assert.rejects(obtain(root, { ...pin, path: '../link' }, serve(contents)));
});
