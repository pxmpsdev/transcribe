import { basename, dirname } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { performance } from 'node:perf_hooks';

export const languageNames = { auto: 'Automatic', de: 'German', en: 'English', tr: 'Turkish', ar: 'Arabic', fr: 'French', es: 'Spanish', it: 'Italian' };

export function duration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const minutes = Math.floor(total / 60), remainder = String(total % 60).padStart(2, '0');
  return minutes >= 60 ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${remainder}` : `${minutes}:${remainder}`;
}

export function short(value, length = 65) {
  const text = stripVTControlCharacters(String(value)).replace(/[\r\n\t]/g, ' ');
  const chars = Array.from(text);
  return chars.length <= length ? text : chars.slice(0, Math.max(1, length - 1)).join('') + '…';
}

export function historyDate(date) {
  return date.toLocaleString('en-US', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function createUI({ stdout = process.stdout, stderr = process.stderr } = {}) {
  const useColor = stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
  const animated = stderr.isTTY && process.env.TERM !== 'dumb';
  const width = () => Math.min(82, Math.max(28, (stdout.columns || 80) - 4));
  const paint = (value, code) => useColor ? `\x1b[${code}m${value}\x1b[0m` : value;
  const accent = (value) => paint(value, '35');
  const muted = (value) => paint(value, '90');
  const strong = (value) => paint(value, '1');
  let timer, lastProgress = 0, statusVisible = false;
  function status(value) {
    stderr.write(`\r\x1b[2K  ${value}`);
    statusVisible = true;
  }
  function clear() {
    if (statusVisible) stderr.write('\r\x1b[2K');
    statusVisible = false;
  }
  function stop() { clearInterval(timer); timer = undefined; clear(); }
  function clearScreen() {
    stop();
    if (stdout.isTTY && process.env.TERM !== 'dumb') stdout.write('\x1b[2J\x1b[H');
  }
  function line(value = '') { stop(); stdout.write(value ? `  ${value}\n` : '\n'); }
  function rule() { line(muted('─'.repeat(width()))); }
  function section(title) { line(); line(strong(title)); rule(); }
  function log(message) { line(muted(short(message, width()))); }
  function spinner(label) {
    stop();
    if (!animated) { log(label); return; }
    const start = performance.now();
    const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
    let frame = 0;
    const render = () => {
      const elapsed = duration((performance.now() - start) / 1000);
      status(`${accent(frames[frame++ % frames.length])} ${short(label, width() - 13)} ${muted(elapsed)}`);
    };
    render();
    timer = setInterval(render, 120);
    timer.unref();
  }
  function header(settings, ready) {
    section(`${accent('TRANSCRIBE')}  ${muted('Video to text')}`);
    line(`${paint(ready ? '● Ready' : '○ Setup needed', ready ? '32' : '33')}  ${muted('·')}  ${settings.model}`);
    line(muted(`Language ${languageNames[settings.language] || settings.language} · Timestamps ${settings.timestamps ? 'on' : 'off'}`));
    line();
  }
  function event(value) {
    switch (value.type) {
      case 'preparing': section('PREPARING SOURCES'); log('Downloading links and looking for videos with audio …'); break;
      case 'found':
        line(`${value.count} video${value.count === 1 ? '' : 's'} ready${value.skipped ? ` · ${value.skipped} skipped` : ''}`);
        break;
      case 'file-start': {
        const label = `Video ${value.index}/${value.total}`;
        line();
        line(`${accent(label)}  ${strong(short(value.title, width() - label.length - 2))}`);
        if (value.folder) log(value.folder);
        break;
      }
      case 'audio-start': spinner('Preparing audio'); break;
      case 'recognition-start': spinner(`Recognizing speech · part ${value.index}/${value.total}`); break;
      case 'file-completed': line(`${paint('✓', '32')} ${value.words.toLocaleString('en-US')} words · ${duration(value.duration)} recording`); break;
      case 'file-error': line(`${paint('✗', '31')} ${short(value.error, width() - 3)}`); break;
    }
  }
  function progress({ name, loaded, total, fileIndex, fileCount, started }) {
    const label = fileCount ? `MEGA ${fileIndex}/${fileCount}` : 'Download';
    if (!animated) {
      if (started) log(`${label}  ${name}`);
      return;
    }
    if (!started && Date.now() - lastProgress < 150 && !(total && loaded >= total)) return;
    lastProgress = Date.now();
    const info = total ? `${Math.min(100, Math.floor(loaded / total * 100))}%` : `${(loaded / 1024 ** 2).toFixed(1)} MB`;
    status(`${accent(label)}  ${short(name, width() - label.length - info.length - 4)}  ${muted(info)}`);
  }
  function summary(result, elapsed) {
    const successes = result.results.filter((entry) => entry.status === 'completed');
    section(successes.length ? `${paint('✓ COMPLETE', '32')}  ${successes.length} transcript${successes.length === 1 ? '' : 's'}` : paint('NO TRANSCRIPT CREATED', '31'));
    line(muted(`Elapsed ${duration(elapsed)} · ${successes.length ? 'Text files saved locally' : 'See the job report for details'}`));
    for (const entry of successes.slice(0, 5)) {
      line(`${muted('•')} ${short(basename(entry.output), width() - 3)}`);
      const folder = dirname(entry.outputRelative ?? basename(entry.output));
      if (folder !== '.') line(`  ${muted(short(folder, width() - 2))}`);
    }
    if (successes.length > 5) line(muted(`+ ${successes.length - 5} more in the output folder`));
    line();
    line(strong('Output folder'));
    stdout.write(`  ${accent(result.output)}\n`);
    if (successes.length > 1) line(muted('Also saved: _ALL_TRANSCRIPTS.txt'));
    if (result.errors.length) {
      line();
      line(paint(`${result.errors.length} notice${result.errors.length === 1 ? '' : 's'}`, '33'));
      result.errors.forEach((error) => line(short(`${error.source}: ${error.error}`, width())));
      line(muted('See _report.json for details.'));
    }
    line();
  }
  return { line, log, rule, section, header, event, progress, summary, stop, clearScreen, accent, muted, strong, width };
}
