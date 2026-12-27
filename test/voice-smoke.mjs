import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, tools } from '../src/process.mjs';
import { projectRoot } from '../src/files.mjs';

const directory = await mkdtemp(join(tmpdir(), 'transcribe-voice-'));
const runtime = await tools();
try {
  const speech = join(directory, 'sprache.aiff'), video = join(directory, 'aufzeichnung.ts');
  await run('/usr/bin/say', ['-v', 'Anna', '-o', speech, 'Hallo zusammen. Dies ist eine kurze Testaufnahme. Das nächste Treffen beginnt morgen um zehn Uhr. Bitte speichert dieses Video als Textdatei.']);
  await run(runtime.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10', '-i', speech, '-c:v', 'libx264', '-c:a', 'aac', '-shortest', '-f', 'mpegts', video]);
  const archive = join(directory, 'kurs.zip');
  await run(runtime.sevenzip, ['a', '-tzip', archive, 'aufzeichnung.ts'], { cwd: directory });
  const parts = join(directory, 'teile');
  await mkdir(parts);
  const bytes = await readFile(video), middle = Math.floor(bytes.length / 2);
  await writeFile(join(parts, 'aufnahme.ts.001'), bytes.subarray(0, middle));
  await writeFile(join(parts, 'aufnahme.ts.002'), bytes.subarray(middle));
  const output = join(directory, 'output');
  const result = await run(process.execPath, [join(projectRoot, 'bin/transcribe.mjs'), video, archive, join(parts, 'aufnahme.ts.002'), '-l', 'de', '--timestamps', '--cpu', '-o', output]);
  console.log(result.stdout);
  const runDirectory = join(output, (await readdir(output))[0]);
  const report = JSON.parse(await readFile(join(runDirectory, '_bericht.json'), 'utf8'));
  assert.equal(report.results.length, 3);
  assert.deepEqual(report.errors, []);
  assert.equal(report.title, 'aufzeichnung + 2 weitere');
  assert.match(runDirectory.split('/').pop(), /^aufzeichnung \+ 2 weitere — \d{4}-\d{2}-\d{2}_\d{2}-\d{2}$/);
  for (const entry of report.results) {
    const text = await readFile(entry.output, 'utf8');
    assert.match(text, /Testaufnahme/i);
    assert.match(text, /Treffen/i);
    assert.match(text, /\[00:00:/);
    assert.match(entry.output.split('/').pop(), / — \d{4}-\d{2}-\d{2}_\d{2}-\d{2}( \(2\))?\.txt$/);
  }
  const text = await readFile(report.results[0].output, 'utf8');
  console.log('Echte lokale Transkription (TS, ZIP und .001) erfolgreich:\n' + text);
} finally { await rm(directory, { recursive: true, force: true }); }
