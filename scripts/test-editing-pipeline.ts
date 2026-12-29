import path from 'path';
import fs from 'fs';
import { execFileSync } from 'child_process';
import { analyzeVideoScenes, searchSceneDatabase } from '../src/server/footageIntelligence';
import { analyzeMusicTimeline } from '../src/server/musicIntelligence';
import { generateIntelligentAutoEdit } from '../src/server/autoEditPipeline';
import {
  deleteApprovedEditReference,
  getApprovedEditsForStyle,
  recordApprovedEditReference,
} from '../src/server/knowledgeStore';
import { inspectRenderedMp4Quality } from '../src/server/visualQualityControl';
import type { EditingStyleId, StylePresetId } from '../src/types';

const ASSETS_DIR = path.resolve(process.cwd(), 'public', 'assets', 'aistudio');

function probeDuration(filePath: string): number {
  try {
    const out = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      { encoding: 'utf8' }
    ).trim();
    return Number(out) || 20;
  } catch {
    return 20;
  }
}

function loadRealMedia() {
  const files = fs.readdirSync(ASSETS_DIR);
  const videoFiles = files.filter(
    (f) => /\.(mp4|mov|mkv|webm)$/i.test(f) && !f.startsWith('20261226-') && !f.startsWith('Screen_Recording_')
  );
  const audioFile = files.find((f) => /\.(mp3|wav|m4a|ogg)$/i.test(f));

  const videos = videoFiles.map((name, i) => {
    const filePath = path.join(ASSETS_DIR, name);
    return {
      id: `test_vid_${i + 1}`,
      name,
      displayName: name.replace(/\.[^.]+$/, '').replace(/_+/g, ' '),
      type: 'video' as const,
      filePath,
      duration: probeDuration(filePath),
    };
  });

  const audio = audioFile
    ? {
        id: 'test_aud_1',
        name: audioFile,
        displayName: audioFile.replace(/\.[^.]+$/, '').replace(/_+/g, ' '),
        type: 'audio' as const,
        filePath: path.join(ASSETS_DIR, audioFile),
        duration: probeDuration(path.join(ASSETS_DIR, audioFile)),
      }
    : null;

  return { videos, audio };
}

interface Scenario {
  label: string;
  editingStyle: EditingStyleId;
  legacyStyle: StylePresetId;
  theme: string;
  targetDuration: number;
}

const SCENARIOS: Scenario[] = [
  { label: 'Emotional AMV', editingStyle: 'emotional', legacyStyle: 'like_him', theme: 'Itachi tragic sacrifice emotional', targetDuration: 24 },
  { label: 'Aggressive anime edit', editingStyle: 'aggressive', legacyStyle: 'big_three', theme: 'Uchiha aggressive battle rage', targetDuration: 24 },
  { label: 'Velocity edit', editingStyle: 'velocity', legacyStyle: 'edgerunners', theme: 'Sasuke smooth velocity flow', targetDuration: 24 },
  { label: 'Character showcase', editingStyle: 'character_showcase', legacyStyle: 'monster_trio', theme: 'Itachi Uchiha spotlight', targetDuration: 24 },
  { label: 'Cinematic storytelling', editingStyle: 'storytelling', legacyStyle: 'like_him', theme: 'Brothers journey storytelling arc', targetDuration: 26 },
  { label: 'Fast-paced music edit (Phonk)', editingStyle: 'phonk', legacyStyle: 'big_three', theme: 'Dark Sharingan phonk 808', targetDuration: 22 },
];

