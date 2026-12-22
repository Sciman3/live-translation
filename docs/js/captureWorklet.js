// Audio thread: split left and right, resample each to 16 kHz, post 100 ms chunks.
// Worklets cannot rely on imports in Safari, so the constants live here.

const TARGET_RATE = 16000;
const CHUNK_SAMPLES = 1600;
const HALF_TAPS = 24; // filter reach on each side, in input samples at 48 kHz
const PHASES = 160; // exact for 48 kHz and for 44.1 kHz (ratio 441/160)
const CUTOFF_HZ = 7200; // just under the 8 kHz limit of 16 kHz audio

/** Windowed-sinc low-pass filters, one per fractional position between input samples. */
function buildFilters(inputRate) {
  const cutoff = Math.min(CUTOFF_HZ, inputRate * 0.45) / inputRate;
  const filters = [];
  for (let phase = 0; phase < PHASES; phase++) {
    const taps = new Float32Array(HALF_TAPS * 2);
    let sum = 0;
    for (let tap = 0; tap < taps.length; tap++) {
      const distance = tap - (HALF_TAPS - 1) - phase / PHASES;
      const angle = 2 * Math.PI * cutoff * distance;
      const sinc = Math.abs(distance) < 1e-9 ? 1 : Math.sin(angle) / angle;
      const window = 0.5 + 0.5 * Math.cos((Math.PI * distance) / HALF_TAPS);
      taps[tap] = sinc * window;
      sum += taps[tap];
    }
    // Normalise so the filter does not change the level
    for (let tap = 0; tap < taps.length; tap++) taps[tap] /= sum;
    filters.push(taps);
  }
  return filters;
}

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.filters = buildFilters(sampleRate);
    this.step = sampleRate / TARGET_RATE;
    // Unconsumed input samples per channel, and where the next output sample falls in them
    this.pending = [new Float32Array(0), new Float32Array(0)];
    this.position = HALF_TAPS - 1;
    this.startChunk();
  }

  startChunk() {
    this.chunk = [new Int16Array(CHUNK_SAMPLES), new Int16Array(CHUNK_SAMPLES)];
    this.filled = 0;
    this.energy = [0, 0];
    this.maxDifference = 0;
  }

  process(inputs) {
    const input = inputs[0];
    // No channels arrive while iOS has interrupted the audio: wait, but stay alive
    if (!input || input.length === 0) return true;

    const left = input[0];
    const right = input.length > 1 ? input[1] : left;
    for (let i = 0; i < left.length; i++) {
      this.maxDifference = Math.max(this.maxDifference, Math.abs(left[i] - right[i]));
    }
    this.pending[0] = this.append(this.pending[0], left);
    this.pending[1] = this.append(this.pending[1], right);
    this.resample();
    return true;
  }

  append(existing, added) {
    const joined = new Float32Array(existing.length + added.length);
    joined.set(existing);
    joined.set(added, existing.length);
    return joined;
  }

  resample() {
    // Produce every output sample whose filter fits inside the audio received so far
    while (Math.floor(this.position) + HALF_TAPS + 1 < this.pending[0].length) {
      let whole = Math.floor(this.position);
      let phase = Math.round((this.position - whole) * PHASES);
      if (phase === PHASES) {
        phase = 0;
        whole += 1;
      }
      const taps = this.filters[phase];
      const first = whole - (HALF_TAPS - 1);
      for (let channel = 0; channel < 2; channel++) {
        const source = this.pending[channel];
        let value = 0;
        for (let tap = 0; tap < taps.length; tap++) value += source[first + tap] * taps[tap];
        value = Math.max(-1, Math.min(1, value));
        this.energy[channel] += value * value;
        this.chunk[channel][this.filled] = Math.round(value * 32767);
      }
      this.filled += 1;
      this.position += this.step;
      if (this.filled === CHUNK_SAMPLES) this.postChunk();
    }

    // Drop input that no later output sample needs
    const used = Math.floor(this.position) - (HALF_TAPS - 1);
    if (used > 0) {
      this.pending[0] = this.pending[0].slice(used);
      this.pending[1] = this.pending[1].slice(used);
      this.position -= used;
    }
  }

  postChunk() {
    // Both channels travel together so the bleed guard compares the same 100 ms
    const toDb = energy => 10 * Math.log10(energy / CHUNK_SAMPLES + 1e-12);
    const [left, right] = this.chunk;
    this.port.postMessage(
      {
        pcm: [left.buffer, right.buffer],
        levelsDb: [toDb(this.energy[0]), toDb(this.energy[1])],
        isIdentical: this.maxDifference < 1e-6,
      },
      [left.buffer, right.buffer],
    );
    this.startChunk();
  }
}

registerProcessor('capture', CaptureProcessor);
