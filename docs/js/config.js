// All tunable values in one place. No secrets: this file is public.

export const MODEL = 'gemini-4-live-translate';

// With a pass instead of the key
export const PASS_API_URL =
  'wss://generativelanguage.googleapis.com/ws/' +
  'google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
export const CREATE_PASS_URL = 'https://generativelanguage.googleapis.com/v1beta/auth_tokens';

export const LIVE_API_URL =
  'wss://generativelanguage.googleapis.com/ws/' +
  'google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

// One channel per speaker, named by the language they speak. `target` is what it is translated to.
// `side` is where the mic is when the mics are not swapped.
export const CHANNELS = [
  { side: 'left', speaker: 'en', target: 'uk' },
  { side: 'right', speaker: 'uk', target: 'en' },
];

// Audio format the Live API expects
export const GEMINI_SAMPLE_RATE = 16000;
export const CHUNK_SECONDS = 0.1;

// Bleed guard: ignore a channel 6 dB or more below the other.
// The hold keeps a channel open for 300 ms so word endings are not clipped.
// Keep these two in step with bench/audio_utils.py.
export const GUARD_MARGIN_DB = 6;
export const GUARD_HOLD_CHUNKS = 3;

// Silence gate: a mic quieter than this is sent as silence. In the 2026-12-20 clips the
// background peaked at -39 dBFS, and speech started losing pieces at about -32.
// The hold bridges the gaps between words. Keep it in step with bench/audio_utils.py.
export const GATE_DEFAULT_DB = -36;
export const GATE_MIN_DB = -60;
export const GATE_MAX_DB = -10;
export const GATE_HOLD_CHUNKS = 8;

// The mic step: a mic counts as found after this many 100 ms chunks of speech
export const MIC_FOUND_DB = -40;
export const MIC_FOUND_CHUNKS = 8;

// This much speech in a row that needed no translation suggests the mics are swapped.
// About one sentence: a short greeting in the other language does not count.
export const SWAP_SUSPECT_CHARACTERS = 40;

// Saving money: audio is billed even when silent, so a mic nobody is using stops sending.
// Tested on 2026-12-21: with only 1 s before the pause, the end of a sentence got stuck.
export const PAUSE_AFTER_CHUNKS = 30; // 3 s of silence: stop sending
// Then close the session, since Google closes idle ones after 120 s anyway. Opening one
// takes about 0.3 s, and the speech meanwhile is kept and sent.
export const SLEEP_AFTER_CHUNKS = 200; // 20 s of silence

// Spending limit, US$, shared by all conversations until this long passes without use
export const SPEND_LIMIT_DEFAULT = 5;
export const SPEND_NEAR_SHARE = 0.2; // warn when this share of the limit is left
export const SPEND_RESET_AFTER_MS = 6 * 60 * 60 * 1000;

// Paid-tier prices, US$ per million audio tokens (pricing page, checked 2026-12-21)
export const INPUT_PRICE_PER_MILLION = 3.5;
export const OUTPUT_PRICE_PER_MILLION = 21;

// A line is final when a sentence ends, the API ends the turn, or nothing arrives this long
export const LINE_IDLE_MS = 2500;

// The small "You said" text: two lines on a narrow iPhone, in either alphabet
export const HEARD_MAX_CHARACTERS = 64;

// Reconnecting
export const SETUP_TIMEOUT_MS = 10000;
export const RETRY_DELAYS_MS = [300, 1000, 2000, 4000, 8000];
export const MAX_QUEUED_CHUNKS = 30; // 3 s of speech kept while a session reconnects
export const MAX_BUFFERED_BYTES = 200000; // about 5 s of unsent audio means a dead connection
// After this long away, an "open" socket may be dead without saying so, so replace it
export const REPLACE_SESSION_AFTER_AWAY_MS = 10000;

// Handing over to a new session. Gemini 4 warns about 50 s before its 60-minute cutoff.
// The new session is opened at once, then takes over at the next pause in speech.
export const HANDOFF_QUIET_DB = -45;
export const HANDOFF_QUIET_CHUNKS = 5; // 500 ms of quiet counts as a pause
export const HANDOFF_MAX_WAIT_MS = 30000; // nobody pauses: switch anyway
export const HANDOFF_SAFETY_MS = 10000; // always switch at least this long before the cutoff
// The old session is finished after this much silence, or at the latest after the maximum
export const HANDOFF_SILENT_DRAIN_MS = 1500;
export const HANDOFF_MAX_DRAIN_MS = 4000;

