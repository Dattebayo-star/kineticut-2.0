import { spawn } from 'child_process';
import fs from 'fs';
import type {
  BeatMarker,
  MusicSection,
  MusicSectionKind,
  MusicTimeline,
  WordTimestamp,
} from '../types';

export interface MusicAudioInput {
  id: string;
  filePath: string;
  duration: number;
}

interface MusicCacheItem {
  mtimeMs: number;
  key: string;
  timeline: MusicTimeline;
}

const musicCache = new Map<string, MusicCacheItem>();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function getMtime(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function runFf(args: string[], timeoutMs = 45000): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const outChunks: Buffer[] = [];
    let errText = '';
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    proc.stdout.on('data', (d: Buffer) => outChunks.push(d));
    proc.stderr.on('data', (d: Buffer) => {
      errText += d.toString('utf8');
      if (errText.length > 100000) errText = errText.slice(-100000);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: Buffer.concat(outChunks), stderr: errText });
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout: Buffer.alloc(0), stderr: err.message });
    });
  });
}

async function decodeBandRms(
  filePath: string,
  filterExpr: string,
  startSec: number,
  durSec: number,
  sampleRate = 12000,
  hopSec = 0.025
): Promise<number[]> {
  const args = [
    '-hide_banner',
    '-nostats',
    ...(startSec > 0 ? ['-ss', startSec.toFixed(2)] : []),
    '-t',
    durSec.toFixed(2),
    '-i',
    filePath,
    '-vn',
    '-af',
    filterExpr,
    '-ac',
    '1',
    '-ar',
    String(sampleRate),
    '-f',
    's16le',
    'pipe:1',
  ];
  const res = await runFf(args, 30000);
  if (res.code !== 0 || res.stdout.length < 400) return [];
  const samples = Math.floor(res.stdout.length / 2);
  const hopSamples = Math.max(64, Math.floor(sampleRate * hopSec));
  const env: number[] = [];
  for (let i = 0; i + hopSamples <= samples; i += hopSamples) {
    let sumSq = 0;
    for (let j = 0; j < hopSamples; j++) {
      const s = res.stdout.readInt16LE((i + j) * 2) / 32768;
      sumSq += s * s;
    }
    env.push(Math.sqrt(sumSq / hopSamples));
  }
  return env;
}

function normalizeArr(arr: number[]): number[] {
  if (arr.length === 0) return [];
  const sorted = [...arr].sort((a, b) => a - b);
  const p97 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.97))] || 0.001;
  const maxVal = Math.max(p97, 0.001);
  return arr.map((v) => clamp(v / maxVal, 0, 1));
}

function estimateBpmFromOnsets(
  onset: number[],
  hopSec: number
): { bpm: number; confidence: number; bestLag: number } {
  const minBpm = 72;
  const maxBpm = 172;
  const minLag = Math.max(4, Math.round(60 / (maxBpm * hopSec)));
  const maxLag = Math.min(Math.floor(onset.length / 3), Math.round(60 / (minBpm * hopSec)));

  let bestLag = Math.round(60 / (122 * hopSec));
  let bestScore = -1;
  let sumScores = 0;
  let scoreCount = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let acc = 0;
    let n = 0;
    for (let i = 0; i + lag < onset.length; i++) {
      acc += onset[i] * onset[i + lag];
      n++;
    }
    const corr = n > 0 ? acc / n : 0;
    // Slight perceptual preference around 110–142 BPM for AMV edits
    const bpmCand = 60 / (lag * hopSec);
    const weight = bpmCand >= 95 && bpmCand <= 150 ? 1.06 : 0.96;
    const weighted = corr * weight;
    sumScores += weighted;
    scoreCount++;
    if (weighted > bestScore) {
      bestScore = weighted;
      bestLag = lag;
    }
  }

  const avgScore = scoreCount > 0 ? sumScores / scoreCount : 0.001;
  const bpm = clamp(Math.round((60 / (bestLag * hopSec)) * 2) / 2, minBpm, maxBpm);
  const confidence = Number(clamp((bestScore / Math.max(0.0001, avgScore) - 1.0) / 1.4, 0.25, 0.98).toFixed(2));
  return { bpm, confidence, bestLag };
}

