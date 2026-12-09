# Vaani — live speech to text

Vaani is a self-hostable, real-time transcription app for Hindi, English, and other Whisper-supported languages. It streams microphone audio from the browser in four-second chunks to a local [faster-whisper](https://github.com/SYSTRAN/faster-whisper) model and stores only transcripts the user chooses to save in SQLite. Saved transcripts can be searched, edited, copied, and deleted.

## Run locally

Python 3.11 or newer is recommended. The first recording downloads the selected Whisper model, so the server needs internet access on its first run.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:DATABASE_PATH = ".\data\transcriptions.db"
uvicorn app.main:app --reload
```

Open [http://localhost:8000](http://localhost:8000), allow microphone access, and start speaking. The first transcription can take longer while the model loads. A modern browser and `localhost` or HTTPS are required for microphone access.

## Run with Docker

```powershell
docker compose up --build
```

The app is available at [http://localhost:8000](http://localhost:8000). Docker Compose keeps the SQLite database and downloaded model in persistent volumes.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_PATH` | `./data/transcriptions.db` | SQLite database location |
| `FASTER_WHISPER_MODEL` | `small` | Whisper model size (`tiny`, `base`, `small`, `medium`, `large-v3`) |
| `TRANSCRIPTION_LANGUAGE` | `auto` | Default language code or `auto`; the UI can override it |
| `WHISPER_DEVICE` | `cpu` | Inference device (`cpu` or `cuda`) |
| `WHISPER_COMPUTE_TYPE` | `int8` | faster-whisper compute type; use `float16` for compatible GPUs |

Hindi and English are supported, and automatic detection is useful for sentences that mix languages. Whisper returns one detected language per chunk; code-switch recognition can vary with accent, microphone quality, and model size. Larger models can improve accuracy but require more memory and inference time.

## Deploy

Deploy the included Docker image to a cloud VM or a container platform that supports WebSockets and persistent storage. Mount a persistent volume at `/data` and `/root/.cache/huggingface`, expose port `8000`, and configure HTTPS at the platform's ingress or reverse proxy. Microphone access requires HTTPS outside `localhost`. CPU instances can transcribe more slowly than real time; use a GPU or a smaller model for higher throughput.

The origin repository for this workspace is a shared project repository, so this assignment app is deliberately kept in its own folder and is not pushed there. To publish this folder as its own GitHub repository, create an empty repository and push this directory using that repository's URL.

## Tests

```powershell
python -m unittest discover -s tests -v
```
