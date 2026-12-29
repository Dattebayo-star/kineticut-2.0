export type TransitionKind =
  | 'cut'
  | 'whip_left'
  | 'whip_right'
  | 'whip_up'
  | 'whip_down'
  | 'zoom_punch'
  | 'flash'
  | 'exposure_flash'
  | 'impact_bw'
  | 'invert_hit'
  | 'glitch'
  | 'manga_split'
  | 'manga_bars'
  | 'venetian_diag'
  | 'iris_portal'
  | 'zoom_warp'
  | 'kaleidoscope_warp'
  | 'vhs_crt'
  | 'slow_pan'
  | 'strobe_finale'
  | 'black_dip'
  | 'fade'
  | 'spin_whip'
  | 'smooth_left'
  | 'smooth_right'
  | 'ghost_dissolve'
  | 'zoom_in'
  | 'slice_h'
  | 'slice_v'
  | 'diag_wipe'
  | 'circle_open'
  | 'pixel_pop'
  | 'light_leak'
  | 'burn_bloom'
  | 'paper_tear'
  | 'depth_push_3d'
  | 'collage_grid'
  | 'speed_wipe';

export type StylePresetId = 'monster_trio' | 'big_three' | 'like_him' | 'edgerunners';

export type VelocityCurve = 'flat' | 'impact_ramp' | 'ramp_down' | 'ramp_up';

export type ShotType = 'wide' | 'medium' | 'closeup' | 'action' | 'reaction';

export type EditPhase = 'opening' | 'character' | 'breather' | 'drop' | 'volley' | 'hero' | 'climax' | 'dialogue' | 'outro';

export type TextBlendMode = 'normal' | 'screen' | 'overlay' | 'multiply' | 'soft-light' | 'difference';

export type TextStyle =
  | 'lyric_box'
  | 'thin_glow'
  | 'scene_ink'
  | 'impact'
  | 'character_title'
  | 'technique'
  | 'retro_pixel'
  | 'punch_quote'
  | 'bg_giant_name'
  | 'watermark'
  | 'clean_dialogue'
  | 'echo_serif'
  | 'hero_title'
  | 'floating_lyric'
  | 'stacked_dialogue'
  | 'quote_title'
  | 'power_3d'
  | 'chrome_impact'
  | 'outro_card';

export type TextAnim = 'pop' | 'slide_up' | 'drift_down' | 'fade';

export type TextTone = 'white' | 'crimson' | 'cyan' | 'gold';

export type KeyframeCurve = 'ease_out_exp' | 'ease_in_out' | 'snap_linear' | 'bounce';

export type CutoutMode = 'none' | 'focus_depth' | 'split_duo';

export type EffectNodeKind =
  | 'shake_rot'
  | 'zoom_kick'
  | 'exposure_bloom'
  | 'directional_blur'
  | 'rgb_split'
  | 'bw_impact'
  | 'invert_flash'
  | 'glow_bloom';

export interface EffectNode {
  id: string;
  kind: EffectNodeKind;
  enabled: boolean;
  strength: number; // 0.1 .. 1.0
}

export interface ClipKeyframes {
  scaleStart: number; // 1.0 .. 1.45
  scaleEnd: number;   // 1.0 .. 1.45
  curve: KeyframeCurve;
}

export interface MediaAsset {
  id: string;
  name: string;
  displayName: string;
  type: 'video' | 'audio' | 'image';
  url: string;
  proxyUrl?: string;
  duration: number;
  width?: number;
  height?: number;
  fps?: number;
  thumbnailUrl?: string;
}

export interface ShotListEntry {
  shot_id: string;
  source_clip: string;
  media_id: string;
  start_time: number;
  end_time: number;
  duration: number;
  motion_score: number;
  face_present: boolean;
  brightness: number;
  saturation: number;
  shot_type: ShotType;
}

export interface WordTimestamp {
  word: string;
  start_sec: number;
  end_sec: number;
  start_frame: number;
  end_frame: number;
  is_impact?: boolean;
}

export interface CaptionKeyframe {
  frame_offset: number;
  scale?: number;
  scale_x?: number;
  opacity: number; // 0..255
  blur: number; // px
  shake_x?: number; // px
  shake_y?: number; // px
  rotation?: number; // deg (-2..0 max)
  tracking?: number; // letter spacing
  rgb_split?: number; // px (impact only)
}

export interface CaptionTrack {
  caption_id: number;
  text: string;
  subtext?: string;
  start_frame: number;
  end_frame: number;
  whisper_start_frame?: number;
  clip_index: number;
  style:
    | 'lyric_box'
    | 'impact'
    | 'character_title'
    | 'technique'
    | 'retro_pixel'
    | 'punch_quote'
    | 'bg_giant_name'
    | 'watermark'
    | 'clean_dialogue'
    | 'outro';
  tone?: TextTone;
  position_y: number;
  keyframes: CaptionKeyframe[];
}

export type EditingStyleId =
  | 'cinematic_amv'
  | 'velocity'
  | 'aggressive'
  | 'aggressive_character_showcase'
  | 'emotional'
  | 'character_showcase'
  | 'storytelling'
  | 'phonk'
  | 'anime_trailer';

export type CameraMotionKind =
  | 'static'
  | 'pan_left'
  | 'pan_right'
  | 'tilt_up'
  | 'tilt_down'
  | 'zoom_in'
  | 'zoom_out'
  | 'handheld'
  | 'complex';

export type SceneLightingKind = 'low_key' | 'balanced' | 'high_key' | 'high_contrast';

export type ColorTempKind = 'warm' | 'cool' | 'neutral';

export type MusicSectionKind =
  | 'intro'
  | 'verse'
  | 'build'
  | 'drop'
  | 'breakdown'
  | 'chorus'
  | 'climax'
  | 'outro';

export interface SceneRecord {
  shotId: string;
  mediaId: string;
  mediaName: string;
  start: number;
  end: number;
  duration: number;
  /** Real FFmpeg signal/pixel metrics */
  brightness: number; // 0..255 YAVG
  saturation: number; // 0..180 SATAVG
  dynamicRange: number; // YHIGH - YLOW
  sharpnessQuality: number; // 0..1 Laplacian edge-detail metric
  dominantColorHex: string; // e.g. "#C44536"
  dominantRgb: [number, number, number];
  colorTemp: ColorTempKind;
  lighting: SceneLightingKind;
  /** Real optical-flow-like grid motion analysis */
  motionEnergy: number; // 0..1 mean inter-frame diff
  motionDirectionDeg: number; // 0..360 (0=right, 90=down, 180=left, 270=up)
  cameraMotion: CameraMotionKind;
  subjectPosition: { x: number; y: number }; // 0..1 motion-energy centroid
  actionPeakOffset: number; // 0..1 normalized offset inside shot
  actionIntensity: number; // 0..1 combined intensity
  /** Derived/classified attributes (source indicated by tagSource) */
  shotType: ShotType;
  faceVisible: boolean;
  composition: string;
  expressionHint: string;
  characterTags: string[];
  tags: string[];
  tagSource: 'pixel_heuristic' | 'gemini_multimodal';
  qualityScore: number; // 0..1 overall visual quality
  chapter: 'early' | 'mid' | 'late';
  brightnessLift: number;
  /** True if flagged as dark/blown/blurry/static-weak */
  usable: boolean;
  analyzedAt: string;
  /** Perceptual 64-bit difference hash (16-char hex) computed from raw pixels for visual duplicate detection */
  dhash?: string;
  /** Representative frame timestamps (seconds) sampled inside [start, end] */
  repFrameTimestamps?: number[];
  /** Stage C rich semantic descriptors (populated by Gemini contact-sheet / shortlist vision pass) */
  description?: string;
  actionClass?: string;
  emotionClass?: string;
  editingSuitability?: number; // 0..1
  motifGroup?: string;
  /** Boundary-frame fingerprints (computed from outgoing tail & incoming head frames inside the scene window) */
  headDhash?: string;
  tailDhash?: string;
  headRgb?: [number, number, number];
  tailRgb?: [number, number, number];
  headLuma?: number;
  tailLuma?: number;
  headSubjectPos?: { x: number; y: number };
  tailSubjectPos?: { x: number; y: number };
  headEdgeDensity?: number;
  tailEdgeDensity?: number;
  /** Refined composition framing classification for intentional shot-size variation */
  framingClass?: FramingClass;
  cameraAngleHint?: 'low' | 'eye' | 'high' | 'dutch' | 'unknown';
  /** Compact action-sequence signature for detecting repeated choreography/motion patterns */
  actionSignature?: string;
  /** Peak-frame luma (used to reject blown-out white-flash peaks) */
  peakLuma?: number;
}

