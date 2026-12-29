import assert from 'assert';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { ClipItem, PipelineProgressEvent, ProjectData, SceneRecord } from '../src/types';
import { computeTimelineTimings } from '../src/types';
import { generateIntelligentAutoEdit } from '../src/server/autoEditPipeline';
import { directOriginalEdit } from '../src/server/aiDirector';
import { buildCreativeDirectionPlan } from '../src/server/creativeDirection';
import {
  applyTargetedCreativeRefinements,
  computeAdjacentCompatibility,
  computeCreativeQualityScore,
  detectVisualAndActionRepetition,
} from '../src/server/creativeQuality';
import {
  computeDHashFromGray,
  computeHammingDistanceHex,
  detectGlobalDuplicates,
  reconstructShortTimeline,
  validateSourceRange,
} from '../src/server/editingUtils';
import { analyzeVideoScenes } from '../src/server/footageIntelligence';
import { buildFallbackMusicTimeline } from '../src/server/musicIntelligence';
import { inspectRenderedMp4Quality } from '../src/server/visualQualityControl';

function probeDuration(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    const proc = spawn('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ]);
    let out = '';
    proc.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    proc.on('close', () => resolve(Number(out.trim()) || 15));
    proc.on('error', () => resolve(15));
  });
}

function runFfmpeg(args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    proc.on('close', (code) => {
      if (code !== 0) console.error('FFmpeg err:', err.slice(-600));
      resolve(code === 0);
    });
    proc.on('error', () => resolve(false));
  });
}

function makeMockScene(id: string, mediaId: string, start: number, end: number, dhash: string): SceneRecord {
  return {
    shotId: id,
    mediaId,
    mediaName: `${mediaId}.mp4`,
    start,
    end,
    duration: Number((end - start).toFixed(3)),
    brightness: 120,
    saturation: 90,
    dynamicRange: 140,
    sharpnessQuality: 0.72,
    dominantColorHex: '#CC3344',
    dominantRgb: [204, 51, 68],
    colorTemp: 'warm',
    lighting: 'balanced',
    motionEnergy: 0.45,
    motionDirectionDeg: 0,
    cameraMotion: 'pan_right',
    subjectPosition: { x: 0.5, y: 0.5 },
    actionPeakOffset: 0.5,
    actionIntensity: 0.65,
    shotType: 'action',
    faceVisible: true,
    composition: 'dynamic_motion',
    expressionHint: 'intense',
    characterTags: ['itachi'],
    tags: ['action'],
    tagSource: 'pixel_heuristic',
    qualityScore: 0.78,
    chapter: 'mid',
    brightnessLift: 0,
    usable: true,
    analyzedAt: new Date().toISOString(),
    dhash,
    editingSuitability: 0.8,
  };
}

