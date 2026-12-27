import { stripVTControlCharacters } from 'node:util';
import { performance } from 'node:perf_hooks';

export const languageNames = { auto: 'Automatisch', de: 'Deutsch', en: 'Englisch', tr: 'Türkisch', ar: 'Arabisch', fr: 'Französisch', es: 'Spanisch', it: 'Italienisch' };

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
  return date.toLocaleString('de-AT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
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
    line(`${paint(ready ? '● Bereit' : '○ Einrichtung prüfen', ready ? '32' : '33')}  ${muted('Lokal auf deinem Mac · ohne API-Schlüssel')}`);
    line(`${languageNames[settings.language] || settings.language}  ${muted('·')}  Modell ${settings.model}  ${muted('·')}  Zeitstempel ${settings.timestamps ? 'an' : 'aus'}`);
    line(muted(`${count} gespeicherte${count === 1 ? 's Transkript' : ' Transkripte'}`));
    line();
  }
  function event(value) {
    switch (value.type) {
      case 'preparing': section('01  QUELLEN VORBEREITEN'); log('Dateien prüfen, Archive entpacken und Tonspuren finden …'); break;
      case 'found':
        section(`02  ${value.media.length} AUFNAHME${value.media.length === 1 ? '' : 'N'} GEFUNDEN`);
        value.media.forEach((media, index) => line(`${muted(String(index + 1).padStart(2, '0'))}  ${short(media.title, width() - 16)}  ${muted(duration(media.duration))}`));
        break;
      case 'file-start': section(`03  TRANSKRIPTION  ${value.index}/${value.total}`); line(strong(short(value.title, width()))); break;
      case 'audio-start': spinner('Tonspur vorbereiten'); break;
      case 'recognition-start': spinner(`Sprache erkennen · Abschnitt ${value.index}/${value.total}`); break;
      case 'file-completed': line(`${paint('✓', '32')} ${value.words.toLocaleString('de-DE')} Wörter · ${duration(value.duration)} Aufnahme`); break;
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
    section(successes.length ? `${paint('✓ FERTIG', '32')}  ${successes.length} Transkript${successes.length === 1 ? '' : 'e'}` : paint('KEIN TRANSKRIPT ERSTELLT', '31'));
    line(muted(`Bearbeitungszeit ${duration(elapsed)} · ${successes.length ? 'Textdateien lokal gespeichert' : 'Details im Auftragsbericht'}`));
    for (const entry of successes) line(`${muted('•')} ${short(entry.output.split('/').pop(), width() - 3)}`);
    line();
    line(strong('Ausgabeordner'));
    stdout.write(`  ${accent(result.output)}\n`);
    if (successes.length > 1) line(muted('Zusätzlich: _ALLE_TRANSKRIPTE.txt'));
    if (result.errors.length) {
      line();
      line(paint(`${result.errors.length} Hinweis${result.errors.length === 1 ? '' : 'e'}`, '33'));
      result.errors.forEach((error) => line(short(`${error.source}: ${error.error}`, width())));
      line(muted('Details stehen in _bericht.json.'));
    }
    line();
  }
  return { line, log, rule, section, header, event, progress, summary, stop, accent, muted, strong, width };
}
