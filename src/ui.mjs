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
  let timer, lastProgress = 0;
  function clear() { if (animated) stderr.write('\r\x1b[2K'); }
  function stop() { clearInterval(timer); timer = undefined; clear(); }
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
      stderr.write(`\r\x1b[2K  ${accent(frames[frame++ % frames.length])} ${short(label, width() - 13)} ${muted(elapsed)}`);
    };
    render();
    timer = setInterval(render, 120);
    timer.unref();
  }
  function header(settings, count, ready) {
    section(`${accent('TRANSCRIBE')}  ${muted('VIDEO → TEXT')}`);
    line(`${paint(ready ? '● Ready' : '○ Check setup', ready ? '32' : '33')}  ${muted('Local on your Mac · no API key')}`);
    line(`${languageNames[settings.language] || settings.language}  ${muted('·')}  Model ${settings.model}  ${muted('·')}  Timestamps ${settings.timestamps ? 'on' : 'off'}`);
    line(muted(`${count} saved${count === 1 ? ' transcript' : ' transcripts'}`));
    line();
  }
  function event(value) {
    switch (value.type) {
      case 'preparing': section('01  PREPARING SOURCES'); log('Checking files, extracting archives and finding audio tracks …'); break;
      case 'found':
        section(`02  ${value.media.length} RECORDING${value.media.length === 1 ? '' : 'S'} FOUND`);
        value.media.forEach((media, index) => line(`${muted(String(index + 1).padStart(2, '0'))}  ${short(media.title, width() - 16)}  ${muted(duration(media.duration))}`));
        break;
      case 'file-start': section(`03  TRANSCRIPTION  ${value.index}/${value.total}`); line(strong(short(value.title, width()))); break;
      case 'audio-start': spinner('Preparing audio'); break;
      case 'recognition-start': spinner(`Recognizing speech · part ${value.index}/${value.total}`); break;
      case 'file-completed': line(`${paint('✓', '32')} ${value.words.toLocaleString('en-US')} words · ${duration(value.duration)} recording`); break;
      case 'file-error': line(`${paint('✗', '31')} ${short(value.error, width() - 3)}`); break;
    }
  }
  function progress({ name, loaded, total }) {
    if (!animated || Date.now() - lastProgress < 200) return;
    stop();
    lastProgress = Date.now();
    const info = total ? `${Math.min(100, Math.floor(loaded / total * 100))} %` : `${(loaded / 1024 ** 2).toFixed(1)} MB`;
    stderr.write(`\r\x1b[2K  ${accent('↓')} ${short(name, width() - 20)}  ${info} ${muted(`· ${(loaded / 1024 ** 2).toFixed(1)} MB`)}`);
  }
  function summary(result, elapsed) {
    const successes = result.results.filter((entry) => entry.status === 'completed');
    section(successes.length ? `${paint('✓ COMPLETE', '32')}  ${successes.length} transcript${successes.length === 1 ? '' : 's'}` : paint('NO TRANSCRIPT CREATED', '31'));
    line(muted(`Elapsed ${duration(elapsed)} · ${successes.length ? 'Text files saved locally' : 'See the job report for details'}`));
    for (const entry of successes) line(`${muted('•')} ${short(entry.output.split('/').pop(), width() - 3)}`);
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
  return { line, log, rule, section, header, event, progress, summary, stop, accent, muted, strong, width };
}
