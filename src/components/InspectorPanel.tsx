import { useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Brain,
  ChevronDown,
  ChevronRight,
  Copy,
  Film,
  FlipHorizontal2,
  FlipVertical2,
  Link2,
  Loader2,
  Mic,
  Music,
  Plus,
  RotateCcw,
  Scissors,
  Shuffle,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Type,
  Unlink2,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  Zap,
} from 'lucide-react';
import {
  CURVE_LABELS,
  NODE_LABELS,
  TEXT_STYLE_LABELS,
  TRANSITION_LABELS,
  VELOCITY_CURVE_LABELS,
  type AITransitionSpec,
  type ClipItem,
  type ClipTiming,
  type CutoutMode,
  type EditPhase,
  type EffectNode,
  type EffectNodeKind,
  type InspectorTab,
  type KeyframeCurve,
  type MediaAsset,
  type ProjectData,
  type ShotType,
  type TextAnim,
  type TextBlendMode,
  type TextOverlay,
  type TextStyle,
  type TextTone,
  type TransitionKind,
  type VelocityCurve,
} from '../types';
import { AIBrainPanel } from './AIBrainPanel';
import { TransitionEnginePanel } from './TransitionEnginePanel';
import { fmtShortSec } from '../utils/timecode';

const PHASE_LABELS: Record<EditPhase, string> = {
  opening: 'Opening',
  character: 'Act Reveal',
  breather: 'Black Intertitle',
  drop: 'Beat Drop',
  volley: 'Fast Beat Cut',
  hero: 'Hero Impact',
  climax: 'Climax',
  dialogue: 'Calm / Dialogue',
  outro: 'Outro',
};

const SHOT_TYPE_LABELS: Record<ShotType, string> = {
  wide: 'Wide Shot',
  medium: 'Medium Shot',
  closeup: 'Close-Up / Cut-In',
  action: 'Action Strike',
  reaction: 'Reaction',
};

const FONT_OPTIONS = [
  { value: '', label: 'Style Default' },
  { value: 'Barlow Condensed', label: 'Barlow Condensed' },
  { value: 'Anton', label: 'Anton' },
  { value: 'Bebas Neue', label: 'Bebas Neue' },
  { value: 'Oswald', label: 'Oswald' },
  { value: 'Cinzel', label: 'Cinzel' },
  { value: 'Cormorant Garamond', label: 'Cormorant Garamond' },
  { value: 'Playfair Display', label: 'Playfair Display' },
  { value: 'Syne', label: 'Syne' },
  { value: 'Plus Jakarta Sans', label: 'Plus Jakarta Sans' },
];

interface SectionProps {
  title: string;
  active?: boolean;
  defaultOpen?: boolean;
  onReset?: () => void;
  onToggleActive?: () => void;
  children: ReactNode;
}

