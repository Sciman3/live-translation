// Run with: node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { BleedGuard } from '../docs/js/bleedGuard.js';
import { CaptionFeed, LineBuilder } from '../docs/js/captions.js';
import { Meter } from '../docs/js/meter.js';
import { SpendLimit } from '../docs/js/spendLimit.js';
import { toLatin } from '../docs/js/names.js';
import { NearestPhone } from '../docs/js/nearestPhone.js';
import { PassHolder } from '../docs/js/passes.js';
import { createRoom, importKey, readJoinCode, seal, toJoinCode, unseal } from '../docs/js/roomCode.js';
import { RoomGate } from '../docs/js/roomGate.js';
import { MicFinder } from '../docs/js/micCheck.js';
import { takeLastWords } from '../docs/js/heardText.js';
import { OwnerLock } from '../docs/js/ownerLock.js';
import { TEXTS, text } from '../docs/js/texts.js';
import { SwapDetector } from '../docs/js/swapDetector.js';
import { SilenceGate } from '../docs/js/silenceGate.js';

/** Load the real worklet file outside a browser; `posted` collects its chunks. */
function createWorklet(sampleRate) {
  let Processor;
  const posted = [];
  const context = {
    sampleRate,
    AudioWorkletProcessor: class { port = { postMessage: chunk => posted.push(chunk) }; },
    registerProcessor: (_, processor) => { Processor = processor; },
    Float32Array, Int16Array, Math,
  };
  vm.runInNewContext(readFileSync(new URL('../docs/js/captureWorklet.js', import.meta.url), 'utf8'), context);
  return { processor: new Processor(), posted };
}

/** Feed a generated stereo signal through the worklet and return the chunks. */
function runWorklet(sampleRate, channelsAt, seconds) {
  const { processor, posted } = createWorklet(sampleRate);
  const blockCount = Math.floor((sampleRate * seconds) / 128);
  for (let block = 0; block < blockCount; block++) {
    const input = [new Float32Array(128), new Float32Array(128)];
    for (let i = 0; i < 128; i++) {
      const values = channelsAt((block * 128 + i) / sampleRate);
      input[0][i] = values[0];
      input[1][i] = values[1];
    }
    processor.process([input]);
  }
  return posted;
}

const tone = (hz, t) => 0.5 * Math.sin(2 * Math.PI * hz * t);

for (const rate of [48000, 44100]) {
  test(`worklet at ${rate} Hz: 100 ms chunks, channels stay separate`, () => {
    const chunks = runWorklet(rate, t => [tone(1000, t), 0], 1.05);
    assert.equal(chunks.length, 10);
    assert.equal(chunks[0].pcm[0].byteLength, 3200);
    assert.ok(Math.abs(chunks[5].levelsDb[0] - -9.03) < 0.2, `level ${chunks[5].levelsDb[0]}`);
    assert.ok(chunks[5].levelsDb[1] < -110);
    assert.equal(chunks[5].isIdentical, false);
    // 1 kHz crosses zero 200 times in 100 ms: proves the pitch survived
    const samples = new Int16Array(chunks[5].pcm[0]);
    let crossings = 0;
    for (let i = 1; i < samples.length; i++) if (samples[i - 1] < 0 !== samples[i] < 0) crossings++;
    assert.ok(Math.abs(crossings - 200) <= 2, `crossings ${crossings}`);
  });

  test(`worklet at ${rate} Hz: removes sound above 8 kHz instead of folding it down`, () => {
    const chunks = runWorklet(rate, t => [tone(12000, t), tone(12000, t)], 1.05);
    assert.ok(chunks[5].levelsDb[0] < -50, `alias ${chunks[5].levelsDb[0]}`);
    assert.equal(chunks[5].isIdentical, true);
  });
}

test('worklet stays alive when iOS interrupts it and no input arrives', () => {
  const { processor } = createWorklet(48000);
  assert.equal(processor.process([[]]), true);
});