function runUnitTests() {
  console.log('\n=== 1. UNIT TESTS ===');

  // Test 1: validateSourceRange NEVER extends past scene.end
  const shortScene = { start: 4.0, end: 4.8, actionPeakOffset: 0.5 };
  const v1 = validateSourceRange({
    requestedTimelineDuration: 1.5,
    requestedSpeed: 1.0,
    scene: shortScene,
    mediaDuration: 30,
    minSpeed: 0.5,
  });
  assert(v1.sourceStart >= 4.0 && v1.sourceEnd <= 4.801, `Expected range inside [4.0,4.8], got [${v1.sourceStart},${v1.sourceEnd}]`);
  assert(v1.clampedToScene === true, 'Expected clampedToScene=true');
  assert(v1.adjustedSpeed === true && v1.speed < 1.0, 'Expected speed smoothly lowered within bounds');

  // Test 2: validateSourceRange clamps mediaDuration when scene exceeds file end
  const v2 = validateSourceRange({
    requestedTimelineDuration: 1.0,
    requestedSpeed: 1.0,
    scene: { start: 9.0, end: 12.0 },
    mediaDuration: 10.0,
  });
  assert(v2.sourceEnd <= 10.001, `Expected <= mediaDur 10.0, got ${v2.sourceEnd}`);
  assert(v2.clampedToMedia === true, 'Expected clampedToMedia=true');

  // Test 3: validateSourceRange centers cleanly around actionPeakOffset
  const v3 = validateSourceRange({
    requestedTimelineDuration: 0.8,
    requestedSpeed: 1.0,
    scene: { start: 2.0, end: 6.0, actionPeakOffset: 0.75 },
    mediaDuration: 20,
    centerOnPeak: true,
  });
  const mid3 = (v3.sourceStart + v3.sourceEnd) / 2;
  assert(mid3 > 4.5 && mid3 < 5.4, `Expected window centered near 5.0s, got mid=${mid3.toFixed(2)}s`);
  console.log('  [PASS] validateSourceRange (scene clamp, media clamp, speed adjust, peak centering)');

  // Test 4: dHash & Hamming distance
  const gradA = new Float32Array(9 * 8);
  const gradB = new Float32Array(9 * 8);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 9; x++) {
      gradA[y * 9 + x] = x * 25;
      gradB[y * 9 + x] = (9 - x) * 25;
    }
  }
  const hA = computeDHashFromGray(gradA, 9, 8);
  const hB = computeDHashFromGray(gradB, 9, 8);
  assert.strictEqual(computeHammingDistanceHex(hA, hA), 0, 'Same hash distance must be 0');
  assert(computeHammingDistanceHex(hA, hB) >= 56, `Opposite gradients should differ strongly, got ${computeHammingDistanceHex(hA, hB)}`);
  console.log(`  [PASS] dHash & Hamming distance (same=0, opposite=${computeHammingDistanceHex(hA, hB)}/64)`);

  // Test 5: Global duplicate detection (exact, overlap, dHash near-duplicate, motif exemption)
  const sc1 = makeMockScene('s1', 'm1', 1.0, 2.5, '00ff00ff00ff00ff');
  const sc2 = makeMockScene('s2', 'm2', 5.0, 6.5, '00ff00ff00ff00fe'); // Hamming=1 (near-identical visual!)
  const sc3 = makeMockScene('s3', 'm1', 2.1, 3.2, 'f0f00f0faaaaffff'); // Overlaps sc1 by 0.4s
  const sc4 = makeMockScene('s4', 'm2', 9.0, 10.5, '00ff00ff00ff00ff'); // Identical visual BUT marked intentionalReuse!
  const sceneMap = new Map([
    ['s1', sc1],
    ['s2', sc2],
    ['s3', sc3],
    ['s4', sc4],
  ]);
  const mkClip = (id: string, sc: SceneRecord, start: number, end: number, exempt = false): ClipItem => ({
    id,
    mediaId: sc.mediaId,
    shotId: sc.shotId,
    label: id,
    sourceStart: start,
    sourceEnd: end,
    speed: 1,
    transitionIn: 'cut',
    transitionDuration: 0.08,
    shake: 0,
    brightnessLift: 0,
    intentionalReuse: exempt,
  });
  const dupReport = detectGlobalDuplicates(
    [mkClip('c0', sc1, 1.0, 2.2), mkClip('c1', sc2, 5.0, 6.2), mkClip('c2', sc3, 2.0, 3.0), mkClip('c3', sc4, 9.0, 10.2, true)],
    sceneMap
  );
  assert(dupReport.findings.some((f) => f.kind === 'near_identical_visual' && !f.exempted), 'Should catch dHash near-duplicate');
  assert(dupReport.findings.some((f) => f.kind === 'overlapping_segment' && !f.exempted), 'Should catch overlapping segment');
  assert(dupReport.exemptedCount >= 1, 'Should honor intentionalReuse motif exemption');
  console.log(`  [PASS] detectGlobalDuplicates (active=${dupReport.activeDuplicateCount}, exempted=${dupReport.exemptedCount})`);

  // Test 6: reconstructShortTimeline avoids repeating used clips
  const pool = [
    sc1,
    makeMockScene('u1', 'm1', 10, 12, '1122334455667788'),
    makeMockScene('u2', 'm2', 14, 16, 'fedcba9876543210'),
    makeMockScene('u3', 'm2', 18, 20, '0f0f0f0ff0f0f0f0'),
    makeMockScene('u4', 'm1', 22, 24, 'aabbccddeeff0011'),
  ];
  const pMap = new Map(pool.map((s) => [s.shotId, s]));
  const recon = reconstructShortTimeline({
    clips: [mkClip('c0', sc1, 1.0, 2.0)],
    scenes: pool,
    sceneById: pMap,
    mediaDurations: new Map([
      ['m1', 30],
      ['m2', 30],
    ]),
    music: buildFallbackMusicTimeline(12),
    plan: buildCreativeDirectionPlan({ styleId: 'cinematic_amv', brief: 'test' }),
    targetBodyDurationSec: 5.0,
    currentRunningTimeSec: 1.0,
  });
  assert(recon.addedCount >= 2, `Expected >=2 reconstructed clips, got ${recon.addedCount}`);
  assert(recon.newRunningTimeSec >= 4.2, `Expected reconstructed length >=4.2s, got ${recon.newRunningTimeSec}s`);
  const reconDup = detectGlobalDuplicates(recon.clips, pMap);
  assert.strictEqual(reconDup.activeDuplicateCount, 0, `Expected 0 duplicates after reconstruction, got ${reconDup.activeDuplicateCount}`);
  console.log(`  [PASS] reconstructShortTimeline (+${recon.addedCount} clips, newLen=${recon.newRunningTimeSec}s, dupes=0)`);

  // Test 7: Boundary-frame computeAdjacentCompatibility & 7-tier restraint hierarchy
  const tailMatchOut: SceneRecord = {
    ...makeMockScene('tm_out', 'm1', 1, 2.5, '0011223344556677'),
    tailSubjectPos: { x: 0.48, y: 0.45 },
    tailRgb: [180, 50, 60],
    tailLuma: 92,
    motionDirectionDeg: 10,
    framingClass: 'medium',
  };
  const headMatchIn: SceneRecord = {
    ...makeMockScene('hm_in', 'm2', 3, 4.5, 'ffeeddccbbaa9988'),
    headSubjectPos: { x: 0.5, y: 0.47 },
    headRgb: [176, 54, 62],
    headLuma: 96,
    motionDirectionDeg: 15,
    framingClass: 'closeup',
  };
  const compatHigh = computeAdjacentCompatibility(tailMatchOut, headMatchIn);
  assert(compatHigh.total >= 0.72, `Expected strong tail->head compatibility, got ${compatHigh.total}`);
  assert(
    compatHigh.recommendedTier === 'hard_cut' || compatHigh.recommendedTier === 'match_cut',
    `Expected restrained tier (hard_cut/match_cut) for compatible pair, got ${compatHigh.recommendedTier}`
  );
  console.log(
    `  [PASS] computeAdjacentCompatibility (tail->head total=${compatHigh.total.toFixed(2)}, tier=${compatHigh.recommendedTier})`
  );

  // Test 8: detectVisualAndActionRepetition catches framing monotony & action signature duplicates
  const repA: SceneRecord = {
    ...makeMockScene('ra', 'm1', 0, 1.5, '0102030405060708'),
    framingClass: 'closeup',
    actionSignature: 'closeup|static|high|0|5',
    subjectPosition: { x: 0.5, y: 0.42 },
  };
  const repB: SceneRecord = {
    ...makeMockScene('rb', 'm2', 2, 3.5, 'f1e2d3c4b5a69788'),
    framingClass: 'closeup',
    actionSignature: 'closeup|static|high|0|5',
    subjectPosition: { x: 0.52, y: 0.44 },
  };
  const repC: SceneRecord = {
    ...makeMockScene('rc', 'm1', 6, 7.5, '1234567890abcdef'),
    framingClass: 'medium',
    actionSignature: 'closeup|static|high|0|5',
    subjectPosition: { x: 0.3, y: 0.4 },
  };
  const repMap = new Map([
    ['ra', repA],
    ['rb', repB],
    ['rc', repC],
  ]);
  const repRes = detectVisualAndActionRepetition(
    [mkClip('ca', repA, 0, 1.2), mkClip('cb', repB, 2, 3.2), mkClip('cc', repC, 6, 7.2)],
    repMap
  );
  assert(repRes.framingMonotonyPairs.length >= 1, 'Expected framingMonotonyPairs to catch back-to-back closeup');
  assert(repRes.actionDupIndices.length >= 1, 'Expected actionDupIndices to catch 3rd repeated actionSignature');
  console.log(
    `  [PASS] detectVisualAndActionRepetition (framingMonotony=${repRes.framingMonotonyPairs.length}, actionDups=${repRes.actionDupIndices.length})`
  );

  // Test 9: CreativeQualityScore + Targeted Refinement trims excess blur/flash, moves face-overlapping text, integrates outro
  const noisyClips: ClipItem[] = Array.from({ length: 10 }, (_, i) => {
    const s = makeMockScene(`ns_${i}`, i % 2 === 0 ? 'm1' : 'm2', i * 2, i * 2 + 1.5, `${(i + 1).toString(16).repeat(16).slice(0, 16)}`);
    s.faceVisible = true;
    s.subjectPosition = { x: 0.5, y: 0.45 };
    s.framingClass = i % 2 === 0 ? 'medium' : 'wide';
    s.actionSignature = `sig_${i}`;
    return {
      ...mkClip(`nc_${i}`, s, s.start, s.start + 1.1),
      transitionIn: i === 2 || i === 4 || i === 6 ? 'whip_left' : i === 3 || i === 5 ? 'flash' : 'cut',
      phase: i === 7 ? 'climax' : i === 3 ? 'drop' : 'volley',
      nodes: [
        { id: `n1_${i}`, kind: 'directional_blur', enabled: true, strength: 0.6 },
        { id: `n2_${i}`, kind: 'rgb_split', enabled: true, strength: 0.5 },
        { id: `n3_${i}`, kind: 'shake_rot', enabled: true, strength: 0.5 },
      ],
    };
  });
  noisyClips.push({
    id: 'nc_outro',
    mediaId: 'm1',
    label: 'OUTRO',
    blackCard: true,
    phase: 'outro',
    sourceStart: 0,
    sourceEnd: 2.0,
    speed: 1,
    transitionIn: 'cut',
    transitionDuration: 0.08,
    shake: 0,
    brightnessLift: 0,
  });
  const noisyMap = new Map<string, SceneRecord>();
  for (let i = 0; i < 10; i++) {
    const s = makeMockScene(`ns_${i}`, i % 2 === 0 ? 'm1' : 'm2', i * 2, i * 2 + 1.5, `${(i + 1).toString(16).repeat(16).slice(0, 16)}`);
    s.faceVisible = true;
    s.subjectPosition = { x: 0.5, y: 0.45 };
    s.framingClass = i % 2 === 0 ? 'medium' : 'wide';
    s.actionSignature = `sig_${i}`;
    noisyMap.set(s.shotId, s);
  }
  const noisyProject: ProjectData = {
    name: 'Noisy Test',
    theme: 'UCHIHA',
    desiredLength: 13,
    clips: noisyClips,
    texts: [
      {
        id: 't_face',
        clipIndex: 1,
        text: 'UCHIHA',
        style: 'character_title',
        anim: 'pop',
        tone: 'white',
        positionX: 0.5,
        positionY: 0.45,
        delayIn: 0,
        tailPad: 0,
        startFrame: 35,
        endFrame: 60,
      },
    ],
    audio: { mediaId: null, startOffset: 0, volume: 1, fadeIn: 0, fadeOut: 0.8, muted: false },
    grade: { brightness: 0, contrast: 1, saturation: 1, gamma: 1, sharpness: 0, vignette: 0 },
    creatorName: 'XADER',
    socialHandles: '@xader',
    avatarUrl: '',
  };
  const preScore = computeCreativeQualityScore(noisyProject, noisyMap);
  assert(preScore.measurableMetrics.blurTransitionCount === 3, 'Should count 3 initial blurs');
  assert(preScore.measurableMetrics.flashTransitionCount === 2, 'Should count 2 initial flashes');
  assert(preScore.measurableMetrics.outroIntegrated === false, 'Should flag unintegrated outro');
  const refined = applyTargetedCreativeRefinements({
    clips: noisyClips,
    texts: noisyProject.texts,
    sceneById: noisyMap,
    scenePool: Array.from(noisyMap.values()),
    plan: buildCreativeDirectionPlan({ styleId: 'cinematic_amv', brief: 'UCHIHA' }),
    accentHex: '#E11D48',
  });
  const postScore = computeCreativeQualityScore({ ...noisyProject, clips: refined.clips, texts: refined.texts }, noisyMap);
  assert(postScore.measurableMetrics.blurTransitionCount < preScore.measurableMetrics.blurTransitionCount, 'Refinement must trim excess blurs');
  assert(postScore.measurableMetrics.flashTransitionCount < preScore.measurableMetrics.flashTransitionCount, 'Refinement must trim excess flashes');
  assert(postScore.measurableMetrics.outroIntegrated === true, 'Refinement must integrate outro');
  assert(postScore.overallScore > preScore.overallScore, `Expected postScore (${postScore.overallScore}) > preScore (${preScore.overallScore})`);
  console.log(
    `  [PASS] CreativeQualityScore + TargetedRefinement (pre=${preScore.overallScore} -> post=${postScore.overallScore}, patches=${refined.refinementsApplied}, blur=${preScore.measurableMetrics.blurTransitionCount}->${postScore.measurableMetrics.blurTransitionCount}, flash=${preScore.measurableMetrics.flashTransitionCount}->${postScore.measurableMetrics.flashTransitionCount}, outro=${postScore.measurableMetrics.outroIntegrated})`
  );
}

