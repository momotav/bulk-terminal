// The Wrapped soundtrack and sound effects, generated live with the Web Audio
// API (no recordings, nothing to license).
//
// Music: an original, calm lo-fi piece. Warm electric-piano chords
// (Am9, Fmaj9, Cmaj9, G6, Dm9, Em7), a round bass, brushed drums with a little
// swing, vinyl crackle, and a short composed melody on a soft keys voice that
// alternates with an airier octave-up pass. `mood` opens or closes the filter per
// slide, `accent` rings a soft bell, `festive` adds sleigh bells (unused since the New Year slide replaced BULKmas).
//
// Effects: clean UI sounds that follow the animations (ticks as bars and cells
// grow, a rising glide while a line draws, pops, card flips, a printer for the
// receipt). They run on their own bus outside the lo-fi filter so they stay crisp,
// and each slide gets its own "scene" gain, so skipping ahead cuts the previous
// slide's sounds instead of letting them trail into the next one.

type Ctx = AudioContext;

const BPM = 76;
const BEAT = 60 / BPM;
const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

// ── the piece ──
const V: Record<string, number[]> = {
  Am9: [57, 60, 64, 67, 71], Fmaj9: [53, 57, 60, 64, 67], Cmaj9: [48, 52, 55, 59, 62], G6: [55, 59, 62, 64, 69],
  Dm9: [50, 53, 57, 60, 64], Em7: [52, 55, 59, 62, 67],
};
const PROG = ['Am9', 'Fmaj9', 'Cmaj9', 'G6', 'Am9', 'Fmaj9', 'Dm9', 'Em7'];
const A4 = 69, B4 = 71, C5 = 72, D5 = 74, E5 = 76, F5 = 77, G5 = 79, A5 = 81, R = 0;
const MOTIF: [number, number][] = [
  [E5, 1.5], [D5, 0.5], [C5, 1], [R, 1],
  [C5, 0.5], [D5, 0.5], [E5, 1], [G5, 1.5], [R, 0.5],
  [G5, 1], [E5, 1], [D5, 1.5], [R, 0.5],
  [B4, 0.5], [D5, 0.5], [E5, 2], [R, 1],
  [E5, 1.5], [D5, 0.5], [C5, 1], [A4, 1],
  [C5, 0.5], [E5, 0.5], [G5, 1], [A5, 2],
  [G5, 1], [F5, 1], [E5, 1], [D5, 1],
  [E5, 3], [R, 1],
];
const NOTES = (() => { let at = 0; return MOTIF.map(([m, d]) => { const n = { at, m, d }; at += d; return n; }).filter((n) => n.m > 0); })();

export type Sfx = 'tick' | 'pop' | 'ding' | 'flip' | 'deal' | 'whoosh' | 'thud' | 'print' | 'roll' | 'check' | 'glide';
export interface SfxOpts { pitch?: number; dur?: number; vol?: number }

export class WrappedMusic {
  private ctx: Ctx | null = null;
  private master!: GainNode;
  private filter!: BiquadFilterNode;
  private verb!: ConvolverNode;
  private verbIn!: GainNode;
  private delay!: DelayNode;
  private noise!: AudioBuffer;
  private fx!: GainNode;
  private scene: GainNode | null = null;
  private timer: number | null = null;
  private nextTime = 0;
  private step = 0; // eighth notes into the 16-bar cycle
  private crackle: AudioBufferSourceNode | null = null;
  playing = false;
  /** Effects follow the sound switch. */
  sfxOn = false;
  /** Sleigh bells on top of the groove (was for BULKmas; currently off). */
  private festiveOn = false;
  /** A recorded clip over the soundtrack (the liquidation slide's song). */
  private clipBufs = new Map<string, Promise<AudioBuffer | null>>();
  private clip: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private clipToken = 0;
  /** Everything (music, effects, clips) goes through this one bus: it sets the overall level and
   *  feeds the slide-video recorder. */
  private out!: GainNode;
  private tap: MediaStreamAudioDestinationNode | null = null;

