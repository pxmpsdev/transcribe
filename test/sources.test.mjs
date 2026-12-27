import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadHttp } from '../src/files.mjs';
import { downloadMega, isMegaUrl } from '../src/sources.mjs';

test('HTTP downloads stream exact bytes and retain encoded archive filenames', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'transcribe-http-'));
  const content = Buffer.alloc(3 * 1024 * 1024, 17);
  const server = createServer((_, response) => {
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': content.length, 'content-disposition': "attachment; filename*=UTF-8''Kurs%20Wien.7z.001" });
    response.end(content);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const path = await downloadHttp(`http://127.0.0.1:${server.address().port}/download?id=1`, directory);
    assert.ok(path.endsWith('Kurs Wien.7z.001'));
    assert.deepEqual(await readFile(path), content);
    await assert.rejects(downloadHttp(`http://127.0.0.1:${server.address().port}/download?id=1`, directory), /doppelt/);
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(directory, { recursive: true, force: true }); }
});

test('MEGA folders download every archive volume using the SDK stream interface', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'transcribe-mega-'));
  const child = (name, text) => ({ name, size: Buffer.byteLength(text), download() { return Readable.from([Buffer.from(text)]); } });
  const folder = { directory: true, name: 'Kurs', children: [child('Kurs.001', 'abc'), child('Kurs.002', 'def')], async loadAttributes() { return this; } };
  try {
    const paths = await downloadMega('https://mega.nz/folder/test#provided-key', directory, { megaFactory: () => folder });
    assert.equal(paths.length, 2);
    assert.equal(await readFile(paths[0], 'utf8'), 'abc');
    assert.equal(await readFile(paths[1], 'utf8'), 'def');
    assert.equal(isMegaUrl('https://mega.nz/file/a#key'), true);
    assert.equal(isMegaUrl('https://not-mega.nz/file/a#key'), false);
    await assert.rejects(downloadMega('https://mega.nz/file/test', directory), /schlüssel/i);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
