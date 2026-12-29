import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Diamond,
  Eye,
  EyeOff,
  Lock,
  Magnet,
  Minus,
  MousePointer2,
  Music,
  Plus,
  Scissors,
  Sparkles,
  Square,
  Trash2,
  Type,
  Unlock,
  Volume2,
  VolumeX,
  Wand2,
  Zap,
} from 'lucide-react';
import type { ClipItem, ClipTiming, MediaAsset, ProjectData, TextOverlay } from '../types';
import {
  buildPlaceholderBars,
  decodeAudioPeaks,
  fmtShortSec,
  fmtTimecode,
} from '../utils/timecode';

type TrackHeightMode = 'compact' | 'normal' | 'tall';

interface TimelinePanelProps {
  project: ProjectData;
  media: MediaAsset[];
  timings: ClipTiming[];
  totalDuration: number;
  fps?: number;
  currentTime: number;
  selectedClipIdx: number;
  playingClipIdx: number;
  selectedTextId: string | null;
  timelineZoom: number;
  trackHeight: TrackHeightMode;
  toolMode: 'select' | 'blade';
  snapEnabled: boolean;
  rippleEnabled: boolean;
  showKeyframes: boolean;
  showVideoTrack: boolean;
  showTextTrack: boolean;
  muteA2: boolean;
  muteA3: boolean;
  soloTrack: 'a1' | 'a2' | 'a3' | null;
  onTimelineZoomChange: (z: number) => void;
  onTrackHeightChange: (h: TrackHeightMode) => void;
  onToolModeChange: (m: 'select' | 'blade') => void;
  onToggleSnap: () => void;
  onToggleRipple: () => void;
  onToggleKeyframes: () => void;
  onToggleVideoTrack: () => void;
  onToggleTextTrack: () => void;
  onToggleA1Mute: () => void;
  onToggleA2Mute: () => void;
  onToggleA3Mute: () => void;
  onToggleSolo: (track: 'a1' | 'a2' | 'a3') => void;
  onMasterVolumeChange: (v: number) => void;
  onSeek: (sec: number) => void;
  onSelectClip: (idx: number, seekTo?: number, openInspectorTab?: 'video' | 'transitions' | 'audio') => void;
  onSelectText: (ov: TextOverlay, seekTo?: number) => void;
  onReorderClip: (fromIdx: number, toIdx: number) => void;
  onMoveTextToClip: (textId: string, clipIdx: number) => void;
  onUpdateTextTiming: (textId: string, startSec: number, endSec: number, skipHistory?: boolean) => void;
  onTrimClipEnd: (clipIdx: number, nextSourceEnd: number, skipHistory?: boolean) => void;
  onTrimClipStart: (clipIdx: number, nextSourceStart: number, skipHistory?: boolean) => void;
  onDropMediaAsset: (assetId: string, insertAfterIdx?: number) => void;
  onSplitAtPlayhead: () => void;
  onInsertCutIn: () => void;
  onInsertBlackCard: () => void;
  onAddText: () => void;
  onDeleteClip: () => void;
  onOpenAudioInspector: () => void;
}

const HEIGHT_MAP: Record<TrackHeightMode, { v1: number; v2: number; v3: number; a1: number; a2: number; a3: number }> = {
  compact: { v1: 38, v2: 18, v3: 20, a1: 30, a2: 16, a3: 14 },
  normal: { v1: 50, v2: 22, v3: 24, a1: 38, a2: 18, a3: 16 },
  tall: { v1: 68, v2: 26, v3: 28, a1: 50, a2: 22, a3: 20 },
};

const SNAP_THRESHOLD_PX = 8;

