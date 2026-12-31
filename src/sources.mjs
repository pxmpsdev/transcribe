import { createWriteStream } from 'node:fs';
import { mkdir, rm, rename, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { join, relative, sep } from 'node:path';
import { File as MegaFile } from 'megajs';
import { assertFreeSpace, downloadHttp, localPath, safeName } from './files.mjs';

export function isMegaUrl(value) {
  try { return ['mega.nz', 'mega.co.nz', 'mega.io'].includes(new URL(value).hostname.toLowerCase()); } catch { return false; }
}

export async function downloadMega(url, directory, { signal, onProgress = () => {}, log = () => {}, megaFactory = MegaFile.fromURL, excludeMegaFolders } = {}) {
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
  const folders = [];
  let totalBytes = 0;
  function collect(file, parents = []) {
    if (file.directory) {
      const name = safeName(file.name || 'MEGA');
      const startCount = files.length;
      const startBytes = totalBytes;
      for (const child of file.children || []) collect(child, [...parents, name]);
      if (parents.length && files.length > startCount) {
        folders.push({
          path: join(...parents, name),
          label: join(...parents.slice(1), name),
          count: files.length - startCount,
          bytes: totalBytes - startBytes,
        });
      }
    } else {
      const name = safeName(file.name || 'MEGA-file.bin');
      files.push({ file, parents, name, path: join(...parents, name) });
      totalBytes += file.size || 0;
    }
  }
  collect(selected);
  if (!files.length) throw new Error('The MEGA link contains no downloadable files.');
  const excluded = folders.length && excludeMegaFolders
    ? await excludeMegaFolders({ name: selected.name, count: files.length, bytes: totalBytes, folders })
    : [];
  signal?.throwIfAborted();
  const included = files.filter(({ path }) => !excluded.some((folder) => path.startsWith(folder + sep)));
  if (!included.length) throw new Error('No files remain after excluding folders. Keep at least one folder or choose a different link.');
  const paths = new Set(included.map(({ path }) => path.normalize('NFC').toLowerCase()));
  if (paths.size !== included.length) throw new Error('The MEGA folder contains duplicate filenames after sanitization.');
  const downloadBytes = included.reduce((total, { file }) => total + (file.size || 0), 0);
  if (included.length < files.length) log(`MEGA · Skipping ${files.length - included.length} files (${formatTransferSize(totalBytes - downloadBytes)}).`);
  log(`MEGA · Downloading ${included.length} files (${formatTransferSize(downloadBytes)}).`);
  await mkdir(directory, { recursive: true });
  await assertFreeSpace(directory, downloadBytes);
  const pathsOut = [];
  for (const [index, { file, parents, name }] of included.entries()) {
    signal?.throwIfAborted();
    const destination = join(directory, ...parents);
    await mkdir(destination, { recursive: true });
    const path = join(destination, name);
    const partial = `${path}.download`;
    let loaded = 0;
    const progress = { name, total: file.size || 0, fileIndex: index + 1, fileCount: included.length };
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
    } catch (error) {
      await rm(partial, { force: true });
      const failure = new Error(`MEGA download failed for ${name}. ${error.message}`, { cause: error });
      failure.completedPaths = pathsOut;
      throw failure;
    }
  }
  return pathsOut;
}

export function formatTransferSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
  return `${bytes} B`;
}

export async function prepareSources(sources, workspace, options = {}) {
  const paths = [], errors = [];
  const labels = new Map();
  const downloads = join(workspace, 'downloads');
  for (const [index, source] of sources.entries()) {
    options.signal?.throwIfAborted();
    const mega = isMegaUrl(source);
    const destination = join(downloads, `mega-${index + 1}`);
    function addMegaFiles(downloaded) {
      for (const path of downloaded) labels.set(path, relative(destination, path));
      paths.push(...downloaded);
    }
    try {
      if (mega) addMegaFiles(await downloadMega(source, destination, options));
      else if (/^https?:\/\//i.test(source)) paths.push(await downloadHttp(source, downloads, { ...options, fallbackName: `Download-${index + 1}.bin` }));
      else { const path = localPath(source); await stat(path); paths.push(path); }
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const completed = error.completedPaths ?? [];
      if (mega && completed.length) {
        addMegaFiles(completed);
        options.log?.(`MEGA · Continuing with ${completed.length} fully downloaded files.`);
      }
      const quota = mega && /EOVERQUOTA|transfer quota|bandwidth|\b509\b/i.test(error.cause?.message ?? error.message);
      const message = quota
        ? 'MEGA transfer quota reached. Wait for the quota to reset, then retry with a smaller folder or download the remaining files in the MEGA app.'
        : error.message;
      errors.push({ source: /^https?:/.test(source) ? `${new URL(source).origin}${new URL(source).pathname}` : source, error: message });
    }
  }
  return { paths, labels, errors };
}