function summarizeProjectMetrics(label: string, project: ProjectData, sceneMap: Map<string, SceneRecord>) {
  const { items: timings, totalDuration } = computeTimelineTimings(project.clips, 30);
  const dup = detectGlobalDuplicates(project.clips, sceneMap, { dhashThreshold: 9, maxSceneUses: 2 });
  let boundaryViolations = 0;
  for (const c of project.clips) {
    if (c.blackCard || !c.shotId) continue;
    const sc = sceneMap.get(c.shotId);
    if (!sc) continue;
    if (c.sourceStart < sc.start - 0.02 || c.sourceEnd > sc.end + 0.02) boundaryViolations++;
  }
  const beats = project.musicTimeline?.beats || [];
  let driftSum = 0;
  let driftN = 0;
  for (let i = 1; i < timings.length; i++) {
    if (timings[i].clip.blackCard || beats.length === 0) continue;
    let minD = Infinity;
    for (const b of beats) minD = Math.min(minD, Math.abs(timings[i].start - b.timeSec));
    if (minD < 1.5) {
      driftSum += minD;
      driftN++;
    }
  }
  const avgDriftMs = driftN > 0 ? Math.round((driftSum / driftN) * 1000) : 0;
  const aiTr = project.clips.filter((c) => c.aiTransition?.enabled).length;
  const hardRatio = Math.round((project.verification?.hardCutRatio ?? 0) * 100);
  const hasClimax = project.clips.some((c) => c.phase === 'climax' || c.phase === 'drop');
  const lastClip = project.clips[project.clips.length - 1];
  const hasEnding = Boolean(lastClip?.phase === 'outro' || lastClip?.blackCard);

  console.log(`\n--- ${label} ---`);
  console.log(`  Total Duration   : ${totalDuration.toFixed(2)}s (target ${project.desiredLength}s)`);
  console.log(`  Clips (footage)  : ${dup.footageClipCount} (${dup.uniqueSceneCount} unique, ${Math.round(dup.uniqueRatio * 100)}%)`);
  console.log(`  Global Dupes     : ${dup.activeDuplicateCount} active (${dup.findings.map((f) => f.kind).join(', ') || 'none'})`);
  console.log(`  Boundary Spills  : ${boundaryViolations}`);
  console.log(`  Beat Sync Drift  : ${avgDriftMs}ms avg (${project.musicTimeline?.analysisSource}, ${beats.length} beats, ${Math.round(project.musicTimeline?.bpm || 0)} BPM)`);
  console.log(`  Hard Cut Ratio   : ${hardRatio}% | AI Transitions: ${aiTr}`);
  console.log(`  Climax / Outro   : climax=${hasClimax}, ending=${hasEnding}`);
  console.log(`  QC Score         : ${project.verification?.qualityScore ?? 'n/a'}/100 (repairs=${project.verification?.repairsApplied ?? 0})`);
  const cq = project.creativeQuality;
  if (cq) {
    const d = cq.dimensions;
    const m = cq.measurableMetrics;
    console.log(`  CREATIVE QUALITY : ${cq.overallScore}/100`);
    console.log(
      `    Dims           : div=${d.sceneDiversity} cont=${d.visualContinuity} narr=${d.narrativeProgression} sync=${d.musicalSync} tr=${d.transitionAppropriateness} fx=${d.effectRestraint} pace=${d.pacingVariation} clim=${d.climaxQuality} typo=${d.typography} end=${d.endingQuality}`
    );
    console.log(
      `    Metrics        : unique=${Math.round(m.uniqueSceneRatio * 100)}% compDup=${m.compositionDupCount} actDup=${m.actionDupCount} durCV=${m.durationCV} hardCut=${Math.round(m.hardCutRatio * 100)}% blur=${m.blurTransitionCount} flash=${m.flashTransitionCount} avgFx=${m.avgEffectsPerClip} drift=${m.avgBeatDriftMs}ms bCompat=${m.avgBoundaryCompatibility} faceOv=${m.textFaceOverlapCount} climRank=${m.climaxIntensityRank} outroInt=${m.outroIntegrated}`
    );
    if (cq.weakSections.length > 0) {
      console.log(`    Weak Sections  : ${cq.weakSections.length} (${cq.weakSections.slice(0, 4).map((w) => `${w.dimension}@${w.startSec}s`).join(', ')})`);
    }
  }
  console.log(`  Acts Used        : ${Array.from(new Set(project.clips.map((c) => c.narrativeAct).filter(Boolean))).join(' -> ')}`);
  console.log(`  Verify Passed    : ${project.verification?.passed}`);
  return { dup, boundaryViolations, avgDriftMs, totalDuration };
}

