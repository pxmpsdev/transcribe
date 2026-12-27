#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import prompts from 'prompts';
import { tools } from '../src/process.mjs';
import { localPath, projectRoot, parseInteractiveSources } from '../src/files.mjs';
import { ensureModel, hasModel, models } from '../src/whisper.mjs';
import { transcribe } from '../src/app.mjs';
import { organizeHistory, readHistory } from '../src/history.mjs';
import { createUI, duration, historyDate, languageNames, short } from '../src/ui.mjs';

const ui = createUI();
const cancel = new AbortController();
process.on('SIGINT', () => cancel.abort(new Error('Abgebrochen.')));
process.on('SIGTERM', () => cancel.abort(new Error('Abgebrochen.')));

function help() {
  console.log(`
TRANSCRIBE · Video rein. Text raus. Lokal auf deinem Mac.

  transcribe                          Übersicht und Terminaldialog öffnen
  transcribe "/Pfad/Aufnahme.ts"       Datei transkribieren
  transcribe "/Pfad/Archiv.rar"        Entpacken und Inhalte transkribieren
  transcribe "/Pfad/Archiv.001"        Zusammengehörige Teile verarbeiten
  transcribe "/Pfad/Ordner"            Alle enthaltenen Aufnahmen
  transcribe "https://mega.nz/…#…"     MEGA-Datei oder -Ordner
  transcribe datei1 datei2             Mehrere Quellen

  -l, --language de                   Sprache (Standard: auto)
  -o, --output "/Pfad/Transkripte"     Ausgabeordner
  -m, --model small                   tiny, base, small, medium, large-v3-turbo
      --timestamps                    Zeitstempel im Text
      --cpu                           CPU statt GPU verwenden
      --max-extract-gb 100             Maximale entpackte Archivgröße
      --keep-work                     Temporäre Arbeitsdateien behalten
      --open                          Ergebnisordner im Finder öffnen
      --history                       Gespeicherte Transkripte auflisten
      --organize-history              Alte Zeitstempelordner lesbar benennen
      --setup                         Lokales Modell einmalig herunterladen
      --doctor                        Installation prüfen
  -h, --help                          Hilfe anzeigen

  Ausgabe: Videoname — Datum_Stunde-Minute.txt (lokale Uhrzeit).
  Beispiel: Why I Start With Mindset — 2026-12-27_16-06.txt
  Alle Archivteile müssen zusammenliegen. Verschlüsselte Archive benötigen
  dein Passwort (geschützte Eingabe oder TRANSCRIBE_ARCHIVE_PASSWORD).
  Projekt: ${projectRoot}
`);
}

async function ask(question) {
  ui.stop();
  if (!process.stdin.isTTY) throw new Error('Diese Eingabe braucht ein interaktives Terminal. Für Archive ggf. TRANSCRIBE_ARCHIVE_PASSWORD setzen.');
  const result = await prompts({
    name: 'value', hint: '↑/↓ wählen · Enter öffnen · Strg+C beenden', optionsPerPage: 8,
    ...question,
  }, { onCancel() { cancel.abort(new Error('Abgebrochen.')); return false; } });
  cancel.signal.throwIfAborted();
  if (result.value === undefined) throw new Error('Abgebrochen.');
  return result.value;
}

function openPath(path) {
  const child = spawn('/usr/bin/open', [path], { stdio: 'ignore' });
  child.once('error', () => ui.log(`Konnte nicht geöffnet werden: ${path}`));
  child.unref();
}

async function diagnose(runtime, model) {
  ui.section('INSTALLATION');
  const labels = { ffmpeg: 'Video und Audio lesen', ffprobe: 'Tonspuren erkennen', sevenzip: 'Archive entpacken', whisper: 'Sprache lokal erkennen' };
  for (const [name, path] of Object.entries(runtime)) {
    ui.line(`${path ? '✓' : '✗'} ${labels[name]}`);
    ui.log(path || 'Fehlt – brew install ffmpeg sevenzip whisper.cpp');
  }
  const available = await hasModel(model);
  ui.line(`${available ? '✓' : '✗'} Sprachmodell ${model} ${available ? 'bereit' : 'fehlt – transcribe --setup ausführen'}`);
  ui.line();
  ui.line(`Projekt: ${projectRoot}`);
}