function InspectorSection({
  title,
  active = true,
  defaultOpen = false,
  onReset,
  onToggleActive,
  children,
}: SectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-[#24262F]">
      <div className="h-7 px-2 bg-[#1D1F26] hover:bg-[#23252E] flex items-center justify-between gap-1 select-none">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex items-center gap-1.5 flex-1 min-w-0 text-left cursor-pointer"
        >
          {onToggleActive ? (
            <span
              role="checkbox"
              aria-checked={active}
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                onToggleActive();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.stopPropagation();
                  onToggleActive();
                }
              }}
              title={active ? `Disable ${title}` : `Enable ${title}`}
              className={`w-2 h-2 rounded-full shrink-0 border ${
                active ? 'bg-[#E44859] border-[#E44859]' : 'bg-transparent border-[#6C6E7A]'
              }`}
            />
          ) : (
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${active ? 'bg-[#E44859]' : 'bg-[#454854]'}`} />
          )}
          <span className="text-[11px] font-semibold text-[#E8E9ED] truncate">{title}</span>
          {open ? (
            <ChevronDown className="w-3 h-3 text-[#7C7E8B] shrink-0" />
          ) : (
            <ChevronRight className="w-3 h-3 text-[#7C7E8B] shrink-0" />
          )}
        </button>
        {onReset && (
          <button
            type="button"
            onClick={onReset}
            title={`Reset ${title}`}
            className="w-5 h-5 rounded-[2px] text-[#7C7E8B] hover:text-white hover:bg-[#343640] flex items-center justify-center cursor-pointer shrink-0"
          >
            <RotateCcw className="w-2.5 h-2.5" />
          </button>
        )}
      </div>
      {open && <div className="px-2.5 py-2 space-y-2 bg-[#191A20]">{children}</div>}
    </div>
  );
}

function ParamRow({
  label,
  value,
  min,
  max,
  step,
  suffix = '',
  onChange,
  accentClass = 'studio-slider',
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onChange: (v: number) => void;
  accentClass?: string;
}) {
  return (
    <div className="grid grid-cols-[74px_1fr_48px] items-center gap-1.5 text-[10.5px]">
      <span className="text-[#A4A6B2] truncate">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.max(min, Math.min(max, value))}
        onChange={(e) => onChange(Number(e.target.value))}
        className={accentClass}
      />
      <div className="flex items-center bg-[#111216] border border-[#2C2F39] rounded-[2px] px-1 h-5">
        <input
          type="number"
          step={step}
          value={Number(value.toFixed(step < 0.1 ? 2 : 1))}
          onChange={(e) => {
            const parsed = Number(e.target.value);
            if (Number.isFinite(parsed)) onChange(Math.max(min, Math.min(max, parsed)));
          }}
          className="nle-num w-full bg-transparent text-right font-mono tabular-nums text-[10px] text-[#E8E9ED] focus:outline-none"
        />
        {suffix && <span className="text-[9px] text-[#6C6E7A] ml-0.5">{suffix}</span>}
      </div>
    </div>
  );
}

interface InspectorPanelProps {
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  project: ProjectData;
  media: MediaAsset[];
  timings: ClipTiming[];
  totalDuration: number;
  selectedClipIdx: number;
  selectedTextId: string | null;
  selectedVideoIds: string[];
  customLyrics: string;
  kbVersion: number;
  bypassTransitionClipId: string | null;
  isAnalyzing: boolean;
  isRendering: boolean;
  isTranscribing: boolean;
  aiActivityLabel: string | null;
  onToggleVideoId: (id: string) => void;
  onUpdateProject: (fn: (p: ProjectData) => ProjectData, skipHistory?: boolean) => void;
  onUpdateClip: (idx: number, patch: Partial<ClipItem>, skipHistory?: boolean) => void;
  onSelectClip: (idx: number, seekTo?: number) => void;
  onSelectText: (id: string | null) => void;
  onMoveClip: (idx: number, dir: -1 | 1) => void;
  onDuplicateClip: (idx: number) => void;
  onDeleteClip: (idx: number) => void;
  onSplitClip: () => void;
  onInsertCutIn: (idx: number) => void;
  onInsertBlackCard: (idx: number) => void;
  onAddTextOnClip: (idx: number) => void;
  onDuplicateText: (ov: TextOverlay) => void;
  onApplyClipFxToAll: (idx: number) => void;
  onQuickClipFeedback: (rating: 'approve' | 'reject', clip: ClipItem) => void;
  onBulkApplyTransitions: (updates: Array<{ clipIndex: number; transition: AITransitionSpec }>) => void;
  onPreviewTransitionAt: (clipIdx: number, bypassAi: boolean) => void;
  onSetBypassTransitionClipId: (id: string | null) => void;
  onApplyDirectedProject: (next: ProjectData) => void;
  onApplyRefinedTimeline: (clips: ClipItem[], grade: ProjectData['grade']) => void;
  onMediaUploaded: (asset: MediaAsset) => void;
  onUploadFiles: (files: FileList | null) => void;
  onTranscribeAudio: () => void;
  onCustomLyricsChange: (val: string) => void;
  onNotify: (msg: string) => void;
}

export function InspectorPanel({
  tab,
  onTabChange,
  project,
  media,
  timings,
  totalDuration,
  selectedClipIdx,
  selectedTextId,
  selectedVideoIds,
  customLyrics,
  kbVersion,
  bypassTransitionClipId,
  isAnalyzing,
  isRendering,
  isTranscribing,
  aiActivityLabel,
  onToggleVideoId,
  onUpdateProject,
  onUpdateClip,
  onSelectClip,
  onSelectText,
  onMoveClip,
  onDuplicateClip,
  onDeleteClip,
  onSplitClip,
  onInsertCutIn,
  onInsertBlackCard,
  onAddTextOnClip,
  onDuplicateText,
  onApplyClipFxToAll,
  onQuickClipFeedback,
  onBulkApplyTransitions,
  onPreviewTransitionAt,
  onSetBypassTransitionClipId,
  onApplyDirectedProject,
  onApplyRefinedTimeline,
  onMediaUploaded,
  onUploadFiles,
  onTranscribeAudio,
  onCustomLyricsChange,
  onNotify,
}: InspectorPanelProps) {
  const [transMode, setTransMode] = useState<'ai' | 'manual'>('manual');
  const selectedClip = project.clips[selectedClipIdx] || project.clips[0];
  const selectedClipMedia = media.find((m) => m.id === selectedClip?.mediaId);
  const selectedText = project.texts.find((t) => t.id === selectedTextId) || project.texts[0] || null;
  const videoAssets = media.filter((m) => m.type === 'video');
  const audioAssets = media.filter((m) => m.type === 'audio');

  const tabs: Array<{ id: InspectorTab; label: string; Icon: typeof Film; color: string }> = [
    { id: 'video', label: 'Video', Icon: Film, color: 'text-[#E44859]' },
    { id: 'audio', label: 'Audio', Icon: Music, color: 'text-[#4DA8C7]' },
    { id: 'effects', label: 'Effects', Icon: Wand2, color: 'text-[#E44859]' },
    { id: 'transitions', label: 'Trans', Icon: Shuffle, color: 'text-[#9B73E8]' },
    { id: 'text', label: 'Text', Icon: Type, color: 'text-[#E8E9ED]' },
    { id: 'ai', label: 'AI', Icon: Brain, color: 'text-[#9B73E8]' },
  ];

  const moveNode = (idx: number, dir: -1 | 1) => {
    if (!selectedClip) return;
    const nodes = [...(selectedClip.nodes || [])];
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= nodes.length) return;
    const [item] = nodes.splice(idx, 1);
    nodes.splice(nextIdx, 0, item);
    onUpdateClip(selectedClipIdx, { nodes });
  };

  return (
    <div className="h-full flex flex-col bg-[#191A20] text-[#E8E9ED] min-w-0 min-h-0 overflow-hidden">
      {/* DaVinci Resolve-style Inspector Header */}
      <div className="h-7 shrink-0 px-2.5 bg-[#1E2027] border-b border-[#111216] flex items-center justify-between gap-2 text-[10.5px]">
        <span className="truncate font-medium text-[#E8E9ED]">
          {tab === 'ai'
            ? 'AI Brain'
            : tab === 'text' && selectedText
              ? `Title · ${selectedText.text.replace(/\n/g, ' ').slice(0, 22)}`
              : selectedClip
                ? `#${selectedClipIdx + 1} · ${selectedClip.label}`
                : 'Inspector'}
        </span>
        {selectedClip && tab !== 'ai' && (
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => onMoveClip(selectedClipIdx, -1)}
              title="Move clip earlier"
              className="w-5 h-5 rounded-[2px] hover:bg-[#2A2C35] text-[#92949F] hover:text-white flex items-center justify-center cursor-pointer"
            >
              <ArrowUp className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onMoveClip(selectedClipIdx, 1)}
              title="Move clip later"
              className="w-5 h-5 rounded-[2px] hover:bg-[#2A2C35] text-[#92949F] hover:text-white flex items-center justify-center cursor-pointer"
            >
              <ArrowDown className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onDuplicateClip(selectedClipIdx)}
              title="Duplicate clip"
              className="w-5 h-5 rounded-[2px] hover:bg-[#2A2C35] text-[#92949F] hover:text-white flex items-center justify-center cursor-pointer"
            >
              <Copy className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onDeleteClip(selectedClipIdx)}
              title="Delete clip"
              className="w-5 h-5 rounded-[2px] hover:bg-[#3A2024] text-[#92949F] hover:text-[#E44859] flex items-center justify-center cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {/* Icon-over-Label Tab Rail (matching DaVinci Resolve Inspector tabs) */}
      <nav
        aria-label="Inspector Tabs"
        className="shrink-0 grid grid-cols-6 bg-[#15161B] border-b border-[#111216]"
      >
        {tabs.map(({ id, label, Icon, color }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onTabChange(id)}
              className={`h-10 flex flex-col items-center justify-center gap-0.5 text-[9.5px] font-medium relative cursor-pointer transition-colors ${
                active ? 'bg-[#1D1F26] text-white' : 'text-[#7C7E8B] hover:text-[#D0D2DC] hover:bg-[#191A20]'
              }`}
            >
              <Icon className={`w-3.5 h-3.5 ${active ? color : ''}`} />
              <span className="whitespace-nowrap">{label}</span>
              {active && (
                <span
                  className={`absolute left-1 right-1 bottom-0 h-[2px] ${
                    id === 'ai' || id === 'transitions'
                      ? 'bg-[#9B73E8]'
                      : id === 'audio'
                        ? 'bg-[#4DA8C7]'
                        : 'bg-[#E44859]'
                  }`}
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* AI Processing Activity Strip (visible when real work runs) */}
      {(isAnalyzing || isRendering || isTranscribing || aiActivityLabel) && (
        <div className="shrink-0 px-2.5 py-1.5 bg-[#1F1A2D] border-b border-[#3A2E57] flex items-center gap-2 text-[10.5px] text-[#E4D7FF]">
          <Loader2 className="w-3 h-3 animate-spin text-[#9B73E8] shrink-0" />
          <span className="truncate">
            {aiActivityLabel ||
              (isAnalyzing
                ? 'Analyzing footage & detecting beats...'
                : isRendering
                  ? 'Rendering preview output...'
                  : 'Transcribing audio timestamps...')}
          </span>
        </div>
      )}

      {/* Scrollable Inspector Body */}
      <div className="flex-1 min-h-0 overflow-y-auto text-[11px]">
        {/* ================= VIDEO TAB ================= */}
        {tab === 'video' && selectedClip && (() => {
          const zoomLinked = selectedClip.zoomLinked !== false;
          const zoomX = selectedClip.zoomX ?? 1;
          const zoomY = selectedClip.zoomY ?? 1;
          const setZoomX = (v: number) =>
            onUpdateClip(selectedClipIdx, zoomLinked ? { zoomX: v, zoomY: v } : { zoomX: v });
          const setZoomY = (v: number) =>
            onUpdateClip(selectedClipIdx, zoomLinked ? { zoomX: v, zoomY: v } : { zoomY: v });
          const kf = selectedClip.keyframes || {
            scaleStart: 1.18,
            scaleEnd: 1.0,
            curve: 'ease_out_exp' as KeyframeCurve,
          };

          return (
            <div>
              {/* Transform */}
              <InspectorSection
                title="Transform"
                defaultOpen
                onReset={() =>
                  onUpdateClip(selectedClipIdx, {
                    zoomX: 1,
                    zoomY: 1,
                    posX: 0,
                    posY: 0,
                    rotation: 0,
                    anchorX: 0.5,
                    anchorY: 0.5,
                    pitch: 0,
                    yaw: 0,
                    flipH: false,
                    flipV: false,
                  })
                }
              >
                <div className="flex items-center gap-1.5">
                  <div className="flex-1 space-y-1.5">
                    <ParamRow label="Zoom X" value={zoomX} min={0.2} max={3.5} step={0.01} onChange={setZoomX} />
                    <ParamRow label="Zoom Y" value={zoomY} min={0.2} max={3.5} step={0.01} onChange={setZoomY} />
                  </div>
                  <button
                    type="button"
                    onClick={() => onUpdateClip(selectedClipIdx, { zoomLinked: !zoomLinked })}
                    title={zoomLinked ? 'Unlink Zoom X/Y' : 'Link Zoom X/Y'}
                    className={`w-5 h-8 rounded-[2px] border flex items-center justify-center cursor-pointer ${
                      zoomLinked
                        ? 'bg-[#282B36] border-[#434654] text-[#E44859]'
                        : 'bg-[#14151A] border-[#262831] text-[#6C6E7A]'
                    }`}
                  >
                    {zoomLinked ? <Link2 className="w-3 h-3" /> : <Unlink2 className="w-3 h-3" />}
                  </button>
                </div>
                <ParamRow
                  label="Position X"
                  value={selectedClip.posX ?? 0}
                  min={-100}
                  max={100}
                  step={1}
                  suffix="%"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { posX: v })}
                />
                <ParamRow
                  label="Position Y"
                  value={selectedClip.posY ?? 0}
                  min={-100}
                  max={100}
                  step={1}
                  suffix="%"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { posY: v })}
                />
                <ParamRow
                  label="Rotation"
                  value={selectedClip.rotation ?? 0}
                  min={-180}
                  max={180}
                  step={0.5}
                  suffix="°"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { rotation: v })}
                />
                <ParamRow
                  label="Anchor X"
                  value={selectedClip.anchorX ?? 0.5}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(v) => onUpdateClip(selectedClipIdx, { anchorX: v })}
                />
                <ParamRow
                  label="Anchor Y"
                  value={selectedClip.anchorY ?? 0.5}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(v) => onUpdateClip(selectedClipIdx, { anchorY: v })}
                />
                <ParamRow
                  label="Pitch"
                  value={selectedClip.pitch ?? 0}
                  min={-45}
                  max={45}
                  step={1}
                  suffix="°"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { pitch: v })}
                />
                <ParamRow
                  label="Yaw"
                  value={selectedClip.yaw ?? 0}
                  min={-45}
                  max={45}
                  step={1}
                  suffix="°"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { yaw: v })}
                />
                <div className="grid grid-cols-[74px_1fr] items-center gap-1.5 pt-0.5">
                  <span className="text-[10.5px] text-[#A4A6B2]">Flip</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onUpdateClip(selectedClipIdx, { flipH: !selectedClip.flipH })}
                      className={`h-6 px-2 rounded-[2px] border flex items-center gap-1 text-[10px] cursor-pointer ${
                        selectedClip.flipH
                          ? 'bg-[#3A2024] border-[#E44859] text-white'
                          : 'bg-[#14151A] border-[#2C2F39] text-[#A4A6B2] hover:text-white'
                      }`}
                    >
                      <FlipHorizontal2 className="w-3 h-3" /> H
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateClip(selectedClipIdx, { flipV: !selectedClip.flipV })}
                      className={`h-6 px-2 rounded-[2px] border flex items-center gap-1 text-[10px] cursor-pointer ${
                        selectedClip.flipV
                          ? 'bg-[#3A2024] border-[#E44859] text-white'
                          : 'bg-[#14151A] border-[#2C2F39] text-[#A4A6B2] hover:text-white'
                      }`}
                    >
                      <FlipVertical2 className="w-3 h-3" /> V
                    </button>
                  </div>
                </div>
              </InspectorSection>

              {/* Cropping */}
              <InspectorSection
                title="Cropping"
                active={Boolean(
                  (selectedClip.cropLeft ?? 0) > 0 ||
                    (selectedClip.cropRight ?? 0) > 0 ||
                    (selectedClip.cropTop ?? 0) > 0 ||
                    (selectedClip.cropBottom ?? 0) > 0
                )}
                onReset={() =>
                  onUpdateClip(selectedClipIdx, { cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0, cropSoftness: 0 })
                }
              >
                <ParamRow label="Crop Left" value={selectedClip.cropLeft ?? 0} min={0} max={45} step={1} suffix="%" onChange={(v) => onUpdateClip(selectedClipIdx, { cropLeft: v })} />
                <ParamRow label="Crop Right" value={selectedClip.cropRight ?? 0} min={0} max={45} step={1} suffix="%" onChange={(v) => onUpdateClip(selectedClipIdx, { cropRight: v })} />
                <ParamRow label="Crop Top" value={selectedClip.cropTop ?? 0} min={0} max={45} step={1} suffix="%" onChange={(v) => onUpdateClip(selectedClipIdx, { cropTop: v })} />
                <ParamRow label="Crop Bottom" value={selectedClip.cropBottom ?? 0} min={0} max={45} step={1} suffix="%" onChange={(v) => onUpdateClip(selectedClipIdx, { cropBottom: v })} />
                <ParamRow label="Softness" value={selectedClip.cropSoftness ?? 0} min={0} max={100} step={1} onChange={(v) => onUpdateClip(selectedClipIdx, { cropSoftness: v })} />
              </InspectorSection>

              {/* Dynamic Zoom */}
              <InspectorSection
                title="Dynamic Zoom"
                active={Boolean(selectedClip.dynamicZoom)}
                onToggleActive={() => onUpdateClip(selectedClipIdx, { dynamicZoom: !selectedClip.dynamicZoom })}
                onReset={() =>
                  onUpdateClip(selectedClipIdx, {
                    dynamicZoom: false,
                    cutInZoom: 1,
                    keyframes: { scaleStart: 1, scaleEnd: 1, curve: 'ease_out_exp' },
                  })
                }
              >
                <ParamRow label="Cut-In Zoom" value={selectedClip.cutInZoom ?? 1} min={1} max={1.65} step={0.02} suffix="×" onChange={(v) => onUpdateClip(selectedClipIdx, { cutInZoom: v })} />
                <ParamRow
                  label="Scale In"
                  value={kf.scaleStart}
                  min={1}
                  max={1.5}
                  step={0.02}
                  suffix="×"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { keyframes: { ...kf, scaleStart: v } })}
                />
                <ParamRow
                  label="Scale Out"
                  value={kf.scaleEnd}
                  min={1}
                  max={1.5}
                  step={0.02}
                  suffix="×"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { keyframes: { ...kf, scaleEnd: v } })}
                />
                <div className="grid grid-cols-[74px_1fr] items-center gap-1.5">
                  <span className="text-[10.5px] text-[#A4A6B2]">Ease Curve</span>
                  <select
                    value={kf.curve}
                    onChange={(e) =>
                      onUpdateClip(selectedClipIdx, {
                        keyframes: { ...kf, curve: e.target.value as KeyframeCurve },
                      })
                    }
                    className="h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10.5px] text-white"
                  >
                    {(Object.keys(CURVE_LABELS) as KeyframeCurve[]).map((c) => (
                      <option key={c} value={c}>{CURVE_LABELS[c]}</option>
                    ))}
                  </select>
                </div>
              </InspectorSection>

              {/* Composite */}
              <InspectorSection
                title="Composite"
                defaultOpen
                onReset={() => onUpdateClip(selectedClipIdx, { compositeMode: 'normal', opacity: 100 })}
              >
                <div className="grid grid-cols-[74px_1fr] items-center gap-1.5">
                  <span className="text-[10.5px] text-[#A4A6B2]">Mode</span>
                  <select
                    value={selectedClip.compositeMode || 'normal'}
                    onChange={(e) =>
                      onUpdateClip(selectedClipIdx, {
                        compositeMode: e.target.value as ClipItem['compositeMode'],
                      })
                    }
                    className="h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10.5px] text-white"
                  >
                    <option value="normal">Normal</option>
                    <option value="screen">Screen</option>
                    <option value="multiply">Multiply</option>
                    <option value="overlay">Overlay</option>
                    <option value="soft-light">Soft Light</option>
                    <option value="lighten">Lighten</option>
                    <option value="difference">Difference</option>
                  </select>
                </div>
                <ParamRow
                  label="Opacity"
                  value={selectedClip.opacity ?? 100}
                  min={0}
                  max={100}
                  step={1}
                  suffix="%"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { opacity: v })}
                />
              </InspectorSection>

              {/* Speed Change */}
              <InspectorSection
                title="Speed Change"
                onReset={() => onUpdateClip(selectedClipIdx, { speed: 1, velocityCurve: 'flat' })}
              >
                <ParamRow
                  label="Speed"
                  value={selectedClip.speed}
                  min={0.3}
                  max={3.0}
                  step={0.05}
                  suffix="×"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { speed: v })}
                />
                <div className="grid grid-cols-[74px_1fr] items-center gap-1.5">
                  <span className="text-[10.5px] text-[#A4A6B2]">Velocity</span>
                  <select
                    value={selectedClip.velocityCurve || 'flat'}
                    onChange={(e) =>
                      onUpdateClip(selectedClipIdx, { velocityCurve: e.target.value as VelocityCurve })
                    }
                    className="h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10.5px] text-white"
                  >
                    {(Object.keys(VELOCITY_CURVE_LABELS) as VelocityCurve[]).map((vc) => (
                      <option key={vc} value={vc}>{VELOCITY_CURVE_LABELS[vc]}</option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                  <label className="space-y-0.5">
                    <span className="text-[9.5px] text-[#92949F]">Source In (s)</span>
                    <input
                      type="number"
                      step={0.05}
                      min={0}
                      max={Math.max(0, (selectedClipMedia?.duration || 60) - 0.18)}
                      value={selectedClip.sourceStart}
                      onChange={(e) => {
                        const v = Math.max(0, Number(e.target.value) || 0);
                        onUpdateClip(selectedClipIdx, {
                          sourceStart: v,
                          sourceEnd: Math.max(Number((v + 0.18).toFixed(2)), selectedClip.sourceEnd),
                        });
                      }}
                      className="nle-num w-full h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] font-mono text-[10.5px] text-white"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[9.5px] text-[#92949F]">Source Out (s)</span>
                    <input
                      type="number"
                      step={0.05}
                      min={selectedClip.sourceStart + 0.18}
                      max={selectedClipMedia?.duration || 60}
                      value={selectedClip.sourceEnd}
                      onChange={(e) =>
                        onUpdateClip(selectedClipIdx, {
                          sourceEnd: Math.max(Number((selectedClip.sourceStart + 0.18).toFixed(2)), Number(e.target.value) || 0.2),
                        })
                      }
                      className="nle-num w-full h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] font-mono text-[10.5px] text-white"
                    />
                  </label>
                </div>
              </InspectorSection>

              {/* Stabilization */}
              <InspectorSection
                title="Stabilization"
                active={Boolean(selectedClip.stabilize)}
                onToggleActive={() => onUpdateClip(selectedClipIdx, { stabilize: !selectedClip.stabilize })}
                onReset={() => onUpdateClip(selectedClipIdx, { stabilize: false, stabilizeStrength: 0.5 })}
              >
                <ParamRow
                  label="Strength"
                  value={Math.round((selectedClip.stabilizeStrength ?? 0.5) * 100)}
                  min={0}
                  max={100}
                  step={5}
                  suffix="%"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { stabilizeStrength: v / 100, stabilize: true })}
                />
                <div className="text-[10px] text-[#7C7E8B]">
                  Damps impact camera shake and applies edge-safe zoom compensation.
                </div>
              </InspectorSection>

              {/* Lens Correction */}
              <InspectorSection
                title="Lens Correction"
                active={Math.abs(selectedClip.lensDistortion ?? 0) > 0.01}
                onReset={() => onUpdateClip(selectedClipIdx, { lensDistortion: 0, brightnessLift: 0 })}
              >
                <ParamRow
                  label="Distortion"
                  value={selectedClip.lensDistortion ?? 0}
                  min={-0.5}
                  max={0.5}
                  step={0.02}
                  onChange={(v) => onUpdateClip(selectedClipIdx, { lensDistortion: v })}
                />
                <ParamRow
                  label="Dark Lift"
                  value={Math.round((selectedClip.brightnessLift ?? 0) * 100)}
                  min={0}
                  max={25}
                  step={1}
                  suffix="%"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { brightnessLift: v / 100 })}
                />
              </InspectorSection>

              {/* Clip Metadata & Quick Actions */}
              <InspectorSection title="Clip Properties & Tools">
                <label className="block space-y-0.5">
                  <span className="text-[9.5px] text-[#92949F]">Label</span>
                  <input
                    value={selectedClip.label}
                    onChange={(e) => onUpdateClip(selectedClipIdx, { label: e.target.value })}
                    className="w-full h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[11px] text-white"
                  />
                </label>
                <label className="block space-y-0.5">
                  <div className="flex justify-between text-[9.5px] text-[#92949F]">
                    <span>Source Video</span>
                    {selectedClipMedia && <span className="font-mono">{fmtShortSec(selectedClipMedia.duration)}</span>}
                  </div>
                  <select
                    value={selectedClip.mediaId}
                    onChange={(e) => {
                      const nextVid = media.find((m) => m.id === e.target.value);
                      const maxD = nextVid?.duration || 30;
                      const curSpan = Math.max(0.24, selectedClip.sourceEnd - selectedClip.sourceStart);
                      const nextStart = Math.min(selectedClip.sourceStart, Math.max(0, maxD - curSpan));
                      const nextEnd = Math.min(maxD, Number((nextStart + curSpan).toFixed(2)));
                      onUpdateClip(selectedClipIdx, {
                        mediaId: e.target.value,
                        sourceStart: Number(nextStart.toFixed(2)),
                        sourceEnd: Math.max(Number((nextStart + 0.2).toFixed(2)), nextEnd),
                      });
                    }}
                    className="w-full h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10.5px] text-white"
                  >
                    {videoAssets.map((v) => (
                      <option key={v.id} value={v.id}>{v.displayName}</option>
                    ))}
                  </select>
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={selectedClip.phase || 'volley'}
                    onChange={(e) => onUpdateClip(selectedClipIdx, { phase: e.target.value as EditPhase })}
                    className="h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10px] text-white"
                  >
                    {(Object.keys(PHASE_LABELS) as EditPhase[]).map((ph) => (
                      <option key={ph} value={ph}>{PHASE_LABELS[ph]}</option>
                    ))}
                  </select>
                  <select
                    value={selectedClip.shotType || 'action'}
                    onChange={(e) => onUpdateClip(selectedClipIdx, { shotType: e.target.value as ShotType })}
                    className="h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10px] text-white"
                  >
                    {(Object.keys(SHOT_TYPE_LABELS) as ShotType[]).map((st) => (
                      <option key={st} value={st}>{SHOT_TYPE_LABELS[st]}</option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-4 gap-1 pt-0.5">
                  <button type="button" onClick={onSplitClip} className="h-6 rounded-[2px] bg-[#22242B] hover:bg-[#2F323C] text-[10px] flex items-center justify-center gap-0.5 cursor-pointer">
                    <Scissors className="w-2.5 h-2.5 text-[#E44859]" /> Split
                  </button>
                  <button type="button" onClick={() => onInsertCutIn(selectedClipIdx)} className="h-6 rounded-[2px] bg-[#22242B] hover:bg-[#2F323C] text-[10px] flex items-center justify-center gap-0.5 cursor-pointer">
                    <Zap className="w-2.5 h-2.5 text-[#9B73E8]" /> Cut-In
                  </button>
                  <button type="button" onClick={() => onInsertBlackCard(selectedClipIdx)} className="h-6 rounded-[2px] bg-[#22242B] hover:bg-[#2F323C] text-[10px] flex items-center justify-center gap-0.5 cursor-pointer">
                    <Square className="w-2.5 h-2.5" /> Card
                  </button>
                  <button type="button" onClick={() => onAddTextOnClip(selectedClipIdx)} className="h-6 rounded-[2px] bg-[#22242B] hover:bg-[#2F323C] text-[10px] flex items-center justify-center gap-0.5 cursor-pointer">
                    <Type className="w-2.5 h-2.5 text-[#4DA8C7]" /> Text
                  </button>
                </div>
                <label className="flex items-center justify-between text-[10.5px] pt-0.5">
                  <span className="text-[#A4A6B2]">Black Title Card</span>
                  <input
                    type="checkbox"
                    checked={Boolean(selectedClip.blackCard)}
                    onChange={(e) => onUpdateClip(selectedClipIdx, { blackCard: e.target.checked })}
                    className="accent-[#E44859] cursor-pointer"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => onApplyClipFxToAll(selectedClipIdx)}
                  className="w-full h-6 rounded-[2px] bg-[#22242B] hover:bg-[#2F323C] border border-[#343640] text-[10px] text-[#E8E9ED] cursor-pointer"
                >
                  Apply Transition &amp; Shake to All Clips
                </button>
                <div className="grid grid-cols-2 gap-1 pt-0.5">
                  <button
                    type="button"
                    onClick={() => onQuickClipFeedback('approve', selectedClip)}
                    className="h-6 rounded-[2px] bg-[#162920] hover:bg-[#1D382B] border border-[#28543E] text-[#8CE2B0] text-[10px] flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <ThumbsUp className="w-2.5 h-2.5" /> More Like This
                  </button>
                  <button
                    type="button"
                    onClick={() => onQuickClipFeedback('reject', selectedClip)}
                    className="h-6 rounded-[2px] bg-[#2D181C] hover:bg-[#3C2025] border border-[#5D2B33] text-[#F7A3AD] text-[10px] flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <ThumbsDown className="w-2.5 h-2.5" /> Avoid Style
                  </button>
                </div>
              </InspectorSection>
            </div>
          );
        })()}

        {/* ================= AUDIO TAB ================= */}
        {tab === 'audio' && (
          <div>
            <InspectorSection
              title="Master Track (A1)"
              defaultOpen
              active={!project.audio.muted}
              onToggleActive={() =>
                onUpdateProject((p) => ({ ...p, audio: { ...p.audio, muted: !p.audio.muted } }))
              }
              onReset={() =>
                onUpdateProject((p) => ({
                  ...p,
                  audio: { ...p.audio, volume: 1, gainDb: 0, pan: 0, fadeIn: 0.05, fadeOut: 0.9 },
                }))
              }
            >
              <label className="block space-y-0.5">
                <span className="text-[9.5px] text-[#92949F]">Audio File</span>
                <select
                  value={project.audio.mediaId || ''}
                  onChange={(e) =>
                    onUpdateProject((p) => ({ ...p, audio: { ...p.audio, mediaId: e.target.value || null } }))
                  }
                  className="w-full h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10.5px] text-white"
                >
                  <option value="">None (Silent)</option>
                  {audioAssets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.displayName} ({fmtShortSec(a.duration)})
                    </option>
                  ))}
                </select>
              </label>
              <ParamRow
                label="Volume"
                value={Math.round(project.audio.volume * 100)}
                min={0}
                max={140}
                step={2}
                suffix="%"
                accentClass="studio-slider-audio"
                onChange={(v) => onUpdateProject((p) => ({ ...p, audio: { ...p.audio, volume: v / 100 } }))}
              />
              <ParamRow
                label="Gain Trim"
                value={project.audio.gainDb ?? 0}
                min={-18}
                max={12}
                step={0.5}
                suffix="dB"
                accentClass="studio-slider-audio"
                onChange={(v) => onUpdateProject((p) => ({ ...p, audio: { ...p.audio, gainDb: v } }))}
              />
              <ParamRow
                label="Pan"
                value={Math.round((project.audio.pan ?? 0) * 100)}
                min={-100}
                max={100}
                step={2}
                accentClass="studio-slider-audio"
                onChange={(v) => onUpdateProject((p) => ({ ...p, audio: { ...p.audio, pan: v / 100 } }))}
              />
              <ParamRow
                label="Beat Offset"
                value={project.audio.startOffset}
                min={0}
                max={Math.max(30, (audioAssets.find((a) => a.id === project.audio.mediaId)?.duration || 60) - 2)}
                step={0.05}
                suffix="s"
                accentClass="studio-slider-audio"
                onChange={(v) => onUpdateProject((p) => ({ ...p, audio: { ...p.audio, startOffset: v } }))}
              />
              <div className="grid grid-cols-2 gap-1.5">
                <label className="space-y-0.5">
                  <span className="text-[9.5px] text-[#92949F]">Fade In (s)</span>
                  <input
                    type="number"
                    step={0.1}
                    min={0}
                    max={3}
                    value={project.audio.fadeIn}
                    onChange={(e) =>
                      onUpdateProject((p) => ({
                        ...p,
                        audio: { ...p.audio, fadeIn: Math.max(0, Number(e.target.value) || 0) },
                      }))
                    }
                    className="nle-num w-full h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] font-mono text-[10.5px] text-white"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[9.5px] text-[#92949F]">Fade Out (s)</span>
                  <input
                    type="number"
                    step={0.1}
                    min={0}
                    max={4}
                    value={project.audio.fadeOut}
                    onChange={(e) =>
                      onUpdateProject((p) => ({
                        ...p,
                        audio: { ...p.audio, fadeOut: Math.max(0, Number(e.target.value) || 0) },
                      }))
                    }
                    className="nle-num w-full h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] font-mono text-[10.5px] text-white"
                  />
                </label>
              </div>
              <div className="grid grid-cols-[74px_1fr] items-center gap-1.5 pt-0.5">
                <span className="text-[10.5px] text-[#A4A6B2]">Project BPM</span>
                <input
                  type="number"
                  min={50}
                  max={220}
                  value={Math.round(project.analysis?.bpm || 112)}
                  onChange={(e) => {
                    const nextBpm = Math.max(50, Math.min(220, Number(e.target.value) || 112));
                    onUpdateProject((p) => ({
                      ...p,
                      analysis: {
                        videosAnalyzed: p.analysis?.videosAnalyzed ?? videoAssets.length,
                        shotsDetected: p.analysis?.shotsDetected ?? p.clips.length,
                        clipsPicked: p.analysis?.clipsPicked ?? p.clips.length,
                        dropOffset: p.analysis?.dropOffset ?? p.audio.startOffset,
                        dropAtSec: p.analysis?.dropAtSec ?? 3.0,
                        beatCount: p.analysis?.beatCount ?? Math.round((totalDuration * nextBpm) / 60),
                        avgBrightness: p.analysis?.avgBrightness ?? 110,
                        ...p.analysis,
                        bpm: nextBpm,
                      },
                    }));
                  }}
                  className="nle-num h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] font-mono text-[10.5px] text-white"
                />
              </div>
            </InspectorSection>

            {/* 3-Band Parametric EQ (live Web Audio BiquadFilterNodes!) */}
            <InspectorSection
              title="Equalizer (3-Band Live)"
              defaultOpen
              onReset={() =>
                onUpdateProject((p) => ({
                  ...p,
                  audio: { ...p.audio, eq: { lowDb: 0, midDb: 0, highDb: 0 } },
                }))
              }
            >
              <ParamRow
                label="Low 180Hz"
                value={project.audio.eq?.lowDb ?? 0}
                min={-12}
                max={12}
                step={0.5}
                suffix="dB"
                accentClass="studio-slider-audio"
                onChange={(v) =>
                  onUpdateProject((p) => ({
                    ...p,
                    audio: {
                      ...p.audio,
                      eq: { lowDb: v, midDb: p.audio.eq?.midDb ?? 0, highDb: p.audio.eq?.highDb ?? 0 },
                    },
                  }))
                }
              />
              <ParamRow
                label="Mid 1kHz"
                value={project.audio.eq?.midDb ?? 0}
                min={-12}
                max={12}
                step={0.5}
                suffix="dB"
                accentClass="studio-slider-audio"
                onChange={(v) =>
                  onUpdateProject((p) => ({
                    ...p,
                    audio: {
                      ...p.audio,
                      eq: { lowDb: p.audio.eq?.lowDb ?? 0, midDb: v, highDb: p.audio.eq?.highDb ?? 0 },
                    },
                  }))
                }
              />
              <ParamRow
                label="High 4.2kHz"
                value={project.audio.eq?.highDb ?? 0}
                min={-12}
                max={12}
                step={0.5}
                suffix="dB"
                accentClass="studio-slider-audio"
                onChange={(v) =>
                  onUpdateProject((p) => ({
                    ...p,
                    audio: {
                      ...p.audio,
                      eq: { lowDb: p.audio.eq?.lowDb ?? 0, midDb: p.audio.eq?.midDb ?? 0, highDb: v },
                    },
                  }))
                }
              />
            </InspectorSection>

            {/* Selected Clip Audio (A2) */}
            {selectedClip && (
              <InspectorSection
                title={`Clip Source Audio (#${selectedClipIdx + 1})`}
                defaultOpen
                active={selectedClip.muted === false}
                onToggleActive={() =>
                  onUpdateClip(selectedClipIdx, {
                    muted: selectedClip.muted === false ? true : false,
                    volume: selectedClip.muted !== false && !selectedClip.volume ? 0.85 : selectedClip.volume,
                  })
                }
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] text-[#A4A6B2]">Source Audio</span>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateClip(selectedClipIdx, {
                        muted: selectedClip.muted === false ? true : false,
                        volume: selectedClip.muted !== false && !selectedClip.volume ? 0.85 : selectedClip.volume,
                      })
                    }
                    className={`h-6 px-2 rounded-[2px] flex items-center gap-1 text-[10px] cursor-pointer ${
                      selectedClip.muted === false ? 'bg-[#1A353E] text-[#8CE0FA]' : 'bg-[#22242B] text-[#92949F]'
                    }`}
                  >
                    {selectedClip.muted === false ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
                    {selectedClip.muted === false ? 'Unmuted' : 'Muted'}
                  </button>
                </div>
                <ParamRow
                  label="Clip Volume"
                  value={Math.round((selectedClip.volume ?? 0.85) * 100)}
                  min={0}
                  max={150}
                  step={5}
                  suffix="%"
                  accentClass="studio-slider-audio"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { volume: v / 100, muted: false })}
                />
                <ParamRow
                  label="Clip Pan"
                  value={Math.round((selectedClip.pan ?? 0) * 100)}
                  min={-100}
                  max={100}
                  step={2}
                  accentClass="studio-slider-audio"
                  onChange={(v) => onUpdateClip(selectedClipIdx, { pan: v / 100 })}
                />
              </InspectorSection>
            )}

            {/* Lyrics / Audio Transcription */}
            <InspectorSection title="Vocal Transcription">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-[#92949F]">Word-level lyric sync</span>
                <button
                  type="button"
                  disabled={isTranscribing || !project.audio.mediaId}
                  onClick={onTranscribeAudio}
                  className="h-6 px-2 rounded-[2px] bg-[#22242B] hover:bg-[#343640] text-[10px] text-[#E8E9ED] flex items-center gap-1 cursor-pointer disabled:opacity-40"
                >
                  {isTranscribing ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <Mic className="w-2.5 h-2.5 text-[#E44859]" />}
                  <span>{isTranscribing ? 'Transcribing...' : 'Transcribe'}</span>
                </button>
              </div>
              <textarea
                rows={2}
                value={customLyrics}
                onChange={(e) => onCustomLyricsChange(e.target.value)}
                placeholder="Transcribed words or comma-separated lyrics..."
                className="w-full p-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10.5px] text-white placeholder-[#6C6E7A]"
              />
            </InspectorSection>
          </div>
        )}

        {/* ================= EFFECTS TAB ================= */}
        {tab === 'effects' && selectedClip && (() => {
          const nodes: EffectNode[] = selectedClip.nodes || [];
          const toggleNode = (id: string) =>
            onUpdateClip(selectedClipIdx, {
              nodes: nodes.map((n) => (n.id === id ? { ...n, enabled: !n.enabled } : n)),
            });
          const setStrength = (id: string, strength: number) =>
            onUpdateClip(selectedClipIdx, {
              nodes: nodes.map((n) => (n.id === id ? { ...n, strength } : n)),
            });
          const removeNode = (id: string) =>
            onUpdateClip(selectedClipIdx, { nodes: nodes.filter((n) => n.id !== id) });
          const addNode = (kind: EffectNodeKind) => {
            if (nodes.some((n) => n.kind === kind)) return;
            onUpdateClip(selectedClipIdx, {
              nodes: [...nodes, { id: `n_${Date.now()}_${kind}`, kind, enabled: true, strength: 0.8 }],
            });
          };

          return (
            <div>
              <InspectorSection title={`Applied Effect Stack (${nodes.length})`} defaultOpen>
                {nodes.length === 0 ? (
                  <div className="text-[10.5px] text-[#7C7E8B] py-2 text-center border border-dashed border-[#2F313B] rounded-[2px]">
                    No active effect nodes on Clip #{selectedClipIdx + 1}.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {nodes.map((node, ni) => (
                      <div
                        key={node.id}
                        className={`p-2 rounded-[2px] border space-y-1.5 ${
                          node.enabled ? 'bg-[#1E2027] border-[#343640]' : 'bg-[#14151A] border-[#262831] opacity-60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={() => toggleNode(node.id)}
                            className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
                          >
                            <span className={`w-2 h-2 rounded-full shrink-0 ${node.enabled ? 'bg-[#E44859]' : 'bg-[#525563]'}`} />
                            <span className="text-[10.5px] font-medium truncate">{NODE_LABELS[node.kind]}</span>
                          </button>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              disabled={ni === 0}
                              onClick={() => moveNode(ni, -1)}
                              className="w-4 h-4 rounded-[2px] hover:bg-[#2E313B] disabled:opacity-30 flex items-center justify-center cursor-pointer"
                              title="Move up"
                            >
                              <ArrowUp className="w-2.5 h-2.5" />
                            </button>
                            <button
                              type="button"
                              disabled={ni === nodes.length - 1}
                              onClick={() => moveNode(ni, 1)}
                              className="w-4 h-4 rounded-[2px] hover:bg-[#2E313B] disabled:opacity-30 flex items-center justify-center cursor-pointer"
                              title="Move down"
                            >
                              <ArrowDown className="w-2.5 h-2.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeNode(node.id)}
                              className="w-4 h-4 rounded-[2px] hover:bg-[#3A2024] text-[#7C7E8B] hover:text-[#E44859] flex items-center justify-center cursor-pointer"
                              title="Remove effect"
                            >
                              <Trash2 className="w-2.5 h-2.5" />
                            </button>
                          </div>
                        </div>
                        <ParamRow
                          label="Strength"
                          value={Math.round(node.strength * 100)}
                          min={10}
                          max={100}
                          step={5}
                          suffix="%"
                          onChange={(v) => setStrength(node.id, v / 100)}
                        />
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap gap-1 pt-1">
                  {(Object.keys(NODE_LABELS) as EffectNodeKind[])
                    .filter((k) => !nodes.some((n) => n.kind === k))
                    .map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => addNode(k)}
                        className="h-5 px-1.5 rounded-[2px] bg-[#22242B] hover:bg-[#2F323C] border border-[#343640] text-[9.5px] text-[#D0D2DC] cursor-pointer"
                      >
                        + {NODE_LABELS[k].split(' (')[0]}
                      </button>
                    ))}
                </div>
              </InspectorSection>

              <InspectorSection title="Cut-Out & Depth Layer" defaultOpen>
                <div className="grid grid-cols-3 gap-1">
                  {([
                    ['none', 'Full'],
                    ['focus_depth', 'Focus Depth'],
                    ['split_duo', 'Split Duo'],
                  ] as Array<[CutoutMode, string]>).map(([mode, lbl]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => onUpdateClip(selectedClipIdx, { cutoutMode: mode })}
                      className={`h-6 rounded-[2px] text-[10px] font-medium border cursor-pointer ${
                        (selectedClip.cutoutMode || 'none') === mode
                          ? 'bg-[#3A2024] border-[#E44859] text-white'
                          : 'bg-[#14151A] border-[#2C2F39] text-[#A4A6B2] hover:text-white'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </InspectorSection>
            </div>
          );
        })()}

        {/* ================= TRANSITIONS TAB ================= */}
        {tab === 'transitions' && (
          <div className="flex flex-col">
            <div className="px-2 py-1.5 bg-[#16171C] border-b border-[#262831] flex items-center gap-1">
              <button
                type="button"
                onClick={() => setTransMode('manual')}
                className={`flex-1 h-6 rounded-[2px] text-[10px] font-medium cursor-pointer ${
                  transMode === 'manual' ? 'bg-[#E44859] text-white' : 'bg-[#22242B] text-[#92949F] hover:text-white'
                }`}
              >
                Standard &amp; Keyframes
              </button>
              <button
                type="button"
                onClick={() => setTransMode('ai')}
                className={`flex-1 h-6 rounded-[2px] text-[10px] font-medium cursor-pointer ${
                  transMode === 'ai' ? 'bg-[#9B73E8] text-white' : 'bg-[#22242B] text-[#92949F] hover:text-white'
                }`}
              >
                AI Transition Studio
              </button>
            </div>

            {transMode === 'manual' && selectedClip ? (
              <div>
                <InspectorSection title={`Transition In · Clip #${selectedClipIdx + 1}`} defaultOpen>
                  <label className="block space-y-0.5">
                    <span className="text-[9.5px] text-[#92949F]">Transition Type</span>
                    <select
                      value={selectedClip.transitionIn}
                      onChange={(e) =>
                        onUpdateClip(selectedClipIdx, { transitionIn: e.target.value as TransitionKind })
                      }
                      className="w-full h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10.5px] text-white"
                    >
                      {(Object.keys(TRANSITION_LABELS) as TransitionKind[]).map((k) => (
                        <option key={k} value={k}>{TRANSITION_LABELS[k]}</option>
                      ))}
                    </select>
                  </label>
                  <ParamRow
                    label="Duration"
                    value={selectedClip.transitionDuration}
                    min={0.06}
                    max={0.85}
                    step={0.02}
                    suffix="s"
                    onChange={(v) => onUpdateClip(selectedClipIdx, { transitionDuration: v })}
                  />
                  <ParamRow
                    label="Impact Shake"
                    value={Math.round(selectedClip.shake * 100)}
                    min={0}
                    max={100}
                    step={5}
                    suffix="%"
                    onChange={(v) => onUpdateClip(selectedClipIdx, { shake: v / 100 })}
                  />
                  <button
                    type="button"
                    onClick={() => onPreviewTransitionAt(selectedClipIdx, false)}
                    className="w-full h-6 rounded-[2px] bg-[#22242B] hover:bg-[#343640] text-[10px] text-[#E8E9ED] cursor-pointer"
                  >
                    Preview Transition Cut
                  </button>
                </InspectorSection>

                <InspectorSection title="Animation Curve & Keyframes" defaultOpen>
                  {(() => {
                    const kf = selectedClip.keyframes || {
                      scaleStart: 1.18,
                      scaleEnd: 1.0,
                      curve: 'ease_out_exp' as KeyframeCurve,
                    };
                    const samplePts = Array.from({ length: 21 }, (_, idx) => {
                      const u = idx / 20;
                      const d = Math.max(0.25, selectedClip.sourceEnd - selectedClip.sourceStart);
                      const t = u * d;
                      let v = 0;
                      if (kf.curve === 'snap_linear') v = u;
                      else if (kf.curve === 'ease_in_out') v = 0.5 - 0.5 * Math.cos(Math.PI * u);
                      else if (kf.curve === 'bounce') v = 1 - Math.exp(-8 * t) * Math.cos(22 * t);
                      else v = 1 - Math.exp(-9.5 * t);
                      const y = 44 - Math.max(-0.15, Math.min(1.15, v)) * 32;
                      return `${(8 + u * 236).toFixed(1)},${y.toFixed(1)}`;
                    }).join(' ');
                    return (
                      <>
                        <div className="bg-[#111216] border border-[#2C2F39] rounded-[2px] p-1.5">
                          <svg viewBox="0 0 252 54" className="w-full h-[52px] block">
                            <line x1="8" y1="44" x2="244" y2="44" stroke="#2C2F39" strokeWidth="1" />
                            <line x1="8" y1="12" x2="244" y2="12" stroke="#2C2F39" strokeDasharray="3 3" strokeWidth="1" />
                            <polyline fill="none" stroke="#9B73E8" strokeWidth="2" points={samplePts} />
                            <circle cx="8" cy="44" r="3" fill="#E8E9ED" />
                            <circle cx="244" cy="12" r="3" fill="#9B73E8" />
                          </svg>
                        </div>
                        <select
                          value={kf.curve}
                          onChange={(e) =>
                            onUpdateClip(selectedClipIdx, { keyframes: { ...kf, curve: e.target.value as KeyframeCurve } })
                          }
                          className="w-full h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10.5px] text-white"
                        >
                          {(Object.keys(CURVE_LABELS) as KeyframeCurve[]).map((c) => (
                            <option key={c} value={c}>{CURVE_LABELS[c]}</option>
                          ))}
                        </select>
                      </>
                    );
                  })()}
                </InspectorSection>
              </div>
            ) : (
              <div className="p-2">
                <TransitionEnginePanel
                  project={project}
                  media={media}
                  selectedClipIdx={selectedClipIdx}
                  onSelectClip={(idx) => {
                    const tm = timings[idx];
                    onSelectClip(idx, tm ? Math.max(0, tm.start - 0.15) : undefined);
                  }}
                  onUpdateClip={(idx, patch) => onUpdateClip(idx, patch)}
                  onBulkApplyTransitions={onBulkApplyTransitions}
                  onPreviewTransitionAt={onPreviewTransitionAt}
                  bypassTransitionClipId={bypassTransitionClipId}
                  onSetBypassTransitionClipId={onSetBypassTransitionClipId}
                  onNotice={onNotify}
                />
              </div>
            )}
          </div>
        )}

        {/* ================= TEXT TAB ================= */}
        {tab === 'text' && (
          <div className="p-2 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] font-semibold text-[#A4A6B2]">Overlays ({project.texts.length})</span>
              <button
                type="button"
                onClick={() => onAddTextOnClip(selectedClipIdx)}
                className="h-5 px-2 rounded-[2px] bg-[#22242B] hover:bg-[#343640] text-[10px] flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-2.5 h-2.5" /> Add Title
              </button>
            </div>

            <div className="space-y-0.5 max-h-28 overflow-y-auto border border-[#262831] bg-[#14151A] rounded-[2px] p-0.5">
              {project.texts.map((ov) => (
                <button
                  key={ov.id}
                  type="button"
                  onClick={() => onSelectText(ov.id)}
                  className={`w-full px-2 py-1 rounded-[2px] text-left flex items-center justify-between gap-2 text-[10.5px] cursor-pointer ${
                    selectedText?.id === ov.id ? 'bg-[#3A2024] text-white' : 'text-[#A4A6B2] hover:bg-[#22242B]'
                  }`}
                >
                  <span className="truncate">{ov.text.replace(/\n/g, ' / ')}</span>
                  <span className="font-mono text-[9.5px] text-[#7C7E8B] shrink-0">#{ov.clipIndex + 1}</span>
                </button>
              ))}
            </div>

            {selectedText && (
              <div className="space-y-2 pt-1">
                <textarea
                  rows={2}
                  value={selectedText.text}
                  onChange={(e) =>
                    onUpdateProject((p) => ({
                      ...p,
                      texts: p.texts.map((t) => (t.id === selectedText.id ? { ...t, text: e.target.value } : t)),
                    }))
                  }
                  className="w-full p-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[11px] text-white resize-none"
                />

                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={selectedText.style}
                    onChange={(e) =>
                      onUpdateProject((p) => ({
                        ...p,
                        texts: p.texts.map((t) =>
                          t.id === selectedText.id ? { ...t, style: e.target.value as TextStyle } : t
                        ),
                      }))
                    }
                    className="h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10px] text-white"
                  >
                    {(Object.keys(TEXT_STYLE_LABELS) as TextStyle[]).map((st) => (
                      <option key={st} value={st}>{TEXT_STYLE_LABELS[st]}</option>
                    ))}
                  </select>
                  <select
                    value={selectedText.fontFamily || ''}
                    onChange={(e) =>
                      onUpdateProject((p) => ({
                        ...p,
                        texts: p.texts.map((t) =>
                          t.id === selectedText.id ? { ...t, fontFamily: e.target.value || undefined } : t
                        ),
                      }))
                    }
                    className="h-6 px-1.5 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10px] text-white"
                  >
                    {FONT_OPTIONS.map((f) => (
                      <option key={f.label} value={f.value}>{f.label}</option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <select
                    value={selectedText.tone}
                    onChange={(e) =>
                      onUpdateProject((p) => ({
                        ...p,
                        texts: p.texts.map((t) =>
                          t.id === selectedText.id ? { ...t, tone: e.target.value as TextTone } : t
                        ),
                      }))
                    }
                    className="h-6 px-1 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10px] text-white"
                  >
                    <option value="white">White</option>
                    <option value="crimson">Crimson</option>
                    <option value="cyan">Cyan</option>
                    <option value="gold">Gold</option>
                  </select>
                  <select
                    value={selectedText.anim || 'slide_up'}
                    onChange={(e) =>
                      onUpdateProject((p) => ({
                        ...p,
                        texts: p.texts.map((t) =>
                          t.id === selectedText.id ? { ...t, anim: e.target.value as TextAnim } : t
                        ),
                      }))
                    }
                    className="h-6 px-1 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10px] text-white"
                  >
                    <option value="slide_up">Slide Up</option>
                    <option value="pop">Pop</option>
                    <option value="drift_down">Drift Down</option>
                    <option value="fade">Fade</option>
                  </select>
                  <select
                    value={selectedText.blendMode || ''}
                    onChange={(e) =>
                      onUpdateProject((p) => ({
                        ...p,
                        texts: p.texts.map((t) =>
                          t.id === selectedText.id
                            ? { ...t, blendMode: (e.target.value || undefined) as TextBlendMode | undefined }
                            : t
                        ),
                      }))
                    }
                    className="h-6 px-1 bg-[#111216] border border-[#2C2F39] rounded-[2px] text-[10px] text-white"
                  >
                    <option value="">Auto</option>
                    <option value="screen">Screen</option>
                    <option value="multiply">Multiply</option>
                    <option value="overlay">Overlay</option>
                    <option value="normal">Normal</option>
                  </select>
                </div>

                <ParamRow
                  label="Position X"
                  value={Math.round((selectedText.positionX ?? 0.5) * 100)}
                  min={10}
                  max={90}
                  step={1}
                  suffix="%"
                  onChange={(v) =>
                    onUpdateProject((p) => ({
                      ...p,
                      texts: p.texts.map((t) => (t.id === selectedText.id ? { ...t, positionX: v / 100 } : t)),
                    }))
                  }
                />
                <ParamRow
                  label="Position Y"
                  value={Math.round(selectedText.positionY * 100)}
                  min={12}
                  max={88}
                  step={1}
                  suffix="%"
                  onChange={(v) =>
                    onUpdateProject((p) => ({
                      ...p,
                      texts: p.texts.map((t) => (t.id === selectedText.id ? { ...t, positionY: v / 100 } : t)),
                    }))
                  }
                />
                <ParamRow
                  label="Size Scale"
                  value={selectedText.fontSizeScale ?? 1}
                  min={0.5}
                  max={2}
                  step={0.05}
                  suffix="×"
                  onChange={(v) =>
                    onUpdateProject((p) => ({
                      ...p,
                      texts: p.texts.map((t) => (t.id === selectedText.id ? { ...t, fontSizeScale: v } : t)),
                    }))
                  }
                />
                <ParamRow
                  label="Tracking"
                  value={selectedText.letterSpacing ?? 0}
                  min={-4}
                  max={20}
                  step={0.5}
                  suffix="px"
                  onChange={(v) =>
                    onUpdateProject((p) => ({
                      ...p,
                      texts: p.texts.map((t) => (t.id === selectedText.id ? { ...t, letterSpacing: v } : t)),
                    }))
                  }
                />
                <ParamRow
                  label="Tilt Angle"
                  value={selectedText.tiltDeg ?? 0}
                  min={-25}
                  max={25}
                  step={1}
                  suffix="°"
                  onChange={(v) =>
                    onUpdateProject((p) => ({
                      ...p,
                      texts: p.texts.map((t) => (t.id === selectedText.id ? { ...t, tiltDeg: v } : t)),
                    }))
                  }
                />
                <ParamRow
                  label="Entry Delay"
                  value={selectedText.delayIn ?? 0.08}
                  min={0}
                  max={0.8}
                  step={0.02}
                  suffix="s"
                  onChange={(v) =>
                    onUpdateProject((p) => ({
                      ...p,
                      texts: p.texts.map((t) =>
                        t.id === selectedText.id
                          ? { ...t, delayIn: v, startFrame: undefined, endFrame: undefined }
                          : t
                      ),
                    }))
                  }
                />

                {selectedText.style === 'outro_card' && (
                  <label className="w-full h-6 bg-[#22242B] hover:bg-[#2F323C] border border-dashed border-[#3F424E] rounded-[2px] flex items-center justify-center gap-1 text-[10px] cursor-pointer">
                    <Upload className="w-2.5 h-2.5" /> Change Outro Avatar
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        onUploadFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </label>
                )}

                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => onDuplicateText(selectedText)}
                    className="h-6 bg-[#22242B] hover:bg-[#2F323C] rounded-[2px] text-[10px] flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-2.5 h-2.5" /> Duplicate
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateProject((p) => ({ ...p, texts: p.texts.filter((t) => t.id !== selectedText.id) }));
                      onSelectText(null);
                    }}
                    className="h-6 bg-[#2E191D] hover:bg-[#3F2127] text-[#F7A3AD] rounded-[2px] text-[10px] flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-2.5 h-2.5" /> Delete
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================= AI BRAIN TAB ================= */}
        {tab === 'ai' && (
          <div className="p-2.5">
            <AIBrainPanel
              project={project}
              media={media}
              selectedClipIdx={selectedClipIdx}
              selectedVideoIds={selectedVideoIds}
              onToggleVideoId={onToggleVideoId}
              customLyrics={customLyrics}
              onApplyDirectedProject={onApplyDirectedProject}
              onApplyRefinedTimeline={onApplyRefinedTimeline}
              onMediaUploaded={onMediaUploaded}
              onNotify={onNotify}
              externalKnowledgeVersion={kbVersion}
            />
          </div>
        )}
      </div>
    </div>
  );
}
