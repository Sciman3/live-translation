// Session handoff and reconnecting, against a pretend WebSocket and clock.
// Run with: node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

const sockets = [];

class PretendWebSocket {
  static OPEN = 1;
  constructor() {
    this.readyState = 0;
    this.bufferedAmount = 0;
    this.sent = [];
    sockets.push(this);
  }
  send(text) { this.sent.push(JSON.parse(text)); }
  close(code, reason = '') {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  // Things the server does
  accept() { this.readyState = 1; this.onopen(); this.say({ setupComplete: {} }); }
  say(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
  words(text) { this.say({ serverContent: { outputTranscription: { text } } }); }
  get audioCount() { return this.sent.filter(m => m.realtimeInput?.audio).length; }
  get wasToldToFinish() { return this.sent.some(m => m.realtimeInput?.audioStreamEnd); }
}

globalThis.WebSocket = PretendWebSocket;
globalThis.document = { hidden: false };
globalThis.location = { hostname: 'example.test', search: '' };
globalThis.localStorage = { getItem: () => 'test-key' };
const { LiveSession } = await import('../docs/js/liveSession.js');

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const chunk = new ArrayBuffer(3200);
let log;
let session;

beforeEach(async () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  sockets.length = 0;
  log = [];
  session = new LiveSession('uk', {
    onText: words => log.push(words),
    onHeard: () => {},
    onTurnEnd: () => log.push('|'),
    onStateChange: () => {},
    onRefused: reason => log.push(`refused ${reason}`),
    onUsage: () => {},
  });
  session.start();
  await flush();
  sockets[0].accept();
});

/** Send chunks that the gate replaced with silence. */
function staySilent(count) {
  for (let i = 0; i < count; i++) {
    session.sendAudio(chunk, true, true);
    mock.timers.tick(100);
  }
}

/** Send loud or quiet chunks at real-time pace. */
function speak(count, isQuiet = false) {
  for (let i = 0; i < count; i++) {
    session.sendAudio(chunk, isQuiet);
    mock.timers.tick(100);
  }
}

test('handoff waits for a pause, and no chunk is lost or sent twice', async () => {
  speak(3);
  sockets[0].say({ goAway: { timeLeft: '50s' } });
  await flush();
  speak(2); // still connecting: the old session carries on
  sockets[1].accept();
  speak(10); // mid-sentence: stay on the old session
  assert.equal(sockets[0].audioCount, 15);
  assert.equal(sockets[1].audioCount, 0);
  speak(4, true);
  assert.equal(sockets[1].audioCount, 0);
  speak(1, true); // 500 ms of quiet
  assert.equal(sockets[1].audioCount, 1);
  assert.ok(sockets[0].wasToldToFinish);
  speak(5);
  assert.equal(sockets[0].audioCount + sockets[1].audioCount, 25);
});

test('handoff without any pause switches well before the cutoff', async () => {
  sockets[0].say({ goAway: { timeLeft: '50s' } });
  await flush();
  sockets[1].accept();
  speak(299);
  assert.equal(sockets[1].audioCount, 0);
  speak(2);
  assert.ok(sockets[1].audioCount > 0);
});

test('a short or unreadable warning switches at once', async () => {
  sockets[0].say({ goAway: {} });
  await flush();
  sockets[1].accept();
  speak(1);
  assert.equal(sockets[1].audioCount, 1);
});

test('captions stay in order across the handoff', async () => {
  sockets[0].words('Old ');
  sockets[0].say({ goAway: { timeLeft: '12s' } });
  await flush();
  sockets[1].accept();
  mock.timers.tick(2000);
  speak(1); // takes over
  sockets[1].words('New ');
  sockets[0].words('words.');
  assert.deepEqual(log, ['Old ', 'words.']);
  mock.timers.tick(1500); // the old session has gone silent
  assert.deepEqual(log, ['Old ', 'words.', '|', 'New ']);
  assert.equal(sockets[0].readyState, 3);
  sockets[1].words('line.');
  assert.equal(log.at(-1), 'line.');
});

test('an early cutoff uses the session already on standby', async () => {
  sockets[0].say({ goAway: { timeLeft: '50s' } });
  await flush();
  sockets[1].accept();
  speak(1);
  sockets[0].close(1008);
  speak(1);
  assert.equal(sockets[1].audioCount, 1);
  assert.equal(sockets.length, 2);
  sockets[1].words('Hi');
  assert.equal(log.at(-1), 'Hi');
});

test('a dropped connection retries and sends the speech it missed', async () => {
  sockets[0].close(1006);
  speak(2);
  mock.timers.tick(300);
  await flush();
  sockets[1].accept();
  assert.equal(sockets[1].audioCount, 2);
});

test('a refusal during a handoff does not stop the working session', async () => {
  sockets[0].say({ goAway: { timeLeft: '50s' } });
  await flush();
  sockets[1].close(1008);
  assert.deepEqual(log, []);
  mock.timers.tick(300);
  await flush();
  assert.equal(sockets.length, 3); // tried again
});

test('running out of credit is shown, but a server fault is retried', async () => {
  sockets[0].close(1006);
  mock.timers.tick(300);
  await flush();
  sockets[1].close(1011, 'Internal error');
  assert.deepEqual(log, []);
  mock.timers.tick(1000);
  await flush();
  sockets[2].close(1011, 'Your prepayment credits are depleted.');
  assert.deepEqual(log, ['refused Your prepayment credits are depleted.']);
});

test('silence: sends 3 s, pauses, then carries on in the same session', async () => {
  speak(2);
  staySilent(100);
  assert.equal(sockets[0].audioCount, 32);
  assert.equal(sockets[0].sent.filter(m => m.realtimeInput?.audioStreamEnd).length, 1);
  speak(1);
  assert.equal(sockets[0].audioCount, 33);
  assert.equal(sockets.length, 1);
});

test('long silence closes the session; speech reopens it and loses nothing', async () => {
  staySilent(200);
  assert.equal(sockets[0].readyState, 3);
  assert.ok(session.isHealthy);
  staySilent(600);
  session.checkAfterAway(60000);
  await flush();
  assert.equal(sockets.length, 1); // stays closed until someone speaks
  speak(3);
  await flush();
  assert.ok(session.isHealthy);
  sockets[1].accept();
  speak(1);
  assert.equal(sockets[1].audioCount, 4);
});

test('trouble reopening after silence is reported and retried', async () => {
  staySilent(200);
  speak(1);
  await flush();
  sockets[1].close(1006);
  assert.equal(session.isHealthy, false);
  staySilent(300); // silence must not hide the problem
  await flush();
  assert.equal(session.isHealthy, false);
  assert.ok(sockets.length > 2);
});

test('stopping mid-handoff closes every session', async () => {
  sockets[0].say({ goAway: { timeLeft: '12s' } });
  await flush();
  sockets[1].accept();
  mock.timers.tick(2000);
  speak(1);
  session.stop();
  mock.timers.tick(20000);
  await flush();
  assert.deepEqual(sockets.map(s => s.readyState), [3, 3]);
});