export type FramingClass =
  | 'extreme_closeup'
  | 'closeup'
  | 'medium'
  | 'wide'
  | 'environmental'
  | 'reveal';

export type NarrativeAct =
  | 'OPENING'
  | 'BUILD_UP'
  | 'FIRST_IMPACT'
  | 'MAIN'
  | 'CLIMAX'
  | 'ENDING';

export type TransitionTier =
  | 'hard_cut'
  | 'match_cut'
  | 'directional'
  | 'speed_based'
  | 'mask'
  | 'dissolve'
  | 'stylized';

export interface AdjacentCompatibilityScore {
  total: number; // 0..1
  subjectPosScore: number; // 0..1
  motionDirScore: number; // 0..1
  cameraScore: number; // 0..1
  colorScore: number; // 0..1
  lightingScore: number; // 0..1
  compositionScore: number; // 0..1 (rewards intentional framing variety, penalizes near-identical framing)
  intensityScore: number; // 0..1
  recommendedTier: TransitionTier;
  reason: string;
}

export interface CreativeQualityDimensions {
  sceneDiversity: number; // 0..100
  visualContinuity: number; // 0..100
  narrativeProgression: number; // 0..100
  musicalSync: number; // 0..100
  transitionAppropriateness: number; // 0..100
  effectRestraint: number; // 0..100
  pacingVariation: number; // 0..100
  climaxQuality: number; // 0..100
  typography: number; // 0..100
  endingQuality: number; // 0..100
  typographyIntegration?: number; // 0..100
  visualComposition?: number; // 0..100
  compositing?: number; // 0..100
  motionDesign?: number; // 0..100
  transitionChoreography?: number; // 0..100
  shotVariety?: number; // 0..100
  colorConsistency?: number; // 0..100
}

export interface CreativeQualityWeakSection {
  startSec: number;
  endSec: number;
  clipIndex?: number;
  dimension: keyof CreativeQualityDimensions;
  severity: 'error' | 'warning' | 'info';
  explanation: string;
  suggestedFix: string;
}

export interface CreativeQualityReport {
  overallScore: number; // 0..100 weighted measurable creative precision score
  dimensions: CreativeQualityDimensions;
  measurableMetrics: {
    uniqueSceneRatio: number;
    compositionDupCount: number;
    actionDupCount: number;
    durationCV: number; // stdDev / mean (higher = more organic, non-mechanical pacing)
    hardCutRatio: number;
    blurTransitionCount: number;
    flashTransitionCount: number;
    avgEffectsPerClip: number;
    avgBeatDriftMs: number;
    avgBoundaryCompatibility: number;
    textFaceOverlapCount: number;
    climaxIntensityRank: number; // 0..1 (1 = strongest shots successfully reserved for climax)
    outroIntegrated: boolean;
    multiLayerTypographyCount?: number;
    behindSubjectTypographyCount?: number;
    compositedShotCount?: number;
    repetitiveTransitionCount?: number;
    excessiveEffectStackCount?: number;
    unnecessaryPauseCount?: number;
    weakCompositionCount?: number;
    sfxEventCount?: number;
    characterPaletteCoverage?: number; // 0..1
    repeatedTypographyCount?: number;
    breathingRoomShotRatio?: number; // 0..1 fraction of footage shots with zero typography
    typographyScaleCoverage?: number; // 0..1 mix of oversized/background + foreground scales
  };
  weakSections: CreativeQualityWeakSection[];
  actionableCorrections?: string[];
  evaluatedAt: string;
}

export interface BeatMarker {
  timeSec: number;
  strength: number; // 0..1 combined onset + bass energy
  bassEnergy: number; // 0..1
  midEnergy: number; // 0..1
  highEnergy: number; // 0..1
  isDownbeat: boolean;
  isStrongBeat: boolean;
  kind: 'downbeat' | 'strong' | 'kick' | 'snare' | 'beat';
}

export interface MusicSection {
  id: string;
  kind: MusicSectionKind;
  startSec: number;
  endSec: number;
  durationSec: number;
  avgEnergy: number; // 0..1
  peakEnergy: number; // 0..1
  vocalLikely: boolean;
  suggestedPacing: 'slow' | 'medium' | 'fast' | 'burst';
  description: string;
}

export interface MusicTimeline {
  mediaId: string;
  durationSec: number;
  windowStartSec: number;
  windowEndSec: number;
  bpm: number;
  bpmConfidence: number; // 0..1
  beatSec: number;
  dropOffset: number;
  dropRelSec: number;
  beats: BeatMarker[];
  downbeats: number[];
  strongBeats: number[];
  drops: number[];
  pauses: Array<{ startSec: number; endSec: number; durationSec: number }>;
  vocalRanges: Array<{ startSec: number; endSec: number; source: 'band_ratio' | 'transcript' }>;
  instrumentalRanges: Array<{ startSec: number; endSec: number }>;
  changePoints: number[];
  sections: MusicSection[];
  energyCurve: Array<{ t: number; rms: number; low: number; mid: number; high: number }>;
  analysisSource: 'ffmpeg_triband' | 'fallback_grid';
}

export interface CreativeDirectionRules {
  minClipDurSec: number;
  maxClipDurSec: number;
  targetAvgDurSec: number;
  targetHardCutRatio: number; // 0..1
  maxEffectsPerClip: number;
  allowShakeMax: number; // 0..1.2
  allowZoomMax: number; // 1.0..1.42
  speedRampProbability: number; // 0..1
  allowSlowTransitionsInCalm: boolean;
  cutOnlyOnStrongBeats: boolean;
  pauseWeight: number; // 0..1 how strongly to preserve breathers/pauses
  aiTransitionBudgetRatio: number; // fraction of junctions eligible for AI transitions
  allowedTransitions: TransitionKind[];
  blockedTransitions: TransitionKind[];
  preferredBlueprints: TransitionBlueprintId[];
  colorMood: {
    contrastBias: number;
    saturationBias: number;
    warmthBias: number;
    halationBias: number;
    vignetteBias: number;
  };
  textDensity: 'minimal' | 'moderate' | 'expressive';
}

export interface CreativeDirectionPlan {
  styleId: EditingStyleId;
  styleName: string;
  theme: string;
  intendedEmotion: string;
  pacingSummary: string;
  narrativeArc: string[];
  visualConsistency: string;
  transitionIntensity: 'restrained' | 'balanced' | 'bold' | 'aggressive';
  effectsStrategy: string;
  rules: CreativeDirectionRules;
  learnedStyleNote?: string;
  /** Structured pre-timeline creative blueprint grounded strictly in real analyzed scenes */
  directorBlueprint?: {
    openingConcept: string;
    narrativeProgression: string;
    climaxConcept: string;
    endingConcept: string;
    sceneSequencingIntent: string[];
    groundedInRealScenes: boolean;
  };
}

export interface PipelineProgressEvent {
  stage:
    | 'footage_analysis'
    | 'contact_sheets'
    | 'music_analysis'
    | 'transcription'
    | 'creative_plan'
    | 'clip_selection'
    | 'timeline_built'
    | 'transitions'
    | 'effects'
    | 'quality_inspection'
    | 'self_critique'
    | 'final_verify'
    | 'done'
    | 'error';
  label: string;
  progress: number; // 0..100 real milestone percentage
  status: 'running' | 'done' | 'error';
  detail?: string;
  ts: string;
}

export interface VisualInspectionIssue {
  timestamp: number;
  clipIndex?: number;
  category:
    | 'poor_clip'
    | 'bad_cut'
    | 'awkward_transition'
    | 'duplicate_visual'
    | 'dark_or_black'
    | 'freeze_or_blur'
    | 'sync_issue'
    | 'weak_opening'
    | 'weak_ending'
    | 'color_mismatch'
    | 'effect_excess';
  severity: 'error' | 'warning' | 'info';
  explanation: string;
  recommendedCorrection: string;
}

