import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverMedia } from './archives.mjs';
import { prepareSources } from './sources.mjs';
import { projectRoot, safeName } from './files.mjs';
import { combinedName, reportName, datedFilename, reserveRunDirectory, runTitle, videoTitle } from './history.mjs';
import { ensureModel, transcribeMedia } from './whisper.mjs';

export async function transcribe(sources, options) {
  if (!options.tools.ffmpeg || !options.tools.ffprobe || !options.tools.whisper) throw new Error('Missing runtime. Install with: brew install ffmpeg sevenzip whisper.cpp');
  const work = await mkdtemp(join(tmpdir(), 'transcribe-'));
  const started = new Date();
  let output;
  const results = [];
  const emit = (event, fallback) => options.onEvent ? options.onEvent(event) : options.log?.(fallback);
  try {
    emit({ type: 'preparing' }, 'Preparing sources …');
    const prepared = await prepareSources(sources, work, options);
    const found = await discoverMedia(prepared.paths, work, { ...options, sourceLabels: prepared.labels });
    const errors = [...prepared.errors, ...found.errors];
    emit({ type: 'found', count: found.media.length, skipped: found.skipped.length }, `${found.media.length} videos with audio found · ${found.skipped.length} files skipped.`);
    if (!found.media.length) {
      throw new Error(errors.length ? errors.map((error) => `${error.source}: ${error.error}`).join('\n') : 'No videos with an audio track were found.');
    }
    const modelFile = await ensureModel(options.model || 'small', options);
    const title = runTitle(found.media.map((media) => media.name));
    output = await reserveRunDirectory(resolve(options.output || join(projectRoot, 'transcripts')), title, started);
    const names = new Map();
    const combined = [];
    for (const [index, media] of found.media.entries()) {
      options.signal?.throwIfAborted();
      const stem = videoTitle(media.name);
      const folders = media.name.split('/').slice(0, -1).map(safeName);
      // Keep the report and combined text at the run root, even if an input folder has that name.
      if ([reportName, combinedName].some((name) => name.toLowerCase() === folders[0]?.toLowerCase())) {
        folders[0] = `Folder - ${folders[0]}`;
      }
      const folder = join(output, ...folders);
      const nameKey = join(folder, stem).normalize('NFC').toLowerCase();
      const count = (names.get(nameKey) || 0) + 1;
      names.set(nameKey, count);
      const path = join(folder, datedFilename(media.name, started, count));
      emit({ type: 'file-start', title: stem, folder: relative(output, folder), index: index + 1, total: found.media.length }, `Recording ${index + 1}/${found.media.length}: ${media.name}`);
      try {
        const transcript = await transcribeMedia(media, join(work, `audio-${index}`), { ...options, modelFile });
        await mkdir(folder, { recursive: true });
        await writeFile(path, `\uFEFF${transcript.text}\n`, { encoding: 'utf8', flag: 'wx' });
        results.push({ source: media.name, output: path, outputRelative: relative(output, path), duration: transcript.duration, status: 'completed' });
        combined.push(`${media.name}\n${'='.repeat(Math.min(70, media.name.length))}\n\n${transcript.text}`);
        emit({ type: 'file-completed', output: path, duration: transcript.duration, words: transcript.text.trim().split(/\s+/).length }, `Saved: ${path}`);
      } catch (error) {
        if (options.signal?.aborted) throw error;
        errors.push({ source: media.name, error: error.message });
        results.push({ source: media.name, status: 'error', error: error.message });
        emit({ type: 'file-error', title: stem, error: error.message }, `Failed: ${media.name} — ${error.message}`);
      } finally { await rm(join(work, `audio-${index}`), { recursive: true, force: true }); }
    }
    if (combined.length > 1) await writeFile(join(output, combinedName), `\uFEFF${combined.join('\n\n\n')}\n`, { encoding: 'utf8', flag: 'wx' });
    await writeFile(join(output, reportName), JSON.stringify({ title, started: started.toISOString(), created: new Date().toISOString(), model: options.model || 'small', language: options.language || 'auto', results, errors, skipped: found.skipped }, null, 2) + '\n', { flag: 'wx' });
    return { output, results, errors };
  } finally {
    if (options.keepWork) options.log?.(`Working files retained: ${work}`);
    else await rm(work, { recursive: true, force: true });
  }
}