test('bleed guard ignores a channel 6 dB below, after the hold', () => {
  const guard = new BleedGuard();
  assert.deepEqual(guard.check([-20, -25.9]), [false, false]);
  for (let i = 0; i < 3; i++) assert.deepEqual(guard.check([-20, -26]), [false, false]);
  assert.deepEqual(guard.check([-20, -26]), [false, true]);
  assert.deepEqual(guard.check([-20, -21]), [false, false]); // speaks up: heard at once
});

/** Push left-mic levels through a gate; the right mic stays silent. Returns what was sent. */
function runGate(gate, levels) {
  const sent = [];
  for (const level of levels) {
    const pcm = [new Uint8Array([1]).buffer, new Uint8Array([1]).buffer];
    const ready = gate.process({ pcm, levelsDb: [level, -90] });
    if (ready) sent.push(new Uint8Array(ready.pcm[0])[0]);
  }
  return sent;
}

test('silence gate: opens one chunk early, holds 800 ms, then sends silence', () => {
  const gate = new SilenceGate();
  gate.thresholdsDb = [-36, -36];
  const quiet = count => Array(count).fill(-40);
  const sent = runGate(gate, [...quiet(3), -36, ...quiet(11)]);
  assert.deepEqual(sent, [0, 0, 1, 1, ...Array(8).fill(1), 0, 0]);
});

test('silence gate: off lets everything through', () => {
  assert.deepEqual(runGate(new SilenceGate(), [-90, -90, -90]), [1, 1]);
});

test('lines: partials replace, sentence end commits, seq rises', () => {
  const feed = new CaptionFeed();
  const events = [];
  feed.subscribe(event => events.push(event));
  const line = new LineBuilder(feed, 'en', 'uk');
  line.addWords('Привіт, ');
  line.addWords('друже. ');
  line.addWords('Як');
  line.commit();
  line.commit(); // nothing left: no empty event
  assert.deepEqual(events, [
    { speaker: 'en', lang: 'uk', text: 'Привіт,', final: false, seq: 1 },
    { speaker: 'en', lang: 'uk', text: 'Привіт, друже.', final: true, seq: 2 },
    { speaker: 'en', lang: 'uk', text: 'Як', final: false, seq: 3 },
    { speaker: 'en', lang: 'uk', text: 'Як', final: true, seq: 4 },
  ]);
});

test('spending limit: spans conversations, extends on request, resets after hours', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  const store = {};
  globalThis.localStorage = {
    getItem: key => store[key] ?? null,
    setItem: (key, value) => { store[key] = value; },
  };
  const spend = new SpendLimit();
  assert.equal(spend.limit, 5);
  for (const cost of [3, 1.5]) {
    const meter = { estimatedCost: 0 };
    spend.follow(meter);
    meter.estimatedCost = cost;
    spend.update();
  }
  assert.equal(spend.isReached, false);
  assert.equal(spend.isNear, true); // 4.5 of 5
  spend.save();

  // Reload mid-conversation: the restored meter's 1.5 is not counted twice
  const reloaded = new SpendLimit();
  const meter = { estimatedCost: 1.5 };
  reloaded.follow(meter);
  meter.estimatedCost = 2.1;
  reloaded.update();
  assert.ok(Math.abs(reloaded.spent - 5.1) < 1e-9);
  assert.equal(reloaded.isReached, true);
  assert.equal(reloaded.isNear, false); // past it, which has a screen of its own
  reloaded.extend();
  assert.equal(reloaded.isReached, false);
  assert.ok(Math.abs(reloaded.ceiling - 10.1) < 1e-9);
  assert.equal(reloaded.isNear, false);

  t.mock.timers.tick(7 * 3600 * 1000);
  assert.equal(new SpendLimit().spent, 0);
  reloaded.setLimit(0);
  assert.equal(reloaded.isReached, false);
  assert.equal(reloaded.isNear, false);
});

test('mic finder: picks the clearly louder mic after 800 ms of speech', () => {
  const find = levels => {
    const finder = new MicFinder();
    for (let i = 0; i < 7; i++) assert.equal(finder.add(levels), null);
    return finder.add(levels);
  };
  assert.equal(find([-24, -40]), 0);
  assert.equal(find([-40, -24]), 1);
  assert.equal(find([-24, -27]), null); // both alike: mono, or two people talking
  assert.equal(find([-45, -60]), null); // background noise
});

