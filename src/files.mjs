import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, lstat, readdir, stat, statfs, open, rename, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));

export function safeName(name) {
  const clean = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').trim() || 'Datei';
  if (Buffer.byteLength(clean) <= 200) return clean;
  const suffix = clean.match(/(\.part\d+\.rar|\.(?:zip|7z|rar)\.\d{3,}|\.\d{3,}|\.[rz]\d+|\.[^.]{1,12})$/i)?.[1] || '';
  const prefix = Array.from(suffix ? clean.slice(0, -suffix.length) : clean);
  while (prefix.length && Buffer.byteLength(prefix.join('') + suffix) > 200) prefix.pop();
  return prefix.join('') + suffix;
}

export function localPath(value) {
  if (value.startsWith('file://')) return fileURLToPath(value);
  return resolve(value === '~' ? homedir() : value.startsWith('~/') ? join(homedir(), value.slice(2)) : value);
}

export function parsePastedSources(value) {
  const tokens = [];
  let token = '', quote = '', escaped = false;
  for (const char of value.trim()) {
    if (escaped) { token += char; escaped = false; }
    else if (char === '\\' && quote !== "'") escaped = true;
    else if (quote) { if (char === quote) quote = ''; else token += char; }
    else if (char === '"' || char === "'") quote = char;
    else if (/\s/.test(char)) { if (token) { tokens.push(token); token = ''; } }
    else token += char;
  }
  if (escaped) token += '\\';
  if (quote) throw new Error('Ein Anführungszeichen ist noch offen. Bitte den vollständigen Dateipfad einfügen.');
  if (token) tokens.push(token);
  return tokens;
}

export async function parseInteractiveSources(value) {
  const raw = value.trim();
  try { await stat(localPath(raw)); return [raw]; } catch { return parsePastedSources(raw); }
}

export async function assertFreeSpace(directory, bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return;
  const fs = await statfs(directory);
  if (fs.bavail * fs.bsize < bytes + 32 * 1024 * 1024) throw new Error(`Nicht genügend freier Speicher für ${Math.ceil(bytes / 1024 ** 3)} GB in ${directory}.`);
}

export async function* walk(directory) {
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile()) yield path;
  }
}

export async function validateExtractedTree(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const info = await lstat(path);
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) throw new Error('Das Archiv enthält einen nicht unterstützten Link oder Spezialdateieintrag.');
    if (info.isDirectory()) await validateExtractedTree(path);
  }
}

export function validateArchiveEntry(path) {
  const normalized = path.replaceAll('\\', '/');
  if (normalized.includes('\0') || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || normalized.split('/').includes('..')) {
    throw new Error('Das Archiv enthält einen Dateipfad außerhalb seines Zielordners.');
  }
}

export async function downloadHttp(url, directory, { signal, onProgress = () => {}, fallbackName = 'Download.bin', fixedName } = {}) {
  const response = await fetch(url, { signal, redirect: 'follow', headers: { 'accept-encoding': 'identity' } });
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error(`Download fehlgeschlagen (HTTP ${response.status}).`); }
  const encoding = response.headers.get('content-encoding');
  const total = encoding && encoding !== 'identity' ? 0 : Number(response.headers.get('content-length')) || 0;
  const disposition = response.headers.get('content-disposition') || '';
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition.match(/filename="([^"]+)"/i)?.[1] || disposition.match(/filename=([^;]+)/i)?.[1];
  let suggested;
  try { suggested = encoded ? decodeURIComponent(encoded) : plain || decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch { suggested = plain; }
  const name = safeName(fixedName || suggested || fallbackName);
  await mkdir(directory, { recursive: true });
  await assertFreeSpace(directory, total);
  const path = join(directory, name);
  const partial = `${path}.download`;
  try { await stat(path); throw new Error(`Der Downloadname ${name} ist doppelt. Bitte die Quellen getrennt verarbeiten.`); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let loaded = 0;
  try {
    const counted = new Transform({ transform(chunk, _, callback) { loaded += chunk.length; onProgress({ name, loaded, total }); callback(null, chunk); } });
    await pipeline(Readable.fromWeb(response.body), counted, createWriteStream(partial, { flags: 'wx' }), { signal });
    if (total && loaded !== total) throw new Error('Der Download ist unvollständig. Bitte erneut versuchen.');
    await rename(partial, path);
    return path;
  } catch (error) { await rm(partial, { force: true }); throw error; }
}

export async function joinParts(parts, destination, signal) {
  await mkdir(dirname(destination), { recursive: true });
  let total = 0;
  for (const part of parts) total += (await stat(part)).size;
  await assertFreeSpace(dirname(destination), total);
  const output = await open(destination, 'wx');
  try {
    for (const part of parts) {
      for await (const chunk of createReadStream(part)) { signal?.throwIfAborted(); await output.writeFile(chunk); }
    }
  } finally { await output.close(); }
  return destination;
}

export function within(root, path) { return path === root || path.startsWith(`${root}${sep}`); }
