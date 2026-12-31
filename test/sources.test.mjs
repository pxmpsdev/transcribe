import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadHttp } from '../src/files.mjs';
import { downloadMega, isMegaUrl, prepareSources } from '../src/sources.mjs';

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
    await assert.rejects(downloadHttp(`http://127.0.0.1:${server.address().port}/download?id=1`, directory), /Duplicate/);
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(directory, { recursive: true, force: true }); }
});

test('MEGA subfolder links select the requested branch and preserve its source paths', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'transcribe-mega-branch-'));
  try {
    const file = { name: 'Lesson.mp4', size: 3, download: () => Readable.from([Buffer.from('abc')]) };
    const selected = { directory: true, name: 'Module 2', children: [{ directory: true, name: 'Week 1', children: [file] }] };
    const prepared = await prepareSources(['https://mega.nz/folder/share#given-key/folder/branch'], directory, {
      megaFactory(url, options) {
        assert.equal(url, 'https://mega.nz/folder/share#given-key');
        assert.deepEqual(options, { loadedFile: 'branch' });
        return { loadAttributes: async () => selected };
      },
    });
    assert.deepEqual(prepared.errors, []);
    assert.equal(prepared.paths.length, 1);
    assert.equal(prepared.labels.get(prepared.paths[0]), 'Module 2/Week 1/Lesson.mp4');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('MEGA progress counts every file, including documents and archive volumes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'transcribe-mega-'));
  const child = (name, text) => ({ name, size: Buffer.byteLength(text), download() { return Readable.from([Buffer.from(text)]); } });
  const documents = { directory: true, name: 'Documents', children: [child('Notes.txt', 'notes'), child('Handout.pdf', '%PDF-1.4')] };
  const folder = { directory: true, name: 'Course', children: [child('Course.001', 'abc'), documents, child('Course.002', 'def')], async loadAttributes() { return this; } };
  const progress = [];
  try {
    const paths = await downloadMega('https://mega.nz/folder/test#provided-key', directory, { megaFactory: () => folder, onProgress: (event) => progress.push(event) });
    assert.equal(paths.length, 4);
    assert.equal(await readFile(paths[0], 'utf8'), 'abc');
    assert.equal(await readFile(paths[1], 'utf8'), 'notes');
    assert.equal(await readFile(paths[2], 'utf8'), '%PDF-1.4');
    assert.equal(await readFile(paths[3], 'utf8'), 'def');
    assert.deepEqual(progress.filter(({ started }) => started).map(({ fileIndex, fileCount, name }) => [fileIndex, fileCount, name]), [
      [1, 4, 'Course.001'], [2, 4, 'Notes.txt'], [3, 4, 'Handout.pdf'], [4, 4, 'Course.002'],
    ]);
    assert.deepEqual(progress.at(-1), { fileIndex: 4, fileCount: 4, name: 'Course.002', loaded: 3, total: 3 });
    assert.equal(isMegaUrl('https://mega.nz/file/a#key'), true);
    assert.equal(isMegaUrl('https://not-mega.nz/file/a#key'), false);
    await assert.rejects(downloadMega('https://mega.nz/file/test', directory), /key/i);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('MEGA folder exclusions skip all descendants before transfers start', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'transcribe-exclude-'));
  const transfers = [];
  const file = (name, value) => ({ name, size: value.length, download() {
    transfers.push(name);
    return Readable.from([Buffer.from(value)]);
  } });
  const folder = (name, ...children) => ({ directory: true, name, children });
  const root = folder('Course',
    folder('Case Studies', file('Case.mp4', 'case'), folder('More', file('Extra.mp4', 'extra'))),
    folder('Case Studies Bonus', file('Bonus.mp4', 'bonus')),
  );
  const progress = [];
  try {
    const paths = await downloadMega('https://mega.nz/folder/test#given-key', directory, {
      megaFactory: () => ({ loadAttributes: async () => root }),
      async excludeMegaFolders({ count, bytes, folders }) {
        assert.deepEqual(transfers, []);
        assert.equal(count, 3);
        assert.equal(bytes, 14);
        const cases = folders.find(({ label }) => label === 'Case Studies');
        assert.equal(cases.count, 2);
        assert.equal(cases.bytes, 9);
        return [cases.path];
      },
      onProgress: (event) => progress.push(event),
    });
    assert.deepEqual(transfers, ['Bonus.mp4']);
    assert.deepEqual(paths, [join(directory, 'Course', 'Case Studies Bonus', 'Bonus.mp4')]);
    assert.equal(progress[0].fileCount, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('MEGA quota errors still return fully downloaded files and remove partial downloads', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'transcribe-quota-'));
  const first = { name: 'Lesson.mp4', size: 3, download: () => Readable.from([Buffer.from('abc')]) };
  const second = { name: 'Interrupted.mp4', size: 5, download: () => Readable.from((async function* () {
    yield Buffer.from('ab');
    throw new Error('EOVERQUOTA (-17): Request over quota');
  })()) };
  const root = { directory: true, name: 'Course', children: [first, second] };
  try {
    const result = await prepareSources(['https://mega.nz/folder/test#given-key'], directory, {
      megaFactory: () => ({ loadAttributes: async () => root }),
    });
    assert.match(result.errors[0].error, /MEGA transfer quota reached/);
    assert.equal(result.paths.length, 1);
    assert.equal(await readFile(result.paths[0], 'utf8'), 'abc');
    assert.equal(result.labels.get(result.paths[0]), 'Course/Lesson.mp4');
    await assert.rejects(readFile(join(directory, 'downloads', 'mega-1', 'Course', 'Interrupted.mp4.download')), { code: 'ENOENT' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