async function browseHistory(root, interactive = true) {
  const history = await readHistory(root);
  ui.section('GESPEICHERTE TRANSKRIPTE');
  if (!history.length) { ui.line('Hier erscheinen deine fertigen Aufnahmen.'); ui.log(root); return; }
  if (!interactive || !process.stdin.isTTY) {
    for (const item of history) {
      ui.line(`${historyDate(item.started)} · ${item.files.length} Textdatei${item.files.length === 1 ? '' : 'en'}`);
      ui.line(ui.strong(short(item.title, ui.width())));
      ui.line(item.directory);
      ui.line();
    }
    return;
  }
  const directory = await ask({ type: 'select', message: 'Aufnahme auswählen', choices: [
    ...history.map((item) => ({ title: short(item.title, ui.width() - 3), description: `${historyDate(item.started)} · ${item.files.length} Textdatei${item.files.length === 1 ? '' : 'en'} · ${duration(item.duration)} Aufnahme`, value: item.directory })),
    { title: '← Zurück', value: null },
  ] });
  if (!directory) return;
  const selected = history.find((item) => item.directory === directory);
  const action = await ask({ type: 'select', message: short(selected.title, ui.width() - 5), choices: [
    { title: 'Textdatei öffnen', description: 'Im Standardprogramm deines Macs', value: 'text', disabled: !selected.files.length },
    { title: 'Ordner im Finder öffnen', value: 'folder' },
    { title: '← Zurück', value: null },
  ] });
  if (action === 'folder') openPath(selected.directory);
  if (action === 'text') {
    if (selected.files.length === 1) { openPath(selected.files[0].path); return; }
    const file = await ask({ type: 'select', message: 'Welches Transkript?', choices: [
      ...(selected.combined ? [{ title: 'Alle Aufnahmen zusammen', value: selected.combined }] : []),
      ...selected.files.map((entry) => ({ title: short(entry.title, ui.width() - 3), description: `${duration(entry.duration)} Aufnahme`, value: entry.path })),
      { title: '← Zurück', value: null },
    ] });
    if (file) openPath(file);
  }
}

