import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tools, run } from '../src/process.mjs';
import { archiveSignature, discoverMedia, parseArchiveListing, probeMedia, volumeGroup } from '../src/archives.mjs';
import { safeName, parsePastedSources, parseInteractiveSources } from '../src/files.mjs';
import { textFromWhisper } from '../src/whisper.mjs';

let root, runtime, clip;
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'transcribe-test-'));
  runtime = await tools();
  assert.ok(runtime.ffmpeg && runtime.ffprobe && runtime.sevenzip, 'FFmpeg and 7-Zip must be installed.');
  clip = join(root, 'clip.ts');
  await run(runtime.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', '-f', 'mpegts', clip]);
  await writeFile(join(root, 'notes.txt'), 'This file has no audio track.');
});
after(async () => { if (root) await rm(root, { recursive: true, force: true }); });
const options = () => ({ tools: runtime, signal: new AbortController().signal });
async function workspace(name) { const path = join(root, `work-${name}`); await mkdir(path); return path; }

test('FFprobe recognizes TS and media with arbitrary or misleading extensions', async () => {
  const bytes = await readFile(clip);
  for (const name of ['renamed.bin', 'renamed', 'renamed.zip']) {
    const path = join(root, name);
    await writeFile(path, bytes);
    assert.ok(await probeMedia(path, runtime.ffprobe));
    const found = await discoverMedia([path], await workspace(name), options());
    assert.equal(found.media.length, 1);
  }
});

test('ZIP extraction finds the TS audio track and skips a text document', async () => {
  const zip = join(root, 'lesson.zip');
  await run(runtime.sevenzip, ['a', '-tzip', zip, 'clip.ts', 'notes.txt'], { cwd: root });
  assert.equal(await archiveSignature(zip), 'zip');
  const found = await discoverMedia([zip], await workspace('zip'), options());
  assert.equal(found.media.length, 1);
  assert.equal(found.skipped.length, 1);
  assert.deepEqual(found.errors, []);
});

test('only videos with audio are selected from a mixed archive', async () => {
  const zip = join(root, 'mixed.zip');
  await writeFile(join(root, 'handout.pdf'), '%PDF-1.4\n%%EOF\n');
  await run(runtime.ffmpeg, ['-v', 'error', '-i', clip, '-map', '0:a', '-c:a', 'copy', join(root, 'audio.m4a')]);
  await run(runtime.ffmpeg, ['-v', 'error', '-i', clip, '-map', '0:v', '-c:v', 'copy', join(root, 'silent.ts')]);
  await run(runtime.ffmpeg, ['-v', 'error', '-i', clip, '-map', '0:a', '-map', '0:v', '-c:a', 'libmp3lame', '-c:v', 'mjpeg', '-frames:v', '1', '-disposition:v', 'attached_pic', join(root, 'cover.mp3')]);
  await run(runtime.sevenzip, ['a', '-tzip', zip, 'clip.ts', 'notes.txt', 'handout.pdf', 'audio.m4a', 'silent.ts', 'cover.mp3'], { cwd: root });
  const found = await discoverMedia([zip], await workspace('mixed'), options());
  assert.deepEqual(found.media.map(({ name }) => name), ['mixed.zip/clip.ts']);
  assert.deepEqual(found.skipped.sort(), ['audio.m4a', 'cover.mp3', 'handout.pdf', 'notes.txt', 'silent.ts'].map((name) => `mixed.zip/${name}`));
  assert.deepEqual(found.errors, []);
});

test('raw .001 parts are assembled once even when the second part is supplied first', async () => {
  const directory = join(root, 'raw-split');
  await mkdir(directory);
  const bytes = await readFile(clip), middle = Math.floor(bytes.length / 2);
  const first = join(directory, 'film.ts.001'), second = join(directory, 'film.ts.002');
  await writeFile(first, bytes.subarray(0, middle));
  await writeFile(second, bytes.subarray(middle));
  const found = await discoverMedia([second, first], await workspace('raw'), options());
  assert.equal(found.media.length, 1);
  assert.deepEqual(await readFile(found.media[0].path), bytes);
  assert.deepEqual(found.errors, []);
});