export interface QcIssue {
  id: string;
  severity: 'error' | 'warning' | 'info';
  code:
    | 'low_quality_clip'
    | 'repeated_source'
    | 'visual_near_duplicate'
    | 'source_boundary_clamped'
    | 'repetitive_transition'
    | 'slow_transition_chain'
    | 'fast_dissolve'
    | 'effect_stack_excess'
    | 'repetitive_effects'
    | 'luma_jump'
    | 'color_jump'
    | 'beat_sync_drift'
    | 'weak_opening'
    | 'weak_ending'
    | 'over_cutting'
    | 'audio_fade_missing'
    | 'audio_level_risk'
    | 'black_frame_mp4'
    | 'freeze_frame_mp4'
    | 'visual_frame_issue';
  clipIndex?: number;
  message: string;
  repaired: boolean;
  repairAction?: string;
}

export interface RenderedVideoQcReport {
  filePath: string;
  blackSegments: Array<{ start: number; end: number; duration: number }>;
  freezeSegments: Array<{ start: number; end: number; duration: number }>;
  visualIssues?: VisualInspectionIssue[];
  framesInspected?: number;
  visionSource?: 'gemini_multimodal' | 'ffmpeg_pixel_only';
  contactSheetPath?: string;
  passed: boolean;
  checkedAt: string;
}

export interface ApprovedEditReference {
  id: string;
  styleId: EditingStyleId;
  projectName: string;
  theme: string;
  approvedAt: string;
  clipCount: number;
  totalDurationSec: number;
  avgClipDurSec: number;
  hardCutRatio: number;
  avgEffectsPerClip: number;
  topTransitions: Array<{ kind: TransitionKind; count: number }>;
  topEffects: Array<{ kind: EffectNodeKind; count: number }>;
  topBlueprints: Array<{ id: TransitionBlueprintId; count: number }>;
  pacingCurve: number[]; // normalized clip durations binned into 4 quarters
  colorGrade: ColorGrade;
  clipSelectionStats: {
    uniqueVideos: number;
    avgMotionScore: number;
    closeupRatio: number;
  };
  userCorrections: string[];
  notes?: string;
}

export interface EdlEntry {
  cut_index: number;
  shot_id: string;
  source_clip: string;
  media_id: string;
  source_in: number;
  source_out: number;
  timeline_start: number;
  timeline_end: number;
  duration?: number;
  start_frame: number;
  end_frame: number;
  beat_time: number;
  beat_delta_sec: number;
  transition_type: TransitionKind;
  transition_frames: number;
  phase: EditPhase;
  shot_type: ShotType;
  velocity_curve: VelocityCurve;
  black_card: boolean;
  /** Structured editing intelligence metadata (optional for backward compatibility) */
  editing_purpose?: string;
  musical_reference?: string;
  effects?: Array<{ kind: EffectNodeKind; strength: number }>;
  speed?: number;
  color_adjustments?: { brightnessLift: number; colorTemp?: ColorTempKind; dominantColorHex?: string };
  motion_match_note?: string;
  ai_transition_blueprint?: TransitionBlueprintId;
  style_id?: EditingStyleId;
}

export interface VerificationCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface VerificationReport {
  passed: boolean;
  fps: number;
  totalCuts: number;
  hardCutRatio: number;
  fastSectionCuts: number;
  fastSectionBeats: number;
  captionCount: number;
  drawnOverlaysCount: number;
  checks: VerificationCheck[];
  styleId?: EditingStyleId;
  qualityScore?: number; // 0..100
  creativeQualityScore?: number; // 0..100 measurable 10-dimension creative precision score
  qcIssues?: QcIssue[];
  repairsApplied?: number;
  renderedVideoQc?: RenderedVideoQcReport;
}

export interface ClipItem {
  id: string;
  mediaId: string;
  shotId?: string;
  shotType?: ShotType;
  phase?: EditPhase;
  beatTime?: number;
  label: string;
  sourceStart: number;
  sourceEnd: number;
  speed: number;
  velocityCurve?: VelocityCurve;
  transitionIn: TransitionKind;
  transitionDuration: number;
  shake: number; // 0..1
  cutInZoom?: number; // 1.0..1.45
  cutoutMode?: CutoutMode;
  keyframes?: ClipKeyframes;
  nodes?: EffectNode[];
  brightnessLift: number; // 0..0.25 per-clip lift for dark scenes
  blackCard?: boolean;
  muted?: boolean;
  volume?: number;
  pan?: number; // -1..1
  aiTransition?: AITransitionSpec;
  // Professional NLE Video Inspector Controls
  zoomX?: number; // 0.2..4.0 (default 1.0)
  zoomY?: number; // 0.2..4.0 (default 1.0)
  zoomLinked?: boolean; // default true
  posX?: number; // -100..100 (% frame offset)
  posY?: number; // -100..100 (% frame offset)
  rotation?: number; // -180..180 deg
  anchorX?: number; // 0..1 (default 0.5)
  anchorY?: number; // 0..1 (default 0.5)
  pitch?: number; // -45..45 deg perspective tilt
  yaw?: number; // -45..45 deg perspective pan
  flipH?: boolean;
  flipV?: boolean;
  cropLeft?: number; // 0..50 %
  cropRight?: number; // 0..50 %
  cropTop?: number; // 0..50 %
  cropBottom?: number; // 0..50 %
  cropSoftness?: number; // 0..100
  dynamicZoom?: boolean;
  opacity?: number; // 0..100 (default 100)
  compositeMode?: 'normal' | 'screen' | 'multiply' | 'overlay' | 'soft-light' | 'lighten' | 'difference';
  stabilize?: boolean;
  stabilizeStrength?: number; // 0..1
  lensDistortion?: number; // -0.5..0.5
  /** Editing intelligence metadata (optional, backward-compatible) */
  editingPurpose?: string;
  musicalRef?: string;
  motionMatchNote?: string;
  /** True when explicitly marked as an intentional motif, replay, or flashback callback */
  intentionalReuse?: boolean;
  reuseReason?: string;
  /** True when sourceStart/sourceEnd were strictly validated inside scene + media boundaries */
  boundaryValidated?: boolean;
  /** Explicit 6-act narrative role (OPENING -> BUILD_UP -> FIRST_IMPACT -> MAIN -> CLIMAX -> ENDING) */
  narrativeAct?: NarrativeAct;
  /** Transition hierarchy tier applied at this clip's cut-in */
  transitionTier?: TransitionTier;
  /** Concise reason why this transition tier was chosen */
  transitionReason?: string;
  /** Measured outgoing-tail -> incoming-head visual continuity score (0..1) */
  adjacentCompatibility?: number;
  /** Integrated outro styling hints synced to final clip palette & phrase */
  outroAccentHex?: string;
  outroRevealMode?: 'fade_resolve' | 'motion_bridge' | 'brand_glow';
  /** Reusable multi-layer anime compositing template applied during export/preview */
  compositionTemplate?: 'cinematic_reveal' | 'giant_typography' | 'manga_panel' | 'double_exposure' | 'character_split_screen';
  /** Subtle procedural atmospheric overlay glaze blended in color-neutral gbrp */
  atmosphere?: 'none' | 'embers' | 'dust' | 'anamorphic_streak';
  /** Character-aware deliberate color palette tag */
  characterPalette?: 'itachi' | 'sasuke' | 'madara' | 'neutral';
}

export type KineticTextLayout = 'default' | 'split_letters' | 'stacked_edge' | 'frame_bleed';

