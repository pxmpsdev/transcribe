import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverMedia } from './archives.mjs';
import { prepareSources } from './sources.mjs';
import { projectRoot } from './files.mjs';
import { datedFilename, reserveRunDirectory, runTitle, videoTitle } from './history.mjs';
import { ensureModel, transcribeMedia } from './whisper.mjs';

export async function transcribe(sources, options) {
  if (!options.tools.ffmpeg || !options.tools.ffprobe || !options.tools.whisper) throw new Error('Laufzeit fehlt. Installieren mit: brew install ffmpeg sevenzip whisper.cpp');
  const modelFile = await ensureModel(options.model || 'small', options);
  const work = await mkdtemp(join(tmpdir(), 'transcribe-'));
  const started = new Date();
  let output;
  const results = [];
  const emit = (event, fallback) => options.onEvent ? options.onEvent(event) : options.log?.(fallback);
  try {
    emit({ type: 'preparing' }, 'Quellen vorbereiten …');
    const prepared = await prepareSources(sources, work, options);
    const found = await discoverMedia(prepared.paths, work, options);
    const errors = [...prepared.errors, ...found.errors];
    emit({ type: 'found', media: found.media.map((media) => ({ title: videoTitle(media.name), duration: media.duration })) }, `${found.media.length} Aufnahme${found.media.length === 1 ? '' : 'n'} mit Tonspur gefunden.`);
    if (!found.media.length) {
      throw new Error(errors.length ? errors.map((error) => `${error.source}: ${error.error}`).join('\n') : 'Keine lesbare Video-/Audiodatei mit Tonspur gefunden. Bitte bei Archiven alle Teile bereitstellen.');
    }
    const title = runTitle(found.media.map((media) => media.name));
    output = await reserveRunDirectory(resolve(options.output || join(projectRoot, 'transcripts')), title, started);
    const names = new Map();
    const combined = [];
    for (const [index, media] of found.media.entries()) {
      options.signal?.throwIfAborted();
      const stem = videoTitle(media.name);
      const count = (names.get(stem.toLowerCase()) || 0) + 1;
      names.set(stem.toLowerCase(), count);
      const path = join(output, datedFilename(media.name, started, count));
      emit({ type: 'file-start', title: stem, index: index + 1, total: found.media.length }, `Aufnahme ${index + 1}/${found.media.length}: ${media.name}`);
      try {
        const transcript = await transcribeMedia(media, join(work, `audio-${index}`), { ...options, modelFile });
        await writeFile(path, `\uFEFF${transcript.text}\n`, { encoding: 'utf8', flag: 'wx' });
        results.push({ source: media.name, output: path, duration: transcript.duration, status: 'completed' });
        combined.push(`${media.name}\n${'='.repeat(Math.min(70, media.name.length))}\n\n${transcript.text}`);
        emit({ type: 'file-completed', output: path, duration: transcript.duration, words: transcript.text.trim().split(/\s+/).length }, `Gespeichert: ${path}`);
      } catch (error) {
        if (options.signal?.aborted) throw error;
        errors.push({ source: media.name, error: error.message });
        results.push({ source: media.name, status: 'error', error: error.message });
        emit({ type: 'file-error', title: stem, error: error.message }, `Fehlgeschlagen: ${media.name} — ${error.message}`);
      } finally { await rm(join(work, `audio-${index}`), { recursive: true, force: true }); }
    }
    if (combined.length > 1) await writeFile(join(output, '_ALLE_TRANSKRIPTE.txt'), `\uFEFF${combined.join('\n\n\n')}\n`, { encoding: 'utf8', flag: 'wx' });
    await writeFile(join(output, '_bericht.json'), JSON.stringify({ title, started: started.toISOString(), created: new Date().toISOString(), model: options.model || 'small', language: options.language || 'auto', results, errors, skipped: found.skipped }, null, 2) + '\n', { flag: 'wx' });
    return { output, results, errors };
  } finally {
    if (options.keepWork) options.log?.(`Arbeitsdateien behalten: ${work}`);
    else await rm(work, { recursive: true, force: true });
  }
}
