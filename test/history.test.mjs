import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { datedFilename, localStamp, organizeHistory, readHistory, reserveRunDirectory, runTitle, videoTitle } from '../src/history.mjs';

test('descriptive names use the video title and local time without seconds or random IDs', () => {
  const date = new Date(2026, 11, 27, 16, 6, 29, 120);
  assert.equal(localStamp(date), '2026-12-27_16-06');
  assert.equal(datedFilename('Kurs.zip/Lesson 1.2/01-Why I Start With Mindset.ts', date), '01-Why I Start With Mindset — 2026-12-27_16-06.txt');
  assert.equal(datedFilename('Lesson.ts', date, 2), 'Lesson — 2026-12-27_16-06 (2).txt');
  assert.equal(videoTitle('Course/Part 1.2.ts'), 'Part 1.2');
  assert.equal(runTitle(['Kurs/Part 1.2.ts', 'Kurs/Part 2.ts']), 'Part 1.2 + 1 weitere');
  assert.ok(Buffer.byteLength(datedFilename('漢'.repeat(200) + '.ts', date)) < 255);
});

test('two jobs started in the same minute reserve distinct directories atomically', async () => {
  const root = await mkdtemp(join(tmpdir(), 'transcribe-name-'));
  try {
    const date = new Date(2026, 11, 27, 16, 6);
    const paths = await Promise.all([reserveRunDirectory(root, 'Mindset', date), reserveRunDirectory(root, 'Mindset', date)]);
    assert.equal(new Set(paths).size, 2);
    assert.ok(paths.some((path) => path.endsWith(' (2)')));
  } finally { await rm(root, { recursive: true, force: true }); }
});

async function legacyFixture(root, { external = false } = {}) {
  const directory = join(root, '2026-12-27_15-06-29-120_74319c');
  await mkdir(directory);
  const file = join(directory, 'Part 1.2.txt');
  const bytes = Buffer.from('\uFEFFMein unverändertes Transkript.\r\n', 'utf8');
  await writeFile(file, bytes);
  const report = { created: '2026-12-27T15:06:44.011Z', results: [{ source: 'Part 1.2.ts', output: external ? join(root, 'outside.txt') : file, duration: 123, status: 'completed' }], errors: [], skipped: [] };
  await writeFile(join(directory, '_bericht.json'), JSON.stringify(report));
  await writeFile(join(directory, 'Eigene Notizen.md'), 'Zusätzliche Datei behalten.');
  return { directory, bytes };
}

test('existing transcripts are renamed with their content, extra files and report paths preserved', async () => {
  const root = await mkdtemp(join(tmpdir(), 'transcribe-history-'));
  try {
    const original = await legacyFixture(root);
    const before = await readHistory(root);
    assert.equal(before[0].title, 'Part 1.2');
    const result = await organizeHistory(root);
    assert.deepEqual(result.errors, []);
    assert.equal(result.renamed.length, 1);
    assert.notEqual(result.renamed[0].to, original.directory);
    const after = await readHistory(root);
    assert.equal(after.length, 1);
    assert.equal(after[0].legacy, false);
    assert.equal(after[0].title, 'Part 1.2');
    assert.deepEqual(await readFile(after[0].files[0].path), original.bytes);
    assert.equal(await readFile(join(after[0].directory, 'Eigene Notizen.md'), 'utf8'), 'Zusätzliche Datei behalten.');
    const report = JSON.parse(await readFile(join(after[0].directory, '_bericht.json'), 'utf8'));
    assert.equal(report.results[0].output, after[0].files[0].path);
    assert.match(basename(report.results[0].output), /^Part 1\.2 — 2026-12-27_\d{2}-\d{2}\.txt$/);
    assert.equal((await organizeHistory(root)).renamed.length, 0);
    assert.equal((await readdir(root)).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('history organization skips external paths and leaves the original files intact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'transcribe-history-'));
  try {
    const original = await legacyFixture(root, { external: true });
    // Keep the referenced basename locally so that the folder appears in history.
    await writeFile(join(original.directory, 'outside.txt'), 'local copy');
    const result = await organizeHistory(root);
    assert.equal(result.renamed.length, 0);
    assert.equal(result.errors.length, 1);
    assert.deepEqual(await readFile(join(original.directory, 'Part 1.2.txt')), original.bytes);
  } finally { await rm(root, { recursive: true, force: true }); }
});
