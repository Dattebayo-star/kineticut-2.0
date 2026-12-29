import type {
  ApprovedEditReference,
  CreativeDirectionPlan,
  CreativeDirectionRules,
  EditingStyleId,
  StylePresetId,
} from '../types';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export const ALL_EDITING_STYLE_IDS: EditingStyleId[] = [
  'cinematic_amv',
  'velocity',
  'aggressive',
  'emotional',
  'character_showcase',
  'storytelling',
  'phonk',
  'anime_trailer',
];

const STYLE_TEMPLATES: Record<
  EditingStyleId,
  Omit<CreativeDirectionPlan, 'theme' | 'learnedStyleNote'>
> = {
  cinematic_amv: {
    styleId: 'cinematic_amv',
    styleName: 'Cinematic AMV',
    intendedEmotion: 'epic awe with controlled dramatic release',
    pacingSummary: 'Balanced ebb-and-flow: wide atmospheric holds that tighten purposefully on strong beats and drops.',
    narrativeArc: ['Atmospheric establish', 'Rising tension', 'Drop impact showcase', 'Reflective breather', 'Climax payoff'],
    visualConsistency: 'Cohesive filmic contrast with subtle halation and matched color temperature across sequences.',
    transitionIntensity: 'balanced',
    effectsStrategy: 'Restrained optical polish (zoom kick, subtle glow bloom, rare RGB split strictly on climax peaks).',
    rules: {
      minClipDurSec: 0.48,
      maxClipDurSec: 2.3,
      targetAvgDurSec: 1.08,
      targetHardCutRatio: 0.72,
      maxEffectsPerClip: 2,
      allowShakeMax: 0.48,
      allowZoomMax: 1.2,
      speedRampProbability: 0.38,
      allowSlowTransitionsInCalm: true,
      cutOnlyOnStrongBeats: true,
      pauseWeight: 0.78,
      aiTransitionBudgetRatio: 0.14,
      allowedTransitions: ['cut', 'zoom_punch', 'depth_push_3d', 'manga_split', 'light_leak', 'fade', 'whip_left', 'whip_right'],
      blockedTransitions: ['strobe_finale', 'pixel_pop', 'invert_hit', 'glitch', 'flash'],
      preferredBlueprints: ['cinematic_zoom_overlay', 'double_exposure_flow', 'character_mask_reveal'],
      colorMood: { contrastBias: 0.06, saturationBias: 0.04, warmthBias: 0.04, halationBias: 0.3, vignetteBias: 0.18 },
      textDensity: 'moderate',
    },
  },
  velocity: {
    styleId: 'velocity',
    styleName: 'Velocity',
    intendedEmotion: 'hypnotic fluidity and kinetic momentum',
    pacingSummary: 'Elastic speed-ramped phrasing (0.5x anticipation -> 2.0x snap -> smooth slow settle) locked to strong beats.',
    narrativeArc: ['Smooth entry ramp', 'Flowing velocity wave', 'Drop snap acceleration', 'Hero glide', 'Kinetic finish'],
    visualConsistency: 'Clean high-clarity frames that accentuate fluid motion vectors without muddy overlays.',
    transitionIntensity: 'bold',
    effectsStrategy: 'Smooth directional blur and subtle zoom kicks supporting velocity ramps; avoid heavy strobe/glitch clutter.',
    rules: {
      minClipDurSec: 0.42,
      maxClipDurSec: 1.55,
      targetAvgDurSec: 0.84,
      targetHardCutRatio: 0.66,
      maxEffectsPerClip: 2,
      allowShakeMax: 0.42,
      allowZoomMax: 1.22,
      speedRampProbability: 0.85,
      allowSlowTransitionsInCalm: false,
      cutOnlyOnStrongBeats: true,
      pauseWeight: 0.42,
      aiTransitionBudgetRatio: 0.16,
      allowedTransitions: ['cut', 'zoom_punch', 'depth_push_3d', 'whip_left', 'whip_right', 'speed_wipe'],
      blockedTransitions: ['ghost_dissolve', 'vhs_crt', 'strobe_finale', 'pixel_pop', 'flash', 'exposure_flash'],
      preferredBlueprints: ['cinematic_zoom_overlay', 'rotational_impact'],
      colorMood: { contrastBias: 0.08, saturationBias: 0.1, warmthBias: -0.02, halationBias: 0.24, vignetteBias: 0.14 },
      textDensity: 'minimal',
    },
  },
  aggressive: {
    styleId: 'aggressive',
    styleName: 'Aggressive',
    intendedEmotion: 'raw impact, adrenaline, and visceral tension',
    pacingSummary: 'Tight, percussive hard cuts with sharp half-beat flurries on drops and climax — never uniform strobe spam.',
    narrativeArc: ['Tense threat open', 'Escalating volley', 'Explosive drop assault', 'Hard blackout snap', 'Climax strike'],
    visualConsistency: 'High contrast, crisp edges, crimson/cool dramatic punch on impact frames.',
    transitionIntensity: 'aggressive',
    effectsStrategy: 'Targeted impact shakes, B&W impact hits, and RGB split reserved strictly for drops, climax, and whip hits.',
    rules: {
      minClipDurSec: 0.28,
      maxClipDurSec: 1.15,
      targetAvgDurSec: 0.58,
      targetHardCutRatio: 0.76,
      maxEffectsPerClip: 2,
      allowShakeMax: 0.74,
      allowZoomMax: 1.28,
      speedRampProbability: 0.62,
      allowSlowTransitionsInCalm: false,
      cutOnlyOnStrongBeats: true,
      pauseWeight: 0.28,
      aiTransitionBudgetRatio: 0.14,
      allowedTransitions: ['cut', 'zoom_punch', 'impact_bw', 'depth_push_3d', 'whip_left', 'whip_right', 'exposure_flash'],
      blockedTransitions: ['ghost_dissolve', 'slow_pan', 'strobe_finale', 'pixel_pop'],
      preferredBlueprints: ['warp_impact', 'rotational_impact', 'cinematic_zoom_overlay'],
      colorMood: { contrastBias: 0.14, saturationBias: 0.12, warmthBias: 0.04, halationBias: 0.24, vignetteBias: 0.2 },
      textDensity: 'moderate',
    },
  },
  emotional: {
    styleId: 'emotional',
    styleName: 'Emotional',
    intendedEmotion: 'intimate vulnerability, nostalgia, and quiet resonance',
    pacingSummary: 'Long unhurried holds (1.2–3.0s) synced to vocal phrases and musical swells, honoring every pause and breather.',
    narrativeArc: ['Quiet solitude', 'Tender recollection', 'Emotional swell', 'Still silence hold', 'Bittersweet fade'],
    visualConsistency: 'Soft warm/lifted shadows, gentle halation, minimal harsh sharpening, zero jarring shakes.',
    transitionIntensity: 'restrained',
    effectsStrategy: 'Near-invisible restraint: at most 1 subtle glow bloom or exposure lift on peak emotional swells.',
    rules: {
      minClipDurSec: 0.95,
      maxClipDurSec: 3.2,
      targetAvgDurSec: 1.85,
      targetHardCutRatio: 0.66,
      maxEffectsPerClip: 1,
      allowShakeMax: 0.12,
      allowZoomMax: 1.1,
      speedRampProbability: 0.15,
      allowSlowTransitionsInCalm: true,
      cutOnlyOnStrongBeats: true,
      pauseWeight: 0.95,
      aiTransitionBudgetRatio: 0.14,
      allowedTransitions: ['cut', 'light_leak', 'burn_bloom', 'ghost_dissolve', 'fade', 'slow_pan'],
      blockedTransitions: ['glitch', 'strobe_finale', 'impact_bw', 'invert_hit', 'pixel_pop', 'whip_up', 'whip_down', 'spin_whip'],
      preferredBlueprints: ['double_exposure_flow', 'eye_match'],
      colorMood: { contrastBias: -0.02, saturationBias: -0.08, warmthBias: 0.14, halationBias: 0.48, vignetteBias: 0.16 },
      textDensity: 'minimal',
    },
  },
  character_showcase: {
    styleId: 'character_showcase',
    styleName: 'Character Showcase',
    intendedEmotion: 'charismatic presence, identity, and heroic style',
    pacingSummary: 'Alternates crisp reveal holds (1.0–1.8s) on faces/closeups with sleek beat-locked action flourishes.',
    narrativeArc: ['Title silhouette reveal', 'Signature closeup arc', 'Signature power drop', 'Contrast pose', 'Hero finale'],
    visualConsistency: 'Centered subject prominence, clean color cohesion highlighting character palette.',
    transitionIntensity: 'balanced',
    effectsStrategy: 'Edge-lit character mask reveals, restrained glow bloom on closeups, and crisp impact pops on drops.',
    rules: {
      minClipDurSec: 0.46,
      maxClipDurSec: 2.0,
      targetAvgDurSec: 0.98,
      targetHardCutRatio: 0.7,
      maxEffectsPerClip: 2,
      allowShakeMax: 0.4,
      allowZoomMax: 1.2,
      speedRampProbability: 0.45,
      allowSlowTransitionsInCalm: true,
      cutOnlyOnStrongBeats: true,
      pauseWeight: 0.65,
      aiTransitionBudgetRatio: 0.15,
      allowedTransitions: ['cut', 'zoom_punch', 'manga_split', 'depth_push_3d', 'iris_portal', 'light_leak', 'fade'],
      blockedTransitions: ['pixel_pop', 'vhs_crt', 'strobe_finale', 'flash', 'invert_hit'],
      preferredBlueprints: ['character_mask_reveal', 'eye_match', 'cinematic_zoom_overlay'],
      colorMood: { contrastBias: 0.09, saturationBias: 0.07, warmthBias: 0.02, halationBias: 0.28, vignetteBias: 0.16 },
      textDensity: 'moderate',
    },
  },
  storytelling: {
    styleId: 'storytelling',
    styleName: 'Storytelling',
    intendedEmotion: 'purposeful narrative arc and thematic clarity',
    pacingSummary: 'Chronological shot grammar (wide -> medium -> closeup -> action) with generous breathing room around dialogue/vocals.',
    narrativeArc: ['World & setup (early)', 'Character conflict (early-mid)', 'Turning point (mid)', 'Emotional fallout', 'Resolution (late)'],
    visualConsistency: 'Naturalistic continuous lighting across adjacent shots with minimal jarring color jumps.',
    transitionIntensity: 'restrained',
    effectsStrategy: 'Story-first invisibility: clean cuts carry the emotion; soft optical blooms or subtle depth shifts only on act boundaries.',
    rules: {
      minClipDurSec: 0.78,
      maxClipDurSec: 2.9,
      targetAvgDurSec: 1.56,
      targetHardCutRatio: 0.74,
      maxEffectsPerClip: 1,
      allowShakeMax: 0.22,
      allowZoomMax: 1.14,
      speedRampProbability: 0.2,
      allowSlowTransitionsInCalm: true,
      cutOnlyOnStrongBeats: true,
      pauseWeight: 0.88,
      aiTransitionBudgetRatio: 0.12,
      allowedTransitions: ['cut', 'light_leak', 'burn_bloom', 'ghost_dissolve', 'slow_pan', 'fade'],
      blockedTransitions: ['glitch', 'strobe_finale', 'invert_hit', 'pixel_pop', 'spin_whip'],
      preferredBlueprints: ['double_exposure_flow', 'eye_match'],
      colorMood: { contrastBias: 0.03, saturationBias: 0.0, warmthBias: 0.06, halationBias: 0.28, vignetteBias: 0.15 },
      textDensity: 'minimal',
    },
  },
  phonk: {
    styleId: 'phonk',
    styleName: 'Phonk',
    intendedEmotion: 'hypnotic menace, swagger, and sub-bass punch',
    pacingSummary: 'Locks decisively to 808 kicks & downbeats with sharp contrast bursts on strong drops and gritty poise in verses.',
    narrativeArc: ['Ominous bass tease', '808 drop slam', 'Hypnotic swagger groove', 'Heavy breakdown', 'Distorted finale'],
    visualConsistency: 'Deep shadows, crisp highlights, moody crimson/violet/cyan punch, gritty cinematic vignette.',
    transitionIntensity: 'aggressive',
    effectsStrategy: 'Selective bass-hit B&W impacts, invert accents, RGB split on strong kicks only — clean frames between hits.',
    rules: {
      minClipDurSec: 0.3,
      maxClipDurSec: 1.25,
      targetAvgDurSec: 0.64,
      targetHardCutRatio: 0.76,
      maxEffectsPerClip: 2,
      allowShakeMax: 0.7,
      allowZoomMax: 1.26,
      speedRampProbability: 0.64,
      allowSlowTransitionsInCalm: false,
      cutOnlyOnStrongBeats: true,
      pauseWeight: 0.38,
      aiTransitionBudgetRatio: 0.14,
      allowedTransitions: ['cut', 'impact_bw', 'zoom_punch', 'depth_push_3d', 'whip_left', 'whip_right', 'exposure_flash'],
      blockedTransitions: ['ghost_dissolve', 'slow_pan', 'strobe_finale', 'pixel_pop', 'flash'],
      preferredBlueprints: ['warp_impact', 'rotational_impact'],
      colorMood: { contrastBias: 0.16, saturationBias: 0.06, warmthBias: -0.04, halationBias: 0.22, vignetteBias: 0.24 },
      textDensity: 'moderate',
    },
  },
  anime_trailer: {
    styleId: 'anime_trailer',
    styleName: 'Anime Trailer',
    intendedEmotion: 'theatrical anticipation building to a breathless climax',
    pacingSummary: 'Classic 3-act trailer rhythm: slow portentous setup -> intertitle breath -> accelerating drum montage -> climax title hit.',
    narrativeArc: ['Ominous cold open', 'Act I title card', 'Rising world montage', 'Tension silence dip', 'Staccato climax & end title'],
    visualConsistency: 'High-dynamic-range theatrical grade with deliberate contrast between quiet beats and explosive climax.',
    transitionIntensity: 'bold',
    effectsStrategy: 'Clean theatrical restraint in Acts I–II, escalating optical flashes/zooms/depth pushes in Act III climax.',
    rules: {
      minClipDurSec: 0.36,
      maxClipDurSec: 2.5,
      targetAvgDurSec: 1.12,
      targetHardCutRatio: 0.68,
      maxEffectsPerClip: 2,
      allowShakeMax: 0.64,
      allowZoomMax: 1.26,
      speedRampProbability: 0.44,
      allowSlowTransitionsInCalm: true,
      cutOnlyOnStrongBeats: true,
      pauseWeight: 0.78,
      aiTransitionBudgetRatio: 0.2,
      allowedTransitions: ['cut', 'zoom_punch', 'black_dip', 'exposure_flash', 'whip_left', 'whip_right', 'depth_push_3d', 'light_leak', 'fade'],
      blockedTransitions: ['pixel_pop', 'vhs_crt'],
      preferredBlueprints: ['cinematic_zoom_overlay', 'character_mask_reveal', 'warp_impact'],
      colorMood: { contrastBias: 0.12, saturationBias: 0.04, warmthBias: -0.02, halationBias: 0.34, vignetteBias: 0.24 },
      textDensity: 'moderate',
    },
  },
};