async function main() {
  console.log('=== KinetiCut AI Editing Pipeline — Verification Suite ===');
  const { videos, audio } = loadRealMedia();
  console.log(`Loaded ${videos.length} real footage video(s), audio=${audio ? audio.name : 'NONE'}`);
  if (videos.length === 0) {
    throw new Error('No test footage videos found in public/assets/aistudio');
  }

  // 1) Footage Intelligence & Searchable Scene DB
  console.log('\n[1/5] Footage Intelligence & Scene DB...');
  const sceneLists = await Promise.all(videos.map((v) => analyzeVideoScenes(v)));
  const totalScenes = sceneLists.flat().length;
  const usableScenes = sceneLists.flat().filter((s) => s.usable).length;
  const searchHits = searchSceneDatabase({ mediaIds: videos.map((v) => v.id), minQuality: 0.3, limit: 10 });
  const cameraModes = new Set(sceneLists.flat().map((s) => s.cameraMotion));
  const tagSources = new Set(sceneLists.flat().map((s) => s.tagSource));
  console.log(
    `  Scenes analyzed: ${totalScenes} (${usableScenes} usable), search hits(q>=0.3): ${searchHits.length}, cameraMotions=${Array.from(cameraModes).join(',')}, tagSource=${Array.from(tagSources).join(',')}`
  );
  if (totalScenes === 0 || usableScenes === 0) throw new Error('Scene intelligence returned zero usable scenes.');

  // 2) Music Intelligence (Tri-band PCM)
  console.log('\n[2/5] Music Intelligence (Tri-band PCM)...');
  if (audio) {
    const music = await analyzeMusicTimeline(
      { id: audio.id, filePath: audio.filePath, duration: audio.duration },
      { targetDurationSec: 26 }
    );
    console.log(
      `  source=${music.analysisSource}, BPM=${music.bpm} (conf=${music.bpmConfidence}), beats=${music.beats.length}, downbeats=${music.downbeats.length}, strongBeats=${music.strongBeats.length}, drops=[${music.drops.join(', ')}], pauses=${music.pauses.length}, vocals=${music.vocalRanges.length}, sections=${music.sections.map((s) => s.kind).join('->')}`
    );
    if (music.analysisSource !== 'ffmpeg_triband') throw new Error('Expected real ffmpeg_triband audio analysis.');
  } else {
    console.log('  Skipped (no audio file present).');
  }

  // 3) Run all 6 required editing scenarios
  console.log('\n[3/5] Running 6 Representative Editing Scenarios...');
  const metricsByStyle: Record<string, { avgDur: number; hardCutRatio: number; avgFx: number; clips: number; qcScore: number; repairs: number; edlFull: boolean; aiTr: number; dupes: number; verifyPassed: boolean }> = {};

  for (const sc of SCENARIOS) {
    const res = await generateIntelligentAutoEdit({
      videos,
      audio,
      style: sc.legacyStyle,
      editingStyle: sc.editingStyle,
      targetDuration: sc.targetDuration,
      theme: sc.theme,
      fps: 30,
      enrichScenesWithGemini: false,
    });
    const proj = res.project;
    const footageClips = proj.clips.filter((c) => !c.blackCard);
    const durs = footageClips.map((c) => Math.max(0.2, (c.sourceEnd - c.sourceStart) / Math.max(0.3, c.speed)));
    const avgDur = Number((durs.reduce((a, b) => a + b, 0) / Math.max(1, durs.length)).toFixed(2));
    const avgFx = Number(
      (footageClips.reduce((a, c) => a + (c.nodes || []).filter((n) => n.enabled).length, 0) / Math.max(1, footageClips.length)).toFixed(2)
    );
    const aiTr = footageClips.filter((c) => Boolean(c.aiTransition?.enabled)).length;
    const hardCutRatio = proj.verification?.hardCutRatio ?? 0;

    let dupes = 0;
    for (let i = 1; i < proj.clips.length; i++) {
      const a = proj.clips[i - 1];
      const b = proj.clips[i];
      if (!a.blackCard && !b.blackCard && a.mediaId === b.mediaId && Math.abs(a.sourceStart - b.sourceStart) < 0.25) {
        dupes++;
      }
    }

    const edlFull = Boolean(
      proj.edl &&
        proj.edl.length === proj.clips.length &&
        proj.edl.every(
          (e) =>
            typeof e.duration === 'number' &&
            Boolean(e.editing_purpose) &&
            Boolean(e.musical_reference) &&
            Array.isArray(e.effects) &&
            typeof e.speed === 'number' &&
            e.style_id === sc.editingStyle
        )
    );

    const uniqueTransitions = new Set(footageClips.map((c) => c.transitionIn));
    metricsByStyle[sc.editingStyle] = {
      avgDur,
      hardCutRatio,
      avgFx,
      clips: footageClips.length,
      qcScore: proj.verification?.qualityScore ?? 0,
      repairs: proj.verification?.repairsApplied ?? 0,
      edlFull,
      aiTr,
      dupes,
      verifyPassed: Boolean(proj.verification?.passed),
    };

    console.log(
      `  • ${sc.label.padEnd(30)} | clips=${String(footageClips.length).padStart(2)} | avgDur=${avgDur.toFixed(2)}s | hardCut=${Math.round(hardCutRatio * 100)}% | avgFx=${avgFx.toFixed(2)} | aiTr=${aiTr} | texts=${proj.texts.length} | dupes=${dupes} | QC=${proj.verification?.qualityScore}/100 (repairs=${proj.verification?.repairsApplied}) | verify=${proj.verification?.passed ? 'PASS' : 'FAIL'} | edlFull=${edlFull} | trans=[${Array.from(uniqueTransitions).join(',')}]`
    );

    if (dupes > 0) throw new Error(`${sc.label} produced consecutive duplicate shots!`);
    if (!edlFull) throw new Error(`${sc.label} EDL missing required structured fields!`);
  }

  // Verify genuine style differentiation (Emotional MUST pace slower & cleaner than Aggressive/Phonk!)
  const emotional = metricsByStyle.emotional;
  const aggressive = metricsByStyle.aggressive;
  const phonk = metricsByStyle.phonk;
  if (!(emotional.avgDur > aggressive.avgDur + 0.35)) {
    throw new Error(`Style differentiation failed: emotional avgDur=${emotional.avgDur}s vs aggressive avgDur=${aggressive.avgDur}s`);
  }
  if (!(emotional.avgFx <= aggressive.avgFx)) {
    throw new Error(`Effect restraint failed: emotional avgFx=${emotional.avgFx} vs aggressive avgFx=${aggressive.avgFx}`);
  }
  if (!(emotional.avgDur > phonk.avgDur + 0.3)) {
    throw new Error(`Style differentiation failed: emotional avgDur=${emotional.avgDur}s vs phonk avgDur=${phonk.avgDur}s`);
  }
  console.log('  ✓ Style differentiation verified (pacing & effect restraint differ cleanly across styles).');

  // 4) Approved Edit Learning Round-Trip (style-keyed isolation)
  console.log('\n[4/5] Approved-Edit Learning Round-Trip...');
  const sampleRes = await generateIntelligentAutoEdit({
    videos,
    audio,
    style: 'like_him',
    editingStyle: 'emotional',
    targetDuration: 22,
    theme: 'Round trip test',
  });
  const saved = recordApprovedEditReference({
    styleId: 'emotional',
    project: sampleRes.project,
    userCorrections: ['Hold opening shot longer'],
    notes: 'Automated verification fixture',
  });
  const emotionalRefs = getApprovedEditsForStyle('emotional');
  const aggressiveRefs = getApprovedEditsForStyle('aggressive');
  const isolatedOk = emotionalRefs.some((r) => r.id === saved.reference.id) && !aggressiveRefs.some((r) => r.id === saved.reference.id);
  deleteApprovedEditReference(saved.reference.id);
  console.log(`  ✓ Saved & cleaned up style-keyed reference (${saved.reference.id}); style isolation=${isolatedOk}`);
  if (!isolatedOk) throw new Error('Approved edit references leaked across styles!');

  // 5) Real FFmpeg blackdetect/freezedetect probe on a rendered MP4 segment if present
  console.log('\n[5/5] Real FFmpeg MP4 Quality Probe...');
  const segPath = path.resolve(process.cwd(), 'uploads', 'renders', 'r_1798429464844_b33df0', 'seg_0.mp4');
  if (fs.existsSync(segPath)) {
    const qcReport = await inspectRenderedMp4Quality(segPath);
    console.log(
      `  ✓ Probed ${path.basename(segPath)}: blackSegments=${qcReport.blackSegments.length}, freezeSegments=${qcReport.freezeSegments.length}, passed=${qcReport.passed}`
    );
  } else {
    console.log('  Skipped (no pre-existing rendered MP4 found on disk).');
  }

  console.log('\nALL PIPELINE CHECKS PASSED.');
}

main().catch((err) => {
  console.error('TEST SUITE FAILED:', err);
  process.exit(1);
});
