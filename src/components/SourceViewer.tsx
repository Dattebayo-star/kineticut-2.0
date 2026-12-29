import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  CornerDownRight,
  Film,
  Maximize2,
  Music,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { MediaAsset } from '../types';
import { fmtTimecode } from '../utils/timecode';

interface SourceViewerProps {
  asset: MediaAsset | null;
  allMedia: MediaAsset[];
  onSelectAsset: (asset: MediaAsset) => void;
  onInsertRange: (asset: MediaAsset, inSec: number, outSec: number) => void;
  onOverwriteSelectedClipRange: (asset: MediaAsset, inSec: number, outSec: number) => void;
  selectedClipLabel?: string;
  expanded?: boolean;
  onToggleExpand?: () => void;
}

export function SourceViewer({
  asset,
  allMedia,
  onSelectAsset,
  onInsertRange,
  onOverwriteSelectedClipRange,
  selectedClipLabel,
  expanded = false,
  onToggleExpand,
}: SourceViewerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [muted, setMuted] = useState(false);
  const [markIn, setMarkIn] = useState(0);
  const [markOut, setMarkOut] = useState(3);
  const [zoomMode, setZoomMode] = useState<'fit' | '100%'>('fit');

  const fps = asset?.fps && asset.fps > 0 ? Math.round(asset.fps) : 30;
  const effectiveDuration = Math.max(duration, asset?.duration || 0, 0.1);

  useEffect(() => {
    setPlaying(false);
    setCurTime(0);
    const d = Math.max(0.2, asset?.duration || 3);
    setDuration(asset?.duration || 0);
    setMarkIn(0);
    setMarkOut(Math.min(d, Number(Math.min(3, d).toFixed(2))));
  }, [asset?.id, asset?.duration]);

  const activeEl = asset?.type === 'audio' ? audioRef.current : videoRef.current;

  const seekTo = (t: number) => {
    const clamped = Math.max(0, Math.min(effectiveDuration, t));
    setCurTime(clamped);
    if (activeEl) {
      try {
        activeEl.currentTime = clamped;
      } catch {
        // ignore if not ready
      }
    }
  };

  const togglePlay = () => {
    if (!asset || asset.type === 'image' || !activeEl) return;
    if (activeEl.paused) {
      if (curTime >= markOut - 0.04 && markOut > markIn + 0.1) {
        seekTo(markIn);
      }
      activeEl.play().then(() => setPlaying(true)).catch(() => {});
    } else {
      activeEl.pause();
      setPlaying(false);
    }
  };

  const stepFrame = (dir: -1 | 1) => {
    if (!activeEl) return;
    activeEl.pause();
    setPlaying(false);
    seekTo(curTime + dir * (1 / fps));
  };

  const handleMarkIn = () => {
    const nextIn = Number(Math.min(curTime, Math.max(0, markOut - 0.2)).toFixed(2));
    setMarkIn(nextIn);
  };

  const handleMarkOut = () => {
    const nextOut = Number(Math.max(curTime, Math.min(effectiveDuration, markIn + 0.2)).toFixed(2));
    setMarkOut(nextOut);
  };

  const progressPct = Math.max(0, Math.min(100, (curTime / effectiveDuration) * 100));
  const inPct = Math.max(0, Math.min(100, (markIn / effectiveDuration) * 100));
  const outPct = Math.max(inPct, Math.min(100, (markOut / effectiveDuration) * 100));

  return (
    <div className="h-full flex flex-col bg-[#16171C] min-w-0 min-h-0 select-none">
      {/* Top Viewer Header (DaVinci Resolve Source strip) */}
      <div className="h-7 shrink-0 px-2 bg-[#1A1B22] border-b border-[#111216] flex items-center justify-between gap-2 text-[10.5px]">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => setZoomMode((z) => (z === 'fit' ? '100%' : 'fit'))}
            className="h-4 px-1 rounded-[2px] hover:bg-[#2A2C35] text-[#B8BAC4] font-mono text-[10px] shrink-0 cursor-pointer"
            title="Toggle viewer zoom"
          >
            {zoomMode === 'fit' ? 'Fit' : '100%'}
          </button>
          <span className="font-mono tabular-nums text-[#E8E9ED] text-[10.5px] shrink-0" title="Source Playhead">
            {fmtTimecode(curTime, fps)}
          </span>
        </div>

        {/* Source Asset Dropdown */}
        <select
          value={asset?.id || ''}
          onChange={(e) => {
            const found = allMedia.find((m) => m.id === e.target.value);
            if (found) onSelectAsset(found);
          }}
          aria-label="Select source asset"
          className="h-5 max-w-[180px] min-w-0 px-1.5 bg-transparent hover:bg-[#24262F] text-[#E8E9ED] font-medium text-[10.5px] rounded-[2px] focus:outline-none focus:bg-[#24262F] truncate cursor-pointer"
        >
          {allMedia.map((m) => (
            <option key={m.id} value={m.id} className="bg-[#191A20] text-[#E8E9ED]">
              {m.displayName}
            </option>
          ))}
        </select>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="font-mono tabular-nums text-[#92949F] text-[10px] hidden xl:inline">
            {asset?.width && asset?.height ? `${asset.width}×${asset.height}` : asset?.type === 'audio' ? 'Audio' : ''}
          </span>
          <span className="font-mono tabular-nums text-[#B8BAC4] text-[10.5px]" title="Source Duration">
            {fmtTimecode(effectiveDuration, fps)}
          </span>
          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              title={expanded ? 'Return to Dual View' : 'Expand Source Viewer'}
              className={`w-5 h-5 rounded-[2px] flex items-center justify-center cursor-pointer ${
                expanded ? 'bg-[#E44859] text-white' : 'text-[#92949F] hover:text-white hover:bg-[#2A2C35]'
              }`}
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Media Viewport */}
      <div className="flex-1 min-h-0 min-w-0 bg-[#0D0E12] flex items-center justify-center overflow-hidden p-1 relative">
        {!asset ? (
          <div className="flex flex-col items-center gap-1.5 text-[#6C6E7A] text-[11px]">
            <Film className="w-6 h-6 opacity-40" />
            <span>Select media from the Media Pool</span>
          </div>
        ) : asset.type === 'video' ? (
          <video
            key={asset.id}
            ref={videoRef}
            src={asset.proxyUrl || asset.url}
            muted={muted}
            playsInline
            preload="metadata"
            onClick={togglePlay}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration || asset.duration || 0;
              setDuration(d);
              setMarkOut((prev) => (prev > d ? Number(Math.max(0.2, d).toFixed(2)) : prev));
            }}
            onTimeUpdate={(e) => {
              const t = e.currentTarget.currentTime || 0;
              setCurTime(t);
              if (loop && t >= markOut && markOut > markIn + 0.15) {
                e.currentTarget.currentTime = markIn;
              }
            }}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => {
              if (loop && videoRef.current) {
                videoRef.current.currentTime = markIn;
                videoRef.current.play().catch(() => {});
              } else {
                setPlaying(false);
              }
            }}
            className={`cursor-pointer bg-black ${
              zoomMode === 'fit' ? 'max-w-full max-h-full w-auto h-auto object-contain' : 'w-full h-full object-cover'
            }`}
          />
        ) : asset.type === 'image' ? (
          <img
            src={asset.url}
            alt={asset.displayName}
            referrerPolicy="no-referrer"
            className="max-w-full max-h-full object-contain"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-3 bg-[#101A1F] p-4">
            <Music className="w-10 h-10 text-[#4DA8C7]" />
            <div className="text-[12px] font-medium text-[#E8E9ED] truncate max-w-full">{asset.displayName}</div>
            <audio
              key={asset.id}
              ref={audioRef}
              src={asset.url}
              muted={muted}
              preload="metadata"
              onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || asset.duration || 0)}
              onTimeUpdate={(e) => setCurTime(e.currentTarget.currentTime || 0)}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
            />
            <span className="font-mono text-[10.5px] text-[#4DA8C7]">
              In {fmtTimecode(markIn, fps)} · Out {fmtTimecode(markOut, fps)}
            </span>
          </div>
        )}

        {/* Source label subtle badge top-left on hover */}
        {asset && (
          <div className="absolute top-2 left-2 px-1.5 py-0.5 bg-black/70 text-[9px] font-mono text-[#D0D2DC] pointer-events-none">
            SOURCE · {fmtTimecode(markOut - markIn, fps)}
          </div>
        )}
      </div>

      {/* Scrub Rail with Visual In/Out Range Bracket */}
      <div className="h-5 shrink-0 px-2.5 bg-[#16171C] border-t border-[#22242C] flex items-center gap-2">
        <div className="relative flex-1 h-3 flex items-center">
          <div className="w-full h-[3px] bg-[#2C2E38] rounded-full overflow-hidden pointer-events-none">
            <div className="h-full bg-[#4DA8C7]/35" style={{ width: '100%' }} />
          </div>
          {/* In/Out marked range highlight */}
          <div
            className="absolute h-[5px] bg-[#E8E9ED]/45 border-l-2 border-r-2 border-[#F5C542] pointer-events-none"
            style={{ left: `${inPct}%`, width: `${Math.max(0.8, outPct - inPct)}%` }}
          />
          {/* Playhead thumb */}
          <div
            className="absolute w-1.5 h-3 bg-[#E8E9ED] border border-[#111216] -ml-[3px] pointer-events-none"
            style={{ left: `${progressPct}%` }}
          />
          <input
            type="range"
            aria-label="Source playhead position"
            min={0}
            max={effectiveDuration}
            step={1 / fps}
            value={Math.min(effectiveDuration, curTime)}
            onChange={(e) => seekTo(Number(e.target.value))}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </div>
      </div>

      {/* Bottom Source Transport Bar */}
      <div className="h-8 shrink-0 px-2 bg-[#1A1B22] border-t border-[#111216] flex items-center justify-between gap-1.5">
        {/* In/Out Mark Actions */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={handleMarkIn}
            title={`Mark In at current frame (${fmtTimecode(curTime, fps)})`}
            className="h-5 px-1.5 rounded-[2px] bg-[#22242B] hover:bg-[#323540] text-[10px] font-mono text-[#F5C542] cursor-pointer"
          >
            [I
          </button>
          <button
            type="button"
            onClick={handleMarkOut}
            title={`Mark Out at current frame (${fmtTimecode(curTime, fps)})`}
            className="h-5 px-1.5 rounded-[2px] bg-[#22242B] hover:bg-[#323540] text-[10px] font-mono text-[#F5C542] cursor-pointer"
          >
            O]
          </button>
          <button
            type="button"
            onClick={() => seekTo(markIn)}
            title="Jump to In point"
            className="w-5 h-5 rounded-[2px] hover:bg-[#2A2C35] text-[#92949F] hover:text-white flex items-center justify-center cursor-pointer"
          >
            <SkipBack className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => seekTo(markOut)}
            title="Jump to Out point"
            className="w-5 h-5 rounded-[2px] hover:bg-[#2A2C35] text-[#92949F] hover:text-white flex items-center justify-center cursor-pointer"
          >
            <SkipForward className="w-3 h-3" />
          </button>
        </div>

        {/* Center Transport */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => stepFrame(-1)}
            title="Step back 1 frame"
            className="w-6 h-5 rounded-[2px] hover:bg-[#2A2C35] text-[#B8BAC4] hover:text-white flex items-center justify-center cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={togglePlay}
            title="Play / Pause source"
            className={`w-6 h-5 rounded-[2px] flex items-center justify-center cursor-pointer ${
              playing ? 'bg-[#E44859] text-white' : 'bg-[#2A2C35] hover:bg-[#383B47] text-white'
            }`}
          >
            {playing ? <Pause className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={() => {
              if (activeEl) {
                activeEl.pause();
                setPlaying(false);
                seekTo(markIn);
              }
            }}
            title="Stop & return to In point"
            className="w-5 h-5 rounded-[2px] hover:bg-[#2A2C35] text-[#B8BAC4] hover:text-white flex items-center justify-center cursor-pointer"
          >
            <Square className="w-2.5 h-2.5 fill-current" />
          </button>
          <button
            type="button"
            onClick={() => stepFrame(1)}
            title="Step forward 1 frame"
            className="w-6 h-5 rounded-[2px] hover:bg-[#2A2C35] text-[#B8BAC4] hover:text-white flex items-center justify-center cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setLoop((l) => !l)}
            title="Loop In/Out range"
            className={`w-5 h-5 rounded-[2px] flex items-center justify-center cursor-pointer ${
              loop ? 'bg-[#343640] text-[#E44859]' : 'text-[#92949F] hover:text-white'
            }`}
          >
            <Repeat className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            title={muted ? 'Unmute source preview' : 'Mute source preview'}
            className="w-5 h-5 rounded-[2px] text-[#92949F] hover:text-white flex items-center justify-center cursor-pointer"
          >
            {muted ? <VolumeX className="w-3 h-3 text-[#E44859]" /> : <Volume2 className="w-3 h-3" />}
          </button>
        </div>

        {/* Send to Timeline */}
        <div className="flex items-center gap-1 shrink-0">
          {asset && asset.type === 'video' && (
            <>
              <button
                type="button"
                onClick={() => onInsertRange(asset, markIn, markOut)}
                title="Insert marked In/Out range into timeline"
                className="h-5 px-1.5 rounded-[2px] bg-[#262832] hover:bg-[#E44859] text-[#E8E9ED] hover:text-white text-[10px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <CornerDownRight className="w-2.5 h-2.5" />
                <span>Insert</span>
              </button>
              <button
                type="button"
                onClick={() => onOverwriteSelectedClipRange(asset, markIn, markOut)}
                title={`Replace source of "${selectedClipLabel || 'selected clip'}" with marked range`}
                className="h-5 px-1.5 rounded-[2px] bg-[#22242B] hover:bg-[#343640] text-[#B8BAC4] hover:text-white text-[10px] hidden sm:inline-flex items-center cursor-pointer whitespace-nowrap"
              >
                Replace
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