export function TimelinePanel({
  project,
  media,
  timings,
  totalDuration,
  fps = 30,
  currentTime,
  selectedClipIdx,
  playingClipIdx,
  selectedTextId,
  timelineZoom,
  trackHeight,
  toolMode,
  snapEnabled,
  rippleEnabled,
  showKeyframes,
  showVideoTrack,
  showTextTrack,
  muteA2,
  muteA3,
  soloTrack,
  onTimelineZoomChange,
  onTrackHeightChange,
  onToolModeChange,
  onToggleSnap,
  onToggleRipple,
  onToggleKeyframes,
  onToggleVideoTrack,
  onToggleTextTrack,
  onToggleA1Mute,
  onToggleA2Mute,
  onToggleA3Mute,
  onToggleSolo,
  onMasterVolumeChange,
  onSeek,
  onSelectClip,
  onSelectText,
  onReorderClip,
  onMoveTextToClip,
  onUpdateTextTiming,
  onTrimClipEnd,
  onTrimClipStart,
  onDropMediaAsset,
  onSplitAtPlayhead,
  onInsertCutIn,
  onInsertBlackCard,
  onAddText,
  onDeleteClip,
  onOpenAudioInspector,
}: TimelinePanelProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const tracksRef = useRef<HTMLDivElement | null>(null);
  const isScrubbingRef = useRef(false);
  const trimRef = useRef<{
    clipIdx: number;
    edge: 'start' | 'end';
    startX: number;
    origSourceStart: number;
    origSourceEnd: number;
    speed: number;
    maxMediaDur: number;
  } | null>(null);
  const textDragRef = useRef<{
    textId: string;
    mode: 'move' | 'trim_start' | 'trim_end';
    startX: number;
    origStart: number;
    origEnd: number;
    lastStart: number;
    lastEnd: number;
    moved: boolean;
  } | null>(null);
  const textDragJustEndedRef = useRef(false);

  const [dragClipIdx, setDragClipIdx] = useState<number | null>(null);
  const [dragOverClipIdx, setDragOverClipIdx] = useState<number | null>(null);
  const [dragOverTrack, setDragOverTrack] = useState(false);
  const [dragTextId, setDragTextId] = useState<string | null>(null);
  const [activeTextDrag, setActiveTextDrag] = useState<{
    textId: string;
    mode: 'move' | 'trim_start' | 'trim_end';
    start: number;
    end: number;
  } | null>(null);
  const [lockedTracks, setLockedTracks] = useState<Record<string, boolean>>({});
  const [audioPeaks, setAudioPeaks] = useState<number[]>([]);

  const heights = HEIGHT_MAP[trackHeight];
  const audioAsset = useMemo(
    () => media.find((m) => m.id === project.audio.mediaId) || null,
    [media, project.audio.mediaId]
  );

  // Real Web Audio peak waveform decoding for A1 master audio
  useEffect(() => {
    let cancelled = false;
    if (!audioAsset?.url) {
      setAudioPeaks([]);
      return;
    }
    const seed = `${audioAsset.id}:${Math.round((project.audio.startOffset || 0) * 10)}`;
    setAudioPeaks(buildPlaceholderBars(seed, 180));
    decodeAudioPeaks(audioAsset.url, 180).then((peaks) => {
      if (!cancelled && peaks.length > 0) {
        setAudioPeaks(peaks);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [audioAsset?.id, audioAsset?.url, project.audio.startOffset]);

  // Auto-scroll smoothly with playhead during playback
  useEffect(() => {
    if (isScrubbingRef.current) return;
    const scroller = scrollerRef.current;
    if (!scroller || totalDuration <= 0.1) return;
    const trackW = Math.max(scroller.clientWidth, Math.round(totalDuration * timelineZoom));
    const px = (currentTime / totalDuration) * trackW;
    const viewL = scroller.scrollLeft;
    const viewW = scroller.clientWidth;
    if (px < viewL + 36) {
      scroller.scrollLeft = Math.max(0, px - 80);
    } else if (px > viewL + viewW - 100) {
      scroller.scrollLeft = Math.max(0, px - viewW * 0.35);
    }
  }, [currentTime, totalDuration, timelineZoom]);

  const safeDur = Math.max(0.5, totalDuration);
  const trackWidthPx = Math.max(640, Math.round(safeDur * timelineZoom));

  // Global clip & text move/trim mouse drag handlers (1:1 pixel accuracy on scaled timelines)
  useEffect(() => {
    const pxPerSec = Math.max(24, trackWidthPx / safeDur);
    const snapSec = (val: number): number => {
      if (!snapEnabled) return val;
      const win = SNAP_THRESHOLD_PX / pxPerSec;
      let best = val;
      let bestDist = win;
      for (const tm of timings) {
        for (const edge of [tm.start, tm.end]) {
          const d = Math.abs(val - edge);
          if (d <= bestDist) {
            bestDist = d;
            best = edge;
          }
        }
      }
      const dPh = Math.abs(val - currentTime);
      if (dPh <= bestDist) best = currentTime;
      return best;
    };

    const onMove = (e: MouseEvent) => {
      const tr = trimRef.current;
      if (tr) {
        const dx = e.clientX - tr.startX;
        const deltaTimelineSec = dx / pxPerSec;
        const deltaSrc = deltaTimelineSec * tr.speed;
        if (tr.edge === 'end') {
          const nextEnd = Math.max(tr.origSourceStart + 0.25, Math.min(tr.maxMediaDur, tr.origSourceEnd + deltaSrc));
          onTrimClipEnd(tr.clipIdx, Number(nextEnd.toFixed(3)), true);
        } else {
          const nextStart = Math.max(0, Math.min(tr.origSourceEnd - 0.25, tr.origSourceStart + deltaSrc));
          onTrimClipStart(tr.clipIdx, Number(nextStart.toFixed(3)), true);
        }
        return;
      }

      const td = textDragRef.current;
      if (td) {
        const dx = e.clientX - td.startX;
        if (!td.moved && Math.abs(dx) < 3) return;
        td.moved = true;
        const deltaSec = dx / pxPerSec;
        const origDur = Math.max(0.15, td.origEnd - td.origStart);
        let nextStart = td.origStart;
        let nextEnd = td.origEnd;

        if (td.mode === 'move') {
          nextStart = Math.max(0, Math.min(Math.max(0, safeDur - origDur), td.origStart + deltaSec));
          const snappedStart = snapSec(nextStart);
          const snappedEnd = snapSec(nextStart + origDur);
          if (Math.abs(snappedStart - nextStart) <= Math.abs(snappedEnd - (nextStart + origDur))) {
            nextStart = Math.max(0, Math.min(Math.max(0, safeDur - origDur), snappedStart));
          } else {
            nextStart = Math.max(0, Math.min(Math.max(0, safeDur - origDur), snappedEnd - origDur));
          }
          nextEnd = nextStart + origDur;
        } else if (td.mode === 'trim_start') {
          nextStart = snapSec(td.origStart + deltaSec);
          nextStart = Math.max(0, Math.min(td.origEnd - 0.15, nextStart));
          nextEnd = td.origEnd;
        } else {
          nextEnd = snapSec(td.origEnd + deltaSec);
          nextEnd = Math.max(td.origStart + 0.15, Math.min(safeDur, nextEnd));
          nextStart = td.origStart;
        }

        nextStart = Number(nextStart.toFixed(3));
        nextEnd = Number(nextEnd.toFixed(3));
        td.lastStart = nextStart;
        td.lastEnd = nextEnd;
        setActiveTextDrag({ textId: td.textId, mode: td.mode, start: nextStart, end: nextEnd });
        onUpdateTextTiming(td.textId, nextStart, nextEnd, true);
      }
    };

    const onUp = () => {
      trimRef.current = null;
      const td = textDragRef.current;
      if (td) {
        if (td.moved) {
          textDragJustEndedRef.current = true;
          onUpdateTextTiming(td.textId, td.lastStart, td.lastEnd, false);
          window.setTimeout(() => {
            textDragJustEndedRef.current = false;
          }, 0);
        }
        textDragRef.current = null;
        setActiveTextDrag(null);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [trackWidthPx, safeDur, snapEnabled, timings, currentTime, onTrimClipEnd, onTrimClipStart, onUpdateTextTiming]);

  const rulerStepSec = timelineZoom >= 150 ? 1 : timelineZoom >= 80 ? 2 : timelineZoom >= 45 ? 4 : 5;
  const rulerTicks = useMemo(() => {
    const ticks: number[] = [];
    for (let s = 0; s <= Math.ceil(safeDur); s += rulerStepSec) {
      ticks.push(s);
    }
    return ticks;
  }, [safeDur, rulerStepSec]);

  const scrubFromClientX = (clientX: number) => {
    const el = tracksRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    let frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    let targetSec = frac * safeDur;
    if (snapEnabled) {
      const snapWindowSec = SNAP_THRESHOLD_PX / Math.max(24, trackWidthPx / safeDur);
      for (const tm of timings) {
        if (Math.abs(targetSec - tm.start) <= snapWindowSec) {
          targetSec = tm.start;
          break;
        }
        if (Math.abs(targetSec - tm.end) <= snapWindowSec) {
          targetSec = tm.end;
          break;
        }
      }
    }
    onSeek(targetSec);
  };

  const toggleLock = (id: string) => setLockedTracks((prev) => ({ ...prev, [id]: !prev[id] }));

  const a1EffMuted = project.audio.muted || (soloTrack !== null && soloTrack !== 'a1');
  const a2EffMuted = muteA2 || (soloTrack !== null && soloTrack !== 'a2');
  const a3EffMuted = muteA3 || (soloTrack !== null && soloTrack !== 'a3');

  const cutInCount = project.clips.filter((c) => c.cutInZoom && c.cutInZoom > 1.04 || c.aiTransition?.enabled).length;
  const sfxClips = timings.filter((t) => t.clip.aiTransition?.enabled && t.clip.aiTransition.sfx.kind !== 'none');
  const a2Clips = timings.filter((t) => !t.clip.muted && !t.clip.blackCard && (t.clip.volume ?? 0.9) > 0.01);

  const playheadPct = Math.max(0, Math.min(100, (currentTime / safeDur) * 100));

  return (
    <div className="h-full flex flex-col bg-[#15161B] select-none min-h-0 overflow-hidden">
      {/* Compact DaVinci-style Timeline Toolbar */}
      <div className="h-8 shrink-0 px-2 bg-[#1D1F26] border-b border-[#111216] flex items-center justify-between gap-2 overflow-x-auto">
        <div className="flex items-center gap-1 shrink-0">
          {/* Edit Tool Mode */}
          <div className="flex items-center bg-[#121318] border border-[#2C2E38] rounded-[2px] p-0.5 gap-0.5">
            <button
              type="button"
              onClick={() => onToolModeChange('select')}
              title="Selection Tool (V)"
              className={`h-5 w-6 rounded-[2px] flex items-center justify-center cursor-pointer ${
                toolMode === 'select' ? 'bg-[#E44859] text-white' : 'text-[#92949F] hover:text-white'
              }`}
            >
              <MousePointer2 className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onToolModeChange('blade')}
              title="Blade Edit Tool — click any clip to split"
              className={`h-5 w-6 rounded-[2px] flex items-center justify-center cursor-pointer ${
                toolMode === 'blade' ? 'bg-[#E44859] text-white' : 'text-[#92949F] hover:text-white'
              }`}
            >
              <Scissors className="w-3 h-3" />
            </button>
          </div>

          <span className="w-px h-4 bg-[#2C2E38] mx-0.5" />

          {/* Clip Actions */}
          <button
            type="button"
            onClick={onSplitAtPlayhead}
            title="Split clip at playhead (S)"
            className="h-6 px-1.5 rounded-[2px] bg-[#24262F] hover:bg-[#2F323E] border border-[#343640] text-[10.5px] text-[#E8E9ED] flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Scissors className="w-3 h-3 text-[#C8CAD4]" />
            <span>Split</span>
          </button>
          <button
            type="button"
            onClick={onInsertCutIn}
            title="Insert rapid zoom cut-in after selected clip"
            className="h-6 px-1.5 rounded-[2px] bg-[#24262F] hover:bg-[#2F323E] border border-[#343640] text-[10.5px] text-[#E8E9ED] flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Zap className="w-3 h-3 text-[#E44859]" />
            <span>Cut-In</span>
          </button>
          <button
            type="button"
            onClick={onInsertBlackCard}
            title="Insert black intertitle card"
            className="h-6 px-1.5 rounded-[2px] bg-[#24262F] hover:bg-[#2F323E] border border-[#343640] text-[10.5px] text-[#E8E9ED] flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Square className="w-3 h-3 text-[#92949F]" />
            <span>Card</span>
          </button>
          <button
            type="button"
            onClick={onAddText}
            title="Add text overlay on selected clip"
            className="h-6 px-1.5 rounded-[2px] bg-[#24262F] hover:bg-[#2F323E] border border-[#343640] text-[10.5px] text-[#E8E9ED] flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Type className="w-3 h-3 text-[#9B73E8]" />
            <span>Text</span>
          </button>
          <button
            type="button"
            onClick={onDeleteClip}
            disabled={project.clips.length <= 1}
            title="Delete selected clip (Del)"
            className="h-6 w-6 rounded-[2px] bg-[#24262F] hover:bg-[#E44859]/25 border border-[#343640] text-[#92949F] hover:text-[#FF8A96] flex items-center justify-center cursor-pointer disabled:opacity-35"
          >
            <Trash2 className="w-3 h-3" />
          </button>

          <span className="w-px h-4 bg-[#2C2E38] mx-0.5" />

          {/* Snap / Ripple / Keyframes */}
          <button
            type="button"
            onClick={onToggleSnap}
            title="Toggle playhead & cut snapping"
            className={`h-6 px-1.5 rounded-[2px] border text-[10px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap ${
              snapEnabled
                ? 'bg-[#2C2E38] border-[#4DA8C7]/60 text-[#7DD3FC]'
                : 'bg-[#191A20] border-[#2C2E38] text-[#7C7E8B] hover:text-[#E8E9ED]'
            }`}
          >
            <Magnet className="w-3 h-3" />
            <span>Snap</span>
          </button>
          <button
            type="button"
            onClick={onToggleRipple}
            title="Toggle ripple delete/trim mode"
            className={`h-6 px-1.5 rounded-[2px] border text-[10px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap ${
              rippleEnabled
                ? 'bg-[#2C2E38] border-[#E44859]/60 text-[#FCA5A5]'
                : 'bg-[#191A20] border-[#2C2E38] text-[#7C7E8B] hover:text-[#E8E9ED]'
            }`}
          >
            <span>Ripple</span>
          </button>
          <button
            type="button"
            onClick={onToggleKeyframes}
            title="Show keyframe diamond markers on clips"
            className={`h-6 px-1.5 rounded-[2px] border text-[10px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap ${
              showKeyframes
                ? 'bg-[#2B2240] border-[#9B73E8]/60 text-[#DDD6FE]'
                : 'bg-[#191A20] border-[#2C2E38] text-[#7C7E8B] hover:text-[#E8E9ED]'
            }`}
          >
            <Diamond className="w-2.5 h-2.5" />
            <span>Keys</span>
          </button>
        </div>

        {/* Right Controls: Track Height, Zoom, Monitor Vol */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center bg-[#121318] border border-[#2C2E38] rounded-[2px] p-0.5 text-[9.5px]">
            {(['compact', 'normal', 'tall'] as TrackHeightMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onTrackHeightChange(mode)}
                className={`h-4 px-1.5 rounded-[1px] capitalize cursor-pointer ${
                  trackHeight === mode ? 'bg-[#343640] text-white font-semibold' : 'text-[#7C7E8B] hover:text-white'
                }`}
              >
                {mode === 'compact' ? 'S' : mode === 'normal' ? 'M' : 'L'}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onTimelineZoomChange(Math.max(24, timelineZoom - 18))}
              title="Zoom out timeline"
              className="w-5 h-5 rounded-[2px] bg-[#24262F] hover:bg-[#2F323E] text-[#C8CAD4] flex items-center justify-center cursor-pointer"
            >
              <Minus className="w-3 h-3" />
            </button>
            <input
              type="range"
              min={24}
              max={240}
              step={4}
              value={timelineZoom}
              onChange={(e) => onTimelineZoomChange(Number(e.target.value))}
              className="studio-slider !w-16"
            />
            <button
              type="button"
              onClick={() => onTimelineZoomChange(Math.min(240, timelineZoom + 18))}
              title="Zoom in timeline"
              className="w-5 h-5 rounded-[2px] bg-[#24262F] hover:bg-[#2F323E] text-[#C8CAD4] flex items-center justify-center cursor-pointer"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>

          <span className="w-px h-4 bg-[#2C2E38]" />

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onToggleA1Mute}
              title={project.audio.muted ? 'Unmute master audio' : 'Mute master audio (DIM)'}
              className={`h-5 px-1 rounded-[2px] flex items-center gap-1 text-[9.5px] font-semibold cursor-pointer ${
                project.audio.muted ? 'bg-[#E44859] text-white' : 'text-[#92949F] hover:text-white'
              }`}
            >
              {project.audio.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
              <span>DIM</span>
            </button>
            <input
              type="range"
              min={0}
              max={1.4}
              step={0.02}
              value={project.audio.muted ? 0 : project.audio.volume}
              onChange={(e) => onMasterVolumeChange(Number(e.target.value))}
              className="studio-slider-audio !w-14"
            />
          </div>
        </div>
      </div>

      {/* Main Split: Sticky Left Track Headers + Scrollable Multi-Track Canvas */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Sticky Track Header Column */}
        <div className="w-[128px] shrink-0 bg-[#191A20] border-r border-[#111216] flex flex-col overflow-hidden">
          {/* SMPTE Timecode Header Cell */}
          <div className="h-[22px] shrink-0 px-2 bg-[#14151A] border-b border-[#252730] flex items-center justify-between">
            <span className="font-mono tabular-nums text-[10.5px] font-semibold text-[#E8E9ED] tracking-tight">
              {fmtTimecode(currentTime, fps)}
            </span>
          </div>

          <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
            {/* V3: Text Overlays */}
            <div
              style={{ height: heights.v3 }}
              className="shrink-0 px-1.5 border-b border-[#23252E] flex items-center justify-between gap-1 bg-[#1A1A22]"
            >
              <span className="text-[9.5px] font-mono font-semibold px-1 rounded-[2px] bg-[#9B73E8]/20 text-[#C4B5FD]">
                V3
              </span>
              <span className="text-[9.5px] text-[#92949F] truncate flex-1">Text ({project.texts.length})</span>
              <button
                type="button"
                onClick={onToggleTextTrack}
                title={showTextTrack ? 'Hide Text track' : 'Show Text track'}
                className="text-[#92949F] hover:text-white cursor-pointer"
              >
                {showTextTrack ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3 text-[#E44859]" />}
              </button>
              <button
                type="button"
                onClick={() => toggleLock('v3')}
                className="text-[#6E707D] hover:text-white cursor-pointer"
              >
                {lockedTracks.v3 ? <Lock className="w-2.5 h-2.5 text-[#E6C42C]" /> : <Unlock className="w-2.5 h-2.5" />}
              </button>
            </div>

            {/* V2: Cut-ins / AI Transitions */}
            <div
              style={{ height: heights.v2 }}
              className="shrink-0 px-1.5 border-b border-[#23252E] flex items-center justify-between gap-1 bg-[#181920]"
            >
              <span className="text-[9.5px] font-mono font-semibold px-1 rounded-[2px] bg-[#E44859]/18 text-[#FCA5A5]">
                V2
              </span>
              <span className="text-[9.5px] text-[#92949F] truncate flex-1">FX ({cutInCount})</span>
              <button
                type="button"
                onClick={() => toggleLock('v2')}
                className="text-[#6E707D] hover:text-white cursor-pointer"
              >
                {lockedTracks.v2 ? <Lock className="w-2.5 h-2.5 text-[#E6C42C]" /> : <Unlock className="w-2.5 h-2.5" />}
              </button>
            </div>

            {/* V1: Main Video */}
            <div
              style={{ height: heights.v1 }}
              className="shrink-0 px-1.5 border-b border-[#111216] flex items-center justify-between gap-1 bg-[#1C1E26]"
            >
              <span className="text-[9.5px] font-mono font-bold px-1 rounded-[2px] bg-[#E44859] text-white">
                V1
              </span>
              <span className="text-[10px] font-medium text-[#E8E9ED] truncate flex-1">
                Video ({project.clips.length})
              </span>
              <button
                type="button"
                onClick={onToggleVideoTrack}
                title={showVideoTrack ? 'Hide Video track' : 'Show Video track'}
                className="text-[#C8CAD4] hover:text-white cursor-pointer"
              >
                {showVideoTrack ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3 text-[#E44859]" />}
              </button>
              <button
                type="button"
                onClick={() => toggleLock('v1')}
                className="text-[#6E707D] hover:text-white cursor-pointer"
              >
                {lockedTracks.v1 ? <Lock className="w-2.5 h-2.5 text-[#E6C42C]" /> : <Unlock className="w-2.5 h-2.5" />}
              </button>
            </div>

            {/* A1: Master Music Audio */}
            <div
              style={{ height: heights.a1 }}
              className="shrink-0 px-1.5 border-b border-[#23252E] flex items-center justify-between gap-1 bg-[#161E19]"
            >
              <span className="text-[9.5px] font-mono font-semibold px-1 rounded-[2px] bg-[#2D7A4D] text-[#D1FAE5]">
                A1
              </span>
              <span className="text-[9.5px] text-[#A7D7BA] truncate flex-1">Music</span>
              <button
                type="button"
                onClick={() => onToggleSolo('a1')}
                className={`w-3.5 h-3.5 rounded-[2px] text-[8.5px] font-bold flex items-center justify-center cursor-pointer ${
                  soloTrack === 'a1' ? 'bg-[#D99B26] text-[#111216]' : 'text-[#869B8E] hover:text-white'
                }`}
              >
                S
              </button>
              <button
                type="button"
                onClick={onToggleA1Mute}
                className={`w-3.5 h-3.5 rounded-[2px] text-[8.5px] font-bold flex items-center justify-center cursor-pointer ${
                  a1EffMuted ? 'bg-[#E44859] text-white' : 'text-[#869B8E] hover:text-white'
                }`}
              >
                M
              </button>
            </div>

            {/* A2: Clip Source Audio */}
            <div
              style={{ height: heights.a2 }}
              className="shrink-0 px-1.5 border-b border-[#23252E] flex items-center justify-between gap-1 bg-[#16191D]"
            >
              <span className="text-[9px] font-mono font-semibold px-1 rounded-[2px] bg-[#4DA8C7]/25 text-[#7DD3FC]">
                A2
              </span>
              <span className="text-[9px] text-[#92949F] truncate flex-1">Clips</span>
              <button
                type="button"
                onClick={() => onToggleSolo('a2')}
                className={`w-3.5 h-3.5 rounded-[2px] text-[8.5px] font-bold flex items-center justify-center cursor-pointer ${
                  soloTrack === 'a2' ? 'bg-[#D99B26] text-[#111216]' : 'text-[#7C7E8B] hover:text-white'
                }`}
              >
                S
              </button>
              <button
                type="button"
                onClick={onToggleA2Mute}
                className={`w-3.5 h-3.5 rounded-[2px] text-[8.5px] font-bold flex items-center justify-center cursor-pointer ${
                  a2EffMuted ? 'bg-[#E44859] text-white' : 'text-[#7C7E8B] hover:text-white'
                }`}
              >
                M
              </button>
            </div>

            {/* A3: Transition SFX */}
            <div
              style={{ height: heights.a3 }}
              className="shrink-0 px-1.5 border-b border-[#111216] flex items-center justify-between gap-1 bg-[#17181E]"
            >
              <span className="text-[9px] font-mono font-semibold px-1 rounded-[2px] bg-[#9B73E8]/20 text-[#C4B5FD]">
                A3
              </span>
              <span className="text-[9px] text-[#92949F] truncate flex-1">SFX</span>
              <button
                type="button"
                onClick={() => onToggleSolo('a3')}
                className={`w-3.5 h-3.5 rounded-[2px] text-[8.5px] font-bold flex items-center justify-center cursor-pointer ${
                  soloTrack === 'a3' ? 'bg-[#D99B26] text-[#111216]' : 'text-[#7C7E8B] hover:text-white'
                }`}
              >
                S
              </button>
              <button
                type="button"
                onClick={onToggleA3Mute}
                className={`w-3.5 h-3.5 rounded-[2px] text-[8.5px] font-bold flex items-center justify-center cursor-pointer ${
                  a3EffMuted ? 'bg-[#E44859] text-white' : 'text-[#7C7E8B] hover:text-white'
                }`}
              >
                M
              </button>
            </div>
          </div>
        </div>

        {/* Horizontally Scrollable Tracks Area */}
        <div
          ref={scrollerRef}
          className="flex-1 min-w-0 overflow-x-auto overflow-y-hidden bg-[#121318] relative"
        >
          <div
            ref={tracksRef}
            style={{ width: trackWidthPx }}
            className={`relative h-full flex flex-col ${dragOverTrack ? 'ring-1 ring-inset ring-[#E44859]' : ''}`}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('application/x-kineticut-media')) {
                e.preventDefault();
                setDragOverTrack(true);
              }
            }}
            onDragLeave={() => setDragOverTrack(false)}
            onDrop={(e) => {
              setDragOverTrack(false);
              const assetId = e.dataTransfer.getData('application/x-kineticut-media');
              if (assetId) {
                e.preventDefault();
                onDropMediaAsset(assetId);
              }
            }}
          >
            {/* Time Ruler */}
            <div
              className="h-[22px] shrink-0 bg-[#181920] border-b border-[#252730] relative cursor-ew-resize"
              onPointerDown={(e) => {
                isScrubbingRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                scrubFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (isScrubbingRef.current) scrubFromClientX(e.clientX);
              }}
              onPointerUp={() => {
                isScrubbingRef.current = false;
              }}
              onPointerCancel={() => {
                isScrubbingRef.current = false;
              }}
            >
              {rulerTicks.map((s) => {
                const leftPct = (s / safeDur) * 100;
                return (
                  <div
                    key={s}
                    style={{ left: `${leftPct}%` }}
                    className="absolute top-0 bottom-0 flex flex-col justify-between pointer-events-none"
                  >
                    <span className="pl-1 pt-0.5 text-[9px] font-mono tabular-nums text-[#7C7E8B] whitespace-nowrap">
                      {fmtTimecode(s, fps).slice(3)}
                    </span>
                    <div className="w-px h-1.5 bg-[#3A3D4A]" />
                  </div>
                );
              })}
            </div>

            {/* Tracks Stack */}
            <div className="flex-1 min-h-0 flex flex-col relative">
              {/* V3: Text Overlays (reposition & trim start/end directly along timeline) */}
              <div
                style={{ height: heights.v3 }}
                className={`shrink-0 border-b border-[#21232B] relative ${
                  !showTextTrack ? 'opacity-35' : ''
                }`}
              >
                {project.texts.map((ov) => {
                  const anchor = timings[Math.min(timings.length - 1, Math.max(0, ov.clipIndex))];
                  if (!anchor) return null;
                  const CANONICAL_FPS = 30;
                  const tStart =
                    typeof ov.startFrame === 'number' && Number.isFinite(ov.startFrame)
                      ? Math.max(0, ov.startFrame / CANONICAL_FPS)
                      : anchor.start + Math.max(0, ov.delayIn || 0);
                  const rawEnd =
                    typeof ov.endFrame === 'number' && Number.isFinite(ov.endFrame)
                      ? ov.endFrame / CANONICAL_FPS
                      : anchor.end - Math.max(0, ov.tailPad || 0);
                  const tEnd = Math.max(tStart + 0.15, rawEnd);
                  const leftPct = Math.max(0, Math.min(99.5, (tStart / safeDur) * 100));
                  const widthPct = Math.max(1.2, ((tEnd - tStart) / safeDur) * 100);
                  const isSel = selectedTextId === ov.id;
                  const isDraggingThis = activeTextDrag?.textId === ov.id;

                  const beginTextDrag = (
                    e: React.MouseEvent,
                    mode: 'move' | 'trim_start' | 'trim_end'
                  ) => {
                    if (lockedTracks.v3) return;
                    e.stopPropagation();
                    e.preventDefault();
                    textDragRef.current = {
                      textId: ov.id,
                      mode,
                      startX: e.clientX,
                      origStart: tStart,
                      origEnd: tEnd,
                      lastStart: tStart,
                      lastEnd: tEnd,
                      moved: false,
                    };
                    setActiveTextDrag({ textId: ov.id, mode, start: tStart, end: tEnd });
                  };

                  return (
                    <div
                      key={ov.id}
                      onMouseDown={(e) => beginTextDrag(e, 'move')}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (textDragJustEndedRef.current) return;
                        onSelectText(ov, tStart + 0.04);
                      }}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      title={`${ov.text} (${(tEnd - tStart).toFixed(2)}s) — drag to reposition, drag edges to trim`}
                      className={`group absolute top-[2px] bottom-[2px] px-2 rounded-[2px] border text-[9px] font-medium flex items-center gap-1 select-none ${
                        lockedTracks.v3 ? 'cursor-default' : isDraggingThis ? 'cursor-grabbing' : 'cursor-grab'
                      } ${
                        isDraggingThis
                          ? 'bg-[#7C3AED] border-white text-white z-30 shadow-md'
                          : isSel
                            ? 'bg-[#6D28D9] border-[#C4B5FD] text-white z-10'
                            : 'bg-[#3D2E5E] border-[#7C3AED]/60 text-[#DDD6FE] hover:bg-[#4C3875]'
                      }`}
                    >
                      {/* Left Trim Handle */}
                      {!lockedTracks.v3 && (
                        <div
                          title="Drag to trim text start"
                          onMouseDown={(e) => beginTextDrag(e, 'trim_start')}
                          className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize z-20 flex items-center justify-center rounded-l-[2px] hover:bg-[#E44859]"
                        >
                          <span
                            className={`w-[2px] h-2.5 rounded-full bg-white/80 transition-opacity ${
                              isSel || isDraggingThis ? 'opacity-90' : 'opacity-0 group-hover:opacity-80'
                            }`}
                          />
                        </div>
                      )}

                      <Type className="w-2.5 h-2.5 shrink-0 opacity-80 pointer-events-none" />
                      <span className="truncate pointer-events-none">{ov.text}</span>
                      {isDraggingThis && (
                        <span className="ml-auto font-mono tabular-nums text-[8.5px] bg-black/45 px-1 rounded-[1px] shrink-0 pointer-events-none">
                          {(tEnd - tStart).toFixed(2)}s
                        </span>
                      )}

                      {/* Right Trim Handle */}
                      {!lockedTracks.v3 && (
                        <div
                          title="Drag to trim text end"
                          onMouseDown={(e) => beginTextDrag(e, 'trim_end')}
                          className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize z-20 flex items-center justify-center rounded-r-[2px] hover:bg-[#E44859]"
                        >
                          <span
                            className={`w-[2px] h-2.5 rounded-full bg-white/80 transition-opacity ${
                              isSel || isDraggingThis ? 'opacity-90' : 'opacity-0 group-hover:opacity-80'
                            }`}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* V2: Cut-ins & AI Transition Bridges */}
              <div
                style={{ height: heights.v2 }}
                className="shrink-0 border-b border-[#21232B] relative bg-[#14151B]"
              >
                {timings.map((tm) => {
                  const hasAi = !!tm.clip.aiTransition?.enabled;
                  const hasCutIn = (tm.clip.cutInZoom || 1) > 1.04;
                  if (!hasAi && !hasCutIn) return null;
                  const start = hasAi ? Math.max(0, tm.start - (tm.overlap || 0.12) * 0.5) : tm.start;
                  const dur = hasAi ? Math.max(0.22, tm.clip.aiTransition!.duration) : tm.duration;
                  const leftPct = (start / safeDur) * 100;
                  const widthPct = Math.max(0.8, (dur / safeDur) * 100);
                  return (
                    <button
                      key={`v2_${tm.clip.id}`}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectClip(tm.index, start, hasAi ? 'transitions' : 'video');
                      }}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      title={
                        hasAi
                          ? `AI Transition: ${tm.clip.aiTransition?.name}`
                          : `Cut-In ${(tm.clip.cutInZoom || 1).toFixed(2)}×`
                      }
                      className={`absolute top-[2px] bottom-[2px] px-1 rounded-[2px] border text-[8.5px] font-medium truncate flex items-center gap-0.5 cursor-pointer ${
                        hasAi
                          ? 'bg-[#4C1D95]/85 border-[#9B73E8] text-[#EDE9FE]'
                          : 'bg-[#7F1D1D]/70 border-[#E44859]/80 text-[#FECACA]'
                      }`}
                    >
                      {hasAi ? (
                        <Sparkles className="w-2.5 h-2.5 shrink-0" />
                      ) : (
                        <Wand2 className="w-2.5 h-2.5 shrink-0" />
                      )}
                      <span className="truncate">
                        {hasAi ? tm.clip.aiTransition?.name : `${(tm.clip.cutInZoom || 1).toFixed(2)}×`}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* V1: Main Video Clips */}
              <div
                style={{ height: heights.v1 }}
                className={`shrink-0 border-b border-[#111216] relative bg-[#111216] ${
                  !showVideoTrack ? 'opacity-35' : ''
                }`}
              >
                {timings.map((tm) => {
                  const asset = media.find((m) => m.id === tm.clip.mediaId);
                  const leftPct = (tm.start / safeDur) * 100;
                  const widthPct = Math.max(0.8, (tm.duration / safeDur) * 100);
                  const isSel = selectedClipIdx === tm.index;
                  const isPlay = playingClipIdx === tm.index;
                  const isDragOver = dragOverClipIdx === tm.index && dragClipIdx !== tm.index;
                  const hasTrans = tm.index > 0 && (tm.clip.transitionIn !== 'cut' || tm.clip.aiTransition?.enabled);

                  return (
                    <div
                      key={tm.clip.id}
                      draggable={!lockedTracks.v1 && toolMode === 'select'}
                      onDragStart={(e) => {
                        if (lockedTracks.v1 || toolMode !== 'select') {
                          e.preventDefault();
                          return;
                        }
                        setDragClipIdx(tm.index);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragOver={(e) => {
                        if (
                          dragClipIdx !== null ||
                          dragTextId !== null ||
                          e.dataTransfer.types.includes('application/x-kineticut-media')
                        ) {
                          e.preventDefault();
                          setDragOverClipIdx(tm.index);
                        }
                      }}
                      onDragLeave={() => setDragOverClipIdx((cur) => (cur === tm.index ? null : cur))}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setDragOverClipIdx(null);
                        const assetId = e.dataTransfer.getData('application/x-kineticut-media');
                        if (assetId) {
                          onDropMediaAsset(assetId, tm.index);
                        } else if (dragTextId) {
                          onMoveTextToClip(dragTextId, tm.index);
                          setDragTextId(null);
                        } else if (dragClipIdx !== null && dragClipIdx !== tm.index) {
                          onReorderClip(dragClipIdx, tm.index);
                        }
                        setDragClipIdx(null);
                      }}
                      onDragEnd={() => {
                        setDragClipIdx(null);
                        setDragOverClipIdx(null);
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (toolMode === 'blade') {
                          onSeek(tm.start + tm.duration * 0.5);
                          onSplitAtPlayhead();
                        } else {
                          onSelectClip(tm.index, tm.start);
                        }
                      }}
                      style={{
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        backgroundImage: !tm.clip.blackCard && asset?.thumbnailUrl ? `url(${asset.thumbnailUrl})` : undefined,
                        backgroundSize: 'auto 100%',
                        backgroundRepeat: 'repeat-x',
                      }}
                      className={`group absolute top-[2px] bottom-[2px] rounded-[2px] overflow-hidden border transition-[border-color] ${
                        toolMode === 'blade' ? 'cursor-crosshair' : 'cursor-pointer'
                      } ${
                        tm.clip.blackCard
                          ? 'bg-[#09090C]'
                          : 'bg-[#2C4D63]'
                      } ${
                        isDragOver
                          ? 'border-[#F0B843] ring-1 ring-[#F0B843] z-20'
                          : isSel
                            ? 'border-[#E44859] ring-1 ring-[#E44859]/80 z-10'
                            : isPlay
                              ? 'border-[#7DD3FC]'
                              : 'border-[#3E586E] hover:border-[#6A8BA6]'
                      }`}
                    >
                      {/* Readability scrim */}
                      <div className="absolute inset-0 bg-gradient-to-b from-black/60 via-transparent to-black/70 pointer-events-none" />

                      {/* Transition indicator pill on left cut edge */}
                      {hasTrans && (
                        <div
                          title={`Transition: ${tm.clip.aiTransition?.enabled ? tm.clip.aiTransition.name : tm.clip.transitionIn}`}
                          className={`absolute left-0 top-0 bottom-0 w-[6px] pointer-events-none ${
                            tm.clip.aiTransition?.enabled ? 'bg-[#9B73E8]/90' : 'bg-[#E44859]/85'
                          }`}
                        />
                      )}

                      {/* Top Clip Label */}
                      <div className="relative z-[1] px-1.5 pt-0.5 flex items-center justify-between gap-1 text-[9.5px] font-medium text-white drop-shadow pointer-events-none">
                        <span className="truncate">
                          {tm.index + 1}. {tm.clip.label}
                        </span>
                        <span className="font-mono tabular-nums text-[8.5px] text-white/80 shrink-0">
                          {tm.duration.toFixed(2)}s
                        </span>
                      </div>

                      {/* Keyframe diamond markers */}
                      {showKeyframes && tm.clip.keyframes && (
                        <div className="absolute bottom-1 left-2 right-2 flex items-center justify-between pointer-events-none">
                          <Diamond className="w-2.5 h-2.5 fill-[#F0B843] text-[#111216]" />
                          <div className="flex-1 h-px bg-[#F0B843]/55 mx-0.5" />
                          <Diamond className="w-2.5 h-2.5 fill-[#F0B843] text-[#111216]" />
                        </div>
                      )}

                      {/* Left Trim Handle */}
                      {!lockedTracks.v1 && (
                        <div
                          title="Drag to trim clip start"
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            trimRef.current = {
                              clipIdx: tm.index,
                              edge: 'start',
                              startX: e.clientX,
                              origSourceStart: tm.clip.sourceStart,
                              origSourceEnd: tm.clip.sourceEnd,
                              speed: tm.clip.speed || 1,
                              maxMediaDur: asset?.duration || tm.clip.sourceEnd + 5,
                            };
                          }}
                          className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-transparent group-hover:bg-white/25 hover:!bg-[#E44859] z-20"
                        />
                      )}

                      {/* Right Trim Handle */}
                      {!lockedTracks.v1 && (
                        <div
                          title="Drag to trim clip end"
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            trimRef.current = {
                              clipIdx: tm.index,
                              edge: 'end',
                              startX: e.clientX,
                              origSourceStart: tm.clip.sourceStart,
                              origSourceEnd: tm.clip.sourceEnd,
                              speed: tm.clip.speed || 1,
                              maxMediaDur: asset?.duration || tm.clip.sourceEnd + 5,
                            };
                          }}
                          className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-transparent group-hover:bg-white/25 hover:!bg-[#E44859] z-20"
                        />
                      )}
                    </div>
                  );
                })}
              </div>

              {/* A1: Master Audio Track with Real Decoded Waveform */}
              <div
                style={{ height: heights.a1 }}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenAudioInspector();
                }}
                className={`shrink-0 border-b border-[#21232B] relative bg-[#121614] cursor-pointer ${
                  a1EffMuted ? 'opacity-40' : ''
                }`}
              >
                {audioAsset ? (
                  <div className="absolute inset-x-0 top-[2px] bottom-[2px] bg-[#214B33] border border-[#3D8359] rounded-[2px] overflow-hidden">
                    {/* Waveform Bars */}
                    <div className="absolute inset-0 flex items-center gap-[1px] px-0.5 pointer-events-none">
                      {audioPeaks.map((h, i) => (
                        <div
                          key={i}
                          style={{ height: `${Math.max(8, h * 0.86)}%` }}
                          className="flex-1 bg-[#52D180]/80 rounded-[0.5px]"
                        />
                      ))}
                    </div>

                    {/* Visual Fade-In / Fade-Out Slopes */}
                    {project.audio.fadeIn > 0.05 && (
                      <div
                        style={{ width: `${Math.min(35, (project.audio.fadeIn / safeDur) * 100)}%` }}
                        className="absolute left-0 top-0 bottom-0 bg-gradient-to-br from-black/75 via-black/25 to-transparent pointer-events-none border-r border-white/25"
                      />
                    )}
                    {project.audio.fadeOut > 0.05 && (
                      <div
                        style={{ width: `${Math.min(35, (project.audio.fadeOut / safeDur) * 100)}%` }}
                        className="absolute right-0 top-0 bottom-0 bg-gradient-to-bl from-black/75 via-black/25 to-transparent pointer-events-none border-l border-white/25"
                      />
                    )}

                    {/* Audio Clip Label */}
                    <div className="relative z-[1] px-1.5 pt-0.5 flex items-center justify-between text-[9px] font-medium text-[#DCFCE7] drop-shadow pointer-events-none">
                      <span className="truncate flex items-center gap-1">
                        <Music className="w-2.5 h-2.5 shrink-0" />
                        {audioAsset.displayName}
                      </span>
                      <span className="font-mono tabular-nums text-[8.5px] opacity-85 shrink-0">
                        @{fmtShortSec(project.audio.startOffset || 0)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="h-full flex items-center px-2 text-[9.5px] text-[#6E707D]">
                    No master audio — select a track from Sound Library or Media Pool
                  </div>
                )}
              </div>

              {/* A2: Unmuted Clip Audio */}
              <div
                style={{ height: heights.a2 }}
                className={`shrink-0 border-b border-[#21232B] relative bg-[#121419] ${
                  a2EffMuted ? 'opacity-35' : ''
                }`}
              >
                {a2Clips.map((tm) => {
                  const leftPct = (tm.start / safeDur) * 100;
                  const widthPct = Math.max(0.8, (tm.duration / safeDur) * 100);
                  return (
                    <div
                      key={`a2_${tm.clip.id}`}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectClip(tm.index, tm.start, 'audio');
                      }}
                      title={`Clip audio: ${tm.clip.label} (${Math.round((tm.clip.volume ?? 0.9) * 100)}%)`}
                      className="absolute top-[2px] bottom-[2px] bg-[#1F4B5C] border border-[#4DA8C7]/75 rounded-[1px] px-1 text-[8px] text-[#BAE6FD] truncate flex items-center cursor-pointer"
                    >
                      {tm.clip.label}
                    </div>
                  );
                })}
              </div>

              {/* A3: Transition SFX */}
              <div
                style={{ height: heights.a3 }}
                className={`shrink-0 border-b border-[#111216] relative bg-[#13141A] ${
                  a3EffMuted ? 'opacity-35' : ''
                }`}
              >
                {sfxClips.map((tm) => {
                  const sfx = tm.clip.aiTransition!.sfx;
                  const leftPct = Math.max(0, ((tm.start + (sfx.timingOffsetSec || 0)) / safeDur) * 100);
                  return (
                    <div
                      key={`a3_${tm.clip.id}`}
                      style={{ left: `${leftPct}%`, width: '2.2%', minWidth: 26 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectClip(tm.index, tm.start, 'transitions');
                      }}
                      title={`SFX: ${sfx.kind} (${Math.round(sfx.volume * 100)}%)`}
                      className="absolute top-[1px] bottom-[1px] bg-[#4C2B7A] border border-[#9B73E8]/80 rounded-[1px] px-1 text-[8px] font-mono text-[#EDE9FE] truncate flex items-center cursor-pointer"
                    >
                      {sfx.kind}
                    </div>
                  );
                })}
              </div>

              {/* Full-Height Playhead Needle */}
              <div
                style={{ left: `${playheadPct}%` }}
                className="absolute -top-[22px] bottom-0 w-px bg-[#E44859] z-30 pointer-events-none"
              >
                <div className="absolute top-0 -left-[5px] w-0 h-0 border-l-[5px] border-r-[5px] border-t-[7px] border-l-transparent border-r-transparent border-t-[#E44859]" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
