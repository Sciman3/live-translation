"""Phase 1 bench: replay stereo recordings into Gemini Live Translate in real time.

Left is me (English, translated to Ukrainian); right is the other person (Ukrainian,
translated to English). Writes transcripts.csv, raw.jsonl and report.txt per run.

Usage:
    uv run --project bench bench/bench.py                       # every clip, both models
    uv run --project bench bench/bench.py --guard clip.wav      # one clip, app's bleed guard on
"""

import argparse
import asyncio
import csv
import datetime
import json
import os
import sys
from pathlib import Path

from websockets.exceptions import WebSocketException

from audio_utils import (
    apply_bleed_guard,
    apply_silence_gate,
    pause_long_silence,
    find_phrases,
    load_stereo_wav,
    split_into_chunks,
    to_pcm16,
)
from live_client import LIVE_API_URL, ChannelLog, stream_clip
from report import format_channel

PROJECT_ROOT = Path(__file__).resolve().parent.parent
CLIP_DIR = PROJECT_ROOT / "test-audio"
RESULTS_DIR = PROJECT_ROOT / "bench" / "results"
MODELS = ["gemini-4-live-translate", "gemini-3.5-live-translate-preview"]
# Silence after the clip, as a live mic would keep sending while translations finish
TRAILING_SECONDS = 8.0
DEFAULT_PHRASE_GAP_SECONDS = 0.7
# One clip at a time matches the app, which runs two sessions. More is faster, but the extra
# load can distort lag, and may hit the account limit on concurrent sessions.
DEFAULT_PARALLEL_CLIPS = 1
CSV_COLUMNS = [
    "model", "clip", "channel", "target", "clip_time_s", "wall_time",
    "kind", "text", "language", "start_offset", "end_offset",
]


def read_api_key(variable: str = "GEMINI_API_KEY") -> str:
    """Key from the environment, else from the project's gitignored .env."""
    key = os.environ.get(variable, "")
    env_path = PROJECT_ROOT / ".env"
    if not key and env_path.exists():
        for line in env_path.read_text().splitlines():
            name, _, value = line.partition("=")
            if name.strip() == variable:
                key = value.strip().strip("\"'")
    return key