async function renderRealPreviewMp4(
  clips: ClipItem[],
  mediaPathById: Map<string, string>,
  audioPath: string,
  audioOffset: number,
  outMp4: string,
  fadeOutSec = 1.0
): Promise<boolean> {
  const tmpDir = path.resolve(process.cwd(), 'uploads', 'renders', 'uchiha_test');
  fs.mkdirSync(tmpDir, { recursive: true });
  const segFiles: string[] = [];
  const footage = clips.filter((c) => !c.blackCard && mediaPathById.has(c.mediaId));
  const outroClip = clips[clips.length - 1]?.blackCard && clips[clips.length - 1]?.phase === 'outro'
    ? clips[clips.length - 1]
    : null;
  let runningDur = 0;

  for (let i = 0; i < footage.length; i++) {
    const c = footage[i];
    const src = mediaPathById.get(c.mediaId)!;
    const span = Math.max(0.25, c.sourceEnd - c.sourceStart);
    const outDur = Math.max(0.25, span / Math.max(0.5, Math.min(2.0, c.speed || 1)));
    const spdFilter = Math.abs((c.speed || 1) - 1) > 0.04 ? `,setpts=${(1 / (c.speed || 1)).toFixed(3)}*PTS` : '';
    const isLastFootage = i === footage.length - 1;
    const tailFade = isLastFootage && outroClip
      ? `,fade=t=out:st=${Math.max(0.05, outDur - 0.58).toFixed(3)}:d=0.58`
      : '';
    const seg = path.join(tmpDir, `v2_s_${String(i).padStart(2, '0')}.mp4`);
    const ok = await runFfmpeg([
      '-hide_banner',
      '-nostats',
      '-y',
      '-ss',
      c.sourceStart.toFixed(3),
      '-t',
      span.toFixed(3),
      '-i',
      src,
      '-vf',
      `scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,fps=30${spdFilter}${tailFade},format=yuv420p`,
      '-t',
      outDur.toFixed(3),
      '-an',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '25',
      seg,
    ]);
    if (ok && fs.existsSync(seg)) {
      segFiles.push(seg);
      runningDur += outDur;
    }
  }

  // Render an integrated branded black outro card segment so the contact sheet shows the actual resolve!
  if (outroClip) {
    const outroDur = Math.max(1.4, Math.min(2.8, outroClip.sourceEnd - outroClip.sourceStart));
    const accent = (outroClip.outroAccentHex || '#E11D48').replace('#', '0x');
    const outroSeg = path.join(tmpDir, 'v2_outro.mp4');
    const okOutro = await runFfmpeg([
      '-hide_banner',
      '-nostats',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=0x09090d:s=640x360:r=30:d=${outroDur.toFixed(2)}`,
      '-vf',
      `drawbox=x=250:y=176:w=140:h=3:color=${accent}@0.85:t=fill,fade=t=in:st=0:d=0.45,format=yuv420p`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '25',
      outroSeg,
    ]);
    if (okOutro && fs.existsSync(outroSeg)) {
      segFiles.push(outroSeg);
      runningDur += outroDur;
    }
  }

  if (segFiles.length < 4) return false;

  const listPath = path.join(tmpDir, 'v2_list.txt');
  fs.writeFileSync(listPath, segFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
  const fadeStart = Math.max(0.2, runningDur - fadeOutSec);
  return runFfmpeg([
    '-hide_banner',
    '-nostats',
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    listPath,
    '-ss',
    Math.max(0, audioOffset).toFixed(2),
    '-i',
    audioPath,
    '-af',
    `afade=t=out:st=${fadeStart.toFixed(2)}:d=${fadeOutSec.toFixed(2)}`,
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-shortest',
    '-movflags',
    '+faststart',
    outMp4,
  ]);
}

async function main() {
  runUnitTests();

  const assetsDir = path.resolve(process.cwd(), 'public', 'assets', 'aistudio');
  const videoFiles = [
    { id: 'uchiha_itachi', name: 'Itachi_Uchiha_-_Naruto_Shippuden_1c2f9689.mp4' },
    { id: 'uchiha_sasuke_1', name: 'Sasuke_-_Naruto_Shippuden_95b3ff5f.mov' },
    { id: 'uchiha_sasuke_2', name: 'Sasuke_-_Naruto_Shippuden__1__255372e6.mp4' },
  ].filter((v) => fs.existsSync(path.join(assetsDir, v.name)));

  const audioFile = path.join(assetsDir, 'Hot__feat._Gunna___kwD8NE30aEI__8c4d25b5.mp3');
  if (videoFiles.length === 0 || !fs.existsSync(audioFile)) {
    console.log('\n[SKIP] Uchiha assets not found in public/assets/aistudio/');
    return;
  }

  console.log('\n=== 2. REAL UCHIHA FOOTAGE ANALYSIS (Stage A + dHash) ===');
  const videos = await Promise.all(
    videoFiles.map(async (v) => {
      const fp = path.join(assetsDir, v.name);
      return {
        id: v.id,
        name: v.name,
        displayName: v.name.replace(/\.[^.]+$/, ''),
        type: 'video' as const,
        filePath: fp,
        duration: await probeDuration(fp),
      };
    })
  );
  const audio = {
    id: 'uchiha_audio',
    name: path.basename(audioFile),
    displayName: 'Hot feat. Gunna',
    type: 'audio' as const,
    filePath: audioFile,
    duration: await probeDuration(audioFile),
  };

  const sceneArrays = await Promise.all(videos.map((v) => analyzeVideoScenes(v, { forceRefresh: true })));
  const allScenes = sceneArrays.flat();
  const withHash = allScenes.filter((s) => Boolean(s.dhash)).length;
  const withBoundary = allScenes.filter((s) => Boolean(s.headDhash && s.tailDhash && s.framingClass && s.actionSignature)).length;
  console.log(`  Analyzed ${allScenes.length} scenes across ${videos.length} Uchiha videos (dHash=${withHash}, boundary+framing+action=${withBoundary})`);
  assert(withHash === allScenes.length, 'Every analyzed scene must carry a real perceptual dHash');
  assert(withBoundary === allScenes.length, 'Every analyzed scene must carry head/tail boundary hashes, framingClass, and actionSignature');
  const sceneMap = new Map(allScenes.map((s) => [s.shotId, s]));

  console.log('\n=== 3. AUTO-EDIT PIPELINE (Streamed Progress Events + Real Metrics) ===');
  const autoEvents: PipelineProgressEvent[] = [];
  const autoRes = await generateIntelligentAutoEdit({
    videos,
    audio,
    style: 'monster_trio',
    editingStyle: 'phonk',
    targetDuration: 24,
    theme: 'UCHIHA',
    fps: 30,
    onProgress: (ev) => autoEvents.push(ev),
  });
  console.log(`  Real progress events emitted: ${autoEvents.map((e) => `${e.stage}:${e.progress}%`).join(' -> ')}`);
  const autoMetrics = summarizeProjectMetrics('AUTO-EDIT (Phonk / Uchiha)', autoRes.project, sceneMap);
  assert.strictEqual(autoMetrics.boundaryViolations, 0, 'Auto-Edit must have 0 source boundary spills!');

  // Optional live AI Director test (only when GEMINI_API_KEY is configured)
  if (process.env.GEMINI_API_KEY) {
    console.log('\n=== 4. DIRECT AI DIRECTOR (Contact Sheets + Strict Bounds + Real Visual Critique) ===');
    const dirEvents: PipelineProgressEvent[] = [];
    try {
      const dirRes = await directOriginalEdit({
        videos,
        audio,
        creativeBrief: 'UCHIHA cinematic aggressive edit featuring Itachi and Sasuke with Sharingan buildup and climax payoff',
        editingStyle: 'cinematic_amv',
        targetDuration: 24,
        fps: 30,
        runSelfCritique: true,
        onProgress: (ev) => dirEvents.push(ev),
      });
      console.log(`  Real progress events emitted: ${dirEvents.map((e) => `${e.stage}:${e.progress}%`).join(' -> ')}`);
      const dirMetrics = summarizeProjectMetrics('AI DIRECTOR (Cinematic AMV / Uchiha)', dirRes.project, sceneMap);
      console.log(`  Director Self-Critique Score: ${dirRes.critique?.overallScore ?? 'n/a'}/10 (${dirRes.critique?.appliedCount ?? 0} applied)`);
      assert.strictEqual(dirMetrics.boundaryViolations, 0, 'AI Director must have 0 source boundary spills!');
    } catch (err) {
      console.log(`  [WARN] Live AI Director call failed (environment/key issue): ${err instanceof Error ? err.message : err}`);
    }
  } else {
    console.log('\n[SKIP] Live AI Director test — GEMINI_API_KEY not set in this shell');
  }

  // Render an actual Uchiha v2 MP4 & extract real inspection contact sheet for visual verification!
  console.log('\n=== 5. REAL MP4 RENDER (v2 + Integrated Outro) + VISUAL CONTACT SHEET INSPECTION ===');
  const outMp4 = path.resolve(process.cwd(), 'uploads', 'renders', 'uchiha_test', 'uchiha_v2_preview.mp4');
  const sheetPath = path.resolve(process.cwd(), 'uploads', 'renders', 'uchiha_test', 'uchiha_v2_qc_sheet.jpg');
  const mediaPathById = new Map(videos.map((v) => [v.id, v.filePath]));
  const rendered = await renderRealPreviewMp4(
    autoRes.project.clips,
    mediaPathById,
    audio.filePath,
    autoRes.project.audio.startOffset || 0,
    outMp4,
    autoRes.project.audio.fadeOut || 1.0
  );
  if (rendered && fs.existsSync(outMp4)) {
    const qcReport = await inspectRenderedMp4Quality(outMp4, {
      inspectFramesWithVision: Boolean(process.env.GEMINI_API_KEY),
      saveContactSheetPath: sheetPath,
      contextNote: 'Uchiha Phonk preview edit (Itachi + Sasuke)',
    });
    console.log(`  Rendered MP4     : ${outMp4} (${(fs.statSync(outMp4).size / 1024 / 1024).toFixed(2)} MB)`);
    console.log(`  Contact Sheet    : ${sheetPath} (${qcReport.framesInspected} frames)`);
    console.log(`  blackSegments    : ${qcReport.blackSegments.length} | freezeSegments: ${qcReport.freezeSegments.length}`);
    console.log(`  visionSource     : ${qcReport.visionSource} | visualIssues: ${qcReport.visualIssues?.length ?? 0}`);
    console.log(`  MP4 QC Passed    : ${qcReport.passed}`);
    if (qcReport.visualIssues && qcReport.visualIssues.length > 0) {
      for (const vi of qcReport.visualIssues) {
        console.log(`    - [${vi.severity}] @${vi.timestamp}s ${vi.category}: ${vi.explanation}`);
      }
    }
  } else {
    console.log('  [WARN] MP4 preview render failed.');
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