export function inferEditingStyle(
  brief = '',
  explicitStyle?: EditingStyleId,
  legacyPreset?: StylePresetId
): EditingStyleId {
  if (explicitStyle && STYLE_TEMPLATES[explicitStyle]) {
    return explicitStyle;
  }
  const b = brief.toLowerCase();
  if (/phonk|drift|808|cowbell|bass\s*boost|sigma|gritty/.test(b)) return 'phonk';
  if (/trailer|teaser|preview|coming\s*soon|act\s*i|theatrical/.test(b)) return 'anime_trailer';
  if (/velocity|twixtor|smooth|speed\s*ramp|flow\s*edit|slowmo/.test(b)) return 'velocity';
  if (/sad|emotional|nostalg|cry|miss\s+you|soft|calm|melanchol|heartbreak|tribute|quiet|warm/.test(b)) return 'emotional';
  if (/story|narrative|journey|chronolog|lore|arc|dialogue|cinematic\s+story|film/.test(b)) return 'storytelling';
  if (/showcase|spotlight|character\s+intro|edit\s+of|profile|portrait|uchiha|gojo|itachi|sasuke/.test(b)) {
    // Only pick character_showcase if not explicitly aggressive/phonk/emotional
    if (/aggress|rage|brutal|fight|blood|hype|fast|hard|beast|insane/.test(b)) return 'aggressive';
    return 'character_showcase';
  }
  if (/aggress|rage|hard|fast|hype|fight|battle|brutal|intense|dark\s+edit|war|crazy|insane/.test(b)) return 'aggressive';
  if (/cinematic|amv|epic|atmospheric/.test(b)) return 'cinematic_amv';

  // Map legacy presets to distinct styles
  if (legacyPreset === 'like_him') return 'emotional';
  if (legacyPreset === 'edgerunners') return 'velocity';
  if (legacyPreset === 'big_three') return 'aggressive';
  return 'cinematic_amv';
}