  /** The mixed sound as a stream, for recording a slide to video. */
  recordStream(): MediaStream | null {
    if (!this.ctx) return null;
    if (!this.tap) { this.tap = this.ctx.createMediaStreamDestination(); this.out.connect(this.tap); }
    return this.tap.stream;
  }

  private build() {
    const ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    this.ctx = ctx;
    this.out = ctx.createGain(); this.out.gain.value = 0.72; // a notch quieter overall
    this.out.connect(ctx.destination);
    this.master = ctx.createGain(); this.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -18; comp.ratio.value = 3;
    this.filter = ctx.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.frequency.value = 1400; this.filter.Q.value = 0.4;
    this.filter.connect(comp); comp.connect(this.master); this.master.connect(this.out);

    // A soft room: a generated decaying-noise impulse.
    this.verb = ctx.createConvolver();
    const len = ctx.sampleRate * 2.6, ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3); }
    this.verb.buffer = ir;
    this.verbIn = ctx.createGain(); this.verbIn.gain.value = 0.35;
    this.verbIn.connect(this.verb); this.verb.connect(this.filter);

    // Tape-ish echo for the melody.
    this.delay = ctx.createDelay(1); this.delay.delayTime.value = BEAT * 0.75;
    const fb = ctx.createGain(); fb.gain.value = 0.32;
    const dl = ctx.createBiquadFilter(); dl.type = 'lowpass'; dl.frequency.value = 2200;
    this.delay.connect(dl); dl.connect(fb); fb.connect(this.delay); dl.connect(this.verbIn); dl.connect(this.filter);

    // Effects bus: clean, straight out, with just a touch of the room.
    this.fx = ctx.createGain(); this.fx.gain.value = 1;
    const fxRoom = ctx.createGain(); fxRoom.gain.value = 0.12;
    const fxComp = ctx.createDynamicsCompressor(); fxComp.threshold.value = -14; fxComp.ratio.value = 4;
    this.fx.connect(fxComp); fxComp.connect(this.out); this.fx.connect(fxRoom); fxRoom.connect(this.verb);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = this.noise.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  }

  async start() {
    if (!this.ctx) this.build();
    const ctx = this.ctx!;
    if (ctx.state === 'suspended') await ctx.resume();
    this.sfxOn = true;
    if (this.playing) return;
    this.playing = true;
    this.master.gain.cancelScheduledValues(ctx.currentTime);
    this.master.gain.setTargetAtTime(0.5, ctx.currentTime, 1.2);
    // The generated lo-fi soundtrack and its vinyl crackle are off: every slide has its own song
    // now, so between songs there's silence (plus the sound effects), not a background groove.
    // To bring it back: this.startCrackle(); this.nextTime = ctx.currentTime + 0.1; this.timer = window.setInterval(() => this.schedule(), 25);
  }

  /** Pause: everything (the song, the effects) holds where it is; unpause carries on from there. */
  hold(on: boolean) {
    if (!this.ctx) return;
    void (on ? this.ctx.suspend() : this.ctx.resume());
  }

  stop() {
    this.stopClip(0.4);
    this.sfxOn = false;
    this.cutScene();
    if (!this.ctx || !this.playing) return;
    this.playing = false;
    const ctx = this.ctx;
    this.master.gain.setTargetAtTime(0, ctx.currentTime, 0.4);
    window.setTimeout(() => { if (!this.playing) { if (this.timer) window.clearInterval(this.timer); this.timer = null; this.crackle?.stop(); this.crackle = null; } }, 1500);
  }

  /** Play a recorded clip over the soundtrack, ducking the generated music under it.
   *  Decoded once per url. A clip asked for and then cancelled before it loaded never starts. */
  async playClip(url: string, vol = 0.7) {
    if (!this.ctx || !this.sfxOn) return;
    this.stopClip(0.2);
    const token = ++this.clipToken;
    const ctx = this.ctx;
    if (!this.clipBufs.has(url)) {
      this.clipBufs.set(url, fetch(url).then((r) => r.arrayBuffer()).then((b) => ctx.decodeAudioData(b)).catch(() => null));
    }
    const buf = await this.clipBufs.get(url);
    if (!buf || token !== this.clipToken || !this.sfxOn) return;
    const src = ctx.createBufferSource(); src.buffer = buf;
    const gain = ctx.createGain(); gain.gain.value = 0;
    gain.gain.setTargetAtTime(vol, ctx.currentTime, 0.35);
    src.connect(gain); gain.connect(this.out);
    src.start();
    this.clip = { src, gain };
    if (this.playing) this.master.gain.setTargetAtTime(0.07, ctx.currentTime, 0.4);
    src.onended = () => {
      if (this.clip?.src !== src) return;
      this.clip = null;
      if (this.playing) this.master.gain.setTargetAtTime(0.5, ctx.currentTime, 0.8);
    };
  }

  /** Fade the clip out and bring the soundtrack back. */
  stopClip(fade = 0.6) {
    this.clipToken++;
    if (!this.ctx || !this.clip) return;
    const { src, gain } = this.clip; this.clip = null;
    const t = this.ctx.currentTime;
    gain.gain.cancelScheduledValues(t); gain.gain.setTargetAtTime(0, t, fade / 3);
    try { src.stop(t + fade + 0.1); } catch { /* already stopped */ }
    if (this.playing) this.master.gain.setTargetAtTime(0.5, t, 0.8);
  }

  /** 0 = muffled and calm, 1 = open and bright. */
  mood(level: number) {
    if (!this.ctx) return;
    this.filter.frequency.setTargetAtTime(this.festiveOn ? 3200 : 1100 + level * 2400, this.ctx.currentTime, 0.8);
  }

  festive(on: boolean) { this.festiveOn = on; }

  /** A soft bell, for a reveal. */
  accent(up = true) {
    if (!this.ctx || !this.playing) return;
    const t = this.ctx.currentTime + 0.02;
    const notes = up ? [79, 84, 88] : [76, 72];
    notes.forEach((n, i) => this.bell(hz(n), t + i * 0.09, 0.07));
  }

  // ── effects ──

  /** A new slide: fade out whatever the last one still had scheduled. */
  newScene() {
    if (!this.ctx) return;
    this.cutScene();
    this.scene = this.ctx.createGain(); this.scene.gain.value = 1; this.scene.connect(this.fx);
  }
  private cutScene() {
    if (!this.ctx || !this.scene) return;
    const g = this.scene; g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    window.setTimeout(() => g.disconnect(), 400);
    this.scene = null;
  }

  /** Play an effect `delay` seconds from now. */
  sfx(name: Sfx, delay = 0, o: SfxOpts = {}) {
    if (!this.ctx || !this.sfxOn) return;
    if (!this.scene) this.newScene();
    const out = this.scene!;
    const t = this.ctx.currentTime + Math.max(0, delay);
    const p = o.pitch ?? 0.5, v = o.vol ?? 1;
    switch (name) {
      case 'tick': return this.tone(out, 'sine', 820 + p * 900, t, 0.045, 0.05 * v, 0.003);
      case 'check': this.tone(out, 'sine', 1180, t, 0.05, 0.05 * v); return this.tone(out, 'sine', 1580, t + 0.06, 0.08, 0.05 * v);
      case 'pop': return this.glideTone(out, 'sine', 420 + p * 380, (420 + p * 380) * 1.6, t, 0.09, 0.08 * v, 0.18);
      case 'ding': this.tone(out, 'sine', 1320 + p * 500, t, 0.9, 0.05 * v, 0.004); return this.tone(out, 'sine', (1320 + p * 500) * 2.01, t, 0.5, 0.012 * v, 0.004);
      case 'thud': return this.glideTone(out, 'sine', 170 + p * 60, 62, t, 0.12, 0.16 * v, 0.26);
      case 'flip':
        this.noiseSweep(out, 3200, 1100, t, 0.12, 0.05 * v);
        return this.glideTone(out, 'sine', 150, 90, t + 0.1, 0.06, 0.07 * v, 0.12);
      case 'deal': return this.noiseSweep(out, 900, 2600, t, 0.16, 0.035 * v);
      case 'whoosh': return this.noiseSweep(out, 350, 2200, t, o.dur ?? 0.5, 0.03 * v);
      case 'glide': {
        const d = o.dur ?? 1.5;
        this.glideTone(out, 'sine', 380, 900 + p * 300, t, d, 0.022 * v, d + 0.15, 0.25);
        return this.glideTone(out, 'triangle', 760, 1800 + p * 600, t, d, 0.006 * v, d + 0.15, 0.25);
      }
      case 'print': {
        const d = o.dur ?? 2;
        for (let k = 0; k * 0.024 < d; k++) this.click(out, t + k * 0.024 + Math.random() * 0.004, 0.012 * v * (k % 3 === 0 ? 1.4 : 1));
        return;
      }
      case 'roll': {
        // Ticks that slow down as the digits settle.
        const d = o.dur ?? 1.6; let at = 0, gap = 0.028, k = 0;
        while (at < d) { this.tone(out, 'sine', 1500 - k * 6, t + at, 0.02, 0.03 * v, 0.002); at += gap; gap *= 1.07; k++; }
        return;
      }
    }
  }

  private tone(out: AudioNode, type: OscillatorType, f: number, t: number, dur: number, vol: number, attack = 0.006) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.02);
  }
  private glideTone(out: AudioNode, type: OscillatorType, f0: number, f1: number, t: number, glide: number, vol: number, dur: number, attack = 0.005) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + glide);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + Math.min(attack, dur / 2)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.02);
  }
  private noiseSweep(out: AudioNode, f0: number, f1: number, t: number, dur: number, vol: number) {
    const ctx = this.ctx!;
    const n = ctx.createBufferSource(); n.buffer = this.noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(f0, t); bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + dur * 0.4); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    n.connect(bp); bp.connect(g); g.connect(out); n.start(t, Math.random()); n.stop(t + dur + 0.02);
  }
  private click(out: AudioNode, t: number, vol: number) {
    const ctx = this.ctx!;
    const n = ctx.createBufferSource(); n.buffer = this.noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 3800; bp.Q.value = 2;
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.012);
    n.connect(bp); bp.connect(g); g.connect(out); n.start(t, Math.random()); n.stop(t + 0.015);
  }

  // ── music ──

  private schedule() {
    const ctx = this.ctx!;
    while (this.nextTime < ctx.currentTime + 0.12) {
      // Swing: long-short eighths.
      const len = (this.step % 2 === 0 ? 0.58 : 0.42) * BEAT;
      this.playStep(this.step, this.nextTime, len);
      this.nextTime += len;
      this.step = (this.step + 1) % 128;
    }
  }

  private playStep(s: number, t: number, len: number) {
    const bar = Math.floor(s / 8), e = s % 8;
    const ch = V[PROG[bar % 8]];
    if (e === 0) { this.chord(ch, t, BEAT * 3.8); this.bass(hz(ch[0] - 12), t, BEAT * 1.6); }
    if (e === 5) this.bass(hz(ch[0] - 5), t, BEAT * 0.8);
    if (e === 0 || e === 5) this.kick(t);
    if (e === 2 || e === 6) this.snare(t);
    this.hat(t, e % 2 === 0 ? 0.05 : 0.028);
    if (this.festiveOn) this.jingle(t, e % 2 === 0 ? 1 : 0.6);
    // The melody: first pass as written, second pass an octave up and softer.
    const second = bar >= 8;
    const beat0 = (s % 64) / 2, beat1 = beat0 + 0.5;
    for (const n of NOTES) {
      if (n.at >= beat0 && n.at < beat1) this.keys(hz(n.m + (second ? 12 : 0)), t + ((n.at - beat0) / 0.5) * len, n.d * BEAT, second ? 0.5 : 1);
    }
  }

  /** The tune: a soft electric-piano keys voice, with a touch of echo. */
  private keys(f: number, t: number, dur: number, vol = 1) {
    const ctx = this.ctx!;
    const d = Math.min(2.4, Math.max(0.35, dur * 0.95));
    for (const [mult, type, v0] of [[1, 'sine', 0.06], [2, 'triangle', 0.015], [4, 'sine', 0.005]] as const) {
      const v = v0 * vol;
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f * mult;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(v, t + 0.012);
      g.gain.exponentialRampToValueAtTime(v * 0.35, t + Math.min(0.5, d * 0.5)); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g); g.connect(this.filter); g.connect(this.delay); o.start(t); o.stop(t + d + 0.05);
    }
  }

  private chord(notes: number[], t: number, dur: number) {
    const ctx = this.ctx!;
    notes.forEach((n, i) => {
      for (const det of [-6, 5]) {
        const o = ctx.createOscillator(); o.type = i === 0 ? 'sine' : 'triangle';
        o.frequency.value = hz(n); o.detune.value = det;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.026, t + 0.04 + i * 0.012); // a gentle strum
        g.gain.exponentialRampToValueAtTime(0.011, t + dur * 0.6);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g); g.connect(this.filter); g.connect(this.verbIn);
        o.start(t); o.stop(t + dur + 0.05);
      }
    });
  }

  private bass(f: number, t: number, dur: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.15, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.filter); o.start(t); o.stop(t + dur + 0.05);
  }

  private kick(t: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.3, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    o.connect(g); g.connect(this.filter); o.start(t); o.stop(t + 0.35);
  }

  private snare(t: number) {
    const ctx = this.ctx!;
    const n = ctx.createBufferSource(); n.buffer = this.noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 0.7;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.065, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    n.connect(bp); bp.connect(g); g.connect(this.filter); g.connect(this.verbIn);
    n.start(t, Math.random()); n.stop(t + 0.25);
  }

  private hat(t: number, vol: number) {
    const ctx = this.ctx!;
    const n = ctx.createBufferSource(); n.buffer = this.noise;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7000;
    const g = ctx.createGain(); g.gain.setValueAtTime(vol * (0.8 + Math.random() * 0.4), t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    n.connect(hp); hp.connect(g); g.connect(this.master);
    n.start(t, Math.random()); n.stop(t + 0.06);
  }

  /** Sleigh bells: a few tiny detuned bells and a breath of high noise. */
  private jingle(t: number, vol: number) {
    const ctx = this.ctx!;
    for (let k = 0; k < 4; k++) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 5200 + Math.random() * 2600;
      const g = ctx.createGain(); const s = t + k * 0.011 + Math.random() * 0.006;
      g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(0.011 * vol, s + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, s + 0.14);
      o.connect(g); g.connect(this.master); g.connect(this.verbIn); o.start(s); o.stop(s + 0.16);
    }
    const n = ctx.createBufferSource(); n.buffer = this.noise;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 8000;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.03 * vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    n.connect(hp); hp.connect(g); g.connect(this.master); n.start(t, Math.random()); n.stop(t + 0.1);
  }

  private bell(f: number, t: number, vol: number) {
    const ctx = this.ctx!;
    for (const [mult, v] of [[1, 1], [2.76, 0.35], [5.4, 0.12]] as const) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f * mult;
      const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol * v, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
      o.connect(g); g.connect(this.verbIn); g.connect(this.master); o.start(t); o.stop(t + 1.7);
    }
  }

  private startCrackle() {
    const ctx = this.ctx!;
    const len = ctx.sampleRate * 3, b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() < 0.0009 ? (Math.random() * 2 - 1) * 0.6 : (Math.random() * 2 - 1) * 0.012;
    const s = ctx.createBufferSource(); s.buffer = b; s.loop = true;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3500;
    const g = ctx.createGain(); g.gain.value = 0.25;
    s.connect(lp); lp.connect(g); g.connect(this.master); s.start();
    this.crackle = s;
  }

  dispose() { this.stop(); window.setTimeout(() => { void this.ctx?.close(); this.ctx = null; }, 1600); }
}
