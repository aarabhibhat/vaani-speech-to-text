import asyncio
import logging
import os
import sqlite3
import threading
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from starlette.websockets import WebSocketDisconnect

import numpy as np
from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field


ROOT = Path(__file__).resolve().parent
DATABASE_PATH = Path(os.getenv("DATABASE_PATH", str(ROOT.parent / "data" / "transcriptions.db")))
MODEL_NAME = os.getenv("FASTER_WHISPER_MODEL", "small")
MODEL_LANGUAGE = os.getenv("TRANSCRIPTION_LANGUAGE", "auto")
logger = logging.getLogger("speech-to-text")
_model = None
_model_lock = threading.Lock()


@contextmanager
def get_connection():
    connection = sqlite3.connect(DATABASE_PATH, timeout=10)
    try:
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        with connection:
            yield connection
    finally:
        connection.close()


def initialize_database() -> None:
    DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS transcriptions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                text TEXT NOT NULL,
                language TEXT NOT NULL DEFAULT 'auto',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )


@asynccontextmanager
async def lifespan(_: FastAPI):
    initialize_database()
    yield


app = FastAPI(title="Vaani — Live Speech to Text", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")


class TranscriptionCreate(BaseModel):
    text: str = Field(min_length=1, max_length=50_000)
    language: str = Field(default="auto", max_length=20)
    title: str | None = Field(default=None, max_length=120)


class TranscriptionUpdate(BaseModel):
    text: str = Field(min_length=1, max_length=50_000)
    title: str = Field(min_length=1, max_length=120)


def serialize(row: sqlite3.Row) -> dict:
    return dict(row)


def load_model():
    global _model
    if _model is None:
        with _model_lock:
            if _model is None:
                from faster_whisper import WhisperModel

                _model = WhisperModel(
                    MODEL_NAME,
                    device=os.getenv("WHISPER_DEVICE", "cpu"),
                    compute_type=os.getenv("WHISPER_COMPUTE_TYPE", "int8"),
                )
    return _model


def transcribe_audio(audio: bytes, language: str) -> dict:
    model = load_model()
    samples = np.frombuffer(audio, dtype="<i2").astype(np.float32) / 32768.0
    if samples.size == 0:
        return {"text": "", "language": language}

    requested_language = None if language == "auto" else language
    segments, info = model.transcribe(
        samples,
        language=requested_language,
        beam_size=1,
        vad_filter=True,
    )
    text = " ".join(segment.text.strip() for segment in segments).strip()
    return {"text": text, "language": info.language or language}


@app.get("/")
def home():
    return FileResponse(ROOT / "static" / "index.html")


@app.get("/api/health")
def health():
    return {"status": "ok", "model": MODEL_NAME}


@app.get("/api/transcriptions")
def list_transcriptions(q: str = Query(default="", max_length=200)):
    with get_connection() as connection:
        rows = connection.execute(
            """
            SELECT id, title, text, language, created_at, updated_at
            FROM transcriptions
            WHERE title LIKE ? OR text LIKE ?
            ORDER BY updated_at DESC, id DESC
            """,
            (f"%{q}%", f"%{q}%"),
        ).fetchall()
    return [serialize(row) for row in rows]


@app.post("/api/transcriptions", status_code=201)
def create_transcription(payload: TranscriptionCreate):
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Transcript cannot be blank.")
    now = datetime.now(timezone.utc).isoformat()
    title = (payload.title or text.splitlines()[0][:72]).strip() or "Untitled transcription"
    with get_connection() as connection:
        cursor = connection.execute(
            """
            INSERT INTO transcriptions (title, text, language, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (title, text, payload.language, now, now),
        )
        row = connection.execute(
            "SELECT id, title, text, language, created_at, updated_at FROM transcriptions WHERE id = ?",
            (cursor.lastrowid,),
        ).fetchone()
    return serialize(row)


@app.put("/api/transcriptions/{transcription_id}")
def update_transcription(transcription_id: int, payload: TranscriptionUpdate):
    text = payload.text.strip()
    title = payload.title.strip()
    if not text or not title:
        raise HTTPException(status_code=422, detail="Title and transcript cannot be blank.")
    now = datetime.now(timezone.utc).isoformat()
    with get_connection() as connection:
        cursor = connection.execute(
            "UPDATE transcriptions SET title = ?, text = ?, updated_at = ? WHERE id = ?",
            (title, text, now, transcription_id),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Transcription not found.")
        row = connection.execute(
            "SELECT id, title, text, language, created_at, updated_at FROM transcriptions WHERE id = ?",
            (transcription_id,),
        ).fetchone()
    return serialize(row)


@app.delete("/api/transcriptions/{transcription_id}", status_code=204)
def delete_transcription(transcription_id: int):
    with get_connection() as connection:
        cursor = connection.execute("DELETE FROM transcriptions WHERE id = ?", (transcription_id,))
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Transcription not found.")


@app.websocket("/api/transcribe/live")
# async def transcribe_live(websocket: WebSocket):
#     await websocket.accept()
#     language = MODEL_LANGUAGE
#     try:
#         while True:
#             message = await websocket.receive()
#             if message.get("text") is not None:
#                 import json

#                 request = json.loads(message["text"])
#                 if request.get("type") == "configure":
#                     language = request.get("language", "auto")
#                 continue
#             audio = message.get("bytes")
#             logger.info("Received audio chunk: %d bytes", len(audio) if audio else 0)
#             if not audio:
#                 continue
#             # try:
#             #     result = await asyncio.to_thread(transcribe_audio, audio, language)
#             #     await websocket.send_json({"type": "transcript", **result})
#             # except Exception:
#             #     logger.exception("Live audio transcription failed")
#             #     await websocket.send_json(
#             #         {"type": "error", "message": "Audio transcription failed. Check the server logs and try again."}
#             #     )
            
#             try:
#                 result = await asyncio.to_thread(transcribe_audio, audio, language)
#                 logger.info("Transcription result: %s", result.get("text"))
#                 await websocket.send_json({"type": "transcript", **result})

#             except WebSocketDisconnect:
#                 raise

#             except Exception:
#                 logger.exception("Live audio transcription failed")
#                 if websocket.client_state.name == "CONNECTED":
#                     await websocket.send_json(
#                     {
#                         "type": "error",
#                         "message": "Audio transcription failed. Check the server logs and try again."
#                     }
#                 )

#     except WebSocketDisconnect:
#         logger.info("Live transcription client disconnected")

async def transcribe_live(websocket: WebSocket):
    await websocket.accept()
    language = MODEL_LANGUAGE

    try:
        while True:
            message = await websocket.receive()

            if message.get("text") is not None:
                import json

                request = json.loads(message["text"])

                if request.get("type") == "configure":
                    language = request.get("language", "auto")

                continue

            audio = message.get("bytes")

            logger.info(
                "Received audio chunk: %d bytes",
                len(audio) if audio else 0
            )

            if not audio:
                continue

            try:
                result = await asyncio.to_thread(
                    transcribe_audio, audio, language
                )

                logger.info(
                    "Transcription result: %s",
                    result.get("text")
                )

                await websocket.send_json({
                    "type": "transcript",
                    **result
                })

            except WebSocketDisconnect:
                raise

            except Exception:
                logger.exception("Live audio transcription failed")

                try:
                    await websocket.send_json({
                        "type": "error",
                        "message": "Audio transcription failed. Check server logs."
                    })
                except WebSocketDisconnect:
                    raise

    except WebSocketDisconnect:
        logger.info("Live transcription client disconnected")