function computeOnset(env: number[]): number[] {
  const out = new Array<number>(env.length).fill(0);
  for (let i = 1; i < env.length; i++) {
    out[i] = Math.max(0, env[i] - env[i - 1]);
  }
  return out;
}

function pickOptimalDropOffset(fullLow: number[], fullMid: number[], hopSec: number, windowDur: number, totalDur: number): number {
  if (totalDur <= windowDur + 6 || fullLow.length < 30) return 0;
  const winFrames = Math.max(10, Math.round(windowDur / hopSec));
  if (winFrames >= fullLow.length) return 0;

  let bestIdx = 0;
  let bestScore = -1;
  const step = Math.max(4, Math.round(1.0 / hopSec));
  for (let i = 0; i + winFrames <= fullLow.length; i += step) {
    // Score favors windows with dynamic build->drop contrast + strong energy
    const earlyEnd = Math.min(fullLow.length, i + Math.round(winFrames * 0.28));
    const bodyEnd = Math.min(fullLow.length, i + Math.round(winFrames * 0.85));
    let earlySum = 0;
    let bodySum = 0;
    let earlyN = 0;
    let bodyN = 0;
    for (let k = i; k < earlyEnd; k++) {
      earlySum += fullLow[k] * 0.65 + (fullMid[k] || 0) * 0.35;
      earlyN++;
    }
    for (let k = earlyEnd; k < bodyEnd; k++) {
      bodySum += fullLow[k] * 0.65 + (fullMid[k] || 0) * 0.35;
      bodyN++;
    }
    const earlyAvg = earlyN ? earlySum / earlyN : 0;
    const bodyAvg = bodyN ? bodySum / bodyN : 0;
    const contrast = Math.max(0, bodyAvg - earlyAvg * 0.72);
    const sc = bodyAvg * 0.7 + contrast * 0.65;
    if (sc > bestScore) {
      bestScore = sc;
      bestIdx = i;
    }
  }
  return Number(clamp(bestIdx * hopSec, 0, Math.max(0, totalDur - windowDur)).toFixed(2));
}

