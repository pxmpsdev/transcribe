import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { run, tools } from '../src/process.mjs';
import { projectRoot } from '../src/files.mjs';
import { readHistory } from '../src/history.mjs';

const directory = await mkdtemp(join(tmpdir(), 'transcribe-voice-'));
const runtime = await tools();
try {
  const speech = join(directory, 'speech.aiff'), video = join(directory, 'recording.ts');
  await run('/usr/bin/say', ['-v', 'Daniel', '-o', speech, 'Hello everyone. This is a short test recording. The next meeting starts tomorrow at ten o’clock. Please save this video as a text file.']);
  await run(runtime.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10', '-i', speech, '-c:v', 'libx264', '-c:a', 'aac', '-shortest', '-f', 'mpegts', video]);
  const archive = join(directory, 'course.zip');
  await run(runtime.sevenzip, ['a', '-tzip', archive, 'recording.ts'], { cwd: directory });
  const parts = join(directory, 'parts');
  await mkdir(parts);
  const bytes = await readFile(video), middle = Math.floor(bytes.length / 2);
  await writeFile(join(parts, 'recording.ts.001'), bytes.subarray(0, middle));
  await writeFile(join(parts, 'recording.ts.002'), bytes.subarray(middle));
  const historyRoot = join(directory, 'output');
  const output = join(historyRoot, 'My course');
  const result = await run(process.execPath, [join(projectRoot, 'bin/transcribe.mjs'), video, archive, join(parts, 'recording.ts.002'), '--model', 'small', '-l', 'en', '--timestamps', '--cpu', '-o', output]);
  console.log(result.stdout);
  const runDirectory = join(output, (await readdir(output))[0]);
  const report = JSON.parse(await readFile(join(runDirectory, '_report.json'), 'utf8'));
  assert.equal(report.results.length, 3);
  assert.deepEqual(report.errors, []);
  assert.equal(report.title, 'recording + 2 more');
  assert.deepEqual(report.results.map(({ outputRelative }) => dirname(outputRelative)), ['.', 'course.zip', '.']);
  const [history] = await readHistory(historyRoot);
  assert.deepEqual(history.files.map(({ path }) => relative(runDirectory, path)), report.results.map(({ outputRelative }) => outputRelative));
  assert.match(runDirectory.split('/').pop(), /^recording \+ 2 more — \d{4}-\d{2}-\d{2}_\d{2}-\d{2}$/);
  for (const entry of report.results) {
    const text = await readFile(entry.output, 'utf8');
    assert.match(text, /test recording/i);
    assert.match(text, /meeting/i);
    assert.match(text, /\[00:00:/);
    assert.match(entry.output.split('/').pop(), / — \d{4}-\d{2}-\d{2}_\d{2}-\d{2}( \(\d+\))?\.txt$/);
  }
  const text = await readFile(report.results[0].output, 'utf8');
  console.log('Local transcription (TS, ZIP and .001) passed:\n' + text);
} finally { await rm(directory, { recursive: true, force: true }); }
