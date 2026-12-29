/** Frame-accurate SMPTE timecode formatter (HH:MM:SS:FF) */
export function fmtTimecode(sec: number, fps = 30): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalFrames = Math.round(safe * fps);
  const frames = totalFrames % fps;
  const totalSec = Math.floor(totalFrames / fps);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
}

export function fmtShortSec(s: number): string {
  const safe = Math.max(0, Number.isFinite(s) ? s : 0);
  const mins = Math.floor(safe / 60);
  const secs = (safe % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${secs}`;
}

export function fmtBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** Linear gain (0..2) -> decibels string */
export function gainToDb(gain: number): string {
  if (gain <= 0.001) return '-∞';
  const db = 20 * Math.log10(gain);
  if (db >= 0) return `+${db.toFixed(1)}`;
  return db.toFixed(1);
}

/** Peak RMS amplitude (0..1) -> normalized meter fill (0..1) using perceptual dB curve */
export function ampToMeterPct(amp: number): number {
  if (amp <= 0.001) return 0;
  const db = 20 * Math.log10(Math.min(1.5, amp));
  // Map -54 dB .. +3 dB -> 0 .. 100
  const pct = ((db + 54) / 57) * 100;
  return Math.max(0, Math.min(100, pct));
}

const waveformCache = new Map<string, number[]>();

/** Decode actual audio file waveform peaks via Web Audio API with caching */
export async function decodeAudioPeaks(url: string, bucketCount = 180): Promise<number[]> {
  const cacheKey = `${url}::${bucketCount}`;
  const cached = waveformCache.get(cacheKey);
  if (cached) return cached;

  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('Audio fetch failed');
    const buf = await res.arrayBuffer();
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) throw new Error('No Web Audio');
    const ctx = new AudioCtx();
    try {
      const audioBuf = await ctx.decodeAudioData(buf);
      const ch0 = audioBuf.getChannelData(0);
      const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
      const step = Math.max(1, Math.floor(ch0.length / bucketCount));
      const peaks: number[] = [];
      let maxPeak = 0.01;
      for (let i = 0; i < bucketCount; i++) {
        const start = i * step;
        const end = Math.min(ch0.length, start + step);
        let peak = 0;
        const stride = Math.max(1, Math.floor((end - start) / 64));
        for (let j = start; j < end; j += stride) {
          const v = Math.max(Math.abs(ch0[j]), Math.abs(ch1[j]));
          if (v > peak) peak = v;
        }
        peaks.push(peak);
        if (peak > maxPeak) maxPeak = peak;
      }
      const norm = peaks.map((p) => Math.max(4, Math.min(100, Math.round((p / maxPeak) * 100))));
      waveformCache.set(cacheKey, norm);
      return norm;
    } finally {
      await ctx.close().catch(() => {});
    }
  } catch {
    return [];
  }
}

export interface StereoPeakEnvelope {
  duration: number;
  rateHz: number;
  left: Float32Array;
  right: Float32Array;
}

const stereoEnvCache = new Map<string, StereoPeakEnvelope>();

/** Decode real stereo L/R peak envelope (0..1) from an audio URL without hijacking <audio> playback */
export async function decodeStereoPeakEnvelope(
  url: string,
  rateHz = 25
): Promise<StereoPeakEnvelope | null> {
  const key = `${url}::${rateHz}`;
  const cached = stereoEnvCache.get(key);
  if (cached) return cached;
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    try {
      const audioBuf = await ctx.decodeAudioData(buf);
      const duration = audioBuf.duration;
      const totalBuckets = Math.max(1, Math.ceil(duration * rateHz));
      const chL = audioBuf.getChannelData(0);
      const chR = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : chL;
      const samplesPerBucket = Math.max(1, Math.floor(audioBuf.sampleRate / rateHz));
      const left = new Float32Array(totalBuckets);
      const right = new Float32Array(totalBuckets);
      for (let i = 0; i < totalBuckets; i++) {
        const start = i * samplesPerBucket;
        const end = Math.min(chL.length, start + samplesPerBucket);
        const stride = Math.max(1, Math.floor((end - start) / 64));
        let pL = 0;
        let pR = 0;
        for (let j = start; j < end; j += stride) {
          const al = Math.abs(chL[j]);
          const ar = Math.abs(chR[j]);
          if (al > pL) pL = al;
          if (ar > pR) pR = ar;
        }
        left[i] = pL;
        right[i] = pR;
      }
      const env: StereoPeakEnvelope = { duration, rateHz, left, right };
      stereoEnvCache.set(key, env);
      return env;
    } finally {
      await ctx.close().catch(() => {});
    }
  } catch {
    return null;
  }
}

/** Deterministic fallback bars while real waveform is still decoding */
export function buildPlaceholderBars(seedStr: string, count = 160): number[] {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const bars: number[] = [];
  for (let i = 0; i < count; i++) {
    h ^= i * 374761393;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    const r = ((h >>> 0) % 1000) / 1000;
    const beatPulse = i % 8 === 0 || i % 8 === 4 ? 0.24 : i % 4 === 2 ? 0.08 : 0;
    bars.push(Math.max(10, Math.min(92, Math.round((0.18 + r * 0.52 + beatPulse) * 100))));
  }
  return bars;
}
