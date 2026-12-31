<div align="center">

# Transcribe

**Local video transcription for macOS.**

[![macOS](https://img.shields.io/badge/macOS-supported-black?logo=apple)](https://www.apple.com/macos/)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Whisper](https://img.shields.io/badge/Engine-whisper.cpp-blue)](https://github.com/ggml-org/whisper.cpp)

[Quick start](#quick-start) · [Usage](#usage) · [Models](#models) · [Archives and links](#archives-and-links) · [Development](#development)

</div>

Transcribe turns recordings, folders, archives and MEGA links into searchable text files. Speech recognition runs on your Mac using whisper.cpp. No API key or transcription subscription is required.

## Quick start

Install [Homebrew](https://brew.sh) if it is not already installed. Then clone the repository and run the installer.

```sh
git clone https://github.com/pxmpsdev/transcribe.git
cd transcribe
./install.sh
```

Open a new terminal and run

```sh
transcribe
```

The installer installs the required tools through Homebrew, installs Node dependencies, registers the command in `~/.local/bin`, and downloads the default model. It adds the command directory to `~/.zprofile` if needed. Keep the project directory in place after installation.

Internet access and enough disk space are required for installation and the first model download. Local transcription works offline afterward.

## Usage

Running `transcribe` clears the visible terminal and opens the main menu. Choose **Saved transcripts** to see your history.

```sh
transcribe "$HOME/Downloads/Recording.ts"
transcribe "$HOME/Downloads/Course.zip"
transcribe "$HOME/Downloads/Course.7z.001"
transcribe "$HOME/Downloads/Course folder"
transcribe "https://mega.nz/file/FILE#SHARE_KEY"
transcribe "https://mega.nz/folder/FOLDER#SHARE_KEY"
transcribe "lecture-1.mp4" "lecture-2.mkv" --language en --timestamps
```

### Options

| Option | Purpose |
| --- | --- |
| `--language en` | Set the spoken language; default is automatic detection |
| `--model medium` | Select a local Whisper model |
| `--timestamps` | Include time positions in the transcript |
| `--output PATH` | Choose an output directory |
| `--cpu` | Run on CPU instead of GPU |
| `--open` | Open the result folder in Finder |
| `--history` | List saved transcripts |
| `--doctor` | Check installed tools and the selected model |
| `--setup` | Download the selected model |
| `--help` | Show all options |

## Models

The default is **Large V3 Turbo**, a fast large model suited to many spoken course recordings. Quality varies with language, recording quality and terminology.

| Model | Approximate download | Typical use |
| --- | ---: | --- |
| `tiny` | 78 MB | Quick checks |
| `base` | 148 MB | Low resource use |
| `small` | 488 MB | Faster everyday transcription |
| `medium` | 1.5 GB | Higher accuracy with more compute |
| `large-v3-turbo` | 1.6 GB | Default for course videos |

```sh
transcribe --setup --model small
transcribe "lecture.ts" --model small --language en
```

Model files are downloaded from the whisper.cpp model repository on Hugging Face and stored locally in `models/`. See the [Whisper model notes](https://github.com/openai/whisper#available-models-and-languages) for details.

## Archives and links

- FFmpeg detects videos by content, including TS, MP4, MKV, MOV and WEBM. Transcription requires a video stream and an audio track. PDFs, text files, images and audio-only files are skipped.
- ZIP, RAR, 7z, TAR, GZIP, BZIP2 and XZ archives can be extracted recursively.
- Multipart files such as `.001`, `.part01.rar`, `.r00` and `.z01` must be together with their other parts.
- MEGA file, folder and selected subfolder links need the complete share key after `#`. A selected subfolder link processes that branch of the share. Direct HTTP(S) downloads are also supported.
- In an interactive terminal, **Exclude folders** opens a checklist before download. Use Space to mark folders and Enter to start. Each folder shows its file count and size. Excluding a folder skips all of its descendants.
- MEGA folders show the current file, its position in the batch and its download percentage, for example `MEGA 43/88  Lesson 12.ts  64%`. PDFs and other extras are included in the download count. Downloads are temporary unless you use `--keep-work`.
- If MEGA stops a batch because its transfer quota is exhausted, Transcribe processes the files already downloaded in full and flags the run as partial. After the quota resets, run the remaining folders in smaller batches or provide files saved locally from the MEGA app.
- Password-protected archives prompt for the password. For noninteractive use, set `TRANSCRIBE_ARCHIVE_PASSWORD` in the environment.

A link to a streaming website or login page is not a direct download. Missing archive parts and unsupported codecs cannot be recovered automatically.

## Output

Each recording gets a UTF-8 text file under `transcripts/`, with its video name and local date and time. When the source includes folders, Transcribe recreates the folders that contain videos inside the run directory.

```text
transcripts/
└── Why I Start With Mindset — 2026-12-27_16-06/
    ├── Why I Start With Mindset — 2026-12-27_16-06.txt
    └── _report.json
```

Multiple recordings also produce `_ALL_TRANSCRIPTS.txt` at the run root alongside the report. Existing transcripts are preserved when names collide. The history menu can find runs inside course folders and read older reports.

Transcripts can be imported into Obsidian or used as source documents for a search index. Visual content such as slides is not extracted by speech recognition.

## Privacy and costs

Local transcription has no API charges. Your recordings and transcripts stay on your machine during local processing. Model downloads and remote source links require network access. Hardware, electricity and storage are still used. Uploading transcripts to a separate cloud AI may incur that service's costs.

## Development

```sh
npm ci
npm test
transcribe --doctor
```

Runtime dependencies are FFmpeg, 7-Zip and whisper.cpp. Tests use locally generated media and archives. The optional `npm run test:voice` smoke test requires macOS speech synthesis and the installed small model.

### Project layout

| Path | Purpose |
| --- | --- |
| `bin/` | CLI entry point and menus |
| `src/` | Media detection, downloads, extraction and transcription |
| `test/` | Automated tests and voice smoke test |
| `install.sh` | macOS installer |
| `models/` | Local model files, excluded from Git |
| `transcripts/` | Local output, excluded from Git |