export interface TextOverlay {
  id: string;
  clipIndex: number; // anchored relative to this clip
  text: string;
  subtext?: string;
  accentWord?: string;
  style: TextStyle;
  anim?: TextAnim;
  tone: TextTone;
  blendMode?: TextBlendMode; // blends text directly into scene lighting (screen, overlay, multiply, etc.)
  chromatic?: boolean; // lens-matched cyan/orange-red chromatic aberration fringes
  tiltDeg?: number; // subtle architectural angle (-18..18 deg)
  positionX?: number; // -0.25..1.25 (allows intentional edge-bleed typography as well as negative-space placement)
  avatarUrl?: string;
  positionY: number; // -0.15..1.15
  delayIn: number; // seconds after clip start (forced >= settle duration)
  tailPad: number; // seconds trimmed before clip end
  startFrame?: number;
  endFrame?: number;
  whisperStartFrame?: number;
  keyframes?: CaptionKeyframe[];
  fontFamily?: string;
  fontSizeScale?: number; // 0.5..3.2 (supports oversized & frame-bleeding background typography)
  letterSpacing?: number; // -4..48 px
  customColor?: string;
  opacity?: number; // 0.08..1.0 explicit opacity multiplier
  kineticLayout?: KineticTextLayout; // split lettering, staggered edge lockup, or frame-bleeding display word
  scaleEnd?: number; // animated end scale multiplier for tracking/scale choreography
  trackingEnd?: number; // animated end letter-spacing offset (px)
  maskReveal?: 'none' | 'wipe_left' | 'wipe_right' | 'center_split' | 'rise'; // motion-design mask reveal animation
  outlineEcho?: boolean; // draw layered hollow stroke echo behind giant/split typography
  echoBack?: boolean; // for echo_serif: render huge faded echo copy behind word (defaults to true)
  behindSubject?: boolean; // composite giant text behind segmented anime character on export (auto-enabled for bg_giant_name & echo_serif echoBack)
}

export interface AudioEqSettings {
  lowDb: number; // -12..12 dB
  midDb: number; // -12..12 dB
  highDb: number; // -12..12 dB
}

export interface AudioTrack {
  mediaId: string | null;
  startOffset: number;
  volume: number;
  gainDb?: number; // -18..12 dB preamp trim
  pan?: number; // -1..1 stereo balance
  eq?: AudioEqSettings;
  fadeIn: number;
  fadeOut: number;
  muted: boolean;
}

export type WorkspacePage =
  | 'media'
  | 'cut'
  | 'edit'
  | 'ai_studio'
  | 'effects'
  | 'color'
  | 'audio'
  | 'deliver';

export type LeftBrowserTab = 'media_pool' | 'effects' | 'edit_index' | 'sound_library';

export type InspectorTab = 'video' | 'audio' | 'effects' | 'transitions' | 'text' | 'ai';

export interface AudioMeterSnapshot {
  a1L: number;
  a1R: number;
  a2L: number;
  a2R: number;
  a3L: number;
  a3R: number;
  masterL: number;
  masterR: number;
}

export interface ColorGrade {
  brightness: number; // -0.2..0.3
  contrast: number;   // 0.85..1.35
  saturation: number; // 0..1.8
  gamma: number;      // 0.85..1.35
  sharpness: number;  // 0..1
  vignette: number;   // 0..0.5
  warmth?: number;    // -0.35..0.35 (cool cyan/magenta <-> warm golden amber split-tone)
  halation?: number;  // 0..1.0 selective optical highlight bloom
  chromatic?: number; // 0..1.0 impact-only RGB split multiplier (never constant!)
  liftR?: number;     // -0.1..0.1 shadow tint R (character-aware grade)
  liftG?: number;     // -0.1..0.1 shadow tint G
  liftB?: number;     // -0.1..0.1 shadow tint B
  gainR?: number;     // 0.7..1.3 highlight multiplier R
  gainG?: number;     // 0.7..1.3 highlight multiplier G
  gainB?: number;     // 0.7..1.3 highlight multiplier B
}

export interface AutoEditSummary {
  videosAnalyzed: number;
  shotsDetected: number;
  clipsPicked: number;
  bpm: number;
  dropOffset: number;
  dropAtSec: number;
  beatCount: number;
  avgBrightness: number;
  wordsTranscribed?: number;
  transcriptionSource?: 'gemini' | 'custom' | 'instrumental';
  hardCutRatio?: number;
  editingStyle?: EditingStyleId;
  musicSections?: number;
  dropsDetected?: number;
  sceneDbCount?: number;
  qcRepairsApplied?: number;
}

export interface ProjectData {
  name: string;
  theme?: string;
  desiredLength?: number;
  clips: ClipItem[];
  texts: TextOverlay[];
  audio: AudioTrack;
  grade: ColorGrade;
  creatorName: string;
  socialHandles: string;
  avatarUrl: string;
  analysis?: AutoEditSummary;
  shotList?: ShotListEntry[];
  edl?: EdlEntry[];
  captions?: CaptionTrack[];
  verification?: VerificationReport;
  editingStyle?: EditingStyleId;
  creativeDirection?: CreativeDirectionPlan;
  musicTimeline?: MusicTimeline;
  sceneCount?: number;
  creativeQuality?: CreativeQualityReport;
}

export interface RenderDeliverables {
  finalMp4Url: string;
  edlJsonUrl: string;
  captionsJsonUrl: string;
  shotListJsonUrl: string;
}

export interface RenderStatus {
  id: string;
  status: 'running' | 'done' | 'error';
  progress: number;
  stage: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  sizeBytes?: number;
  outputName?: string;
  videoUrl?: string;
  downloadUrl?: string;
  deliverables?: RenderDeliverables;
  verification?: VerificationReport;
  error?: string;
}

export interface ClipTiming {
  index: number;
  clip: ClipItem;
  start: number;
  end: number;
  duration: number;
  overlap: number;
  startFrame: number;
  endFrame: number;
  settledFrame: number;
}

export const TRANSITION_LABELS: Record<TransitionKind, string> = {
  cut: 'Hard Cut (Beat Lock)',
  whip_left: 'Whip Pan Left (Blur Bridge)',
  whip_right: 'Whip Pan Right (Blur Bridge)',
  whip_up: 'Whip Pan Up (Blur Bridge)',
  whip_down: 'Whip Pan Down (Blur Bridge)',
  zoom_punch: 'Velocity Zoom Punch-In',
  flash: 'White-Out Flash Frame',
  exposure_flash: 'Exposure Impact Flash',
  impact_bw: 'B&W Impact Frame',
  invert_hit: 'Invert Impact Frame',
  glitch: 'Scanline / RGB Glitch Cut',
  manga_split: '3-Panel Horizontal Slice',
  manga_bars: 'Vertical Column Slices',
  venetian_diag: 'Diagonal Masked Slice',
  iris_portal: 'Circular Iris Reveal',
  zoom_warp: 'Fisheye Zoom Warp',
  kaleidoscope_warp: 'Kaleidoscope Mirror Warp',
  vhs_crt: 'VHS / CRT Tracking Cut',
  slow_pan: 'Slow Pan + Hard Cut (Calm)',
  strobe_finale: 'Finale Strobe / Invert',
  black_dip: 'Cut to Black Dip',
  fade: 'Outro Fade Dissolve',
  spin_whip: 'Spin Whip Pan',
  smooth_left: 'Smooth Whip Left',
  smooth_right: 'Smooth Whip Right',
  ghost_dissolve: 'Ghost Dissolve (Slow)',
  zoom_in: 'Blur Rush Cut',
  slice_h: 'Horizontal Slice Cut',
  slice_v: 'Vertical Slice Cut',
  diag_wipe: 'Diagonal Slice Cut',
  circle_open: 'Circular Mask Reveal',
  pixel_pop: 'Pixelation Glitch Cut',
  light_leak: 'Light Leak & Lens Flare',
  burn_bloom: 'Burn & Optical Bloom',
  paper_tear: 'Paper Tear Reveal',
  depth_push_3d: '3D Depth Push Transition',
  collage_grid: '4-Panel Collage Reveal',
  speed_wipe: 'Speed-Streak Wipe',
};

export const VELOCITY_CURVE_LABELS: Record<VelocityCurve, string> = {
  flat: 'Linear Speed (1.0x)',
  impact_ramp: 'Speed Ramp (0.5x → 2.4x → 0.7x)',
  ramp_down: 'Beat Ramp Down (Burst → Slow)',
  ramp_up: 'Anticipation Ramp Up (Slow → Fast)',
};

export const TEXT_STYLE_LABELS: Record<TextStyle, string> = {
  thin_glow: 'Thin Luminous Glow + RGB (Scene)',
  scene_ink: 'Scene Dark Ink + RGB (Staggered)',
  bg_giant_name: 'Giant Blended Backdrop ("SAVE ME")',
  lyric_box: 'Tall Condensed Lyric + RGB',
  impact: 'Impact Display (Shake + RGB)',
  character_title: 'Character Title Card (On Black)',
  technique: 'Technique / Power Caption',
  retro_pixel: 'Cyber Glitch Pixel Caption',
  punch_quote: 'Punch-In Quote ("TOO SLOW")',
  watermark: 'Editor Watermark Signature',
  clean_dialogue: 'Clean Whisper Dialogue',
  echo_serif: 'Echo Serif Display (Dual-Scale)',
  hero_title: 'Hero Opening Display',
  floating_lyric: 'Atmospheric Lyric',
  stacked_dialogue: 'Stacked Dialogue + Accent',
  quote_title: 'Quote Card (On Black)',
  power_3d: 'Power Display Impact',
  chrome_impact: 'Metallic Chrome Title',
  outro_card: 'EDITED BY Outro Card',
};

