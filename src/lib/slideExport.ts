'use client';

// Turns a Wrapped slide into a video file, the same way "Save image" makes the share card:
// the card is drawn straight from the page, no screen recording, no permission prompt.
//
// How: the page's clock is taken over while the slide replays. performance.now() (which the
// animation library reads), setTimeout / setInterval (which the slides use to pace things) and
// every CSS / Web Animations timeline are stepped forward one video frame at a time, and after
// each step the card is drawn to a canvas with html-to-image. Each canvas goes straight into the
// browser's video encoder (WebCodecs) with an exact timestamp, the slide's song into its audio
// encoder, and both are packed into an MP4. Nothing plays in real time, so no frame is ever
// dropped however slow the machine is. Browsers without WebCodecs fall back to playing the
// frames into a MediaRecorder.

import { getFontEmbedCSS, toCanvas } from 'html-to-image';
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';

type Timer = { id: number; at: number; every: number | null; fn: () => void };

export interface ExportOptions {
  node: HTMLElement;
  /** Length of the slide in ms. */
  ms: number;
  fps?: number;
  /** Output size. The card is laid out at half this size (in CSS px) while it's drawn, so the
   *  video is always this shape whatever the screen. Default 1080x1920 (9:16, a story). */
  width?: number;
  height?: number;
  /** Replays the slide from its start; called once the clock has been taken over. */
  restart: () => void;
  /** Leaves out parts of the card (the controls). */
  filter?: (n: HTMLElement) => boolean;
  song?: string | null;
  songVolume?: number;
  onProgress?: (p: number) => void;
}

const realRaf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** The first H.264 profile this browser can encode at this size. */
async function pickCodec(width: number, height: number, fps: number): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const codec of ['avc1.640032', 'avc1.640028', 'avc1.4d0032', 'avc1.4d0028', 'avc1.42e032', 'avc1.42e028']) {
    const config: VideoEncoderConfig = { codec, width, height, bitrate: fps > 30 ? 16_000_000 : 10_000_000, framerate: fps, avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch { /* try the next */ }
  }
  return null;
}

/** The song, faded in and out and cut to the slide's length, as 48kHz stereo samples. */
async function songSamples(url: string, seconds: number, volume: number): Promise<AudioBuffer | null> {
  try {
    const bytes = await fetch(url).then((r) => r.arrayBuffer());
    const rate = 48_000;
    const off = new OfflineAudioContext(2, Math.ceil(seconds * rate), rate);
    const buf = await off.decodeAudioData(bytes);
    const src = off.createBufferSource(); src.buffer = buf;
    const gain = off.createGain();
    gain.gain.setValueAtTime(0, 0);
    gain.gain.linearRampToValueAtTime(volume, 0.4);
    gain.gain.setValueAtTime(volume, Math.max(0.5, seconds - 0.8));
    gain.gain.linearRampToValueAtTime(0, seconds);
    src.connect(gain); gain.connect(off.destination); src.start();
    return await off.startRendering();
  } catch { return null; }
}

