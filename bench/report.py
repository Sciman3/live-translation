"""Turn a bench run's logs into lag and bleed-leak figures."""

import statistics
from dataclasses import dataclass

from audio_utils import Phrase
from live_client import ChannelLog, TranscriptEvent

# Output this long after a channel's own speech ended can no longer belong to it
LEAK_WINDOW_SECONDS = 10.0


@dataclass
class PhraseLag:
    """Seconds from the end of a phrase to its translation. Negative means before the end."""

    phrase: Phrase
    first_text: float | None
    final_text: float | None
    text: str


def output_events(log: ChannelLog) -> list[TranscriptEvent]:
    """Only the translated-text updates."""
    outputs = []
    for event in log.events:
        if event.kind == "output":
            outputs.append(event)
    return outputs


def joined_text(events: list[TranscriptEvent]) -> str:
    """Full text of a run of updates (the API sends new words only, not the whole line)."""
    return "".join(event.text for event in events).strip()


def find_leaks(log: ChannelLog, phrases: list[Phrase]) -> list[TranscriptEvent]:
    """Translated text on a channel whose own speaker had not spoken recently."""
    leaks = []
    for event in output_events(log):
        has_own_speech = False
        for phrase in phrases:
            if phrase.start <= event.time <= phrase.end + LEAK_WINDOW_SECONDS:
                has_own_speech = True
        if not has_own_speech:
            leaks.append(event)
    return leaks


def measure_lags(log: ChannelLog, phrases: list[Phrase]) -> list[PhraseLag]:
    """Estimate each phrase's lag.

    The API does not say which phrase an update belongs to, so updates are shared out in
    order, in proportion to phrase length: a phrase holding 20% of the speech gets the
    matching 20% of the text. That is an estimate for phrases in the middle of a clip.
    The start of the first and the end of the last are exact.
    """
    leaks = find_leaks(log, phrases)
    events = [event for event in output_events(log) if event not in leaks]
    total_speech = sum(phrase.end - phrase.start for phrase in phrases)
    total_characters = sum(len(event.text) for event in events)
    if not events or total_speech == 0:
        return [PhraseLag(phrase, None, None, "") for phrase in phrases]

    lags = []
    speech_before = 0.0
    for phrase in phrases:
        speech_after = speech_before + phrase.end - phrase.start
        range_start = speech_before / total_speech * total_characters
        range_end = speech_after / total_speech * total_characters

        # Give each update to the phrase that holds the middle of its text
        own_events = []
        characters_seen = 0
        for event in events:
            midpoint = characters_seen + len(event.text) / 2
            if range_start <= midpoint < range_end:
                own_events.append(event)
            characters_seen += len(event.text)

        if own_events:
            first_lag = own_events[0].time - phrase.end
            final_lag = own_events[-1].time - phrase.end
            lags.append(PhraseLag(phrase, first_lag, final_lag, joined_text(own_events)))
        else:
            lags.append(PhraseLag(phrase, None, None, ""))
        speech_before = speech_after
    return lags


def format_seconds(value: float | None) -> str:
    """Fixed-width signed seconds, or a dash when there was no text."""
    if value is None:
        return "     –"
    return f"{value:+5.1f}s"


def median_line(label: str, values: list[float | None]) -> str:
    """Median and worst case of the lags that exist."""
    present = [value for value in values if value is not None]
    if not present:
        return f"    {label}: no text"
    return f"    {label}: median {statistics.median(present):+.1f}s, worst {max(present):+.1f}s"


def format_channel(log: ChannelLog, phrases: list[Phrase]) -> list[str]:
    """Report lines for one channel."""
    lags = measure_lags(log, phrases)
    leaks = find_leaks(log, phrases)
    heard = [event for event in log.events if event.kind == "input"]

    lines = [f"  {log.channel} -> {log.target}: {len(phrases)} phrase(s) spoken into this mic"]
    if log.close_note:
        lines.append(f"    SESSION CLOSED EARLY: {log.close_note}")
    for lag in lags:
        lines.append(
            f"    {lag.phrase.start:5.1f}-{lag.phrase.end:4.1f}s  "
            f"first {format_seconds(lag.first_text)}  final {format_seconds(lag.final_text)}  "
            f"{lag.text}"
        )
    if phrases:
        lines.append(median_line("lag to first text", [lag.first_text for lag in lags]))
        lines.append(median_line("lag to final text", [lag.final_text for lag in lags]))
        outputs = output_events(log)
        if outputs:
            # These two need no guess about which text belongs to which phrase
            first_wait = outputs[0].time - phrases[0].start
            last_wait = outputs[-1].time - phrases[-1].end
            lines.append(
                f"    exact: first words {first_wait:+.1f}s after speech began, "
                f"last words {last_wait:+.1f}s after it ended"
            )
    if leaks:
        lines.append(f"    BLEED LEAK, {len(leaks)} update(s): {joined_text(leaks)}")
    else:
        lines.append("    bleed leaks: none")
    if heard:
        lines.append(f"    heard: {joined_text(heard)}")
    lines.append(f"    returned audio (discarded): {log.returned_audio_seconds:.1f}s")
    return lines