test('heard text: last sentences that fit, or the end of a long one', () => {
  assert.equal(takeLastWords('', 20), '');
  assert.equal(takeLastWords('One here. Two here. Three', 20), 'Two here. Three');
  assert.equal(takeLastWords('Привіт. Як справи?', 40), 'Привіт. Як справи?');
  assert.equal(takeLastWords('Hi. this sentence is far too long', 16), '…is far too long');
});

test('swap detector: a sentence in the target language, not a greeting or the right one', () => {
  const detector = new SwapDetector();
  const sentence = 'I came to Canada about two years ago, in winter.';
  detector.hear(0, 'en', sentence);
  detector.hear(1, 'uk', sentence);
  assert.equal(detector.looksSwapped, false);
  detector.hear(1, 'en-US', 'Hello there!');
  assert.equal(detector.looksSwapped, false);
  detector.hear(1, 'en-US', sentence);
  assert.equal(detector.looksSwapped, true);
  detector.hear(1, 'uk', 'Так');
  assert.equal(detector.looksSwapped, false);
});

test('meter matches the worst case, about US$4.40 an hour', () => {
  const meter = new Meter({ conversationSeconds: 3600 });
  // Two sessions for an hour, each reporting 25 tokens in and out every second
  const usage = { promptTokenCount: 25, responseTokenCount: 25 };
  for (let second = 0; second < 7200; second++) meter.addUsage(usage);
  assert.equal(meter.formatTime(), '60:00');
  assert.ok(Math.abs(meter.estimatedCost - 4.41) < 0.001);
});

test('texts: both languages say the same things, and the page asks only for those', () => {
  assert.deepEqual(Object.keys(TEXTS.uk), Object.keys(TEXTS.en));
  const read = name => readFileSync(new URL(`../docs/${name}`, import.meta.url), 'utf8');
  const page = ['index.html', 'group.html', 'join.html'].map(read).join();
  const code = ['js/app.js', 'js/hostPage.js', 'js/phonePage.js'].map(read).join();
  const inPage = page.matchAll(/data-(?:text|label|other-text)="([^"]+)"/g);
  const inCode = code.matchAll(/\btext\('([^']+)'/g);
  const pins = readFileSync(new URL('../docs/js/pinScreen.js', import.meta.url), 'utf8');
  for (const [, key] of pins.matchAll(/'(pin[A-Z]\w+)'/g)) assert.ok(key in TEXTS.en, key);
  for (const [, key] of [...inPage, ...inCode]) assert.ok(key in TEXTS.en, `no text for ${key}`);
  for (const key of Object.keys(TEXTS.en)) {
    const placeholders = words => (words.match(/\{\w+\}/g) ?? []).sort();
    assert.deepEqual(placeholders(TEXTS.uk[key]), placeholders(TEXTS.en[key]), key);
  }
});

test('texts: fills in values, and passes on words it does not know', () => {
  assert.equal(text('spent', { amount: 'US$1.00' }, 'en'), 'About US$1.00 used so far.');
  assert.equal(text('API key not valid.', {}, 'uk'), 'API key not valid.');
});

test('owner PIN: checks, hides the digits, and waits after five wrong tries', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const stored = new Map();
  const fakeStorage = {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: key => stored.delete(key),
  };
  Object.defineProperty(globalThis, 'localStorage', { value: fakeStorage, configurable: true });
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  try {
    const lock = new OwnerLock();
    assert.equal(lock.hasPin, false);
    await lock.setPin('4821');
    assert.equal(lock.hasPin, true);
    assert.ok(![...stored.values()].join().includes('"4821"'));
    assert.equal(await lock.check('4821'), true);
    for (let i = 0; i < 5; i += 1) assert.equal(await lock.check('0000'), false);
    assert.equal(await lock.check('4821'), false, 'must wait');
    t.mock.timers.tick(30001);
    assert.equal(await lock.check('4821'), true);
    lock.removePin();
    assert.equal(lock.hasPin, false);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
  assert.deepEqual(['123', '1234', '12345678', '123456789', '12a4'].map(OwnerLock.isValid),
    [false, true, true, false, false]);
});

