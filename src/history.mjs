import { mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { safeName, within } from './files.mjs';

const legacyName = /^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})-(\d{3})_[a-f0-9]{6}$/;
export const reportName = '_report.json';
export const combinedName = '_ALL_TRANSCRIPTS.txt';
async function existingReport(directory) {
  const names = await readdir(directory);
  return names.includes(reportName) ? reportName : '_bericht.json';
}
const pad = (value) => String(value).padStart(2, '0');

export function videoTitle(source) {
  const leaf = source.replaceAll('\\', '/').split('/').filter(Boolean).pop() || 'Recording';
  return safeName(leaf.slice(0, leaf.length - extname(leaf).length));
}

export function localStamp(date) {
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid recording date.');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}`;
}

function fit(value, bytes = 145) {
  const characters = Array.from(value);
  while (characters.length && Buffer.byteLength(characters.join('')) > bytes) characters.pop();
  return characters.join('').trim();
}

export function runTitle(sources) {
  const extra = sources.length > 1 ? ` + ${sources.length - 1} more` : '';
  return fit(videoTitle(sources[0] || 'Recording'), 145 - Buffer.byteLength(extra)) + extra;
}

export function datedBase(title, date) { return `${fit(safeName(title))} — ${localStamp(date)}`; }
export function datedFilename(source, date, number = 1) {
  return `${datedBase(videoTitle(source), date)}${number > 1 ? ` (${number})` : ''}.txt`;
}

export async function reserveRunDirectory(root, title, date) {
  await mkdir(root, { recursive: true });
  const name = datedBase(title, date);
  for (let count = 1; count <= 10_000; count++) {
    const path = join(root, `${name}${count > 1 ? ` (${count})` : ''}`);
    try { await mkdir(path); return path; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  throw new Error('Could not find an available folder name for this job.');
}

function startedDate(report, folder) {
  if (report.started) return new Date(report.started);
  const match = folder.match(legacyName);
  return match ? new Date(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`) : new Date(report.created);
}

export async function readHistory(root) {
  const history = [];
  async function visit(directory) {
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    const reportFile = [reportName, '_bericht.json'].find((name) =>
      entries.some((entry) => entry.name === name && entry.isFile()),
    );
    if (!reportFile) {
      for (const entry of entries) if (entry.isDirectory()) await visit(join(directory, entry.name));
      return;
    }
    try {
      const report = JSON.parse(await readFile(join(directory, reportFile), 'utf8'));
      if (!Array.isArray(report.results)) return;
      const folder = basename(directory);
      const started = startedDate(report, folder);
      if (!Number.isFinite(started.getTime())) return;
      const realDirectory = await realpath(directory);
      const files = [];
      for (const result of report.results) {
        if (result.status !== 'completed' || typeof result.output !== 'string') continue;
        const outputRelative = result.outputRelative ?? basename(result.output);
        if (typeof outputRelative !== 'string') continue;
        const path = resolve(directory, outputRelative);
        if (!within(resolve(directory), path)) continue;
        try {
          if (!within(realDirectory, await realpath(path)) || !(await stat(path)).isFile()) continue;
        } catch { continue; }
        files.push({ title: videoTitle(result.source || basename(path)), path, folder: dirname(outputRelative), duration: Number(result.duration) || 0 });
      }
      const sources = report.results.filter((result) => result.status === 'completed' && result.output).map((result) => result.source || basename(result.output));
      const combined = [combinedName, '_ALLE_TRANSKRIPTE.txt'].find((name) =>
        entries.some((entry) => entry.name === name && entry.isFile()),
      );
      history.push({ directory, folder, title: report.title ? safeName(report.title) : runTitle(sources), started, files, duration: files.reduce((total, file) => total + file.duration, 0), combined: combined ? join(directory, combined) : null, legacy: legacyName.test(folder) });
    } catch { /* Leave unrelated folders and incomplete reports untouched. */ }
  }
  await visit(root);
  return history.sort((a, b) => b.started - a.started);
}

export async function organizeHistory(root) {
  const renamed = [], errors = [];
  for (const item of await readHistory(root)) {
    if (!item.legacy || !item.files.length) continue;
    let target, moved = false;
    const moves = [];
    const reportFile = await existingReport(item.directory);
    const original = await readFile(join(item.directory, reportFile), 'utf8');
    let temporary;
    try {
      const report = JSON.parse(original);
      const outputs = report.results.filter((result) => result.status === 'completed' && result.output);
      for (const result of outputs) {
        if (dirname(resolve(result.output)) !== resolve(item.directory)) throw new Error('Saved file paths do not match this folder.');
      }
      const tracked = new Set(outputs.map((result) => basename(result.output)));
      const occupied = new Set((await readdir(item.directory)).filter((name) => !tracked.has(name)).map((name) => name.toLowerCase()));
      const plans = outputs.map((result) => {
        let count = 1, name;
        do { name = datedFilename(result.source, item.started, count++); } while (occupied.has(name.toLowerCase()));
        occupied.add(name.toLowerCase());
        return { result, old: basename(result.output), name };
      });
      target = await reserveRunDirectory(dirname(item.directory), item.title, item.started);
      await rename(item.directory, target);
      moved = true;
      for (const plan of plans) {
        if (plan.old !== plan.name) { await rename(join(target, plan.old), join(target, plan.name)); moves.push(plan); }
        plan.result.output = join(target, plan.name);
      }
      report.title = item.title;
      report.started = item.started.toISOString();
      temporary = join(target, `._bericht-${randomUUID()}.tmp`);
      await writeFile(temporary, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
      await rename(temporary, join(target, reportFile));
      renamed.push({ from: item.directory, to: target });
    } catch (error) {
      if (moved) {
        if (temporary) await rm(temporary, { force: true });
        for (const plan of moves.reverse()) await rename(join(target, plan.name), join(target, plan.old));
        await writeFile(join(target, reportFile), original);
        await rename(target, item.directory);
      } else if (target) await rm(target, { recursive: true, force: true });
      errors.push({ directory: item.directory, error: error.message });
    }
  }
  return { renamed, errors };
}
