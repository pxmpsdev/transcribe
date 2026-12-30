import { mkdir, open, readdir, stat, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertFreeSpace, joinParts, safeName, validateArchiveEntry, validateExtractedTree, walk } from './files.mjs';
import { run } from './process.mjs';

const archiveExtension = /\.(zip|rar|7z|tar|tgz|gz|bz2|xz|tbz2|txz)$/i;
const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function archiveSignature(path) {
  const file = await open(path, 'r');
  const buffer = Buffer.alloc(512);
  try { await file.read(buffer, 0, buffer.length, 0); } finally { await file.close(); }
  if (buffer.subarray(0, 4).equals(Buffer.from('Rar!'))) return 'rar';
  if (buffer.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) return '7z';
  if (buffer[0] === 0x50 && buffer[1] === 0x4b && [3, 5, 7].includes(buffer[2])) return 'zip';
  if (buffer[0] === 0x1f && buffer[1] === 0x8b) return 'gz';
  if (buffer.subarray(0, 3).toString() === 'BZh') return 'bz2';
  if (buffer.subarray(0, 6).equals(Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0])) ) return 'xz';
  if (buffer.subarray(257, 262).toString() === 'ustar') return 'tar';
  return null;
}

function continuous(parts, firstNumber, label) {
  for (let index = 0; index < parts.length; index++) {
    if (parts[index].number !== index + firstNumber) throw new Error(`${label}: Archive part ${String(index + firstNumber).padStart(3, '0')} is missing. Keep all parts in the same folder.`);
  }
}

export async function volumeGroup(path) {
  const name = basename(path), directory = dirname(path);
  const names = await readdir(directory);
  const numeric = name.match(/^(.*)\.(\d{3,})$/);
  if (numeric) {
    const pattern = new RegExp(`^${escaped(numeric[1])}\\.(\\d{${numeric[2].length}})$`, 'i');
    const parts = names.map((entry) => ({ entry, match: entry.match(pattern) })).filter(({ match }) => match).map(({ entry, match }) => ({ path: join(directory, entry), number: Number(match[1]) })).sort((a, b) => a.number - b.number);
    continuous(parts, 1, numeric[1]);
    return { first: parts[0].path, parts: parts.map((part) => part.path), numeric: true, base: numeric[1] || 'Zusammengefuegt.bin' };
  }
  const modern = name.match(/^(.*)\.part(\d+)\.rar$/i);
  if (modern) {
    const pattern = new RegExp(`^${escaped(modern[1])}\\.part(\\d+)\\.rar$`, 'i');
    const parts = names.map((entry) => ({ entry, match: entry.match(pattern) })).filter(({ match }) => match).map(({ entry, match }) => ({ path: join(directory, entry), number: Number(match[1]) })).sort((a, b) => a.number - b.number);
    continuous(parts, 1, modern[1]);
    return { first: parts[0].path, parts: parts.map((part) => part.path), numeric: false };
  }
  const old = name.match(/^(.*)\.(r\d{2,}|rar|z\d{2,}|zip)$/i);
  if (old) {
    const zip = /^z|zip$/i.test(old[2]);
    const extension = zip ? 'zip' : 'rar';
    const rootName = names.find((entry) => entry.toLowerCase() === `${old[1]}.${extension}`.toLowerCase());
    if (!rootName) throw new Error(`${old[1]}: The first .${extension} part is missing.`);
    const pattern = new RegExp(`^${escaped(old[1])}\\.${zip ? 'z' : 'r'}(\\d{2,})$`, 'i');
    const extra = names.map((entry) => ({ entry, match: entry.match(pattern) })).filter(({ match }) => match).map(({ entry, match }) => ({ path: join(directory, entry), number: Number(match[1]) })).sort((a, b) => a.number - b.number);
    if (extra.length) continuous(extra, zip ? 1 : 0, old[1]);
    return { first: join(directory, rootName), parts: [join(directory, rootName), ...extra.map((part) => part.path)], numeric: false };
  }
  return { first: path, parts: [path], numeric: false };
}

export function parseArchiveListing(text, { maxExtractBytes = 100 * 1024 ** 3, maxFiles = 20_000 } = {}) {
  const entries = [];
  let total = 0;
  for (const block of text.split(/\r?\n\s*\r?\n/)) {
    const fields = {};
    for (const line of block.split(/\r?\n/)) {
      const position = line.indexOf(' = ');
      if (position > 0) fields[line.slice(0, position)] = line.slice(position + 3);
    }
    if (!fields.Path || fields.Type) continue;
    validateArchiveEntry(fields.Path);
    if (fields['Symbolic Link'] || fields['Hard Link'] || /(^|\s)l[rwx-]{9}/.test(fields.Attributes || '')) throw new Error('The archive contains symbolic or hard links.');
    const size = Number(fields.Size || 0);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('The archive reports an invalid file size.');
    total += size;
    if (total > maxExtractBytes) throw new Error('Extracted archive exceeds the limit. Increase --max-extract-gb if needed.');
    entries.push({ path: fields.Path, size });
    if (entries.length > maxFiles) throw new Error(`The archive contains more than ${maxFiles} entries.`);
  }
  return { entries, total };
}

