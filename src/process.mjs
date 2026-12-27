import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, join } from 'node:path';

export class CommandError extends Error {
  constructor(command, code, stderr) {
    super(`${command}: ${stderr.trim() || `Exit-Code ${code}`}`);
    this.code = code;
    this.stderr = stderr;
  }
}

export async function findBinary(names) {
  for (const name of names) {
    for (const directory of [...(process.env.PATH || '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
      const path = name.includes('/') ? name : join(directory, name);
      try { await access(path, constants.X_OK); return path; } catch { /* Try the next candidate. */ }
    }
  }
  return null;
}

export function run(command, args, { signal, onStdout, onStderr, timeout = 0, maxOutput = 8 * 1024 * 1024, cwd } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, signal, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let excessive = false;
    let timer;
    if (timeout) timer = setTimeout(() => child.kill('SIGTERM'), timeout);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      onStdout?.(data);
      if (stdout.length + data.length > maxOutput) { excessive = true; child.kill('SIGTERM'); }
      else stdout += data;
    });
    child.stderr.on('data', (data) => { onStderr?.(data); stderr = (stderr + data).slice(-64 * 1024); });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (signal?.aborted) { reject(signal.reason || new Error('Abgebrochen.')); return; }
      if (excessive) { reject(new Error('Die Dateiliste ist zu groß. Bitte einen kleineren Unterordner wählen.')); return; }
      if (code !== 0) { reject(new CommandError(command, code, stderr || stdout)); return; }
      resolve({ stdout, stderr });
    });
  });
}

export async function tools() {
  const [ffmpeg, ffprobe, sevenzip, whisper] = await Promise.all([
    findBinary(['ffmpeg']), findBinary(['ffprobe']), findBinary(['7zz', '7z']), findBinary(['whisper-cli']),
  ]);
  return { ffmpeg, ffprobe, sevenzip, whisper };
}
