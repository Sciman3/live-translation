# Live English ↔ Ukrainian conversation translator

Two people, two clip-on mics, one phone or iPad between them. Each reads the other's words in their own language.

Either person can run the app. It asks which language they speak, then shows its buttons and the near half of the screen in that language. A button switches language at any time. **End**, then **Next person**, clears the conversation and skips the mic step when the same person is still running the app.

**App:** https://sciman3.github.io/live-translation/ (needs your own Gemini API key, which stays in your browser)

This repo has the web app and a bench that measures the translation on recorded clips.

## Bench

Replays the stereo clips in `test-audio/` into Gemini Live Translate in real time. Put the key in `.env` first.

    uv run --project bench bench/bench.py                      # all clips, both models
    uv run --project bench bench/bench.py --guard clip.wav     # with the app's bleed guard
    uv run --project bench bench/bench.py --gate -36 clip.wav  # with the app's silence gate
    uv run --project bench bench/bench.py --gate -36 --pause-after 3 clip.wav  # also stop sending in silence
    uv run --project bench bench/bench.py --help

Each run writes `report.txt`, `transcripts.csv` and `raw.jsonl` to `bench/results/<time>/` (gitignored).

- Lag per phrase is an estimate, because the API does not say which phrase a caption belongs to. The "exact" line needs no guess.
- Run without `--guard` to see what bleed does on its own.

## Web app

Static files in `docs/`, no build step. Test on the Mac with two terminals, then open `http://localhost:8766/?fake`:

    uv run --project bench bench/fake_gemini.py
    uv run --project bench bench/serve_app.py

`?fake` works only on localhost, uses canned translations and never sends a real key. Leave it off to use Gemini.

Each conversation starts by asking which mic is for English. During a conversation, **Mics** swaps the two mics if they are the wrong way round, shows the language each one hears, and sets how loud a mic must be before it is translated. The default is `GATE_DEFAULT_DB` in `docs/js/config.js`.

Small text beside the middle strip shows each speaker what was heard from their own mic, untranslated, so they can spot mistakes.

**Owner PIN:** optional, set on the home screen. It is then needed to change the spending limit, continue past it, or remove the key. It deters casual changes and is not strong security. If you forget it, clear the site's data in Safari and add your key again.

To save money, a silent mic stops sending after 3 s and its session closes after 20 s. The home screen sets a spending limit. Both are in `docs/js/config.js`.

On the iPhone, share the page server over HTTPS on your tailnet. Port 8443 leaves the existing mapping on 443 alone:

    /Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg --https=8443 http://127.0.0.1:8766

Tests: `node --test tests/*.test.mjs`

## Phase 2 hooks

| Later piece | Where it plugs in |
| --- | --- |
| Token server | `getConnectionUrl()` in `docs/js/credentials.js` |
| Caption relay | `CaptionFeed.subscribe()` in `docs/js/captions.js`; events already use the plan's format |
| iPad modes, viewer | another view class beside `docs/js/tableView.js`, subscribed to the same feed |