export const NODE_LABELS: Record<EffectNodeKind, string> = {
  shake_rot: 'Impact Camera Shake (4–10f)',
  zoom_kick: 'Beat Scale Punch (4–8f)',
  exposure_bloom: 'Boundary Exposure Flash',
  directional_blur: 'Whip / Zoom Motion Blur',
  rgb_split: 'Impact RGB Split (4–10px)',
  bw_impact: 'B&W Impact Frames (2–3f)',
  invert_flash: 'Color Invert Hit (2–3f)',
  glow_bloom: 'Selective Highlight Bloom',
};

export const CURVE_LABELS: Record<KeyframeCurve, string> = {
  ease_out_exp: 'Cubic / Exp Ease-Out',
  ease_in_out: 'Smooth S-Curve',
  snap_linear: 'Linear',
  bounce: 'Overshoot Settle',
};

export const XFADE_KINDS = new Set<TransitionKind>([
  'whip_left',
  'whip_right',
  'whip_up',
  'whip_down',
  'smooth_left',
  'smooth_right',
  'zoom_punch',
  'zoom_warp',
  'spin_whip',
  'glitch',
  'manga_split',
  'manga_bars',
  'collage_grid',
  'venetian_diag',
  'speed_wipe',
  'paper_tear',
  'depth_push_3d',
  'light_leak',
  'burn_bloom',
  'iris_portal',
  'ghost_dissolve',
  'zoom_in',
  'slice_h',
  'slice_v',
  'diag_wipe',
  'circle_open',
  'pixel_pop',
  'fade',
  'black_dip',
]);

export const SLOW_TRANSITION_KINDS = new Set<TransitionKind>([
  'fade',
  'ghost_dissolve',
  'black_dip',
  'slow_pan',
  'vhs_crt',
]);

/**
 * Returns how many frames at the start of a clip are occupied by transition motion/blur/flash
 * so captions NEVER appear on transition blur/flash frames (mandatory settled-frame rule).
 */
export function getTransitionSettleFrames(t: TransitionKind, transitionDurationSec: number, fps = 30): number {
  if (t === 'cut' || t === 'slow_pan') return 0;
  if (t === 'flash' || t === 'exposure_flash' || t === 'impact_bw' || t === 'invert_hit') {
    return Math.max(3, Math.ceil(0.11 * fps)); // ~3-4 frames after flash/invert decays
  }
  if (t === 'zoom_punch' || t === 'spin_whip') {
    return Math.max(5, Math.ceil(0.18 * fps)); // 5-6 frames until zoom ease-out settles
  }
  if (t === 'glitch' || t === 'strobe_finale') {
    return Math.max(6, Math.ceil(0.22 * fps));
  }
  if (t === 'zoom_warp' || t === 'kaleidoscope_warp') {
    return Math.max(10, Math.ceil(0.36 * fps));
  }
  if (XFADE_KINDS.has(t)) {
    return Math.max(4, Math.ceil(Math.min(0.28, transitionDurationSec || 0.16) * fps));
  }
  return 2;
}

export function computeTimelineTimings(
  clips: ClipItem[],
  fps = 30
): { items: ClipTiming[]; totalDuration: number } {
  const items: ClipTiming[] = [];
  let cursor = 0;
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const srcSpan = Math.max(0.25, c.sourceEnd - c.sourceStart);
    const dur = Math.max(0.2, srcSpan / Math.max(0.3, Math.min(3.5, c.speed || 1)));
    let overlap = 0;
    if (i > 0 && c.aiTransition?.enabled) {
      const prevDur = items[i - 1].duration;
      const maxOverlap = Math.min(prevDur * 0.48, dur * 0.48, 0.9);
      overlap = Math.max(0.08, Math.min(maxOverlap, c.aiTransition.duration || 0.36));
    } else if (i > 0 && XFADE_KINDS.has(c.transitionIn)) {
      const prevDur = items[i - 1].duration;
      const isFeatureXfade =
        c.transitionIn === 'manga_split' ||
        c.transitionIn === 'manga_bars' ||
        c.transitionIn === 'collage_grid' ||
        c.transitionIn === 'paper_tear' ||
        c.transitionIn === 'depth_push_3d' ||
        c.transitionIn === 'light_leak' ||
        c.transitionIn === 'burn_bloom' ||
        c.transitionIn === 'venetian_diag' ||
        c.transitionIn === 'speed_wipe' ||
        c.transitionIn === 'iris_portal' ||
        c.transitionIn === 'ghost_dissolve' ||
        c.transitionIn === 'pixel_pop' ||
        c.transitionIn === 'fade';
      const maxOverlap = isFeatureXfade
        ? Math.min(prevDur * 0.46, dur * 0.46, 0.56)
        : Math.min(prevDur * 0.36, dur * 0.36, 0.44);
      overlap = Math.max(0.06, Math.min(maxOverlap, c.transitionDuration || 0.18));
    }
    const start = Math.max(0, cursor - overlap);
    const end = start + dur;
    const startFrame = Math.round(start * fps);
    const endFrame = Math.round(end * fps);
    const settleFrames = c.blackCard
      ? 1
      : c.aiTransition?.enabled
        ? Math.max(4, Math.ceil(overlap * 0.85 * fps))
        : getTransitionSettleFrames(c.transitionIn, c.transitionDuration, fps);
    const settledFrame = Math.min(endFrame - 2, startFrame + settleFrames);
    items.push({ index: i, clip: c, start, end, duration: dur, overlap, startFrame, endFrame, settledFrame });
    cursor = end;
  }
  return { items, totalDuration: cursor };
}

// ============================================================
// AI Editing Intelligence — Reference Learning, Continuous Knowledge Base,
// Original Creative Direction, Self-Critique & User Feedback Memory
// ============================================================

export type PrincipleCategory =
  | 'pacing'
  | 'sequencing'
  | 'transitions'
  | 'motion_flow'
  | 'speed_ramping'
  | 'beat_sync'
  | 'sound_design'
  | 'color'
  | 'typography'
  | 'vfx_compositing'
  | 'storytelling';

export const PRINCIPLE_CATEGORY_LABELS: Record<PrincipleCategory, string> = {
  pacing: 'Pacing & Rhythm',
  sequencing: 'Sequencing & Flow',
  transitions: 'Transitions',
  motion_flow: 'Camera & Motion',
  speed_ramping: 'Speed Ramping',
  beat_sync: 'Beat & Music Sync',
  sound_design: 'Sound Design',
  color: 'Color & Mood',
  typography: 'Typography',
  vfx_compositing: 'VFX & Optics',
  storytelling: 'Storytelling & Arc',
};

export interface EditingPrinciple {
  id: string;
  category: PrincipleCategory;
  title: string;
  principle: string;
  whyItWorks: string;
  whenToUse: string;
  whenToAvoid: string;
  confidence: number; // 0.1 .. 1.0
  weight: number; // 0.2 .. 2.0 (reinforced by multiple refs & user approvals)
  sourceRefIds: string[];
  sourceRefNames: string[];
  updatedAt: string;
}

export interface ReferenceTelemetry {
  duration: number;
  detectedCuts: number;
  avgShotSec: number;
  minShotSec: number;
  maxShotSec: number;
  fastCutRatio: number;
  avgLuma: number;
  avgSat: number;
  bpm?: number;
}

export interface StudiedReference {
  id: string;
  mediaId: string;
  name: string;
  mediaType: 'video' | 'image';
  studiedAt: string;
  userNotes?: string;
  telemetry?: ReferenceTelemetry;
  summary: string;
  creativeIntent: string;
  emotionalArc: string;
  uncertainties: string[];
  extractedPrincipleIds: string[];
}

