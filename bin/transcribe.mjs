#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import prompts from 'prompts';
import { tools } from '../src/process.mjs';
import { localPath, projectRoot, parseInteractiveSources } from '../src/files.mjs';
import { ensureModel, hasModel, models } from '../src/whisper.mjs';
import { formatTransferSize } from '../src/sources.mjs';
import { transcribe } from '../src/app.mjs';
import { organizeHistory, readHistory } from '../src/history.mjs';
import { createUI, duration, historyDate, languageNames, short } from '../src/ui.mjs';

const ui = createUI();
const cancel = new AbortController();
process.on('SIGINT', () => cancel.abort(new Error('Cancelled.')));
process.on('SIGTERM', () => cancel.abort(new Error('Cancelled.')));

function help() {
  console.log(`
TRANSCRIBE · Local video transcription

  transcribe                          Open the interactive menu
  transcribe "/path/to/Recording.ts"       Transcribe a file
  transcribe "/path/to/Archive.rar"        Extract and transcribe an archive
  transcribe "/path/to/Archive.001"        Process a multipart archive
  transcribe "/path/to/Folder"            Process all recordings in a folder
  transcribe "https://mega.nz/…#…"     MEGA file or folder
  transcribe file1 file2             Multiple sources

  -l, --language de                   Language (default: auto)
  -o, --output "/path/to/Transcripts"     Output folder
  -m, --model small                   tiny, base, small, medium, large-v3-turbo
      --timestamps                    Include timestamps in text
      --cpu                           Use CPU instead of GPU
      --max-extract-gb 100             Maximum extracted archive size
      --keep-work                     Keep temporary working files
      --open                          Open results in Finder
      --history                       List saved transcripts
      --organize-history              Rename legacy timestamp folders
      --setup                         Download the local model once
      --doctor                        Check installation
  -h, --help                          Show help

  Output: Video name — YYYY-MM-DD_HH-mm.txt (local time).
  Example: Why I Start With Mindset — 2026-12-27_16-06.txt
  Keep all archive parts together. Encrypted archives require
  your password (hidden input or TRANSCRIBE_ARCHIVE_PASSWORD).
  In an interactive terminal, MEGA links let you exclude folders before downloading.
  Project: ${projectRoot}
`);
}

async function ask(question) {
  ui.stop();
  if (!process.stdin.isTTY) throw new Error('This input requires an interactive terminal. For archives, set TRANSCRIBE_ARCHIVE_PASSWORD if needed.');
  const result = await prompts({
    name: 'value', hint: '↑/↓ select · Enter confirm · Ctrl+C exit', optionsPerPage: 8,
    ...question,
  }, { onCancel() { cancel.abort(new Error('Cancelled.')); return false; } });
  cancel.signal.throwIfAborted();
  if (result.value === undefined) throw new Error('Cancelled.');
  return result.value;
}

async function chooseMegaExclusions({ name, count, bytes, folders }) {
  ui.section('MEGA DOWNLOAD');
  ui.line(short(name, ui.width()));
  ui.line(`${count} files · ${formatTransferSize(bytes)}`);
  const action = await ask({ type: 'select', message: 'What should Transcribe download?', choices: [
    { title: 'Download all files', value: 'all' },
    { title: 'Exclude folders', description: 'Skip entire folders, including their subfolders', value: 'exclude' },
  ] });
  if (action === 'all') return [];
  return ask({
    type: 'multiselect',
    message: 'Select folders to exclude',
    hint: 'Space marks a folder to skip · Enter starts the download',
    instructions: false,
    choices: folders.toSorted((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true })).map((folder) => ({
      title: short(folder.label, ui.width() - 6),
      description: `${folder.count} file${folder.count === 1 ? '' : 's'} · ${formatTransferSize(folder.bytes)}`,
      value: folder.path,
    })),
  });
}

function openPath(path) {
  const child = spawn('/usr/bin/open', [path], { stdio: 'ignore' });
  child.once('error', () => ui.log(`Could not open: ${path}`));
  child.unref();
}

async function diagnose(runtime, model) {
  ui.section('INSTALLATION');
  const labels = { ffmpeg: 'Read video and audio', ffprobe: 'Detect audio tracks', sevenzip: 'Extract archives', whisper: 'Recognize speech locally' };
  for (const [name, path] of Object.entries(runtime)) {
    ui.line(`${path ? '✓' : '✗'} ${labels[name]}`);
    ui.log(path || 'Missing – brew install ffmpeg sevenzip whisper.cpp');
  }
  const available = await hasModel(model);
  ui.line(`${available ? '✓' : '✗'} Speech model ${model} ${available ? 'ready' : 'missing – run transcribe --setup'}`);
  ui.line();
  ui.line(`Project: ${projectRoot}`);
}