export async function extractArchive(path, workspace, options) {
  if (!options.tools.sevenzip) throw new Error('7-Zip is missing. Install with: brew install sevenzip');
  let password = options.password || '';
  for (let attempt = 0; attempt < 3; attempt++) {
    options.signal?.throwIfAborted();
    const output = join(workspace, 'extracted', randomUUID());
    await mkdir(output, { recursive: true });
    try {
      const listing = await run(options.tools.sevenzip, ['l', '-slt', '-ba', '-sccUTF-8', `-p${password}`, '--', path], { signal: options.signal, timeout: 120_000 });
      const { total } = parseArchiveListing(listing.stdout, options);
      await assertFreeSpace(output, total);
      options.log?.(`Extracting: ${basename(path)}`);
      await run(options.tools.sevenzip, ['x', '-y', '-bd', '-bb0', '-bso0', '-bsp0', '-bse2', '-sccUTF-8', `-p${password}`, `-o${output}`, '--', path], { signal: options.signal });
      await validateExtractedTree(output);
      return output;
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (/password|encrypted|passwort/i.test(error.stderr || error.message) && options.askPassword && attempt < 2) {
        password = await options.askPassword(basename(path), attempt > 0 || Boolean(password));
        if (!password) throw new Error(`An archive password is required for ${basename(path)}.`);
        continue;
      }
      throw new Error(`Could not extract ${basename(path)}. ${/missing|unexpected end|data error|crc|cannot find|can not open|unexpected.*end/i.test(error.message) ? 'Check all archive parts and the password.' : error.message}`);
    }
  }
  throw new Error('The archive password was not accepted.');
}

export async function probeMedia(path, ffprobe, signal) {
  try {
    const { stdout } = await run(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe,concat', '-show_entries', 'format=duration,format_name:stream=index,codec_type,codec_name,duration:stream_disposition=attached_pic,still_image,timed_thumbnails', '-of', 'json', path], { signal, timeout: 30_000 });
    const info = JSON.parse(stdout);
    const audio = info.streams?.find((stream) => stream.codec_type === 'audio');
    if (!audio) return null;
    const hasVideo = info.streams.some(({ codec_type, disposition = {} }) =>
      codec_type === 'video' && !disposition.attached_pic && !disposition.still_image && !disposition.timed_thumbnails,
    );
    return { duration: Number(info.format?.duration || audio.duration) || 0, audioIndex: audio.index, format: info.format?.format_name || '', hasVideo };
  } catch (error) { if (signal?.aborted) throw error; return null; }
}

export async function discoverMedia(paths, workspace, options) {
  const media = [], errors = [], skipped = [];
  const seen = new Set();
  async function visit(path, label, depth = 0) {
    options.signal?.throwIfAborted();
    if (depth > 8) throw new Error('Archive nesting exceeds eight levels.');
    const info = await stat(path);
    if (info.isDirectory()) {
      for await (const child of walk(path)) await guardedVisit(child, `${label}/${relative(path, child)}`, depth);
      return;
    }
    if (!info.isFile() || !info.size) { skipped.push(label); return; }
    const group = await volumeGroup(path);
    const identity = await realpath(group.first);
    if (seen.has(identity)) return;
    for (const part of group.parts) seen.add(await realpath(part));
    path = group.first;
    let signature = await archiveSignature(path);
    if (group.numeric && signature !== 'rar') {
      options.log?.(`Joining file parts: ${basename(group.first)} (${group.parts.length} parts)`);
      path = await joinParts(group.parts, join(workspace, 'assembled', randomUUID(), safeName(group.base)), options.signal);
      signature = await archiveSignature(path);
      label = label.replace(/\.\d{3,}$/, '');
    }
    if (signature) {
      const output = await extractArchive(path, workspace, options);
      await visit(output, label, depth + 1);
      return;
    }
    const details = await probeMedia(path, options.tools.ffprobe, options.signal);
    if (details?.hasVideo) media.push({ path, name: label, ...details });
    else if (!details && archiveExtension.test(path)) {
      const output = await extractArchive(path, workspace, options);
      await visit(output, label, depth + 1);
    } else skipped.push(label);
  }
  async function guardedVisit(path, label, depth) {
    try { await visit(path, label, depth); }
    catch (error) { if (options.signal?.aborted) throw error; errors.push({ source: label, error: error.message }); }
  }
  for (const path of paths) await guardedVisit(path, options.sourceLabels?.get(path) || basename(path), 0);
  return { media, errors, skipped };
}