test('names: the examples from the official table', () => {
  const examples = {
    Олена: 'Olena', Згорани: 'Zghorany', Розгон: 'Rozghon', Єнакієве: 'Yenakiieve',
    Гаєвич: 'Haievych', Їжакевич: 'Yizhakevych', "Мар'їне": 'Marine', Олексій: 'Oleksii',
    Йосипівка: 'Yosypivka', Юрій: 'Yurii', Яготин: 'Yahotyn', Щербухи: 'Shcherbukhy',
    Ґалаґан: 'Galagan', 'Анна-Юлія': 'Anna-Yuliia', Jacob: 'Jacob', "O'Neil": "O'Neil",
  };
  for (const [name, latin] of Object.entries(examples)) assert.equal(toLatin(name), latin);
});

test('room code: survives the QR code, and only its key opens the messages', async () => {
  const room = await createRoom();
  const code = readJoinCode(`#${toJoinCode(room)}`);
  assert.deepEqual(code, { roomId: room.roomId, key: room.key, door: room.door });
  assert.ok(!toJoinCode(room).includes(room.secret));
  assert.equal(readJoinCode('#nonsense'), null);
  const sealed = await seal(await importKey(room.key), { text: 'Привіт' });
  assert.deepEqual(await unseal(await importKey(code.key), sealed), { text: 'Привіт' });
  const otherKey = await importKey((await createRoom()).key);
  await assert.rejects(unseal(otherKey, sealed));
});

test('room gate: follows the noise of the room', () => {
  const gate = new RoomGate();
  for (let i = 0; i < 100; i += 1) gate.add(-55);
  assert.equal(gate.add(-55), -43);
  // Talking most of the time does not count as noise
  for (let i = 0; i < 100; i += 1) gate.add(i % 5 === 0 ? -55 : -25);
  assert.equal(gate.add(-25), -43);
  for (let i = 0; i < 100; i += 1) gate.add(-35);
  assert.equal(gate.add(-35), -23);
});

test('passes: asks early, counts uses, and waits when there is none', async t => {
  globalThis.location = { hostname: 'example.org', search: '' };
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  let asked = 0;
  const passes = new PassHolder(() => { asked += 1; });
  const waiting = passes.getUrl();
  assert.equal(asked, 1);
  passes.accept({ token: 'a/b', uses: 6, openMs: 600000, validMs: 1800000 });
  assert.match(await waiting, /Constrained\?access_token=a%2Fb$/);
  passes.keepFresh();
  assert.equal(asked, 1);
  await passes.getUrl();
  passes.keepFresh();
  assert.equal(asked, 2, 'four uses left: time for the next one');
  passes.accept({ token: 'c', uses: 12, openMs: 600000, validMs: 1800000 });
  t.mock.timers.tick(599000);
  passes.keepFresh();
  assert.equal(asked, 3, 'nearly out of time');
  t.mock.timers.tick(2000);
  const noAnswer = passes.getUrl();
  t.mock.timers.tick(8001);
  await assert.rejects(noAnswer);
});

test('room gate: a level set by hand stays put', () => {
  const gate = new RoomGate();
  gate.fixedDb = -5;
  for (let i = 0; i < 100; i += 1) gate.add(-35);
  assert.equal(gate.add(-60), -5);
  assert.equal(gate.getAboveRoom(-20), 15, 'still measures the room, for the other phones');
});

test('nearest phone: gives way only to a clearly closer one, and only for a moment', t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const nearest = new NearestPhone();
  assert.equal(nearest.isAnotherCloser(10), false, 'nobody else heard it');
  nearest.addReport(20);
  assert.equal(nearest.isAnotherCloser(10), true);
  assert.equal(nearest.isAnotherCloser(18), false, 'both are talking');
  assert.equal(nearest.isAnotherCloser(30), false);
  now = 600;
  assert.equal(nearest.isAnotherCloser(10), false, 'they stopped');
});