async function browseHistory(root, interactive = true) {
  const history = await readHistory(root);
  ui.section('SAVED TRANSCRIPTS');
  if (!history.length) { ui.line('Completed recordings will appear here.'); ui.log(root); return; }
  if (!interactive || !process.stdin.isTTY) {
    for (const item of history) {
      ui.line(`${historyDate(item.started)} · ${item.files.length} text file${item.files.length === 1 ? '' : 's'}`);
      ui.line(ui.strong(short(item.title, ui.width())));
      ui.line(item.directory);
      ui.line();
    }
    return;
  }
  const directory = await ask({ type: 'select', message: 'Select a recording', choices: [
    ...history.map((item) => ({ title: short(item.title, ui.width() - 3), description: `${historyDate(item.started)} · ${item.files.length} text file${item.files.length === 1 ? '' : 's'} · ${duration(item.duration)} recording`, value: item.directory })),
    { title: '← Back', value: null },
  ] });
  if (!directory) return;
  const selected = history.find((item) => item.directory === directory);
  const action = await ask({ type: 'select', message: short(selected.title, ui.width() - 5), choices: [
    { title: 'Open text file', description: 'In your Mac’s default application', value: 'text', disabled: !selected.files.length },
    { title: 'Open folder in Finder', value: 'folder' },
    { title: '← Back', value: null },
  ] });
  if (action === 'folder') openPath(selected.directory);
  if (action === 'text') {
    if (selected.files.length === 1) { openPath(selected.files[0].path); return; }
    const file = await ask({ type: 'select', message: 'Which transcript?', choices: [
      ...(selected.combined ? [{ title: 'All recordings combined', value: selected.combined }] : []),
      ...selected.files.map((entry) => ({
        title: short(entry.title, ui.width() - 3),
        description: entry.folder === '.' ? `${duration(entry.duration)} recording` : short(entry.folder, ui.width() - 3),
        value: entry.path,
      })),
      { title: '← Back', value: null },
    ] });
    if (file) openPath(file);
  }
}

