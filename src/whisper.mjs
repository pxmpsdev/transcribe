import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { availableParallelism } from 'node:os';
import { downloadHttp, projectRoot } from './files.mjs';
import { probeMedia } from './archives.mjs';
import { run } from './process.mjs';

export const models = { tiny: 78, base: 148, small: 488, medium: 1535, 'large-v3-turbo': 1625 };

export function modelPath(model = 'small') {
  if (!Object.hasOwn(models, model)) throw new Error(`Unbekanntes Modell ${model}. Möglich: ${Object.keys(models).join(', ')}`);
  return join(projectRoot, 'models', `ggml-${model}.bin`);
}

export async function hasModel(model) {
  try { return (await stat(modelPath(model))).size > 1_000_000; } catch { return false; }
}

export async function ensureModel(model, options = {}) {
  const destination = modelPath(model);
  if (await hasModel(model)) return destination;
  options.log?.(`Whisper-Modell ${model} laden (ca. ${models[model]} MB, einmalig).`);
  await downloadHttp(`https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${model}.bin`, join(projectRoot, 'models'), { ...options, fixedName: `ggml-${model}.bin` });
  if (!await hasModel(model)) throw new Error('Der Modelldownload ist unvollständig. Bitte transcribe --setup erneut ausführen.');
  return destination;
}

export function timestamp(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function textFromWhisper(json, offsetMs = 0, timestamps = false) {
  if (!Array.isArray(json.transcription)) throw new Error('Whisper hat kein gültiges Transkript erzeugt.');
  return json.transcription.map((segment) => {
    const text = segment.text?.trim() || '';
    if (!text || /^\[(BLANK_AUDIO|SILENCE|MUSIC)\]$/i.test(text)) return '';
    if (!timestamps) return text;
    const start = Number(segment.offsets?.from || 0) + offsetMs;
    return `[${timestamp(start)}] ${text}`;
  }).filter(Boolean).join(timestamps ? '\n' : ' ');
}

export async function transcribeMedia(media, work, options) {
  await mkdir(work, { recursive: true });
  if (options.onEvent) options.onEvent({ type: 'audio-start', name: media.name });
  else options.log?.(`Tonspur vorbereiten: ${media.name}`);
  await run(options.tools.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe,concat', '-i', media.path, '-map', `0:${media.audioIndex}`, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'segment', '-segment_time', '1800', '-reset_timestamps', '1', '-segment_format', 'wav', join(work, 'audio-%05d.wav')], { signal: options.signal });
  const chunks = (await readdir(work)).filter((file) => /^audio-\d+\.wav$/.test(file)).sort();
  if (!chunks.length) throw new Error('FFmpeg konnte keine Tonspur auslesen.');
  const texts = [];
  let offset = 0;
  for (const [index, chunk] of chunks.entries()) {
    options.signal?.throwIfAborted();
    if (options.onEvent) options.onEvent({ type: 'recognition-start', name: media.name, index: index + 1, total: chunks.length });
    else options.log?.(`Transkribieren: ${media.name} · Teil ${index + 1}/${chunks.length}`);
    const input = join(work, chunk), output = join(work, `result-${index}`);
    const args = ['-m', options.modelFile, '-f', input, '-l', options.language || 'auto', '-otxt', '-oj', '-of', output, '-np', '-sns', '-t', String(Math.min(8, Math.max(1, availableParallelism() - 1)))];
    if (options.cpu) args.push('-ng');
    try { await run(options.tools.whisper, args, { signal: options.signal }); }
    catch (error) {
      if (options.signal?.aborted || options.cpu || !/metal|gpu|device|ggml.*backend/i.test(error.message)) throw error;
      options.log?.('GPU nicht verfügbar; lokale Erkennung läuft auf der CPU weiter.');
      await run(options.tools.whisper, [...args, '-ng'], { signal: options.signal });
    }
    const json = JSON.parse(await readFile(`${output}.json`, 'utf8'));
    const text = textFromWhisper(json, offset, options.timestamps);
    if (text) texts.push(text);
    const details = await probeMedia(input, options.tools.ffprobe, options.signal);
    offset += (details?.duration || 1800) * 1000;
  }
  const text = texts.join('\n\n').trim();
  if (!text) throw new Error('Keine verständliche Sprache erkannt.');
  return { text, duration: offset / 1000 };
}