export interface CreativeIdentity {
  manifesto: string;
  signatureStrengths: string[];
  preferredCombos: string[];
  guardrails: string[];
  maturityLevel: 'Apprentice' | 'Journeyman' | 'Auteur';
  updatedAt: string;
}

export type FeedbackRating = 'approve' | 'reject' | 'modify';
export type FeedbackScope =
  | 'overall'
  | 'pacing'
  | 'transition'
  | 'cut_in'
  | 'color'
  | 'typography'
  | 'sound'
  | 'sequence';

export interface FeedbackEntry {
  id: string;
  rating: FeedbackRating;
  scope: FeedbackScope;
  summary: string;
  lesson: string;
  clipLabel?: string;
  createdAt: string;
}

export interface CritiqueDimension {
  key:
    | 'flow'
    | 'cut_intentionality'
    | 'music_pacing'
    | 'transitions'
    | 'color_consistency'
    | 'sound_design'
    | 'storytelling'
    | 'overall_polish';
  label: string;
  score: number; // 1 .. 10
  assessment: string;
}

export interface TimelineRefinementPatch {
  clipIndex?: number; // undefined = global color grade patch
  reason: string;
  clipPatch?: {
    transitionIn?: TransitionKind;
    transitionDuration?: number;
    speed?: number;
    velocityCurve?: VelocityCurve;
    shake?: number;
    cutInZoom?: number;
    brightnessLift?: number;
    durationScale?: number; // e.g., 0.65 to tighten, 1.25 to let breathe
  };
  gradePatch?: Partial<ColorGrade>;
}

export interface CritiqueReport {
  id: string;
  createdAt: string;
  overallScore: number; // 1 .. 10
  summary: string;
  strengths: string[];
  weaknesses: string[];
  dimensions: CritiqueDimension[];
  refinements: TimelineRefinementPatch[];
  appliedCount: number;
}

export interface DirectorDecisionLog {
  creativeVision: string;
  emotionalArc: string;
  originalIdentityNote: string;
  pacingRationale: string;
  colorRationale: string;
  principlesApplied: Array<{
    title: string;
    category: PrincipleCategory;
    sourceRefs: string[];
    howApplied: string;
  }>;
  uncertainties: string[];
}

export interface EditingKnowledgeBase {
  version: number;
  references: StudiedReference[];
  principles: EditingPrinciple[];
  identity: CreativeIdentity;
  feedback: FeedbackEntry[];
  approvedEdits?: ApprovedEditReference[];
  lastCritique?: CritiqueReport;
  lastDirectorLog?: DirectorDecisionLog;
}

// ============================================================
// Advanced AI Transition Engine — Professional Anime AMV System
// ============================================================

export type EasingType =
  | 'linear'
  | 'ease_in'
  | 'ease_out'
  | 'ease_in_out'
  | 'cubic_bezier'
  | 'velocity_curve'
  | 'overshoot_settle';

export interface CubicBezierPoints {
  p1x: number;
  p1y: number;
  p2x: number;
  p2y: number;
}

export type TransitionBlueprintId =
  | 'cinematic_zoom_overlay'
  | 'rotational_impact'
  | 'character_mask_reveal'
  | 'eye_match'
  | 'double_exposure_flow'
  | 'warp_impact'
  | 'custom';

export type ZoomTransitionVariant =
  | 'zoom_in'
  | 'zoom_out'
  | 'directional_zoom'
  | 'focal_zoom'
  | 'zoom_through'
  | 'accelerated_zoom'
  | 'smooth_zoom'
  | 'rotational_zoom';

export type RotationTransitionVariant =
  | 'clockwise'
  | 'counterclockwise'
  | 'rotational_zoom'
  | 'opposing'
  | 'short_impact'
  | 'directional_swing';

export type OverlayBlendMode =
  | 'screen'
  | 'overlay'
  | 'lighten'
  | 'soft-light'
  | 'source-over';

export type OverlayTransitionVariant =
  | 'double_exposure'
  | 'cross_opacity'
  | 'offset_double'
  | 'ghost_character'
  | 'delayed_reveal'
  | 'layered_blend'
  | 'directional_overlay';

export type TransitionMaskKind =
  | 'none'
  | 'linear'
  | 'circular'
  | 'radial'
  | 'eye'
  | 'silhouette'
  | 'object_follow'
  | 'geometric';

export type WarpTransitionVariant =
  | 'turbulent'
  | 'directional'
  | 'horizontal'
  | 'vertical'
  | 'rgb_split'
  | 'wave'
  | 'ripple'
  | 'impact'
  | 'liquid';

export type FlashTransitionVariant =
  | 'white_flash'
  | 'black_flash'
  | 'exposure_flash'
  | 'radial_flash'
  | 'light_leak'
  | 'glow_burst'
  | 'impact_frame';

export type CameraShakeMode =
  | 'position'
  | 'rotational'
  | 'zoom'
  | 'directional'
  | 'impact'
  | 'handheld'
  | 'distortion';

export type TransitionSfxKind =
  | 'none'
  | 'whoosh'
  | 'impact'
  | 'bass_hit'
  | 'swish'
  | 'riser'
  | 'glitch';

export type BeatSyncMode = 'pre_beat' | 'on_beat' | 'through_beat';

export interface FocalPoint {
  x: number; // 0..1 normalized
  y: number; // 0..1 normalized
  label?: string;
}

export interface ZoomMotionSpec {
  enabled: boolean;
  variant: ZoomTransitionVariant;
  amount: number; // 0.05..2.2
  scaleXRatio: number; // 0.7..1.4 independent X scale multiplier
  scaleYRatio: number; // 0.7..1.4 independent Y scale multiplier
  continuousAcrossCut: boolean; // zoom-through without reset
  motionBlur: number; // 0..1
  outgoingCurve: EasingType;
  incomingCurve: EasingType;
}

export interface RotationMotionSpec {
  enabled: boolean;
  variant: RotationTransitionVariant;
  angleDeg: number; // -90..90 controlled angles
  opposingIncoming: boolean;
  directionalDrift: number; // 0..1
}

export interface DoubleOverlaySpec {
  enabled: boolean;
  variant: OverlayTransitionVariant;
  blendMode: OverlayBlendMode;
  peakOpacity: number; // 0.1..0.95
  offsetX: number; // -0.25..0.25 normalized screen width
  offsetY: number; // -0.25..0.25 normalized screen height
  scaleDelta: number; // -0.35..0.55
  rotationDeltaDeg: number; // -25..25
  blur: number; // 0..1
  colorTint: string; // hex e.g. '#A78BFA' or 'none'
  delayReveal: number; // 0..0.45 normalized progress offset
  ghostDecay: number; // 0.4..1.0 higher = cleaner decay with zero lingering
}

export interface TransitionMaskSpec {
  enabled: boolean;
  kind: TransitionMaskKind;
  x: number; // 0..1 start center X
  y: number; // 0..1 start center Y
  endX: number; // 0..1 end center X
  endY: number; // 0..1 end center Y
  scaleStart: number; // 0.05..2.2
  scaleEnd: number; // 0.2..3.0
  rotationDeg: number; // -180..180
  feather: number; // 0..1
  expansion: number; // -0.5..1.0
  invert: boolean;
  opacity: number; // 0.2..1
  sides?: number; // for geometric polygon mask (3..8)
}

export interface EdgeOutlineSpec {
  enabled: boolean;
  threshold: number; // 0.1..0.9
  thickness: number; // 1..4
  intensity: number; // 0.1..1
  color: string; // hex e.g. '#22D3EE', '#F43F5E', '#FFFFFF'
  glowRadius: number; // 0..1
  persistAcrossCut: boolean;
  edgeReveal: boolean;
}

export interface WarpDisplacementSpec {
  enabled: boolean;
  variant: WarpTransitionVariant;
  strength: number; // 0..1
  frequency: number; // 1..20
  rgbSplit: number; // 0..1
  angleDeg: number; // 0..360
}

export interface FlashImpactSpec {
  enabled: boolean;
  variant: FlashTransitionVariant;
  intensity: number; // 0.1..0.95 (clamped to never blind full transition)
  durationRatio: number; // 0.1..0.45 share of transition duration
  peakAt: number; // 0.3..0.7 normalized midpoint
  color: string; // hex tint for leak/glow/radial flash
}