function segmentMusicSections(
  energyCurve: MusicTimeline['energyCurve'],
  drops: number[],
  pauses: MusicTimeline['pauses'],
  vocalRanges: MusicTimeline['vocalRanges'],
  durSec: number
): MusicSection[] {
  if (energyCurve.length < 4) {
    return [
      {
        id: 'sec_01',
        kind: 'verse',
        startSec: 0,
        endSec: durSec,
        durationSec: durSec,
        avgEnergy: 0.5,
        peakEnergy: 0.6,
        vocalLikely: false,
        suggestedPacing: 'medium',
        description: 'Uniform energy segment (fallback grid)',
      },
    ];
  }

  // Coarse 2.0s–3.5s structural blocks merged when energy band & role match
  const blockSec = clamp(durSec / 10, 1.8, 3.6);
  const rawBlocks: Array<{ start: number; end: number; avg: number; peak: number; midRatio: number; isPause: boolean; hasDrop: boolean }> = [];

  for (let t = 0; t < durSec - 0.4; t += blockSec) {
    const end = Math.min(durSec, t + blockSec);
    const pts = energyCurve.filter((p) => p.t >= t && p.t < end);
    if (pts.length === 0) continue;
    const avg = pts.reduce((a, p) => a + p.rms, 0) / pts.length;
    const peak = pts.reduce((a, p) => Math.max(a, p.rms), 0);
    const avgMid = pts.reduce((a, p) => a + p.mid, 0) / pts.length;
    const avgLow = pts.reduce((a, p) => a + p.low, 0) / pts.length;
    const isPause = pauses.some((pa) => Math.max(pa.startSec, t) < Math.min(pa.endSec, end) - 0.1);
    const hasDrop = drops.some((d) => d >= t - 0.2 && d < end - 0.2);
    rawBlocks.push({
      start: Number(t.toFixed(2)),
      end: Number(end.toFixed(2)),
      avg: Number(avg.toFixed(3)),
      peak: Number(peak.toFixed(3)),
      midRatio: avgMid / Math.max(0.05, avgLow + avgMid),
      isPause,
      hasDrop,
    });
  }

  const maxAvg = Math.max(...rawBlocks.map((b) => b.avg), 0.1);
  const sections: MusicSection[] = [];

  for (let i = 0; i < rawBlocks.length; i++) {
    const b = rawBlocks[i];
    const rel = b.avg / maxAvg;
    const nextRel = rawBlocks[i + 1] ? rawBlocks[i + 1].avg / maxAvg : rel;
    const frac = b.start / Math.max(1, durSec);

    let kind: MusicSectionKind;
    let pacing: MusicSection['suggestedPacing'];
    let desc: string;

    if (i === 0 && rel < 0.78) {
      kind = 'intro';
      pacing = 'slow';
      desc = 'Establishing musical intro';
    } else if (i === rawBlocks.length - 1 && frac > 0.78 && rel < 0.85) {
      kind = 'outro';
      pacing = 'slow';
      desc = 'Musical resolve / outro tail';
    } else if (b.isPause || rel < 0.36) {
      kind = 'breakdown';
      pacing = 'slow';
      desc = 'Low-energy breakdown / breather pocket';
    } else if (b.hasDrop && rel >= 0.65) {
      kind = 'drop';
      pacing = 'burst';
      desc = 'Primary bass drop / impact peak';
    } else if (rel >= 0.86 && frac >= 0.58) {
      kind = 'climax';
      pacing = 'burst';
      desc = 'High-intensity climax section';
    } else if (nextRel - rel >= 0.18 || (i < rawBlocks.length - 1 && rawBlocks[i + 1].hasDrop)) {
      kind = 'build';
      pacing = 'fast';
      desc = 'Ascending tension build into drop';
    } else if (rel >= 0.7) {
      kind = 'chorus';
      pacing = 'fast';
      desc = 'Sustained high-energy chorus';
    } else {
      kind = 'verse';
      pacing = 'medium';
      desc = 'Mid-energy narrative groove';
    }

    const vocalLikely =
      b.midRatio > 0.46 ||
      vocalRanges.some((vr) => Math.max(vr.startSec, b.start) < Math.min(vr.endSec, b.end));

    // Merge consecutive identical sections (except distinct drops)
    const prev = sections[sections.length - 1];
    if (prev && prev.kind === kind && kind !== 'drop' && prev.durationSec < 9) {
      prev.endSec = b.end;
      prev.durationSec = Number((prev.endSec - prev.startSec).toFixed(2));
      prev.avgEnergy = Number(((prev.avgEnergy + b.avg) / 2).toFixed(3));
      prev.peakEnergy = Number(Math.max(prev.peakEnergy, b.peak).toFixed(3));
      prev.vocalLikely = prev.vocalLikely || vocalLikely;
    } else {
      sections.push({
        id: `sec_${String(sections.length + 1).padStart(2, '0')}`,
        kind,
        startSec: b.start,
        endSec: b.end,
        durationSec: Number((b.end - b.start).toFixed(2)),
        avgEnergy: b.avg,
        peakEnergy: b.peak,
        vocalLikely,
        suggestedPacing: pacing,
        description: desc,
      });
    }
  }

  return sections;
}

