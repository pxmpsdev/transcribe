import { createWriteStream } from 'node:fs';
import { mkdir, rm, rename, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { join, relative } from 'node:path';
import { File as MegaFile } from 'megajs';
import { assertFreeSpace, downloadHttp, localPath, safeName } from './files.mjs';

export function isMegaUrl(value) {
  try { return ['mega.nz', 'mega.co.nz', 'mega.io'].includes(new URL(value).hostname.toLowerCase()); } catch { return false; }
}

export async function downloadMega(url, directory, { signal, onProgress = () => {}, log = () => {}, megaFactory = MegaFile.fromURL } = {}) {
  const parsed = new URL(url);
  if (!parsed.hash || parsed.hash === '#') throw new Error('The MEGA link requires the full share key after #.');
  parsed.hostname = 'mega.nz';
  const subfolder = parsed.pathname.startsWith('/folder/') && parsed.hash.match(/^#([\w-]+)\/folder\/([\w-]+)$/);
  if (subfolder) parsed.hash = subfolder[1];
  const root = megaFactory(parsed.toString(), subfolder ? { loadedFile: subfolder[2] } : undefined);
  log('MEGA · Reading the shared file list …');
  const selected = await root.loadAttributes();
  signal?.throwIfAborted();
  const files = [];
  const paths = new Set();
  function collect(file, parents = []) {
    if (file.directory) for (const child of file.children || []) collect(child, [...parents, safeName(file.name || 'MEGA')]);
    else {
      const relative = [...parents, safeName(file.name || 'MEGA-file.bin')].join('/');
      if (paths.has(relative.toLowerCase())) throw new Error('The MEGA folder contains duplicate filenames after sanitization.');
      paths.add(relative.toLowerCase());
      files.push({ file, parents, name: safeName(file.name || 'MEGA-file.bin') });
    }
  }
  collect(selected);
  if (!files.length) throw new Error('The MEGA link contains no downloadable files.');
  await mkdir(directory, { recursive: true });
  await assertFreeSpace(directory, files.reduce((total, { file }) => total + (file.size || 0), 0));
  const pathsOut = [];
  for (const [index, { file, parents, name }] of files.entries()) {
    signal?.throwIfAborted();
    const destination = join(directory, ...parents);
    await mkdir(destination, { recursive: true });
    const path = join(destination, name);
    const partial = `${path}.download`;
    let loaded = 0;
    const progress = { name, total: file.size || 0, fileIndex: index + 1, fileCount: files.length };
    onProgress({ ...progress, loaded, started: true });
    try {
      const download = file.download({ maxConnections: 2 });
      download.on('data', (chunk) => {
        loaded += chunk.length;
        onProgress({ ...progress, loaded });
      });
      await pipeline(download, createWriteStream(partial, { flags: 'wx' }), { signal });
      if (file.size && loaded !== file.size) throw new Error(`MEGA file ${name} was not fully downloaded.`);
      await rename(partial, path);
      pathsOut.push(path);
    } catch (error) { await rm(partial, { force: true }); throw new Error(`MEGA download failed: ${error.message}`, { cause: error }); }
  }
  return pathsOut;
}

export async function prepareSources(sources, workspace, options = {}) {
  const paths = [], errors = [];
  const labels = new Map();
  const downloads = join(workspace, 'downloads');
  for (const [index, source] of sources.entries()) {
    options.signal?.throwIfAborted();
    try {
      if (isMegaUrl(source)) {
        const destination = join(downloads, `mega-${index + 1}`);
        const downloaded = await downloadMega(source, destination, options);
        for (const path of downloaded) labels.set(path, relative(destination, path));
        paths.push(...downloaded);
      }
      else if (/^https?:\/\//i.test(source)) paths.push(await downloadHttp(source, downloads, { ...options, fallbackName: `Download-${index + 1}.bin` }));
      else { const path = localPath(source); await stat(path); paths.push(path); }
    } catch (error) {
      if (options.signal?.aborted) throw error;
      errors.push({ source: /^https?:/.test(source) ? `${new URL(source).origin}${new URL(source).pathname}` : source, error: error.message });
    }
  }
  return { paths, labels, errors };
}