export function getStyleTemplate(styleId: EditingStyleId): Omit<CreativeDirectionPlan, 'theme' | 'learnedStyleNote'> {
  return STYLE_TEMPLATES[styleId] || STYLE_TEMPLATES.cinematic_amv;
}

/**
 * Builds an explicit CreativeDirectionPlan tailored to the style, theme,
 * and ONLY style-matched ApprovedEditReference records (never cross-polluting styles!).
 */
export function buildCreativeDirectionPlan(opts: {
  styleId?: EditingStyleId;
  legacyPreset?: StylePresetId;
  brief?: string;
  approvedForStyle?: ApprovedEditReference[];
}): CreativeDirectionPlan {
  const styleId = inferEditingStyle(opts.brief || '', opts.styleId, opts.legacyPreset);
  const base = getStyleTemplate(styleId);
  const rules: CreativeDirectionRules = {
    ...base.rules,
    allowedTransitions: [...base.rules.allowedTransitions],
    blockedTransitions: [...base.rules.blockedTransitions],
    preferredBlueprints: [...base.rules.preferredBlueprints],
    colorMood: { ...base.rules.colorMood },
  };

  let learnedStyleNote: string | undefined;
  const approved = (opts.approvedForStyle || []).filter((r) => r.styleId === styleId);
  if (approved.length > 0) {
    // Gently blend learned pacing/restraint preferences from user-approved edits of THIS style
    const avgDur = approved.reduce((a, r) => a + r.avgClipDurSec, 0) / approved.length;
    const avgHard = approved.reduce((a, r) => a + r.hardCutRatio, 0) / approved.length;
    const avgFx = approved.reduce((a, r) => a + r.avgEffectsPerClip, 0) / approved.length;

    rules.targetAvgDurSec = Number(clamp(rules.targetAvgDurSec * 0.65 + avgDur * 0.35, rules.minClipDurSec, rules.maxClipDurSec).toFixed(2));
    rules.targetHardCutRatio = Number(clamp(rules.targetHardCutRatio * 0.6 + avgHard * 0.4, 0.35, 0.9).toFixed(2));
    rules.maxEffectsPerClip = Math.round(clamp(Math.round(avgFx * 1.1), 1, Math.max(2, rules.maxEffectsPerClip)));

    const correctionHint = approved.flatMap((r) => r.userCorrections).slice(0, 2).join('; ');
    learnedStyleNote = `Adapted from ${approved.length} approved ${base.styleName} edit(s) (avg ${avgDur.toFixed(2)}s, ${Math.round(avgHard * 100)}% hard cuts${correctionHint ? `; notes: ${correctionHint}` : ''}).`;
  }

  return {
    ...base,
    theme: (opts.brief || base.styleName).trim().slice(0, 140),
    rules,
    learnedStyleNote,
  };
}

export function formatCreativeDirectionForPrompt(plan: CreativeDirectionPlan): string {
  return [
    `CREATIVE DIRECTION — ${plan.styleName} (${plan.styleId})`,
    `Intended Emotion: ${plan.intendedEmotion}`,
    `Pacing: ${plan.pacingSummary} (avg ~${plan.rules.targetAvgDurSec}s, range ${plan.rules.minClipDurSec}-${plan.rules.maxClipDurSec}s, target hard cuts ~${Math.round(plan.rules.targetHardCutRatio * 100)}%)`,
    `Narrative Arc: ${plan.narrativeArc.join(' -> ')}`,
    `Transition Intensity: ${plan.transitionIntensity} (allowed: ${plan.rules.allowedTransitions.slice(0, 8).join(', ')}; blocked: ${plan.rules.blockedTransitions.join(', ') || 'none'})`,
    `Effects Strategy: ${plan.effectsStrategy} (max ${plan.rules.maxEffectsPerClip} effects/clip, max shake ${plan.rules.allowShakeMax}, max zoom ${plan.rules.allowZoomMax}x)`,
    plan.learnedStyleNote ? `User Style Memory: ${plan.learnedStyleNote}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
