"""Minimal Gemini Live Translate client that logs every server message.

It sends the same JSON as the web app (docs/js/liveSession.js), so behaviour seen in the
bench carries over. Field names follow
https://ai.google.dev/gemini-api/docs/live-api/live-translate (checked 2026-12-21).
"""

import asyncio
import base64
import json
import time
from dataclasses import dataclass, field

from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

from audio_utils import CHUNK_SECONDS, GEMINI_SAMPLE_RATE, STREAM_END

LIVE_API_URL = (
    "wss://generativelanguage.googleapis.com/ws/"
    "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
)
SETUP_TIMEOUT_SECONDS = 15
# After the last audio, how long to wait for late translations
DRAIN_SECONDS = 5
OUTPUT_BYTES_PER_SECOND = 24_000 * 2


@dataclass
class TranscriptEvent:
    """One transcript update. `time` is seconds on the clip's own clock."""

    time: float
    wall_time: float
    kind: str
    text: str
    language: str
    start_offset: str
    end_offset: str


@dataclass
class ChannelLog:
    """Everything one session returned."""

    channel: str
    target: str
    events: list[TranscriptEvent] = field(default_factory=list)
    raw_messages: list[dict] = field(default_factory=list)
    returned_audio_seconds: float = 0.0
    close_note: str = ""


def build_setup(model: str, target: str) -> dict:
    """Setup message: translate into `target`, stay silent on speech already in it."""
    return {
        "setup": {
            "model": f"models/{model}",
            "inputAudioTranscription": {},
            "outputAudioTranscription": {},
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "translationConfig": {
                    "targetLanguageCode": target,
                    "echoTargetLanguage": False,
                },
            },
        }
    }


async def open_session(url: str, api_key: str, model: str, target: str) -> ClientConnection:
    """Connect, send setup and wait for the server to accept it."""
    # The key goes in a header, not the URL, so it cannot end up in error output
    socket = await connect(url, additional_headers={"x-goog-api-key": api_key}, max_size=None)
    try:
        await socket.send(json.dumps(build_setup(model, target)))
        first_message = await asyncio.wait_for(socket.recv(), SETUP_TIMEOUT_SECONDS)
    except ConnectionClosed as error:
        raise RuntimeError(f"Gemini refused the {target} session: {error}") from error
    if "setupComplete" not in json.loads(first_message):
        raise RuntimeError(f"Unexpected first message for {target}: {first_message[:300]}")
    return socket


async def send_audio(
    socket: ClientConnection, pcm_chunks: list[bytes | None], clock_start: float
) -> None:
    """Send chunks at the moment a live mic would have finished recording each one.

    None means the audio is paused: nothing is sent for that chunk.
    """
    for index, pcm in enumerate(pcm_chunks):
        # Pace against an absolute clock: sleeping a fixed 100 ms per chunk would drift
        due = clock_start + (index + 1) * CHUNK_SECONDS
        await asyncio.sleep(max(0.0, due - time.monotonic()))
        if pcm is None:
            continue
        if pcm == STREAM_END:
            await socket.send(json.dumps({"realtimeInput": {"audioStreamEnd": True}}))
            continue
        audio = {
            "data": base64.b64encode(pcm).decode("ascii"),
            "mimeType": f"audio/pcm;rate={GEMINI_SAMPLE_RATE}",
        }
        await socket.send(json.dumps({"realtimeInput": {"audio": audio}}))
    await socket.send(json.dumps({"realtimeInput": {"audioStreamEnd": True}}))


def record_message(log: ChannelLog, message: dict, elapsed: float) -> None:
    """Store transcripts, count returned audio, and drop the audio itself."""
    content = message.get("serverContent", {})

    # Returned speech is unused: count its length, then discard it
    for part in content.get("modelTurn", {}).get("parts", []):
        inline = part.get("inlineData")
        if inline and "data" in inline:
            audio_bytes = len(base64.b64decode(inline["data"]))
            log.returned_audio_seconds += audio_bytes / OUTPUT_BYTES_PER_SECOND
            inline["data"] = f"<{audio_bytes} bytes dropped>"

    transcript_fields = {
        "input": "inputTranscription",
        "interim_input": "interimInputTranscription",
        "output": "outputTranscription",
    }
    for kind, field_name in transcript_fields.items():
        transcript = content.get(field_name)
        if transcript and transcript.get("text"):
            log.events.append(
                TranscriptEvent(
                    time=elapsed,
                    wall_time=time.time(),
                    kind=kind,
                    text=transcript["text"],
                    language=transcript.get("languageCode", ""),
                    start_offset=str(transcript.get("startOffset", "")),
                    end_offset=str(transcript.get("endOffset", "")),
                )
            )

    # Turn markers matter: they show whether the API ever says a phrase is finished
    for marker in ("generationComplete", "turnComplete", "interrupted"):
        if content.get(marker):
            log.events.append(TranscriptEvent(elapsed, time.time(), marker, "", "", "", ""))
    if "goAway" in message:
        time_left = str(message["goAway"].get("timeLeft", ""))
        log.events.append(TranscriptEvent(elapsed, time.time(), "goAway", time_left, "", "", ""))

    log.raw_messages.append({"t": round(elapsed, 3), "message": message})


async def receive_all(socket: ClientConnection, log: ChannelLog, clock_start: float) -> None:
    """Log every message until the socket closes."""
    try:
        async for frame in socket:
            record_message(log, json.loads(frame), time.monotonic() - clock_start)
    except ConnectionClosed as error:
        log.close_note = str(error)


async def stream_clip(
    url: str, api_key: str, model: str, channels: dict[str, tuple[str, list[bytes | None]]]
) -> list[ChannelLog]:
    """Stream every channel at once, each into its own session, on one shared clock.

    Args:
        channels: channel name -> (target language, PCM chunks).
    """
    sockets = {}
    try:
        for name, (target, _) in channels.items():
            sockets[name] = await open_session(url, api_key, model, target)

        clock_start = time.monotonic()
        logs = []
        receivers = []
        senders = []
        for name, (target, pcm_chunks) in channels.items():
            log = ChannelLog(name, target)
            logs.append(log)
            receivers.append(
                asyncio.create_task(receive_all(sockets[name], log, clock_start))
            )
            senders.append(send_audio(sockets[name], pcm_chunks, clock_start))

        # One dropped session must not hide the other's results
        send_outcomes = await asyncio.gather(*senders, return_exceptions=True)
        for log, outcome in zip(logs, send_outcomes, strict=True):
            if isinstance(outcome, ConnectionClosed):
                log.close_note = f"closed while sending: {outcome}"
            elif isinstance(outcome, BaseException):
                raise outcome
        await asyncio.sleep(DRAIN_SECONDS)
    finally:
        for socket in sockets.values():
            await socket.close()
    await asyncio.gather(*receivers)
    return logs