def parse_arguments() -> argparse.Namespace:
    """Command line options."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("clips", nargs="*", type=Path, help="WAV files (default: test-audio/)")
    parser.add_argument("--model", action="append", help="model to run; repeat for several")
    parser.add_argument("--paid", action="store_true",
                        help="use GEMINI_API_KEY_PAID, which costs money")
    parser.add_argument("--guard", action="store_true", help="silence bleed as the app does")
    parser.add_argument("--gate", type=float, metavar="DB",
                        help="send silence while a mic is below this level, for example -38")
    parser.add_argument("--pause-after", type=float, metavar="SECONDS",
                        help="with --gate: stop sending after this much silence")
    parser.add_argument("--keepalive", type=float, metavar="SECONDS",
                        help="while paused, send 100 ms of silence this often")
    parser.add_argument("--phrase-gap", type=float, default=DEFAULT_PHRASE_GAP_SECONDS,
                        help="pause in seconds that separates two phrases")
    parser.add_argument("--parallel", type=int, default=DEFAULT_PARALLEL_CLIPS,
                        help="clips to replay at the same time")
    parser.add_argument("--url", default=LIVE_API_URL, help="use fake_gemini.py instead")
    return parser.parse_args()


def write_csv_rows(writer: csv.writer, model: str, clip: str, logs: list[ChannelLog]) -> None:
    """One row per transcript update or turn marker, in time order."""
    rows = []
    for log in logs:
        for event in log.events:
            wall_time = datetime.datetime.fromtimestamp(event.wall_time)
            rows.append([
                model, clip, log.channel, log.target, round(event.time, 3),
                wall_time.isoformat(timespec="milliseconds"), event.kind, event.text,
                event.language, event.start_offset, event.end_offset,
            ])
    rows.sort(key=lambda row: row[4])
    writer.writerows(rows)


async def run_clip(options: argparse.Namespace, api_key: str, model: str, clip: Path):
    """Stream one clip through one model. Returns the logs and the report lines."""
    left, right = load_stereo_wav(clip)
    phrases = {
        "L": find_phrases(left, right, options.phrase_gap),
        "R": find_phrases(right, left, options.phrase_gap),
    }

    left_chunks = split_into_chunks(left, TRAILING_SECONDS)
    right_chunks = split_into_chunks(right, TRAILING_SECONDS)
    if options.guard:
        left_chunks, right_chunks = apply_bleed_guard(left_chunks, right_chunks)
    if options.gate is not None:
        left_chunks = apply_silence_gate(left_chunks, options.gate)
        right_chunks = apply_silence_gate(right_chunks, options.gate)
    channels = {
        "L": ("uk", [to_pcm16(chunk) for chunk in left_chunks]),
        "R": ("en", [to_pcm16(chunk) for chunk in right_chunks]),
    }
    if options.pause_after is not None:
        for name, (target, pcm_chunks) in channels.items():
            scheduled = pause_long_silence(pcm_chunks, options.pause_after, options.keepalive)
            channels[name] = (target, scheduled)

    logs = await stream_clip(options.url, api_key, model, channels)
    source = model if options.url == LIVE_API_URL else f"{model} (FAKE SERVER, canned text)"
    guard_label = "on" if options.guard else "off"
    gate_label = "off" if options.gate is None else f"{options.gate:g} dBFS"
    lines = [f"{clip.name}  |  {source}  |  bleed guard {guard_label}  |  gate {gate_label}"
             f"  |  pause after {options.pause_after} s, keepalive {options.keepalive} s"]
    for log in logs:
        lines.extend(format_channel(log, phrases[log.channel]))
    return logs, lines


async def run_all(options: argparse.Namespace, api_key: str, clips: list[Path]) -> list[tuple]:
    """Run every model and clip pair, a few at a time.

    Returns (model, clip name, logs, report lines, has_failed) tuples in a stable order.
    """
    slots = asyncio.Semaphore(max(1, options.parallel))

    async def run_one(model: str, clip: Path) -> tuple:
        async with slots:
            try:
                logs, lines = await run_clip(options, api_key, model, clip)
                has_failed = any(log.close_note for log in logs)
            except (RuntimeError, OSError, ValueError, WebSocketException) as error:
                # Keep going: one refused model should not lose the other's results
                logs = []
                lines = [f"{clip.name}  |  {model}  |  FAILED: {error or type(error).__name__}"]
                has_failed = True
        print("\n".join(lines) + "\n", flush=True)
        return model, clip.name, logs, lines, has_failed

    runs = []
    for model in options.model or MODELS:
        for clip in clips:
            runs.append(run_one(model, clip))
    return await asyncio.gather(*runs)


def save_results(outcomes: list[tuple]) -> Path:
    """Write the CSV, raw messages and report into a new timestamped folder."""
    started = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    run_dir = RESULTS_DIR / started
    run_dir.mkdir(parents=True)
    report_lines = []
    with (
        open(run_dir / "transcripts.csv", "w", newline="", encoding="utf-8") as csv_file,
        open(run_dir / "raw.jsonl", "w", encoding="utf-8") as raw_file,
    ):
        writer = csv.writer(csv_file)
        writer.writerow(CSV_COLUMNS)
        for model, clip_name, logs, lines, _ in outcomes:
            write_csv_rows(writer, model, clip_name, logs)
            for log in logs:
                for raw in log.raw_messages:
                    entry = {"model": model, "clip": clip_name, "channel": log.channel, **raw}
                    raw_file.write(json.dumps(entry, ensure_ascii=False) + "\n")
            report_lines.extend([*lines, ""])
    (run_dir / "report.txt").write_text("\n".join(report_lines), encoding="utf-8")
    return run_dir


async def main() -> int:
    """Check the inputs, run everything, save the results."""
    options = parse_arguments()
    is_real_service = options.url == LIVE_API_URL
    key_variable = "GEMINI_API_KEY_PAID" if options.paid else "GEMINI_API_KEY"
    api_key = read_api_key(key_variable)
    if is_real_service and not api_key:
        print(f"No key. Add it after {key_variable}= in .env, then run again.", file=sys.stderr)
        return 1
    if not is_real_service:
        api_key = "fake-key"  # never hand the real key to another server

    clips = options.clips or sorted(CLIP_DIR.glob("*.wav"))
    if not clips:
        print(f"No WAV files in {CLIP_DIR}.", file=sys.stderr)
        return 1

    outcomes = await run_all(options, api_key, clips)
    run_dir = save_results(outcomes)
    print(f"Saved to {run_dir.relative_to(PROJECT_ROOT)}")
    has_any_failure = any(outcome[4] for outcome in outcomes)
    return 1 if has_any_failure else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