export function buildFallbackMusicTimeline(targetLen = 28): MusicTimeline {
  const bpm = 122;
  const beatSec = 60 / bpm;
  const beats: BeatMarker[] = [];
  const downbeats: number[] = [];
  const strongBeats: number[] = [];
  for (let i = 0; i * beatSec < targetLen; i++) {
    const t = Number((i * beatSec).toFixed(3));
    const isDownbeat = i % 4 === 0;
    const isStrong = isDownbeat || i % 4 === 2;
    beats.push({
      timeSec: t,
      strength: isDownbeat ? 0.9 : isStrong ? 0.68 : 0.42,
      bassEnergy: isDownbeat ? 0.85 : 0.4,
      midEnergy: 0.45,
      highEnergy: 0.4,
      isDownbeat,
      isStrongBeat: isStrong,
      kind: isDownbeat ? 'downbeat' : isStrong ? 'strong' : 'beat',
    });
    if (isDownbeat) downbeats.push(t);
    if (isStrong) strongBeats.push(t);
  }
  const dropAt = Number((Math.min(targetLen * 0.25, beatSec * 8)).toFixed(2));
  const sections: MusicSection[] = [
    { id: 'sec_01', kind: 'intro', startSec: 0, endSec: dropAt, durationSec: dropAt, avgEnergy: 0.35, peakEnergy: 0.5, vocalLikely: false, suggestedPacing: 'slow', description: 'Opening build' },
    { id: 'sec_02', kind: 'drop', startSec: dropAt, endSec: Number((targetLen * 0.62).toFixed(2)), durationSec: Number((targetLen * 0.62 - dropAt).toFixed(2)), avgEnergy: 0.82, peakEnergy: 0.95, vocalLikely: false, suggestedPacing: 'burst', description: 'Main drop sequence' },
    { id: 'sec_03', kind: 'breakdown', startSec: Number((targetLen * 0.62).toFixed(2)), endSec: Number((targetLen * 0.74).toFixed(2)), durationSec: Number((targetLen * 0.12).toFixed(2)), avgEnergy: 0.42, peakEnergy: 0.55, vocalLikely: false, suggestedPacing: 'slow', description: 'Breather contrast' },
    { id: 'sec_04', kind: 'climax', startSec: Number((targetLen * 0.74).toFixed(2)), endSec: targetLen, durationSec: Number((targetLen * 0.26).toFixed(2)), avgEnergy: 0.9, peakEnergy: 1.0, vocalLikely: false, suggestedPacing: 'burst', description: 'Climax finale' },
  ];
  return {
    mediaId: 'fallback',
    durationSec: targetLen,
    windowStartSec: 0,
    windowEndSec: targetLen,
    bpm,
    bpmConfidence: 0.3,
    beatSec,
    dropOffset: 0,
    dropRelSec: dropAt,
    beats,
    downbeats,
    strongBeats,
    drops: [dropAt],
    pauses: [],
    vocalRanges: [],
    instrumentalRanges: [{ startSec: 0, endSec: targetLen }],
    changePoints: sections.map((s) => s.startSec).filter((t) => t > 0),
    sections,
    energyCurve: [],
    analysisSource: 'fallback_grid',
  };
}

/**
 * Real FFmpeg tri-band PCM music analysis engine:
 * - Low (<160Hz): kicks, 808s, bass drops
 * - Mid (300-3400Hz): vocal presence / melody
 * - High (>4000Hz): snares, hi-hats, sharp transients
 * Extracts BPM, confidence, beats, downbeats, strong beats, multiple drops,
 * pauses, vocal vs instrumental windows, change points, and musical sections.
 */