test('a split .7z.001 archive is joined and extracted with real 7-Zip', async () => {
  const archive = join(root, 'split.7z');
  await run(runtime.sevenzip, ['a', '-t7z', '-v2k', archive, 'clip.ts'], { cwd: root });
  const parts = (await readdir(root)).filter((file) => file.startsWith('split.7z.')).sort().map((file) => join(root, file));
  assert.ok(parts.length > 1);
  const found = await discoverMedia(parts, await workspace('split-archive'), options());
  assert.equal(found.media.length, 1);
  assert.deepEqual(found.errors, []);
});

test('nested archives are recursively unpacked', async () => {
  const nested = join(root, 'nested.7z');
  await run(runtime.sevenzip, ['a', '-t7z', nested, 'lesson.zip'], { cwd: root });
  const found = await discoverMedia([nested], await workspace('nested'), options());
  assert.equal(found.media.length, 1);
  assert.deepEqual(found.errors, []);
});

test('encrypted archives use the supplied password without guessing', async () => {
  const encrypted = join(root, 'encrypted.zip');
  await run(runtime.sevenzip, ['a', '-tzip', '-pcorrect-user-password', encrypted, 'clip.ts'], { cwd: root });
  let questions = 0;
  const found = await discoverMedia([encrypted], await workspace('encrypted'), { ...options(), askPassword: async () => { questions++; return 'correct-user-password'; } });
  assert.equal(found.media.length, 1);
  assert.equal(questions, 1);
  assert.deepEqual(found.errors, []);
});

test('missing numeric and RAR volumes are reported clearly', async () => {
  const directory = join(root, 'missing');
  await mkdir(directory);
  await writeFile(join(directory, 'archive.001'), 'a');
  await writeFile(join(directory, 'archive.003'), 'c');
  await assert.rejects(volumeGroup(join(directory, 'archive.003')), /002.*missing/);
  await writeFile(join(directory, 'archive.part03.rar'), 'c');
  await assert.rejects(volumeGroup(join(directory, 'archive.part03.rar')), /001.*missing/);
  await writeFile(join(directory, 'archive.r00'), 'c');
  await assert.rejects(volumeGroup(join(directory, 'archive.r00')), /first .rar part is missing/);
});

test('archive listings reject traversal, links and excessive extraction sizes', () => {
  for (const path of ['../escape.ts', '/absolute.ts', 'C:\\escape.ts', 'folder\\..\\escape.ts']) assert.throws(() => parseArchiveListing(`Path = ${path}\nSize = 1\n\n`));
  assert.throws(() => parseArchiveListing('Path = link\nSymbolic Link = /tmp\nSize = 1\n\n'));
  assert.throws(() => parseArchiveListing('Path = huge.ts\nSize = 1024\n\n', { maxExtractBytes: 10 }));
  assert.equal(parseArchiveListing('Path = folder/file.ts\nSize = 12\n\n').total, 12);
});

test('paste parsing, Unicode names and timestamp offsets are preserved', async () => {
  assert.deepEqual(parsePastedSources("'/a b/clip.ts' /a\\ b/file.001 https://mega.nz/file/id#key"), ['/a b/clip.ts', '/a b/file.001', 'https://mega.nz/file/id#key']);
  await writeFile(join(root, 'with spaces.ts'), 'test');
  assert.deepEqual(await parseInteractiveSources(join(root, 'with spaces.ts')), [join(root, 'with spaces.ts')]);
  assert.ok(Buffer.byteLength(safeName('漢'.repeat(200) + '.7z.001')) <= 200);
  assert.match(safeName('漢'.repeat(200) + '.7z.001'), /\.7z\.001$/);
  assert.equal(safeName(' .. '), 'File');
  const json = { transcription: [{ offsets: { from: 6500 }, text: ' Hallo zusammen. ' }, { offsets: { from: 8000 }, text: '[BLANK_AUDIO]' }] };
  assert.equal(textFromWhisper(json, 1800000, true), '[00:30:06] Hallo zusammen.');
  assert.equal(textFromWhisper(json), 'Hallo zusammen.');
});
