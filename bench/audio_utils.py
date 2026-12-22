"""Audio helpers for the bench: WAV loading, resampling, bleed guard, phrase detection."""

import wave
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly

GEMINI_SAMPLE_RATE = 16_000
CHUNK_SECONDS = 0.1
CHUNK_SAMPLES = int(GEMINI_SAMPLE_RATE * CHUNK_SECONDS)
INT16_FULL_SCALE = 32_768.0
SILENCE_FLOOR_DB = -120.0

# Bleed guard: ignore a channel 6 dB or more below the other.
# The hold keeps a channel open briefly so word endings are not clipped.
# Keep these two in step with docs/js/config.js.
GUARD_MARGIN_DB = 6.0
GUARD_HOLD_CHUNKS = 3

# Silence gate: a mic quieter than the chosen level is sent as silence, so people talking in
# the background are not translated. It stays open between words for the hold time.
# Keep in step with docs/js/config.js.
GATE_HOLD_CHUNKS = 8

# Stands in for a chunk where the audio stream is marked as ended
STREAM_END = b""

# Phrase detection works on short frames so phrase ends are accurate to 20 ms.
FRAME_SECONDS = 0.02
MIN_PHRASE_SECONDS = 0.3
# Speech must be at least this far above the channel's own background level.
SPEECH_ABOVE_FLOOR_DB = 12.0
# Set from the 2026-12-20 clips: background peaks near -39 dBFS, speech runs well above.
QUIETEST_SPEECH_DB = -38.0


@dataclass
class Phrase:
    """One stretch of speech on one channel, in seconds from the start of the clip."""

    start: float
    end: float


