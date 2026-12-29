import crypto from 'crypto';
import {
  computeTimelineTimings,
  type EditingStyleId,
  type StylePresetId,
  type TextOverlay,
} from '../types';
import { buildKeyframesForStyle } from './captionEngine';
import { resolveCharacterColorProfile } from './creativeDirection';
import { finalizeSharedTimeline, prepareSharedMediaIntelligence } from './editingCore';
import { emitProgress, type ProgressCallback } from './editingUtils';
import { buildMusicDrivenTimelineSlots, selectClipsIntelligently } from './intelligentEditor';

export interface AutoEditMediaInput {
  id: string;
  name: string;
  displayName: string;
  type: 'video' | 'audio' | 'image';
  filePath: string;
  duration: number;
  width?: number;
  height?: number;
  fps?: number;
}

/**
 * Unified Intelligent Auto-Edit Pipeline (built on `editingCore.ts`).
 * Shares footage analysis, contact sheets, scene DB, music analysis, global dHash
 * duplicate detection, strict source-range validation, 2-pass clip selection,
 * transition intelligence, effects caps, and visual QC with `directOriginalEdit()`.
 */
export async function generateIntelligentAutoEdit(opts: {
  videos: AutoEditMediaInput[];
  audio: AutoEditMediaInput | null;
  style: StylePresetId;
  editingStyle?: EditingStyleId;
  targetDuration?: number;
  theme?: string;
  customLyrics?: string;
  creatorName?: string;
  socialHandles?: string;
  avatarUrl?: string;
  fps?: number;
  enrichScenesWithGemini?: boolean;
  onProgress?: ProgressCallback;
}) {
  const fps = opts.fps === 60 ? 60 : 30;
  const legacyStyle = opts.style || 'monster_trio';
  const targetDur = Math.max(12, Math.min(60, Number(opts.targetDuration) || 28));
  const creatorName = (opts.creatorName || 'XADER').trim() || 'XADER';
  const socialHandles = (opts.socialHandles || '@tiktok · @instagram · @youtube').trim();
  const avatarUrl = opts.avatarUrl || '/assets/aistudio/BingAIGC_87f6cdb9.jpg';

  // 1. Shared Media Intelligence (Creative Plan -> Stage A-D Footage -> Music -> Vocals)
  const intel = await prepareSharedMediaIntelligence({
    videos: opts.videos,
    audio: opts.audio,
    styleId: opts.editingStyle,
    legacyPreset: legacyStyle,
    brief: opts.theme || '',
    customLyrics: opts.customLyrics,
    targetDurationSec: targetDur,
    fps,
    buildContactSheets: Boolean(opts.enrichScenesWithGemini),
    enrichWithGeminiVision: Boolean(opts.enrichScenesWithGemini),
    onProgress: opts.onProgress,
  });

  // 2. Music-Driven Timeline Construction (actual beats, downbeats, strong beats, drops, pauses)
  emitProgress(opts.onProgress, 'timeline_built', 'Constructing music-driven timeline slots...', 60, 'running');
  const slots = buildMusicDrivenTimelineSlots({
    music: intel.music,
    plan: intel.plan,
    targetDurationSec: targetDur,
    hasMultipleVideos: opts.videos.length > 1,
  });
  emitProgress(
    opts.onProgress,
    'timeline_built',
    `Planned ${slots.length} musical timeline slots`,
    65,
    'done',
    `${slots.length} slots`
  );

  // 3. Two-Pass Global Clip Selection (dHash deduplication + strict scene bounds + neighbor refinement)
  emitProgress(opts.onProgress, 'clip_selection', 'Selecting globally distinct clips...', 68, 'running');
  const { clips: selectedClips } = selectClipsIntelligently({
    slots,
    scenes: intel.scenes,
    plan: intel.plan,
    brief: opts.theme || intel.heroWord,
    outroMediaId: opts.videos[0].id,
    mediaDurations: intel.mediaDurations,
  });
  emitProgress(
    opts.onProgress,
    'clip_selection',
    `Selected ${selectedClips.length} validated clips`,
    74,
    'done'
  );

  // Build initial style-matched seed texts
  const prelimTimings = computeTimelineTimings(selectedClips, fps).items;
  const seedTexts: TextOverlay[] = [];
  const breatherT = prelimTimings.find((t) => t.clip.phase === 'breather' && t.clip.blackCard);
  if (breatherT) {
    seedTexts.push({
      id: `cap_title_${crypto.randomBytes(2).toString('hex')}`,
      clipIndex: breatherT.index,
      text: intel.subjects[0] || intel.heroWord,
      subtext: intel.plan.styleId === 'anime_trailer' ? 'ACT I' : intel.plan.styleName.toUpperCase(),
      style: 'character_title',
      anim: 'pop',
      tone: 'white',
      positionY: 0.5,
      delayIn: 0.04,
      tailPad: 0.02,
      startFrame: breatherT.settledFrame,
      endFrame: Math.max(breatherT.settledFrame + 8, breatherT.endFrame - 1),
      keyframes: buildKeyframesForStyle('character_title', fps),
    });
  }
  if (intel.plan.rules.textDensity === 'minimal') {
    const opener = prelimTimings.find((t) => !t.clip.blackCard);
    if (opener && !seedTexts.some((t) => t.style === 'character_title')) {
      seedTexts.push({
        id: `cap_open_${crypto.randomBytes(2).toString('hex')}`,
        clipIndex: opener.index,
        text: (opts.theme || intel.heroWord).trim().slice(0, 28).toUpperCase(),
        style: 'clean_dialogue',
        anim: 'fade',
        tone: 'white',
        positionX: 0.5,
        positionY: 0.78,
        delayIn: 0.14,
        tailPad: 0.06,
        startFrame: opener.settledFrame,
        endFrame: Math.max(opener.settledFrame + 18, opener.endFrame - 2),
        keyframes: buildKeyframesForStyle('clean_dialogue', fps),
      });
    }
    const outroT = prelimTimings[prelimTimings.length - 1];
    if (outroT) {
      seedTexts.push({
        id: `cap_outro_${crypto.randomBytes(2).toString('hex')}`,
        clipIndex: outroT.index,
        text: creatorName,
        subtext: socialHandles,
        style: 'outro_card',
        anim: 'fade',
        tone: 'white',
        avatarUrl,
        positionY: 0.5,
        delayIn: 0.14,
        tailPad: 0,
        startFrame: outroT.settledFrame + 2,
        endFrame: Math.max(outroT.settledFrame + 18, outroT.endFrame),
        keyframes: buildKeyframesForStyle('outro', fps),
      });
    }
  }

  const baseAudio = {
    mediaId: opts.audio?.id || null,
    startOffset: intel.music.dropOffset,
    volume: 1.0,
    fadeIn: 0.05,
    fadeOut: intel.plan.styleId === 'emotional' || intel.plan.styleId === 'storytelling' ? 1.4 : 0.95,
    muted: false,
  };

  // 4. Shared Finalization (Transitions -> Effects -> Global QC & Targeted Repair -> Texts -> EDL -> Verify)
  const fin = finalizeSharedTimeline({
    clips: selectedClips,
    seedTexts,
    audio: baseAudio,
    intel,
    videos: opts.videos,
    brief: opts.theme || intel.heroWord,
    customLyrics: opts.customLyrics,
    creatorName,
    socialHandles,
    avatarUrl,
    fps,
    onProgress: opts.onProgress,
  });

  const charProfile = resolveCharacterColorProfile(
    `${opts.theme || ''} ${opts.videos.map((v) => v.displayName || v.name).join(' ')}`
  );
  const useCharGrade = charProfile.palette !== 'neutral';
  const grade = {
    brightness: Number(
      (useCharGrade
        ? charProfile.grade.brightness
        : intel.plan.styleId === 'emotional'
          ? 0.04
          : intel.plan.styleId === 'phonk'
            ? -0.01
            : 0.02
      ).toFixed(3)
    ),
    contrast: Number(
      (useCharGrade
        ? charProfile.grade.contrast
        : 1.1 + intel.plan.rules.colorMood.contrastBias
      ).toFixed(2)
    ),
    saturation: Number(
      (useCharGrade
        ? charProfile.grade.saturation
        : 1.16 + intel.plan.rules.colorMood.saturationBias
      ).toFixed(2)
    ),
    gamma: Number(
      (useCharGrade
        ? charProfile.grade.gamma
        : intel.plan.styleId === 'emotional'
          ? 1.06
          : 1.02
      ).toFixed(2)
    ),
    sharpness: Number(
      (useCharGrade
        ? charProfile.grade.sharpness
        : intel.plan.styleId === 'emotional' || intel.plan.styleId === 'storytelling'
          ? 0.28
          : 0.48
      ).toFixed(2)
    ),
    vignette: Number(
      (useCharGrade ? charProfile.grade.vignette : intel.plan.rules.colorMood.vignetteBias).toFixed(2)
    ),
    liftR: charProfile.grade.liftR,
    liftG: charProfile.grade.liftG,
    liftB: charProfile.grade.liftB,
    gainR: charProfile.grade.gainR,
    gainG: charProfile.grade.gainG,
    gainB: charProfile.grade.gainB,
    warmth: Number(intel.plan.rules.colorMood.warmthBias.toFixed(2)),
    halation: Number(intel.plan.rules.colorMood.halationBias.toFixed(2)),
    chromatic: Number(
      (intel.plan.styleId === 'aggressive' ||
      intel.plan.styleId === 'aggressive_character_showcase' ||
      intel.plan.styleId === 'phonk'
        ? 0.68
        : intel.plan.styleId === 'emotional'
          ? 0.16
          : 0.42
      ).toFixed(2)
    ),
  };

  emitProgress(opts.onProgress, 'done', 'Auto-edit complete', 100, 'done');

  return {
    project: {
      name: `${intel.plan.styleName} Edit`,
      theme: opts.theme || intel.heroWord,
      desiredLength: targetDur,
      editingStyle: intel.plan.styleId,
      creativeDirection: intel.plan,
      musicTimeline: intel.music,
      sceneCount: intel.scenes.length,
      clips: fin.finalClips,
      texts: fin.texts,
      audio: fin.audio,
      grade,
      creatorName,
      socialHandles,
      avatarUrl,
      shotList: intel.shotList,
      edl: fin.edl,
      captions: fin.captions,
      verification: fin.verification,
      creativeQuality: fin.creativeQuality,
      analysis: {
        videosAnalyzed: opts.videos.length,
        shotsDetected: intel.scenes.length,
        clipsPicked: fin.finalClips.filter((c) => !c.blackCard).length,
        bpm: intel.music.bpm,
        dropOffset: intel.music.dropOffset,
        dropAtSec: intel.music.dropRelSec,
        beatCount: intel.music.beats.length,
        avgBrightness: intel.avgBrightness,
        wordsTranscribed: intel.lyricWords.length,
        transcriptionSource: intel.transcriptionSource,
        hardCutRatio: fin.verification.hardCutRatio,
        editingStyle: intel.plan.styleId,
        musicSections: intel.music.sections.length,
        dropsDetected: intel.music.drops.length,
        sceneDbCount: intel.scenes.length,
        qcRepairsApplied: fin.qc.repairsApplied,
      },
    },
  };
}