export interface CameraShakeSpec {
  enabled: boolean;
  mode: CameraShakeMode;
  intensity: number; // 0..1
  frequency: number; // 6..55 Hz
  duration: number; // 0.08..0.65 sec (post-cut or across-cut window)
  decay: number; // 2..24 exponential decay factor
  directionDeg: number; // 0..360 for directional shake
  randomness: number; // 0..1
  smoothness: number; // 0..1
}

export interface TransitionSfxSpec {
  kind: TransitionSfxKind;
  volume: number; // 0..1
  timingOffsetSec: number; // -0.25..0.25 relative to cut midpoint
  pitch: number; // 0.6..1.6
}

export interface TransitionKeyframe {
  id: string;
  time: number; // 0..1 normalized across transition duration
  easing: EasingType;
  bezier?: CubicBezierPoints;
  posX?: number; // -0.6..0.6 normalized width
  posY?: number; // -0.6..0.6 normalized height
  scaleX?: number; // 0.5..3.0
  scaleY?: number; // 0.5..3.0
  rotation?: number; // degrees
  opacity?: number; // 0..1 incoming reveal mix
  blur?: number; // 0..1
  motionBlurAngle?: number; // degrees
  maskX?: number; // 0..1
  maskY?: number; // 0..1
  maskScale?: number; // 0..3.5
  maskFeather?: number; // 0..1
  maskExpansion?: number; // -0.5..1
  glow?: number; // 0..1
  displacement?: number; // 0..1
  rgbSplit?: number; // 0..1
  shake?: number; // 0..1
}

export interface EvaluatedTransitionChannels {
  posX: number;
  posY: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
  blur: number;
  motionBlurAngle: number;
  maskX: number;
  maskY: number;
  maskScale: number;
  maskFeather: number;
  maskExpansion: number;
  glow: number;
  displacement: number;
  rgbSplit: number;
  shake: number;
}