export async function exportSlideVideo(o: ExportOptions): Promise<{ blob: Blob; ext: string } | null> {
  const fps = o.fps ?? 60;
  const dt = 1000 / fps;
  const frames = Math.max(1, Math.round(o.ms / dt));
  const W = o.width ?? 1080, H = o.height ?? 1920;
  const w = window as unknown as Record<string, unknown>;

  // ── encoder ────────────────────────────────────────────────────────────────
  const vconf = await pickCodec(W, H, fps);
  const audioOk = typeof AudioEncoder !== 'undefined' && !!o.song
    && await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48_000, numberOfChannels: 2, bitrate: 160_000 }).then((r) => !!r.supported).catch(() => false);
  let muxer: Muxer<ArrayBufferTarget> | null = null;
  let venc: VideoEncoder | null = null;
  let encodeError: unknown = null;
  if (vconf) {
    muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: { codec: 'avc', width: W, height: H, frameRate: fps },
      ...(audioOk ? { audio: { codec: 'aac' as const, numberOfChannels: 2, sampleRate: 48_000 } } : {}),
      fastStart: 'in-memory',
    });
    const mx = muxer;
    venc = new VideoEncoder({ output: (chunk, meta) => mx.addVideoChunk(chunk, meta), error: (e) => { encodeError = e; } });
    venc.configure(vconf);
  }
  const fallbackShots: Blob[] = []; // only used without WebCodecs

  // ── lay the card out at the video's shape ──────────────────────────────────
  const node = o.node;
  const savedStyle = node.getAttribute('style') ?? '';
  node.style.setProperty('width', `${W / 2}px`, 'important');
  node.style.setProperty('height', `${H / 2}px`, 'important');
  node.style.setProperty('max-width', 'none', 'important');
  node.style.setProperty('max-height', 'none', 'important');
  node.style.setProperty('border-radius', '0', 'important');

  // ── take over the clock ────────────────────────────────────────────────────
  const real = {
    now: performance.now.bind(performance),
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    setInterval: window.setInterval.bind(window),
    clearInterval: window.clearInterval.bind(window),
  };
  let vnow = real.now();
  let passthrough = false; // true while html-to-image works: its own timers run on real time
  const timers = new Map<number, Timer>();
  let nextId = 1_000_000_000;
  const add = (fn: () => void, ms: number, every: number | null) => {
    const id = nextId++;
    timers.set(id, { id, at: vnow + Math.max(0, ms || 0), every, fn });
    return id;
  };
  performance.now = () => vnow;
  w.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
    passthrough || typeof fn !== 'function' ? real.setTimeout(fn, ms, ...args) : add(() => (fn as (...a: unknown[]) => void)(...args), ms ?? 0, null)) as typeof window.setTimeout;
  w.setInterval = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
    passthrough || typeof fn !== 'function' ? real.setInterval(fn, ms, ...args) : add(() => (fn as (...a: unknown[]) => void)(...args), ms ?? 0, Math.max(1, ms ?? 0))) as typeof window.setInterval;
  w.clearTimeout = ((id?: number) => { if (id !== undefined && timers.has(id)) timers.delete(id); else real.clearTimeout(id); }) as typeof window.clearTimeout;
  w.clearInterval = ((id?: number) => { if (id !== undefined && timers.has(id)) timers.delete(id); else real.clearInterval(id); }) as typeof window.clearInterval;

  const advance = (to: number) => {
    for (let guard = 0; guard < 5000; guard++) {
      let due: Timer | null = null;
      timers.forEach((t) => { if (t.at <= to && (!due || t.at < due.at)) due = t; });
      if (!due) break;
      const t = due as Timer;
      vnow = Math.max(vnow, t.at);
      if (t.every) t.at += t.every; else timers.delete(t.id);
      try { t.fn(); } catch { /* a slide's timer failing shouldn't stop the export */ }
    }
    vnow = to;
  };
  // Web Animations (CSS animations and the library's accelerated ones): paused, then set to
  // how long they've existed on the controlled clock.
  const born = new WeakMap<Animation, number>();
  const syncAnimations = () => {
    for (const a of document.getAnimations()) {
      if (a.playState === 'finished') continue;
      if (!born.has(a)) { born.set(a, vnow); try { a.pause(); } catch { /* ignore */ } }
      const t = vnow - (born.get(a) ?? vnow);
      const end = Number(a.effect?.getComputedTiming().endTime ?? Infinity);
      // Past its end it must really finish: a paused animation never resolves "finished", and
      // the slide change waits on the old slide's exit animation doing exactly that.
      try { if (Number.isFinite(end) && t >= end) a.finish(); else a.currentTime = t; } catch { /* ignore */ }
    }
  };
  const restoreClock = () => {
    performance.now = real.now;
    w.setTimeout = real.setTimeout; w.clearTimeout = real.clearTimeout;
    w.setInterval = real.setInterval; w.clearInterval = real.clearInterval;
  };

  try {
    await realRaf(); // the card at its new size
    const fontEmbedCSS = await getFontEmbedCSS(node).catch(() => undefined);
    o.restart();
    await realRaf(); await realRaf();
    // Step past the previous copy's exit fade (about 0.3s), so the video opens on the slide itself.
    for (let k = 1; k <= 4; k++) { advance(vnow + 100); syncAnimations(); await realRaf(); await realRaf(); }
    const t0 = vnow;
    for (let f = 0; f < frames; f++) {
      if (encodeError) throw encodeError;
      advance(t0 + f * dt);
      syncAnimations();
      await realRaf(); // let React and the animation library paint this moment
      syncAnimations();
      passthrough = true;
      const canvas = await toCanvas(node, { pixelRatio: W / node.offsetWidth, cacheBust: false, fontEmbedCSS, filter: (n) => !(n instanceof HTMLElement) || !o.filter || o.filter(n) });
      passthrough = false;
      if (venc) {
        const frame = new VideoFrame(canvas, { timestamp: Math.round(f * 1e6 / fps), duration: Math.round(1e6 / fps) });
        venc.encode(frame, { keyFrame: f % (fps * 2) === 0 });
        frame.close();
        while (venc.encodeQueueSize > 4) await new Promise((r) => real.setTimeout(r, 5));
      } else {
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
        if (blob) fallbackShots.push(blob);
      }
      o.onProgress?.((f + 1) / frames);
    }
  } finally {
    passthrough = false;
    restoreClock();
    node.setAttribute('style', savedStyle);
    for (const a of document.getAnimations()) { try { a.play(); } catch { /* ignore */ } }
  }

  // ── WebCodecs: add the song, pack the MP4 ──────────────────────────────────
  if (venc && muxer) {
    await venc.flush(); venc.close();
    if (encodeError) throw encodeError;
    if (audioOk && o.song) {
      const pcm = await songSamples(o.song, frames / fps, o.songVolume ?? 0.7);
      if (pcm) {
        const mx = muxer;
        const aenc = new AudioEncoder({ output: (chunk, meta) => mx.addAudioChunk(chunk, meta), error: (e) => { encodeError = e; } });
        aenc.configure({ codec: 'mp4a.40.2', sampleRate: 48_000, numberOfChannels: 2, bitrate: 160_000 });
        const L = pcm.getChannelData(0), R = pcm.getChannelData(1);
        const CH = 4800; // 0.1s per chunk
        for (let i = 0; i < L.length; i += CH) {
          const n = Math.min(CH, L.length - i);
          const data = new Float32Array(n * 2);
          data.set(L.subarray(i, i + n), 0); data.set(R.subarray(i, i + n), n);
          const ad = new AudioData({ format: 'f32-planar', sampleRate: 48_000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(i * 1e6 / 48_000), data });
          aenc.encode(ad); ad.close();
        }
        await aenc.flush(); aenc.close();
      }
    }
    muxer.finalize();
    return { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), ext: 'mp4' };
  }
  if (!fallbackShots.length) return null;
  return recordFallback(fallbackShots, fps, o);
}

