const F_CPU = 16000000;

/**
 * Plays the Arduboy speaker as a square wave.
 * The emulator logs the speaker pin toggles of one frame with their cycle
 * numbers; this class turns them into PCM samples and queues them.
 */
export class Buzzer {
  enabled = true;
  /** 0 to 1. */
  volume = 0.7;

  private ctx: AudioContext | null = null;
  private out: AudioNode | null = null;
  private gainNode: GainNode | null = null;
  private nextTime = 0;
  private level = 0;
  private lastX = 0;
  private lastY = 0;
  private readonly sources = new Set<AudioBufferSourceNode>();

  /** Create or resume the audio device. Call it from a user gesture. */
  resume(): void {
    if (!this.enabled) return;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = new Ctor();
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 6000;
      const gain = ctx.createGain();
      gain.gain.value = this.volume * 0.3;
      filter.connect(gain).connect(ctx.destination);
      this.ctx = ctx;
      this.out = filter;
      this.gainNode = gain;
    }
    if (this.ctx.state !== 'running') void this.ctx.resume();
  }

  /** Set the loudness, 0 to 1. */
  setVolume(value: number): void {
    this.volume = Math.max(0, Math.min(1, value));
    if (this.gainNode) this.gainNode.gain.value = this.volume * 0.3;
  }

  /** Queue the sound of one emulated frame, played at the emulator speed. */
  playFrame(events: number[], cycles: number, speed = 1): void {
    const ctx = this.ctx;
    const out = this.out;
    if (!this.enabled || !ctx || !out || ctx.state !== 'running' || cycles <= 0) return;

    const rate = ctx.sampleRate;
    const count = Math.max(1, Math.round((cycles / F_CPU / speed) * rate));
    const buffer = ctx.createBuffer(1, count, rate);
    const data = buffer.getChannelData(0);
    let level = this.level;
    let index = 0;
    let x = this.lastX;
    let y = this.lastY;
    for (let i = 0; i < count; i++) {
      const at = (i / count) * cycles;
      while (index < events.length && events[index] <= at) {
        level = events[index + 1];
        index += 2;
      }
      // Speaker level, without its DC part so silence stays silent.
      const raw = (level / 127) * 0.9;
      y = 0.99 * (y + raw - x);
      x = raw;
      data[i] = y;
    }
    this.level = level;
    this.lastX = x;
    this.lastY = y;

    const now = ctx.currentTime;
    if (this.nextTime < now - 0.02 || this.nextTime > now + 0.4) {
      this.nextTime = now + 0.06;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(out);
    source.onended = () => this.sources.delete(source);
    this.sources.add(source);
    source.start(this.nextTime);
    this.nextTime += count / rate;
  }

  /** Drop everything that is still queued. */
  stop(): void {
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
    }
    this.sources.clear();
    this.nextTime = 0;
    this.level = 0;
    this.lastX = 0;
    this.lastY = 0;
  }
}