export async function analyzeMusicTimeline(
  rec: MusicAudioInput,
  opts?: { targetDurationSec?: number; startOffset?: number; transcriptWords?: WordTimestamp[] }
): Promise<MusicTimeline> {
  const targetDur = clamp(opts?.targetDurationSec ?? 28, 10, 90);
  const mtimeMs = getMtime(rec.filePath);
  const key = `${Math.round(targetDur)}_${opts?.startOffset ?? 'auto'}`;
  const cached = musicCache.get(rec.id);
  if (cached && cached.mtimeMs === mtimeMs && cached.key === key && !opts?.transcriptWords?.length) {
    return cached.timeline;
  }

  const totalDur = Math.max(4, rec.duration || targetDur);
  let dropOffset = typeof opts?.startOffset === 'number' ? clamp(opts.startOffset, 0, Math.max(0, totalDur - 4)) : 0;

  // Step 1: Full-track coarse scan (if song > targetDur + 6s and offset not pinned)
  if (typeof opts?.startOffset !== 'number' && totalDur > targetDur + 6) {
    const scanDur = Math.min(totalDur, 150);
    const coarseHop = 0.25;
    const [fullLow, fullMid] = await Promise.all([
      decodeBandRms(rec.filePath, 'lowpass=f=160', 0, scanDur, 6000, coarseHop),
      decodeBandRms(rec.filePath, 'highpass=f=300,lowpass=f=3400', 0, scanDur, 6000, coarseHop),
    ]);
    if (fullLow.length > 20) {
      dropOffset = pickOptimalDropOffset(normalizeArr(fullLow), normalizeArr(fullMid), coarseHop, targetDur, totalDur);
    }
  }

  // Step 2: Detailed tri-band decode on the active edit window (25ms hop)
  const winDur = Math.min(totalDur - dropOffset, targetDur + 2.0);
  const hopSec = 0.025;
  const [lowRaw, midRaw, highRaw] = await Promise.all([
    decodeBandRms(rec.filePath, 'lowpass=f=160', dropOffset, winDur, 10000, hopSec),
    decodeBandRms(rec.filePath, 'highpass=f=300,lowpass=f=3400', dropOffset, winDur, 10000, hopSec),
    decodeBandRms(rec.filePath, 'highpass=f=4000', dropOffset, winDur, 10000, hopSec),
  ]);

  const n = Math.min(lowRaw.length, midRaw.length, highRaw.length);
  if (n < 40) {
    return buildFallbackMusicTimeline(targetDur);
  }

  const low = normalizeArr(lowRaw.slice(0, n));
  const mid = normalizeArr(midRaw.slice(0, n));
  const high = normalizeArr(highRaw.slice(0, n));
  const rms = low.map((l, i) => clamp(l * 0.48 + mid[i] * 0.34 + high[i] * 0.18, 0, 1));

  const lowOnset = computeOnset(low);
  const fullOnset = computeOnset(rms);
  const combinedOnset = lowOnset.map((lo, i) => lo * 0.65 + fullOnset[i] * 0.35);

  const { bpm, confidence: bpmConfidence } = estimateBpmFromOnsets(combinedOnset, hopSec);
  const beatSec = Number((60 / bpm).toFixed(4));

  // Align beat phase to maximum bass onset correlation
  const beatFrames = beatSec / hopSec;
  let bestPhase = 0;
  let bestPhaseScore = -1;
  for (let p = 0; p < Math.ceil(beatFrames); p++) {
    let sc = 0;
    for (let f = p; f < n; f += beatFrames) {
      const idx = Math.round(f);
      if (idx < n) sc += lowOnset[idx] * 0.7 + rms[idx] * 0.3;
    }
    if (sc > bestPhaseScore) {
      bestPhaseScore = sc;
      bestPhase = p;
    }
  }

  // Raw beat candidates
  const rawBeats: Array<{ t: number; bass: number; mid: number; high: number; strength: number }> = [];
  for (let f = bestPhase; f < n; f += beatFrames) {
    const idx = Math.min(n - 1, Math.round(f));
    const winStart = Math.max(0, idx - 2);
    const winEnd = Math.min(n - 1, idx + 2);
    let peakBass = 0;
    let peakHigh = 0;
    let peakOnset = 0;
    for (let k = winStart; k <= winEnd; k++) {
      peakBass = Math.max(peakBass, low[k]);
      peakHigh = Math.max(peakHigh, high[k]);
      peakOnset = Math.max(peakOnset, combinedOnset[k]);
    }
    const strength = clamp(peakBass * 0.45 + peakOnset * 1.45 + peakHigh * 0.25, 0, 1);
    rawBeats.push({
      t: Number((idx * hopSec).toFixed(3)),
      bass: Number(peakBass.toFixed(3)),
      mid: Number(mid[idx].toFixed(3)),
      high: Number(peakHigh.toFixed(3)),
      strength: Number(strength.toFixed(3)),
    });
  }

  // Align downbeat bar phase (0..3) to strongest cumulative bass energy
  let downbeatPhase = 0;
  let bestBarBass = -1;
  for (let bp = 0; bp < Math.min(4, rawBeats.length); bp++) {
    let s = 0;
    for (let i = bp; i < rawBeats.length; i += 4) s += rawBeats[i].bass + rawBeats[i].strength * 0.5;
    if (s > bestBarBass) {
      bestBarBass = s;
      downbeatPhase = bp;
    }
  }

  const strengthsSorted = [...rawBeats.map((b) => b.strength)].sort((a, b) => a - b);
  const strongThreshold =
    strengthsSorted[Math.min(strengthsSorted.length - 1, Math.floor(strengthsSorted.length * 0.58))] || 0.55;

  const beats: BeatMarker[] = [];
  const downbeats: number[] = [];
  const strongBeats: number[] = [];

  for (let i = 0; i < rawBeats.length; i++) {
    const rb = rawBeats[i];
    const isDownbeat = i % 4 === downbeatPhase;
    const isStrongBeat = isDownbeat || rb.strength >= strongThreshold;
    const kind: BeatMarker['kind'] = isDownbeat
      ? 'downbeat'
      : rb.bass >= 0.72
        ? 'kick'
        : rb.high >= 0.66
          ? 'snare'
          : isStrongBeat
            ? 'strong'
            : 'beat';

    beats.push({
      timeSec: rb.t,
      strength: rb.strength,
      bassEnergy: rb.bass,
      midEnergy: rb.mid,
      highEnergy: rb.high,
      isDownbeat,
      isStrongBeat,
      kind,
    });
    if (isDownbeat) downbeats.push(rb.t);
    if (isStrongBeat) strongBeats.push(rb.t);
  }

  // Downsample energy curve to 0.25s steps
  const energyCurve: MusicTimeline['energyCurve'] = [];
  const curveStep = Math.round(0.25 / hopSec);
  for (let i = 0; i < n; i += curveStep) {
    const end = Math.min(n, i + curveStep);
    let rS = 0, lS = 0, mS = 0, hS = 0;
    for (let k = i; k < end; k++) {
      rS += rms[k];
      lS += low[k];
      mS += mid[k];
      hS += high[k];
    }
    const cnt = end - i;
    energyCurve.push({
      t: Number((i * hopSec).toFixed(2)),
      rms: Number((rS / cnt).toFixed(3)),
      low: Number((lS / cnt).toFixed(3)),
      mid: Number((mS / cnt).toFixed(3)),
      high: Number((hS / cnt).toFixed(3)),
    });
  }

  // Detect multiple drops (sustained upward bass+RMS jumps spaced >= 3.5s apart)
  const drops: number[] = [];
  const lookWin = Math.round(1.6 / hopSec);
  for (let i = lookWin; i + lookWin < n; i += Math.round(0.25 / hopSec)) {
    const before =
      rms.slice(i - lookWin, i).reduce((a, b) => a + b, 0) / lookWin;
    const after =
      rms.slice(i, i + lookWin).reduce((a, b) => a + b, 0) / lookWin;
    const afterLow =
      low.slice(i, i + lookWin).reduce((a, b) => a + b, 0) / lookWin;
    const jump = after - before;
    if (jump >= 0.14 && after >= 0.56 && afterLow >= 0.45) {
      const t = Number((i * hopSec).toFixed(2));
      if (drops.length === 0 || t - drops[drops.length - 1] >= 3.8) {
        drops.push(t);
      }
    }
  }
  if (drops.length === 0) {
    // Fallback to strongest downbeat in first 45% of track
    const earlyDown = downbeats.filter((t) => t >= beatSec * 3 && t <= winDur * 0.5);
    const pick = earlyDown.sort((a, b) => {
      const ba = beats.find((x) => x.timeSec === a)?.strength || 0;
      const bb = beats.find((x) => x.timeSec === b)?.strength || 0;
      return bb - ba;
    })[0];
    drops.push(pick ?? Number((Math.min(winDur * 0.25, beatSec * 6)).toFixed(2)));
  }

  // Detect pauses/silences (RMS < 0.22 sustained >= 0.25s)
  const pauses: MusicTimeline['pauses'] = [];
  let pStart: number | null = null;
  for (let i = 0; i < n; i++) {
    const quiet = rms[i] < 0.22;
    if (quiet && pStart === null) pStart = i * hopSec;
    if (!quiet && pStart !== null) {
      const pEnd = i * hopSec;
      if (pEnd - pStart >= 0.25) {
        pauses.push({
          startSec: Number(pStart.toFixed(2)),
          endSec: Number(pEnd.toFixed(2)),
          durationSec: Number((pEnd - pStart).toFixed(2)),
        });
      }
      pStart = null;
    }
  }

  // Detect vocal vs instrumental windows (transcript preferred when available, else mid-band ratio)
  const vocalRanges: MusicTimeline['vocalRanges'] = [];
  if (opts?.transcriptWords && opts.transcriptWords.length > 0) {
    let vs = opts.transcriptWords[0].start_sec;
    let ve = opts.transcriptWords[0].end_sec;
    for (let i = 1; i < opts.transcriptWords.length; i++) {
      const w = opts.transcriptWords[i];
      if (w.start_sec - ve <= 0.9) {
        ve = Math.max(ve, w.end_sec);
      } else {
        vocalRanges.push({ startSec: Number(vs.toFixed(2)), endSec: Number(ve.toFixed(2)), source: 'transcript' });
        vs = w.start_sec;
        ve = w.end_sec;
      }
    }
    vocalRanges.push({ startSec: Number(vs.toFixed(2)), endSec: Number(ve.toFixed(2)), source: 'transcript' });
  } else {
    let vStart: number | null = null;
    for (let i = 0; i < energyCurve.length; i++) {
      const pt = energyCurve[i];
      const vocalHit = pt.mid > 0.36 && pt.mid / Math.max(0.05, pt.low + pt.mid + pt.high) >= 0.38;
      if (vocalHit && vStart === null) vStart = pt.t;
      if (!vocalHit && vStart !== null) {
        if (pt.t - vStart >= 1.0) {
          vocalRanges.push({ startSec: vStart, endSec: pt.t, source: 'band_ratio' });
        }
        vStart = null;
      }
    }
    if (vStart !== null && winDur - vStart >= 1.0) {
      vocalRanges.push({ startSec: vStart, endSec: Number(winDur.toFixed(2)), source: 'band_ratio' });
    }
  }

  // Complement instrumental ranges
  const instrumentalRanges: MusicTimeline['instrumentalRanges'] = [];
  let cursor = 0;
  for (const vr of vocalRanges) {
    if (vr.startSec - cursor >= 0.8) {
      instrumentalRanges.push({ startSec: Number(cursor.toFixed(2)), endSec: vr.startSec });
    }
    cursor = Math.max(cursor, vr.endSec);
  }
  if (winDur - cursor >= 0.8) {
    instrumentalRanges.push({ startSec: Number(cursor.toFixed(2)), endSec: Number(winDur.toFixed(2)) });
  }

  // Major musical change points (energy delta jumps > 0.22 across 1.5s)
  const changePoints: number[] = [];
  for (let i = 6; i < energyCurve.length - 4; i++) {
    const pre = energyCurve.slice(i - 6, i).reduce((a, p) => a + p.rms, 0) / 6;
    const post = energyCurve.slice(i, i + 4).reduce((a, p) => a + p.rms, 0) / 4;
    if (Math.abs(post - pre) >= 0.2) {
      const t = energyCurve[i].t;
      if (changePoints.length === 0 || t - changePoints[changePoints.length - 1] >= 2.2) {
        changePoints.push(t);
      }
    }
  }

  const sections = segmentMusicSections(energyCurve, drops, pauses, vocalRanges, Number(winDur.toFixed(2)));
  const timeline: MusicTimeline = {
    mediaId: rec.id,
    durationSec: Number(totalDur.toFixed(2)),
    windowStartSec: dropOffset,
    windowEndSec: Number((dropOffset + winDur).toFixed(2)),
    bpm,
    bpmConfidence,
    beatSec,
    dropOffset,
    dropRelSec: drops[0],
    beats,
    downbeats,
    strongBeats,
    drops,
    pauses,
    vocalRanges,
    instrumentalRanges,
    changePoints,
    sections,
    energyCurve,
    analysisSource: 'ffmpeg_triband',
  };

  if (!opts?.transcriptWords?.length) {
    musicCache.set(rec.id, { mtimeMs, key, timeline });
  }
  return timeline;
}