async function settings(options) {
  ui.section('SESSION SETTINGS');
  while (!cancel.signal.aborted) {
    const action = await ask({ type: 'select', message: 'What would you like to change?', choices: [
      { title: `Language         ${languageNames[options.language] || options.language}`, value: 'language' },
      { title: `Timestamps       ${options.timestamps ? 'On' : 'Off'}`, description: 'Time positions in the transcript, independent of the filename', value: 'timestamps' },
      { title: `Speech model     ${options.model}`, value: 'model' },
      { title: 'Output folder', description: options.output, value: 'output' },
      { title: `Compute   ${options.cpu ? 'CPU only' : 'Automatic GPU, CPU fallback'}`, value: 'cpu' },
      { title: '← Back', value: null },
    ] });
    if (!action) return;
    if (action === 'timestamps') { options.timestamps = !options.timestamps; continue; }
    if (action === 'cpu') { options.cpu = !options.cpu; continue; }
    if (action === 'language') options.language = await ask({ type: 'select', message: 'Recording language', initial: Math.max(0, Object.keys(languageNames).indexOf(options.language)), choices: Object.entries(languageNames).map(([value, title]) => ({ title, value })) });
    if (action === 'model') options.model = await ask({ type: 'select', message: 'Speed and accuracy', initial: Object.keys(models).indexOf(options.model), choices: Object.keys(models).map((value) => ({
      title: value, value, description: `${({ tiny: 'Fastest, lower accuracy', base: 'Fast and compact', small: 'Compact and fast', medium: 'More accurate, takes longer', 'large-v3-turbo': 'Default for course videos, fast large model' })[value]} · ~${models[value]} MB`,
    })) });
    if (action === 'output') options.output = localPath(await ask({ type: 'text', message: 'Save transcripts to', initial: options.output, validate: (value) => Boolean(value.trim()) || 'Enter a folder.' }));
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, setup: { type: 'boolean' }, doctor: { type: 'boolean' }, history: { type: 'boolean' }, 'organize-history': { type: 'boolean' },
    language: { type: 'string', short: 'l', default: 'auto' }, output: { type: 'string', short: 'o' },
    model: { type: 'string', short: 'm', default: process.env.TRANSCRIBE_MODEL || 'large-v3-turbo' },
    timestamps: { type: 'boolean' }, cpu: { type: 'boolean' }, 'keep-work': { type: 'boolean' },
    open: { type: 'boolean' }, 'max-extract-gb': { type: 'string', default: '100' },
  } });
  if (values.help) { help(); return; }
  if (!Object.hasOwn(models, values.model)) throw new Error(`Unknown model. Available: ${Object.keys(models).join(', ')}`);
  if (!/^(auto|[a-z]{2,3})$/.test(values.language)) throw new Error('Use a language code such as de, en, tr or auto.');
  const maxGb = Number(values['max-extract-gb']);
  if (!Number.isFinite(maxGb) || maxGb <= 0) throw new Error('--max-extract-gb must be a positive number.');
  const runtime = await tools();
  const options = {
    tools: runtime, model: values.model, language: values.language,
    output: values.output ? localPath(values.output) : join(projectRoot, 'transcripts'),
    timestamps: values.timestamps, cpu: values.cpu, keepWork: values['keep-work'],
    maxExtractBytes: maxGb * 1024 ** 3, signal: cancel.signal, log: ui.log, onProgress: ui.progress, onEvent: ui.event,
    password: process.env.TRANSCRIBE_ARCHIVE_PASSWORD,
    excludeMegaFolders: process.stdin.isTTY ? chooseMegaExclusions : undefined,
    askPassword: process.stdin.isTTY ? async (name, retry) => ask({ type: 'password', message: `${retry ? 'Re-enter password' : 'Archive password'} for ${name}` }) : undefined,
  };
  if (values.doctor || positionals[0] === 'doctor') { await diagnose(runtime, options.model); return; }
  if (values.history || positionals[0] === 'history') { await browseHistory(options.output, false); return; }
  if (values['organize-history']) {
    const result = await organizeHistory(options.output);
    ui.line(`${result.renamed.length} legacy folder(s) renamed.`);
    result.errors.forEach((entry) => ui.line(`${entry.directory}: ${entry.error}`));
    process.exitCode = result.errors.length ? 1 : 0;
    return;
  }
  if (values.setup || positionals[0] === 'setup') {
    if (Object.values(runtime).some((path) => !path)) throw new Error('Install first: brew install ffmpeg sevenzip whisper.cpp');
    await ensureModel(options.model, options);
    await diagnose(runtime, options.model);
    return;
  }
  async function processSources(sources) {
    if (!sources.length) throw new Error('Provide a file, folder or complete download link.');
    const started = performance.now();
    try {
      const result = await transcribe(sources, options);
      ui.summary(result, (performance.now() - started) / 1000);
      const successes = result.results.filter((entry) => entry.status === 'completed').length;
      if (values.open && successes) openPath(result.output);
      return successes === 0 ? 1 : result.errors.length ? 2 : 0;
    } finally { ui.stop(); }
  }
  if (positionals.length) { process.exitCode = await processSources(positionals); return; }
  if (!process.stdin.isTTY) { help(); return; }
  ui.clearScreen();
  while (!cancel.signal.aborted) {
    ui.header(options, Object.values(runtime).every(Boolean) && await hasModel(options.model));
    const action = await ask({ type: 'select', message: 'Main menu', choices: [
      { title: 'Transcribe videos', description: 'File, folder, archive or MEGA link', value: 'new' },
      { title: 'Saved transcripts', value: 'history' },
      { title: 'Settings', value: 'settings' },
      { title: 'Check installation', value: 'doctor' },
      { title: 'Quit', value: 'quit' },
    ] });
    if (action === 'quit') break;
    try {
      if (action === 'doctor') { await diagnose(runtime, options.model); continue; }
      if (action === 'history') { ui.clearScreen(); await browseHistory(options.output); continue; }
      if (action === 'settings') { ui.clearScreen(); await settings(options); ui.clearScreen(); continue; }
      ui.clearScreen();
      ui.section('NEW TRANSCRIPTION');
      ui.line('Drag in a file or folder, or paste a link.');
      ui.log('Multiple paths and entire MEGA folders are supported.');
      ui.line();
      const input = await ask({ type: 'text', message: 'Source', validate: (value) => Boolean(value.trim()) || 'Enter a path or link.' });
      await processSources(await parseInteractiveSources(input));
    } catch (error) {
      if (cancel.signal.aborted) throw error;
      ui.section('SOMETHING WENT WRONG');
      ui.line(error.message);
    }
  }
}

main().catch((error) => {
  ui.stop();
  console.error(`\n  ${cancel.signal.aborted ? 'Cancelled. Saved transcripts are preserved.' : error.message}\n`);
  process.exitCode = cancel.signal.aborted ? 130 : 1;
}).finally(() => ui.stop());