export interface BoundingBoxNorm {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

export interface ClipVisualProfile {
  characterBox?: BoundingBoxNorm;
  facePoint?: FocalPoint;
  eyePoint?: FocalPoint;
  mainFocalPoint: FocalPoint;
  cameraMovement: string;
  cameraDirectionDeg: number;
  subjectMovement: string;
  subjectVelocity: 'static' | 'slow' | 'medium' | 'fast' | 'explosive';
  composition: string;
  backgroundMovement: string;
  dominantColors: string[];
  lighting: 'dark' | 'moody' | 'balanced' | 'bright' | 'high_contrast';
  motionIntensity: number; // 0..1
  actionMoment: string;
  negativeSpaceZone: string;
}

export interface AudioBeatContext {
  bpm: number;
  cutTimeSec: number;
  nearestBeatSec: number;
  beatDeltaSec: number;
  eventType: 'main_beat' | 'strong_beat' | 'bass_hit' | 'snare_hit' | 'drop' | 'crescendo' | 'pause' | 'flow';
  energy: number; // 0..1
}

export interface ClipPairAnalysis {
  outgoing: ClipVisualProfile;
  incoming: ClipVisualProfile;
  relationshipType:
    | 'directional_match'
    | 'eye_to_eye'
    | 'zoom_to_closeup'
    | 'energy_explosion'
    | 'silhouette_contrast'
    | 'spatial_flow'
    | 'thematic_bridge';
  relationshipSummary: string;
  movementAlignmentScore: number; // 0..1
  recommendedBlueprint: TransitionBlueprintId;
  whyThisTransition: string;
  audioContext?: AudioBeatContext;
  analyzedAt: string;
}

export interface TransitionQCCheck {
  id: string;
  label: string;
  passed: boolean;
  score: number; // 0..10
  detail: string;
}

export interface TransitionQualityReport {
  overallScore: number; // 0..10
  passed: boolean;
  autoRefined: boolean;
  refinementNotes: string[];
  checks: TransitionQCCheck[];
}

export interface AITransitionSpec {
  id: string;
  enabled: boolean;
  blueprint: TransitionBlueprintId;
  name: string;
  duration: number; // 0.12..0.85 sec
  intensity: number; // 0.1..1.0
  directionDeg: number; // 0..360
  focalPointA: FocalPoint;
  focalPointB: FocalPoint;
  beatSyncMode: BeatSyncMode;
  easing: EasingType;
  bezier?: CubicBezierPoints;
  zoom: ZoomMotionSpec;
  rotation: RotationMotionSpec;
  overlay: DoubleOverlaySpec;
  mask: TransitionMaskSpec;
  edge: EdgeOutlineSpec;
  warp: WarpDisplacementSpec;
  flash: FlashImpactSpec;
  shake: CameraShakeSpec;
  sfx: TransitionSfxSpec;
  keyframes: TransitionKeyframe[];
  analysis?: ClipPairAnalysis;
  qc?: TransitionQualityReport;
  aiReasoning?: string;
  blueprintV2?: StructuredTransitionBlueprint;
  originalBlueprintV2?: StructuredTransitionBlueprint;
  executionReport?: TransitionExecutionReport;
  sourceReferenceId?: string;
  sourceRecipeId?: string;
}

export const AI_BLUEPRINT_META: Record<
  TransitionBlueprintId,
  { label: string; short: string; description: string }
> = {
  cinematic_zoom_overlay: {
    label: 'Cinematic Zoom + Overlay',
    short: 'Zoom Overlay',
    description: 'Continuous focal zoom-through with directional motion blur, double exposure ghost, and smooth landing shake.',
  },
  rotational_impact: {
    label: 'Rotational Impact',
    short: 'Rot Impact',
    description: 'Accelerated whip-rotation into opposing impact snap, flash burst, and damped rotational camera shake.',
  },
  character_mask_reveal: {
    label: 'Character Mask Reveal',
    short: 'Char Mask',
    description: 'Luminance silhouette/radial character mask isolation with luminous Sobel edge outline and layered reveal.',
  },
  eye_match: {
    label: 'Eye Match Transition',
    short: 'Eye Match',
    description: 'Anatomical eye-shaped mask & focal zoom bridging outgoing eye directly into incoming eye focal point.',
  },
  double_exposure_flow: {
    label: 'Double Exposure Flow',
    short: 'Dbl Exposure',
    description: 'Poetic multi-layer screen/overlay blend with offset silhouette drift, feathered reveal, and clean ghost decay.',
  },
  warp_impact: {
    label: 'Warp Impact Transition',
    short: 'Warp Impact',
    description: 'Turbulent/liquid distortion peaking at midpoint with RGB chromatic separation, exposure flash, and impact shake.',
  },
  custom: {
    label: 'Custom Composed',
    short: 'Custom',
    description: 'Bespoke multi-layer transition customized directly via manual effect modules and keyframe curves.',
  },
};

// ============================================================
// Reliable AI Transition Engineering — Registry, Strict Blueprints,
// Temporal Reference Analysis, Verification Loop & Recipe Memory
// ============================================================

export type EffectParameterType = 'number' | 'boolean' | 'enum' | 'color';

export interface EffectParameterSpec {
  key: string;
  label: string;
  type: EffectParameterType;
  min?: number;
  max?: number;
  options?: string[];
  defaultValue: number | boolean | string;
}

export interface TransitionEffectRegistryEntry {
  id: string;
  name: string;
  category: 'zoom' | 'rotation' | 'overlay' | 'mask' | 'edge' | 'warp' | 'flash' | 'shake' | 'audio';
  description: string;
  parameters: EffectParameterSpec[];
  previewImplementation: string;
  exportImplementation: string;
  exportCompatibility: 'full' | 'equivalent';
  performance: {
    estimatedFrameMs: number;
    gpuFriendly: boolean;
    maxSafeFps: number;
  };
}

export interface UnsupportedCapabilityNotice {
  id: string;
  aliases: string[];
  reason: string;
  suggestedAlternative: string;
}

export interface ClipTransformKeyframe {
  frame: number;
  timeNorm: number; // 0..1 exact normalized timestamp
  posX: number; // -0.6..0.6 normalized width
  posY: number; // -0.6..0.6 normalized height
  scaleX: number; // 0.4..3.0
  scaleY: number; // 0.4..3.0
  rotationDeg: number; // -72..72
  opacity: number; // 0..1
  motionBlur: number; // 0..0.85
  easing: EasingType;
  bezier?: CubicBezierPoints;
}

export interface ClipAnimationTrack {
  focalPoint: FocalPoint;
  easing: EasingType;
  bezier?: CubicBezierPoints;
  keyframes: ClipTransformKeyframe[];
}

export interface BlueprintEffectInstance {
  effectId: string;
  enabled: boolean;
  params: Record<string, number | boolean | string>;
}

export interface StructuredTransitionBlueprint {
  schemaVersion: 2;
  id: string;
  blueprintHash: string; // deterministic content hash for reproducibility
  name: string;
  transitionType: TransitionBlueprintId;
  durationSec: number;
  fps: number;
  totalFrames: number;
  intensity: number;
  directionDeg: number;
  outgoingAnimation: ClipAnimationTrack;
  incomingAnimation: ClipAnimationTrack;
  mask: TransitionMaskSpec;
  easing: EasingType;
  bezier?: CubicBezierPoints;
  motionBlur: {
    enabled: boolean;
    strength: number;
    radial: boolean;
    angleDeg: number;
  };
  cameraMovement: {
    driftX: number;
    driftY: number;
    continuousZoomAcrossCut: boolean;
    shake: CameraShakeSpec;
  };
  effects: BlueprintEffectInstance[];
  audioSync: {
    beatSyncMode: BeatSyncMode;
    targetBeatSec?: number;
    sfx: TransitionSfxSpec;
  };
  sourceReferenceId?: string;
  sourceRecipeId?: string;
}

export type ValidationErrorCode =
  | 'MALFORMED_BLUEPRINT'
  | 'UNSUPPORTED_EFFECT'
  | 'INVALID_ANIMATION_PARAMS'
  | 'INSUFFICIENT_CLIP_DURATION'
  | 'INSUFFICIENT_REFERENCE_FOOTAGE'
  | 'CHARACTER_SEGMENTATION_UNAVAILABLE'
  | 'RENDERING_LIMITATION';

export interface BlueprintValidationIssue {
  code: ValidationErrorCode;
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface BlueprintValidationResult {
  valid: boolean;
  blueprint: StructuredTransitionBlueprint | null;
  errors: BlueprintValidationIssue[];
  warnings: BlueprintValidationIssue[];
  unsupportedEffects: Array<{ effectId: string; reason: string; alternative?: string }>;
  clampedParameters: Array<{ field: string; original: number; clamped: number }>;
}

export interface CompiledFrameState {
  frame: number;
  timeNorm: number;
  timeSec: number;
  outgoing: {
    posX: number;
    posY: number;
    scaleX: number;
    scaleY: number;
    rotationDeg: number;
    opacity: number;
    motionBlur: number;
    focalX: number;
    focalY: number;
  };
  incoming: {
    posX: number;
    posY: number;
    scaleX: number;
    scaleY: number;
    rotationDeg: number;
    opacity: number;
    motionBlur: number;
    focalX: number;
    focalY: number;
  };
  cameraShake: {
    offsetX: number;
    offsetY: number;
    rotationRad: number;
    zoomDelta: number;
    distortionAmt: number;
  };
}

export interface ReferenceFrameSample {
  index: number;
  timeSec: number;
  timeNorm: number;
  meanLuma: number; // 0..255 directly measured
  lumaStdDev: number;
  motionDelta: number; // 0..1 pixel diff from prev frame
  shiftX: number; // measured horizontal flow (-1..1)
  shiftY: number; // measured vertical flow (-1..1)
  radialScaleDelta: number; // >0 zoom-in, <0 zoom-out directly measured
  edgeDensity: number; // 0..1 directly measured Sobel gradient density
}

export interface ReferenceTransitionProfile {
  id: string;
  mediaId: string;
  mediaName: string;
  analyzedAt: string;
  windowStartSec: number;
  windowEndSec: number;
  /** Directly measured from decoded video pixel buffers (deterministic & objective) */
  observable: {
    transitionDurationSec: number;
    fps: number;
    sampleCount: number;
    detectedCutMidpointNorm: number;
    dominantDirectionDeg: number;
    movementMagnitude: number; // 0..1
    zoomProgression: 'zoom_in' | 'zoom_out' | 'static' | 'pulse';
    zoomMagnitude: number; // 0..1
    lumaCurve: number[];
    motionEnergyCurve: number[];
    flashPeakNorm: number | null;
    flashPeakLumaDelta: number;
    blackFrameCount: number;
    opacityCrossfadeScore: number; // 0..1
    dominantColors: string[];
    frameSamples: ReferenceFrameSample[];
  };
  /** Inferred / estimated semantic traits clearly distinguished from observable measurements */
  estimated: {
    estimationSource: 'gemini_multimodal' | 'temporal_cv_heuristic';
    recommendedBlueprint: TransitionBlueprintId;
    cameraMovement: string;
    rotationEstimateDeg: number;
    maskMovement: string;
    effectsIntensity: number; // 0..1
    visualComposition: string;
    suggestedEffectIds: string[];
    confidence: number; // 0..1
    notes: string;
    limitations: string[];
  };
}

export type TechnicalDefectCode =
  | 'BLACK_FRAME_DETECTED'
  | 'OPACITY_DISCONTINUITY'
  | 'EXCESSIVE_CAMERA_SHAKE'
  | 'EXCESSIVE_BLUR'
  | 'UNWANTED_FLICKER'
  | 'BROKEN_MASK'
  | 'INVALID_DURATION'
  | 'MOVEMENT_DISCONTINUITY'
  | 'REFERENCE_MISMATCH'
  | 'EXPORT_PARITY_GAP'
  | 'AUDIO_SYNC_DRIFT';

export interface TechnicalCheckResult {
  id: string;
  category:
    | 'motion_continuity'
    | 'timing_accuracy'
    | 'visual_similarity'
    | 'composition'
    | 'effect_intensity'
    | 'frame_consistency'
    | 'audio_sync'
    | 'export_parity';
  label: string;
  passed: boolean;
  measuredValue: string;
  threshold: string;
  score: number; // 0..10
  defectCode?: TechnicalDefectCode;
  detail: string;
}

export interface TransitionTechnicalEvaluation {
  passed: boolean;
  overallScore: number; // 0..10 derived purely from measurable checks
  defects: Array<{
    code: TechnicalDefectCode;
    severity: 'critical' | 'warning';
    message: string;
    targetField: string;
  }>;
  checks: TechnicalCheckResult[];
  frameMetrics: Array<{
    timeNorm: number;
    meanLuma: number;
    lumaStdDev: number;
    sharpness: number;
    diffFromPrev: number;
    isBlackFrame: boolean;
    thumbnailDataUrl?: string;
  }>;
}

export interface CorrectionAttemptLog {
  attempt: number;
  blueprintHash: string;
  passed: boolean;
  score: number;
  detectedDefects: TechnicalDefectCode[];
  appliedCorrections: Array<{
    field: string;
    before: string;
    after: string;
    reason: string;
  }>;
  preservedPassingFields: string[];
  evaluation: TransitionTechnicalEvaluation;
}

export interface TransitionExecutionReport {
  status: 'completed' | 'corrected' | 'failed';
  planningMode: 'ai_multimodal' | 'deterministic_cv' | 'recipe_adapted' | 'manual_verified';
  attemptsCount: number;
  maxAttempts: number;
  revertedToOriginal: boolean;
  previewVideoUrl?: string;
  finalEvaluation: TransitionTechnicalEvaluation;
  attempts: CorrectionAttemptLog[];
  failureReasons: Array<{ code: ValidationErrorCode | TechnicalDefectCode; message: string; suggestion?: string }>;
  renderedAt: string;
}

export interface SavedTransitionRecipe {
  id: string;
  name: string;
  description: string;
  tags: string[];
  approvedByUser: boolean;
  /** Immutable snapshot of the originally approved blueprint */
  originalBlueprint: StructuredTransitionBlueprint;
  /** Latest user-approved edits (never overwritten by unapproved AI runs!) */
  userModifiedBlueprint: StructuredTransitionBlueprint;
  effectCombination: string[];
  animationCurves: {
    masterEasing: EasingType;
    outgoingEasing: EasingType;
    incomingEasing: EasingType;
  };
  successfulParameterRanges: {
    durationMin: number;
    durationMax: number;
    intensityMin: number;
    intensityMax: number;
    zoomAmountRange?: [number, number];
    shakeIntensityRange?: [number, number];
  };
  sourceReferenceId?: string;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}