/** Convenience: finds the musical section & nearest beat describing any timeline timestamp. */
export function describeMusicalMoment(
  timeline: MusicTimeline | undefined,
  timeSec: number
): { section?: MusicSection; nearestBeat?: BeatMarker; beatDeltaSec: number; isDrop: boolean; label: string } {
  if (!timeline || timeline.beats.length === 0) {
    return { beatDeltaSec: 0, isDrop: false, label: 'unaligned' };
  }
  const section = timeline.sections.find((s) => timeSec >= s.startSec - 0.1 && timeSec <= s.endSec + 0.1) || timeline.sections[timeline.sections.length - 1];
  let best = timeline.beats[0];
  let bestD = Math.abs(timeSec - best.timeSec);
  for (let i = 1; i < timeline.beats.length; i++) {
    const d = Math.abs(timeSec - timeline.beats[i].timeSec);
    if (d < bestD) {
      best = timeline.beats[i];
      bestD = d;
    }
  }
  const isDrop = timeline.drops.some((d) => Math.abs(d - timeSec) <= 0.45);
  const label = `${section?.kind || 'verse'}:${isDrop ? 'DROP' : best.kind}@${best.timeSec.toFixed(2)}s`;
  return { section, nearestBeat: best, beatDeltaSec: Number(bestD.toFixed(3)), isDrop, label };
}
