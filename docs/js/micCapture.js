// Owns the microphone and AudioContext.

import { AUDIO_RETURN_TIMEOUT_MS, RECEIVER_LABEL_PATTERN } from './config.js';

const CONTEXT_RESUME_TIMEOUT_MS = 1000;
const LIVE_WITHIN_MS = 500;

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export class MicCapture {
  /**
   * @param {object} handlers
   * @param {(chunk: {pcm: ArrayBuffer[], levelsDb: number[], isIdentical: boolean}) => void}
   *   handlers.onChunk called every 100 ms
   * @param {() => void} handlers.onLost called when the mic is unplugged or taken away
   * @param {boolean} usesReceiver false for a phone's own mic
   */
  constructor({ onChunk, onLost }, usesReceiver = true) {
    this.usesReceiver = usesReceiver;
    /** The phone's own voice processing. It would spoil the levels of the clip-on mics. */
    this.reducesNoise = false;
    this.onChunk = onChunk;
    this.onLost = onLost;
    this.context = null;
    this.stream = null;
    this.lastChunkAt = 0;
    this.label = '';
  }

  get isReceiver() {
    return RECEIVER_LABEL_PATTERN.test(this.label);
  }

  /** The first start must come from a tap: Safari only starts audio in response to one. */
  async start() {
    this.stop();
    const context = new AudioContext();
    this.context = context;
    // Resume inside the tap, before any await. A rejection shows up later as no audio.
    context.resume().catch(() => {});

    try {
      const stream = await this.openStream();
      // stop() may have run while the permission prompt was open: do not leave the mic on
      if (this.context !== context) {
        stream.getTracks().forEach(track => track.stop());
        throw new Error('Stopped while starting');
      }
      this.stream = stream;
      await context.audioWorklet.addModule(new URL('./captureWorklet.js', import.meta.url));
      if (this.context !== context) throw new Error('Stopped while starting');
      this.connectGraph();
    } catch (error) {
      if (this.context === context) this.stop();
      throw error;
    }
  }

  async openStream() {
    let stream = await this.requestStream();
    let track = stream.getAudioTracks()[0];

    // If another mic was picked but the receiver is plugged in, switch to the receiver
    if (this.usesReceiver && !RECEIVER_LABEL_PATTERN.test(track.label)) {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const receiver = devices.find(
        device => device.kind === 'audioinput' && RECEIVER_LABEL_PATTERN.test(device.label),
      );
      if (receiver) {
        track.stop();
        stream = await this.requestStream(receiver.deviceId);
        track = stream.getAudioTracks()[0];
      }
    }
    this.label = track.label;
    track.addEventListener('ended', () => {
      if (this.stream === stream) this.onLost();
    });
    return stream;
  }

  requestStream(deviceId) {
    const audio = {
      channelCount: { ideal: this.usesReceiver ? 2 : 1 },
      // Safari turns its noise reduction on together with echo cancellation
      echoCancellation: this.reducesNoise,
      noiseSuppression: this.reducesNoise,
      autoGainControl: this.reducesNoise,
    };
    if (deviceId) audio.deviceId = { exact: deviceId };
    return navigator.mediaDevices.getUserMedia({ audio });
  }

  connectGraph() {
    const source = this.context.createMediaStreamSource(this.stream);
    // "discrete" stops the browser mixing left and right together
    const capture = new AudioWorkletNode(this.context, 'capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
    });
    capture.port.onmessage = event => {
      this.lastChunkAt = performance.now();
      this.onChunk(event.data);
    };
    source.connect(capture);
    // Safari only runs nodes that lead to an output. The worklet's output is silent.
    capture.connect(this.context.destination);
    this.nodes = [source, capture];
  }

  /**
   * After an app switch: true once audio is flowing again without a new mic request.
   */
  async recover() {
    const track = this.stream?.getAudioTracks()[0];
    if (!this.context || !track || track.readyState !== 'live') return false;

    if (this.context.state !== 'running') {
      // resume() can hang forever while iOS still holds the audio, so cap the wait
      const resumed = this.context.resume().catch(() => {});
      await Promise.race([resumed, wait(CONTEXT_RESUME_TIMEOUT_MS)]);
    }
    return this.isDeliveringAudio();
  }

  /** True if audio arrived a moment ago, for callers that cannot wait to find out. */
  get isLive() {
    return this.context !== null && performance.now() - this.lastChunkAt < LIVE_WITHIN_MS;
  }

  /** The real test of a working mic: do new chunks arrive? The states can be wrong. */
  async isDeliveringAudio() {
    const checkedFrom = performance.now();
    while (performance.now() - checkedFrom < AUDIO_RETURN_TIMEOUT_MS) {
      if (this.lastChunkAt > checkedFrom) return true;
      await wait(50);
    }
    return false;
  }

  stop() {
    const { stream, context, nodes } = this;
    this.stream = null;
    this.context = null;
    this.nodes = null;
    if (nodes) nodes[1].port.onmessage = null;
    stream?.getTracks().forEach(track => track.stop());
    context?.close().catch(() => {});
  }
}