/** No WebCodecs (older browsers): play the frames into a MediaRecorder with the song. */
async function recordFallback(shots: Blob[], fps: number, o: ExportOptions): Promise<{ blob: Blob; ext: string }> {
  const dt = 1000 / fps;
  const bitmaps = await Promise.all(shots.map((s) => createImageBitmap(s)));
  const canvas = document.createElement('canvas');
  canvas.width = bitmaps[0].width; canvas.height = bitmaps[0].height;
  const g = canvas.getContext('2d')!;
  g.drawImage(bitmaps[0], 0, 0);
  const tracks: MediaStreamTrack[] = [...canvas.captureStream(fps).getVideoTracks()];
  let actx: AudioContext | null = null, source: AudioBufferSourceNode | null = null;
  if (o.song) {
    try {
      actx = new AudioContext(); await actx.resume().catch(() => undefined);
      const pcm = await songSamples(o.song, shots.length / fps, o.songVolume ?? 0.7);
      if (pcm) {
        const dest = actx.createMediaStreamDestination();
        source = actx.createBufferSource(); source.buffer = pcm; source.connect(dest);
        tracks.push(...dest.stream.getAudioTracks());
      }
    } catch { /* no sound then */ }
  }
  const mime = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
  const rec = new MediaRecorder(new MediaStream(tracks), mime ? { mimeType: mime, videoBitsPerSecond: 10_000_000 } : undefined);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const stopped = new Promise<void>((r) => { rec.onstop = () => r(); });
  rec.start(250); source?.start();
  const start = performance.now();
  await new Promise<void>((resolve) => {
    const tick = () => {
      const k = Math.min(bitmaps.length - 1, Math.floor((performance.now() - start) / dt));
      g.drawImage(bitmaps[k], 0, 0);
      if (performance.now() - start >= bitmaps.length * dt) resolve(); else requestAnimationFrame(tick);
    };
    tick();
  });
  rec.stop(); await stopped;
  try { source?.stop(); } catch { /* ignore */ }
  void actx?.close();
  const type = rec.mimeType || 'video/webm';
  return { blob: new Blob(chunks, { type }), ext: type.includes('mp4') ? 'mp4' : 'webm' };
}