// ---------- Own-phones mode ----------

// The relay that passes captions between the iPad and the phones. Its code is in relay/.
const RELAY_URL = 'wss://live-translation-relay.live-translation-relay.workers.dev';
const LOCAL_RELAY_URL = 'ws://127.0.0.1:8770'; // npm run dev, in relay/

export function getRelayUrl() {
  const isLocalPage = ['localhost', '127.0.0.1'].includes(location.hostname);
  return isLocalPage ? LOCAL_RELAY_URL : RELAY_URL;
}

export const MAX_PEOPLE = 6;
export const MAX_NAME_CHARACTERS = 24;

// The iPad says it is there this often. Phones stop using Gemini when they stop hearing it,
// because only the iPad can enforce the spending limit.
export const HEARTBEAT_MS = 4000;
export const HOST_MISSING_AFTER_MS = 30000; // long enough for the iPad to reconnect
// Phones keep what was said for this long, in case the iPad missed it
export const KEEP_LINES_MS = 2 * 60 * 1000;

// A pass lets one phone open Gemini sessions, in one direction, without the key
export const PASS_USES = 12;
export const PASS_OPEN_MS = 10 * 60 * 1000; // new sessions may start for this long
export const PASS_VALID_MS = 30 * 60 * 1000; // sessions end after this
export const PASS_RENEW_USES = 4; // ask for the next pass when this few uses are left,
export const PASS_RENEW_MS = 4 * 60 * 1000; // or this little time
export const PASS_WAIT_MS = 8000;
export const PASS_ASK_AGAIN_MS = 1900; // no answer yet: ask again, but not more often
export const PASS_MAX_FAILURES = 5; // in a row, before telling the owner
export const PASS_HANDOFF_MS = 2 * 60 * 1000; // move to a new session this long before the end

// Phone mics differ, so the level that counts as speech follows the room: this far above the
// quiet moments of the last 10 s. Not yet tuned on real phones in a loud room.
export const ROOM_LEVEL_CHUNKS = 100;
export const ROOM_LEVEL_SHARE = 0.1;
export const ROOM_MARGIN_DB = 12;
export const ROOM_GATE_MIN_DB = -62;
export const ROOM_GATE_MAX_DB = -14;
// The ends of the level bar on a phone, and of the slider under it
export const PHONE_METER_MIN_DB = -62;
export const PHONE_METER_MAX_DB = 0;

// Every phone hears everybody, so the phones tell each other how far a voice stands out from
// the room. A phone stays silent while another hears the voice better by the margin.
export const NEAREST_MARGIN_DB = 3; // more: two people at once still both get through
export const NEAREST_WAIT_CHUNKS = 3; // hold speech 0.3 s, for the other phones' reports
export const NEAREST_REPORT_VALID_MS = 500;
export const NEAREST_REPORT_MIN_DB = 6; // quieter than this over the room is not a voice

// How long to wait for the mic to deliver audio again after returning to the page
export const AUDIO_RETURN_TIMEOUT_MS = 1500;

// The receiver shows up as "Wireless Mic Rx" on the iPhone
export const RECEIVER_LABEL_PATTERN = /wireless mic|dji/i;

export const STORAGE_KEYS = {
  apiKey: 'liveTranslation.apiKey',
  conversation: 'liveTranslation.conversation.2', // 2: speakers named by language
  holder: 'liveTranslation.holder',
  spending: 'liveTranslation.spending',
  areMicsSwapped: 'liveTranslation.areMicsSwapped',
  noiseGate: 'liveTranslation.noiseGate',
  ownerPin: 'liveTranslation.ownerPin',
  room: 'liveTranslation.room',
  tableView: 'liveTranslation.tableView',
  roomView: 'liveTranslation.roomView',
  isRoomHidden: 'liveTranslation.isRoomHidden',
  person: 'liveTranslation.person',
  personName: 'liveTranslation.personName',
  phoneGate: 'liveTranslation.phoneGate',
};