async function settings(options) {
  ui.section('EINSTELLUNGEN FÜR DIESE SITZUNG');
  while (!cancel.signal.aborted) {
    const action = await ask({ type: 'select', message: 'Was möchtest du anpassen?', choices: [
      { title: `Sprache          ${languageNames[options.language] || options.language}`, value: 'language' },
      { title: `Zeitstempel      ${options.timestamps ? 'An' : 'Aus'}`, description: 'Zeitpositionen im Transkript, unabhängig vom Dateinamen', value: 'timestamps' },
      { title: `Sprachmodell     ${options.model}`, value: 'model' },
      { title: 'Ausgabeordner', description: options.output, value: 'output' },
      { title: `Rechenleistung   ${options.cpu ? 'Nur CPU' : 'GPU automatisch, sonst CPU'}`, value: 'cpu' },
      { title: '← Zurück', value: null },
    ] });
    if (!action) return;
    if (action === 'timestamps') { options.timestamps = !options.timestamps; continue; }
    if (action === 'cpu') { options.cpu = !options.cpu; continue; }
    if (action === 'language') options.language = await ask({ type: 'select', message: 'Sprache der Aufnahme', initial: Math.max(0, Object.keys(languageNames).indexOf(options.language)), choices: Object.entries(languageNames).map(([value, title]) => ({ title, value })) });
    if (action === 'model') options.model = await ask({ type: 'select', message: 'Geschwindigkeit und Genauigkeit', initial: Object.keys(models).indexOf(options.model), choices: Object.keys(models).map((value) => ({
      title: value, value, description: `${({ tiny: 'Am schnellsten, gröbere Erkennung', base: 'Schnell und kompakt', small: 'Kompakt und schnell', medium: 'Genauer, benötigt mehr Zeit', 'large-v3-turbo': 'Standard für Kursvideos, große schnelle Variante' })[value]} · ca. ${models[value]} MB`,
    })) });
    if (action === 'output') options.output = localPath(await ask({ type: 'text', message: 'Transkripte speichern unter', initial: options.output, validate: (value) => Boolean(value.trim()) || 'Bitte einen Ordner angeben.' }));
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
  if (!Object.hasOwn(models, values.model)) throw new Error(`Unbekanntes Modell. Möglich: ${Object.keys(models).join(', ')}`);
  if (!/^(auto|[a-z]{2,3})$/.test(values.language)) throw new Error('Bitte einen Sprachcode wie de, en, tr oder auto verwenden.');
  const maxGb = Number(values['max-extract-gb']);
  if (!Number.isFinite(maxGb) || maxGb <= 0) throw new Error('--max-extract-gb muss eine positive Zahl sein.');
  const runtime = await tools();
  const options = {
    tools: runtime, model: values.model, language: values.language,
    output: values.output ? localPath(values.output) : join(projectRoot, 'transcripts'),
    timestamps: values.timestamps, cpu: values.cpu, keepWork: values['keep-work'],
    maxExtractBytes: maxGb * 1024 ** 3, signal: cancel.signal, log: ui.log, onProgress: ui.progress, onEvent: ui.event,
    password: process.env.TRANSCRIBE_ARCHIVE_PASSWORD,
    askPassword: process.stdin.isTTY ? async (name, retry) => ask({ type: 'password', message: `${retry ? 'Passwort erneut' : 'Archivpasswort'} für ${name}` }) : undefined,
  };
  if (values.doctor || positionals[0] === 'doctor') { await diagnose(runtime, options.model); return; }
  if (values.history || positionals[0] === 'history') { await browseHistory(options.output, false); return; }
  if (values['organize-history']) {
    const result = await organizeHistory(options.output);
    ui.line(`${result.renamed.length} bisherige${result.renamed.length === 1 ? 'r Ordner' : ' Ordner'} lesbar benannt.`);
    result.errors.forEach((entry) => ui.line(`${entry.directory}: ${entry.error}`));
    process.exitCode = result.errors.length ? 1 : 0;
    return;
  }
  if (values.setup || positionals[0] === 'setup') {
    if (Object.values(runtime).some((path) => !path)) throw new Error('Bitte zuerst installieren: brew install ffmpeg sevenzip whisper.cpp');
    await ensureModel(options.model, options);
    await diagnose(runtime, options.model);
    return;
  }
  async function processSources(sources) {
    if (!sources.length) throw new Error('Bitte eine Datei, einen Ordner oder einen vollständigen Downloadlink angeben.');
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
  while (!cancel.signal.aborted) {
    const history = await readHistory(options.output);
    ui.header(options, history.reduce((total, item) => total + item.files.length, 0), Object.values(runtime).every(Boolean) && await hasModel(options.model));
    const action = await ask({ type: 'select', message: 'Was möchtest du machen?', choices: [
      { title: 'Transkription starten', description: 'Datei, Ordner, Archiv oder MEGA-Link', value: 'new' },
      { title: 'Gespeicherte Transkripte', description: 'Nach Videoname und Datum auswählen', value: 'history' },
      { title: 'Einstellungen', description: 'Sprache, Zeitstempel, Modell und Ausgabe', value: 'settings' },
      { title: 'Installation prüfen', value: 'doctor' },
      { title: 'Beenden', value: 'quit' },
    ] });
    if (action === 'quit') break;
    try {
      if (action === 'doctor') { await diagnose(runtime, options.model); continue; }
      if (action === 'history') { await browseHistory(options.output); continue; }
      if (action === 'settings') { await settings(options); continue; }
      ui.section('NEUE TRANSKRIPTION');
      ui.line('Datei oder Ordner hineinziehen – oder einen Link einfügen.');
      ui.log('Auch mehrere Pfade und komplette MEGA-Ordner sind möglich.');
      ui.line();
      const input = await ask({ type: 'text', message: 'Quelle', validate: (value) => Boolean(value.trim()) || 'Bitte einen Pfad oder Link eingeben.' });
      await processSources(await parseInteractiveSources(input));
    } catch (error) {
      if (cancel.signal.aborted) throw error;
      ui.section('DAS HAT NOCH NICHT GEKLAPPT');
      ui.line(error.message);
    }
  }
}

main().catch((error) => {
  ui.stop();
  console.error(`\n  ${cancel.signal.aborted ? 'Abgebrochen. Bereits gespeicherte Transkripte bleiben erhalten.' : error.message}\n`);
  process.exitCode = cancel.signal.aborted ? 130 : 1;
}).finally(() => ui.stop());
