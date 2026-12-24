# Live English ↔ Ukrainian conversation translator

Two people, two clip-on mics, one phone or iPad between them. Each reads the other's words in their own language. In a second mode, up to six people use their own phones as mics.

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

Each conversation starts by asking which mic is for English. During a conversation, **Mics** swaps the two mics if they are the wrong way round, shows the language each one hears, and sets for each mic how loud it must be before it is translated. The default is `GATE_DEFAULT_DB` in `docs/js/config.js`.

Small text beside the middle strip shows each speaker what was heard from their own mic, untranslated, so they can spot mistakes.

**Owner PIN:** optional, set on the home screen. It is then needed to change the spending limit, continue past it, or remove the key. It deters casual changes and is not strong security. If you forget it, clear the site's data in Safari and add your key again.

To save money, a silent mic stops sending after 3 s and its session closes after 20 s. The home screen sets a spending limit under **Usage and limit**. Both are in `docs/js/config.js`.

Amounts are hidden so that guests don't feel like a burden. The gauge button in the middle strip shows the conversation's cost for 5 seconds. It turns yellow, with a short notice, when a fifth of the limit is left.

On the iPhone, share the page server over HTTPS on your tailnet. Port 8443 leaves the existing mapping on 443 alone:

    /Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg --https=8443 http://127.0.0.1:8766

Tests: `node --test tests/*.test.mjs`

**Stand up / Lay flat** (iPad only) switches between two columns read from the same side and two halves that face opposite ways.

## Own-phones mode

Choose **Own phones** on the home screen. The shared screen (`group.html`) shows a QR code. Each person scans it, picks a language, enters a name and talks into their own phone (`join.html`). Everyone reads the conversation in their own language, on the shared screen and on their phone. The clip-on mics stay the main mode and share none of its running parts.

- **Voice** goes from each phone straight to Google. The phones never get the Gemini key, only short passes that the shared screen creates.
- **Text, names and passes** go through a small relay on Cloudflare (`relay/`), encrypted with a key that is only in the QR code. The relay stores nothing.
- **Talking:** people hold a button while they talk. Each phone can switch to hands-free.
- **Whose voice:** with hands-free, every phone hears everybody, so the phones compare how well each hears a voice, and only the nearest one sends it (`docs/js/nearestPhone.js`).
- **Spending** from all phones counts toward the same limit. Phones stop using Gemini when the shared screen pauses or disappears.
- **Phones only:** the crossed-out eye on the shared screen hides the conversation there and shows the code instead. That screen still runs the room, so it must stay on.
- Removing someone changes the code. A new conversation needs everyone to scan again.

Test on the Mac with a third terminal, and join from a second browser window:

    cd relay && npm install && npm run dev

Publish the relay on your own Cloudflare account (the free plan is enough). Put your site in `ALLOWED_ORIGINS` in `relay/wrangler.jsonc`, then:

    cd relay && npx wrangler login && npm run deploy

Put the address it prints in `RELAY_URL` in `docs/js/config.js` and in the security policy at the top of `group.html` and `join.html`.

## Phase 2 hooks

| Later piece | Where it plugs in |
| --- | --- |
| Passes instead of the key | `createPass()` in `docs/js/passes.js` |
| Caption relay | `docs/js/relayClient.js`, fed by `CaptionFeed.subscribe()` in `docs/js/captions.js` |
| iPad modes, viewer | another view class beside `docs/js/tableView.js`, subscribed to the same feed |
