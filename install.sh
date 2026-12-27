#!/bin/bash
set -euo pipefail
PROJECT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
if ! command -v brew >/dev/null 2>&1; then
  for candidate in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [ -x "$candidate" ]; then eval "$("$candidate" shellenv)"; break; fi
  done
fi
if ! command -v brew >/dev/null 2>&1; then
  echo "Homebrew fehlt. Installiere es von https://brew.sh und starte ./install.sh erneut." >&2
  exit 1
fi
echo "Installiere lokale Werkzeuge mit Homebrew …"
brew install node ffmpeg sevenzip whisper.cpp
eval "$(brew shellenv)"
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' || { echo "Node.js 22 oder neuer erforderlich." >&2; exit 1; }
cd "$PROJECT_DIR"
npm ci --no-audit --no-fund
mkdir -p "$HOME/.local/bin"
node --input-type=module - "$PROJECT_DIR" "$HOME/.local/bin/transcribe" <<'NODE'
import { writeFile, chmod } from 'node:fs/promises';
const [root, target] = process.argv.slice(2);
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
await writeFile(target, '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' + quote(root + '/bin/transcribe.mjs') + ' "$@"\n', { flag: 'w' });
await chmod(target, 0o755);
NODE
PATH="$HOME/.local/bin:$PATH"
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) exit 1 ;; esac
PROFILE="$HOME/.zprofile"
if ! grep -Fq '# Transcribe CLI' "$PROFILE" 2>/dev/null; then
  printf '\n# Transcribe CLI\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$PROFILE"
fi
echo "Lade das lokale Standardmodell (einmalig) …"
node bin/transcribe.mjs --setup
echo 'Fertig. Öffne ein neues Terminal und gib transcribe ein.'