def load_stereo_wav(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """Read a 16-bit stereo WAV and return (left, right) as 16 kHz float arrays."""
    with wave.open(str(path), "rb") as wav_file:
        channel_count = wav_file.getnchannels()
        sample_width = wav_file.getsampwidth()
        source_rate = wav_file.getframerate()
        frame_bytes = wav_file.readframes(wav_file.getnframes())

    if channel_count != 2 or sample_width != 2:
        raise ValueError(
            f"{path.name}: expected 16-bit stereo, got {channel_count} channel(s) "
            f"at {sample_width * 8} bits"
        )

    interleaved = np.frombuffer(frame_bytes, dtype="<i2").astype(np.float64)
    samples = interleaved.reshape(-1, 2) / INT16_FULL_SCALE

    # resample_poly low-passes before decimating, so nothing aliases into speech
    common_factor = int(np.gcd(source_rate, GEMINI_SAMPLE_RATE))
    up = GEMINI_SAMPLE_RATE // common_factor
    down = source_rate // common_factor
    resampled = resample_poly(samples, up, down, axis=0)
    return resampled[:, 0], resampled[:, 1]


def level_db(samples: np.ndarray) -> float:
    """RMS level in dBFS."""
    if samples.size == 0:
        return SILENCE_FLOOR_DB
    mean_square = float(np.mean(samples**2))
    return max(SILENCE_FLOOR_DB, 10 * np.log10(mean_square + 1e-12))


def split_into_chunks(samples: np.ndarray, trailing_seconds: float) -> list[np.ndarray]:
    """Pad with trailing silence and cut into 100 ms chunks."""
    trailing_samples = int(trailing_seconds * GEMINI_SAMPLE_RATE)
    padded_length = len(samples) + trailing_samples
    # Round up to a whole number of chunks so the last one is full size
    chunk_count = int(np.ceil(padded_length / CHUNK_SAMPLES))
    padded = np.zeros(chunk_count * CHUNK_SAMPLES)
    padded[: len(samples)] = samples
    return np.split(padded, chunk_count)


def to_pcm16(samples: np.ndarray) -> bytes:
    """Convert float samples to little-endian 16-bit PCM."""
    clipped = np.clip(samples, -1.0, 1.0)
    return (clipped * 32_767).astype("<i2").tobytes()


def apply_bleed_guard(
    left_chunks: list[np.ndarray], right_chunks: list[np.ndarray]
) -> tuple[list[np.ndarray], list[np.ndarray]]:
    """Replace a channel's chunk with silence while it is well below the other channel.

    Mirrors docs/js/bleedGuard.js so the bench can test what the app will send.
    """
    guarded = ([], [])
    hold_remaining = [0, 0]
    for pair in zip(left_chunks, right_chunks, strict=True):
        levels = [level_db(pair[0]), level_db(pair[1])]
        for channel in (0, 1):
            other = 1 - channel
            is_well_below_other = levels[other] - levels[channel] >= GUARD_MARGIN_DB
            if not is_well_below_other:
                hold_remaining[channel] = GUARD_HOLD_CHUNKS
                guarded[channel].append(pair[channel])
            elif hold_remaining[channel] > 0:
                hold_remaining[channel] -= 1
                guarded[channel].append(pair[channel])
            else:
                guarded[channel].append(np.zeros_like(pair[channel]))
    return guarded


def apply_silence_gate(chunks: list[np.ndarray], threshold_db: float) -> list[np.ndarray]:
    """Replace a channel's chunks with silence while nobody speaks into its mic.

    Mirrors docs/js/silenceGate.js, including opening one chunk early so that the start of
    a word is kept.
    """
    is_open = []
    hold_remaining = 0
    for chunk in chunks:
        if level_db(chunk) >= threshold_db:
            hold_remaining = GATE_HOLD_CHUNKS
            is_open.append(True)
        elif hold_remaining > 0:
            hold_remaining -= 1
            is_open.append(True)
        else:
            is_open.append(False)

    gated = []
    for index, chunk in enumerate(chunks):
        is_next_loud = index + 1 < len(chunks) and level_db(chunks[index + 1]) >= threshold_db
        if is_open[index] or is_next_loud:
            gated.append(chunk)
        else:
            gated.append(np.zeros_like(chunk))
    return gated


def pause_long_silence(
    pcm_chunks: list[bytes], pause_after_seconds: float, keepalive_seconds: float | None
) -> list[bytes | None]:
    """Stop sending once a gated channel has been silent for a while.

    Args:
        pause_after_seconds: silence still sent after speech, so the translation can finish.
        keepalive_seconds: while paused, send one silent chunk this often. None sends nothing.

    Returns:
        The chunks, with None wherever nothing should be sent, and STREAM_END where a pause
        begins, so that Gemini finishes the sentence it is on.
    """
    pause_after = round(pause_after_seconds / CHUNK_SECONDS)
    keepalive_every = round(keepalive_seconds / CHUNK_SECONDS) if keepalive_seconds else 0
    scheduled = []
    silent_count = 0
    for pcm in pcm_chunks:
        silent_count = 0 if any(pcm) else silent_count + 1
        paused_for = silent_count - pause_after
        is_keepalive = keepalive_every > 0 and paused_for > 0 and paused_for % keepalive_every == 0
        if paused_for <= 0 or is_keepalive:
            scheduled.append(pcm)
        elif paused_for == 1:
            scheduled.append(STREAM_END)
        else:
            scheduled.append(None)
    return scheduled


def find_phrases(own: np.ndarray, other: np.ndarray, max_gap_seconds: float) -> list[Phrase]:
    """Find phrases spoken into this channel's own mic, skipping bleed from the other."""
    frame_samples = int(FRAME_SECONDS * GEMINI_SAMPLE_RATE)
    frame_count = len(own) // frame_samples
    own_frames = own[: frame_count * frame_samples].reshape(frame_count, frame_samples)
    other_frames = other[: frame_count * frame_samples].reshape(frame_count, frame_samples)
    own_db = 10 * np.log10(np.mean(own_frames**2, axis=1) + 1e-12)
    other_db = 10 * np.log10(np.mean(other_frames**2, axis=1) + 1e-12)

    # The 10th percentile is a good estimate of the background between words
    background_db = float(np.percentile(own_db, 10))
    threshold_db = max(QUIETEST_SPEECH_DB, background_db + SPEECH_ABOVE_FLOOR_DB)
    is_own_speech = (own_db > threshold_db) & (other_db - own_db < GUARD_MARGIN_DB)

    # Join frames into phrases, bridging pauses shorter than max_gap_seconds
    phrases: list[Phrase] = []
    for frame_index in np.flatnonzero(is_own_speech):
        start = float(frame_index * FRAME_SECONDS)
        end = start + FRAME_SECONDS
        if phrases and start - phrases[-1].end <= max_gap_seconds:
            phrases[-1].end = end
        else:
            phrases.append(Phrase(start, end))

    # Very short blips are clicks and bumps, not phrases
    long_enough = []
    for phrase in phrases:
        if phrase.end - phrase.start >= MIN_PHRASE_SECONDS:
            long_enough.append(phrase)
    return long_enough
