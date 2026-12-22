"""Stand-in for the Gemini Live API, for testing the bench and web app without a key.

It checks the setup message and chunk size, then "translates" by emitting canned words
while it hears sound. It proves the plumbing only: nothing about quality or real lag.

Usage:
    uv run --project bench bench/fake_gemini.py [--go-away-after 20] [--drop-after 10] [--refuse]
"""

import argparse
import asyncio
import base64
import json

import numpy as np
from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed

from audio_utils import CHUNK_SAMPLES, INT16_FULL_SCALE, level_db

CHUNK_BYTES = CHUNK_SAMPLES * 2
SPEECH_DB = -45.0
CHUNKS_PER_WORD = 4
SILENT_CHUNKS_TO_END_TURN = 8
GO_AWAY_SECONDS_LEFT = 15
FAKE_OUTPUT_AUDIO = base64.b64encode(bytes(24_000 * 2 * CHUNKS_PER_WORD // 10)).decode("ascii")
WORDS = {
    "uk": "Привіт, я дуже радий тебе бачити. Як пройшов твій день? Ходімо вип'ємо кави. ".split(),
    "en": "Hello, it is so good to see you. How was your day? Let's go get a coffee. ".split(),
}


def check_setup(message: dict) -> str:
    """Return the target language, or raise ValueError as the real server would refuse."""
    setup = message["setup"]
    if "live-translate" not in setup["model"] or not setup["model"].startswith("models/"):
        raise ValueError(f"bad model {setup['model']}")
    if "inputAudioTranscription" not in setup or "outputAudioTranscription" not in setup:
        raise ValueError("transcription not enabled")
    config = setup["generationConfig"]
    if config["responseModalities"] != ["AUDIO"]:
        raise ValueError("responseModalities must be AUDIO")
    if config["translationConfig"]["echoTargetLanguage"] is not False:
        raise ValueError("echoTargetLanguage should be off")
    return config["translationConfig"]["targetLanguageCode"]


async def send(socket: ServerConnection, message: dict) -> None:
    """The real API sends JSON in binary frames, which browsers handle differently to text."""
    await socket.send(json.dumps(message, ensure_ascii=False).encode("utf-8"))


async def translate(socket: ServerConnection, target: str) -> None:
    """Emit one canned word per few loud chunks, and end the turn after a pause."""
    loud_chunks = 0
    silent_chunks = 0
    word_index = 0
    async for frame in socket:
        realtime_input = json.loads(frame).get("realtimeInput", {})
        if "audio" not in realtime_input:
            continue
        pcm = base64.b64decode(realtime_input["audio"]["data"])
        if len(pcm) != CHUNK_BYTES:
            await socket.close(1007, f"expected {CHUNK_BYTES} byte chunks, got {len(pcm)}")
            return

        samples = np.frombuffer(pcm, dtype="<i2") / INT16_FULL_SCALE
        if level_db(samples) < SPEECH_DB:
            silent_chunks += 1
            if silent_chunks == SILENT_CHUNKS_TO_END_TURN and loud_chunks >= CHUNKS_PER_WORD:
                await send(socket, {"serverContent": {"turnComplete": True}})
                loud_chunks = 0
            continue

        silent_chunks = 0
        loud_chunks += 1
        if loud_chunks % CHUNKS_PER_WORD == 0:
            word = WORDS[target][word_index % len(WORDS[target])] + " "
            word_index += 1
            audio_part = {"inlineData": {"mimeType": "audio/pcm;rate=24000",
                                         "data": FAKE_OUTPUT_AUDIO}}
            await send(socket, {"serverContent": {
                "inputTranscription": {"text": f"word{word_index} ",
                                       "languageCode": "en" if target == "uk" else "uk"},
                "outputTranscription": {"text": word, "languageCode": target},
                "modelTurn": {"parts": [audio_part]},
            }})
            # The real API reports 25 tokens each way per second of audio
            await send(socket, {"usageMetadata": {"promptTokenCount": 10,
                                                  "responseTokenCount": 10}})


async def main() -> None:
    """Serve until interrupted."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--go-away-after", type=float, help="seconds before a goAway warning")
    parser.add_argument("--drop-after", type=float, help="seconds before an abrupt disconnect")
    parser.add_argument("--refuse", action="store_true", help="reject every key")
    options = parser.parse_args()

    async def send_go_away(socket: ServerConnection) -> None:
        await asyncio.sleep(options.go_away_after)
        await send(socket, {"goAway": {"timeLeft": f"{GO_AWAY_SECONDS_LEFT}s"}})
        await asyncio.sleep(GO_AWAY_SECONDS_LEFT)
        await socket.close(1008, "goAway deadline passed")

    async def drop(socket: ServerConnection) -> None:
        await asyncio.sleep(options.drop_after)
        socket.transport.abort()

    async def handle(socket: ServerConnection) -> None:
        timers = []
        try:
            target = check_setup(json.loads(await socket.recv()))
            if options.refuse:
                await socket.close(1007, "API key not valid. Please pass a valid API key.")
                return
            await send(socket, {"setupComplete": {}})
            print(f"session open, target {target}", flush=True)
            if options.go_away_after:
                timers.append(asyncio.create_task(send_go_away(socket)))
            if options.drop_after:
                timers.append(asyncio.create_task(drop(socket)))
            await translate(socket, target)
        except (KeyError, ValueError) as error:
            await socket.close(1007, f"Invalid setup: {error}")
        except ConnectionClosed:
            pass
        finally:
            for timer in timers:
                timer.cancel()
            print(f"session closed, code {socket.close_code}", flush=True)

    async with serve(handle, "127.0.0.1", options.port, max_size=None) as server:
        print(f"Fake Gemini on ws://127.0.0.1:{options.port}", flush=True)
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
