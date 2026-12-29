import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  Columns2,
  Download,
  FileJson,
  Film,
  FolderOpen,
  LayoutGrid,
  ListOrdered,
  Loader2,
  Palette,
  Play,
  Redo2,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Undo2,
  Volume2,
  Wand2,
  X,
  Eye,
  BookOpen,
} from 'lucide-react';
import {
  computeTimelineTimings,
  type AITransitionSpec,
  type AudioMeterSnapshot,
  type ClipItem,
  type ColorGrade,
  type EffectNodeKind,
  type InspectorTab,
  type LeftBrowserTab,
  type MediaAsset,
  type ProjectData,
  type RenderStatus,
  type StylePresetId,
  type TextOverlay,
  type TextStyle,
  type TransitionBlueprintId,
  type TransitionKind,
  type TransitionSfxKind,
  type WorkspacePage,
} from './types';
import {
  DEFAULT_AVATAR_URL,
  DEFAULT_GRADE,
  GRADE_PRESETS,
  STYLE_PRESETS,
  buildDefaultProject,
  buildProjectForStyle,
  isReferenceAssetName,
} from './data/defaultProject';
import { renderTextOverlayPng } from './utils/textRenderer';
import { fmtBytes } from './utils/timecode';
import { LivePreviewStage } from './components/LivePreviewStage';
import { SourceViewer } from './components/SourceViewer';
import { MediaBrowserPanel } from './components/MediaBrowserPanel';
import { InspectorPanel } from './components/InspectorPanel';
import { TimelinePanel } from './components/TimelinePanel';
import { AudioMixerPanel } from './components/AudioMixerPanel';
import { ColorWorkspacePanel } from './components/ColorWorkspacePanel';
import { DeliverWorkspacePanel } from './components/DeliverWorkspacePanel';

const STORAGE_KEY = 'kineticut_v13_project';
const LAYOUT_STORAGE_KEY = 'kineticut_workspace_layout_v1';
const STYLE_OPTIONS = STYLE_PRESETS.map((s) => ({ id: s.id, label: s.label }));

interface WorkspaceLayoutState {
  workspacePage: WorkspacePage;
  leftBrowserTab: LeftBrowserTab;
  inspectorTab: InspectorTab;
  showLeftPanel: boolean;
  showInspector: boolean;
  showMixer: boolean;
  leftWidth: number;
  inspectorWidth: number;
  timelineHeight: number;
  mixerWidth: number;
  viewerMode: 'dual' | 'source' | 'program';
  trackHeight: 'compact' | 'normal' | 'tall';
  timelineZoom: number;
  snapEnabled: boolean;
  rippleEnabled: boolean;
  showKeyframes: boolean;
}

const DEFAULT_LAYOUT: WorkspaceLayoutState = {
  workspacePage: 'edit',
  leftBrowserTab: 'media_pool',
  inspectorTab: 'video',
  showLeftPanel: true,
  showInspector: true,
  showMixer: true,
  leftWidth: 268,
  inspectorWidth: 320,
  timelineHeight: 218,
  mixerWidth: 224,
  viewerMode: 'dual',
  trackHeight: 'normal',
  timelineZoom: 84,
  snapEnabled: true,
  rippleEnabled: false,
  showKeyframes: true,
};

const WORKSPACE_PAGES: Array<{ id: WorkspacePage; label: string; icon: typeof Film }> = [
  { id: 'media', label: 'Media', icon: FolderOpen },
  { id: 'cut', label: 'Cut', icon: Scissors },
  { id: 'edit', label: 'Edit', icon: LayoutGrid },
  { id: 'ai_studio', label: 'AI Studio', icon: Brain },
  { id: 'effects', label: 'Effects', icon: Sparkles },
  { id: 'color', label: 'Color', icon: Palette },
  { id: 'audio', label: 'Audio', icon: Volume2 },
  { id: 'deliver', label: 'Deliver', icon: Download },
];

function triggerDirectDownload(url: string, filename: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 1000);
}

async function fetchToTypedBlobUrl(
  url: string,
  expectedMime: string,
  onProgress?: (pct: number, loaded: number, total: number) => void
): Promise<string> {
  const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    throw new Error('Server returned HTML instead of media file — please re-render and try again.');
  }
  const total = Number(res.headers.get('content-length') || '0') || 0;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const copy = new Uint8Array(value.byteLength);
        copy.set(value);
        chunks.push(copy);
        loaded += value.byteLength;
        if (onProgress) {
          const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 50;
          onProgress(pct, loaded, total);
        }
      }
    }
    const blob = new Blob(chunks, { type: expectedMime });
    if (onProgress) onProgress(100, blob.size, blob.size);
    return URL.createObjectURL(blob);
  }
  const buf = await res.arrayBuffer();
  const blob = new Blob([buf], { type: expectedMime });
  if (onProgress) onProgress(100, blob.size, blob.size);
  return URL.createObjectURL(blob);
}

export default function App() {
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [project, setProject] = useState<ProjectData | null>(null);
  const [booting, setBooting] = useState(true);
  const [kbVersion, setKbVersion] = useState(0);

  // Persisted DaVinci-style Workspace Layout State
  const [layout, setLayout] = useState<WorkspaceLayoutState>(() => {
    try {
      const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (raw) return { ...DEFAULT_LAYOUT, ...JSON.parse(raw) };
    } catch {
      // ignore storage errors
    }
    return DEFAULT_LAYOUT;
  });

  const updateLayout = useCallback((patch: Partial<WorkspaceLayoutState>) => {
    setLayout((prev) => ({ ...prev, ...patch }));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // ignore quota
    }
  }, [layout]);

  const [selectedClipIdx, setSelectedClipIdx] = useState(0);
  const [selectedTextId, setSelectedTextId] = useState<string | null>(null);
  const [sourceMediaId, setSourceMediaId] = useState<string | null>(null);
  const [activeStyle, setActiveStyle] = useState<StylePresetId>('monster_trio');
  const [refModalOpen, setRefModalOpen] = useState(false);

  // Playback / Timeline / Track Controls
  const [toolMode, setToolMode] = useState<'select' | 'blade'>('select');
  const [showVideoTrack, setShowVideoTrack] = useState(true);
  const [showTextTrack, setShowTextTrack] = useState(true);
  const [a2Volume, setA2Volume] = useState(0.9);
  const [a3Volume, setA3Volume] = useState(0.95);
  const [muteA2, setMuteA2] = useState(false);
  const [muteA3, setMuteA3] = useState(false);
  const [soloTrack, setSoloTrack] = useState<'a1' | 'a2' | 'a3' | null>(null);
  const [masterVolume, setMasterVolume] = useState(1.0);
  const [masterMuted, setMasterMuted] = useState(false);
  const [meters, setMeters] = useState<AudioMeterSnapshot>({
    a1L: 0,
    a1R: 0,
    a2L: 0,
    a2R: 0,
    a3L: 0,
    a3R: 0,
    masterL: 0,
    masterR: 0,
  });

  const [renderState, setRenderState] = useState<RenderStatus | null>(null);
  const [isRendering, setIsRendering] = useState(false);
  const [previewMode, setPreviewMode] = useState<'live' | 'mp4'>('live');
  const [seekTarget, setSeekTarget] = useState<{ time: number; seq: number; autoPlay?: boolean } | null>(null);
  const [bypassTransitionClipId, setBypassTransitionClipId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [playingClipIdx, setPlayingClipIdx] = useState(0);
  const [dirty, setDirty] = useState(false);

  // Export & Delivery
  const [exportOpen, setExportOpen] = useState(false);
  const [exportRes, setExportRes] = useState<'720p' | '1080p' | '4k'>('1080p');
  const [exportFps, setExportFps] = useState<30 | 60>(30);
  const [isExporting, setIsExporting] = useState(false);
  const [exportJob, setExportJob] = useState<RenderStatus | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadProg, setDownloadProg] = useState<{ pct: number; loaded: number; total: number } | null>(null);
  const [readyMp4Blob, setReadyMp4Blob] = useState<{ jobId: string; blobUrl: string; filename: string } | null>(null);

  // Media / AI Status
  const [uploading, setUploading] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [autoEditProgress, setAutoEditProgress] = useState(0);
  const [autoEditStage, setAutoEditStage] = useState('');
  const [autoEditElapsed, setAutoEditElapsed] = useState(0);
  const [autoEditDone, setAutoEditDone] = useState<{
    clips: number;
    aiTransitions: number;
    effects: number;
    texts: number;
    bpm: number | null;
    elapsedSec: number;
  } | null>(null);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [selectedVideoIds, setSelectedVideoIds] = useState<string[]>([]);
  const [customLyrics, setCustomLyrics] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  // Resizing state
  const [activeSplitter, setActiveSplitter] = useState<'left' | 'inspector' | 'timeline' | 'mixer' | null>(null);
  const resizeRef = useRef<{
    kind: 'left' | 'inspector' | 'timeline' | 'mixer';
    startPos: number;
    origSize: number;
  } | null>(null);

  const mp4VideoRef = useRef<HTMLVideoElement | null>(null);
  const programCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const refVideo1Ref = useRef<HTMLVideoElement | null>(null);
  const refVideo2Ref = useRef<HTMLVideoElement | null>(null);
  const pollRef = useRef<number | null>(null);
  const mp4BlobUrlRef = useRef<string | null>(null);
  const undoStackRef = useRef<ProjectData[]>([]);
  const redoStackRef = useRef<ProjectData[]>([]);
  const lastHistoryPushMsRef = useRef(0);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 3800);
  }, []);

  const { items: timings, totalDuration } = useMemo(
    () => (project ? computeTimelineTimings(project.clips, exportFps) : { items: [], totalDuration: 0 }),
    [project, exportFps]
  );

  // Global Panel Splitter Resize Listener
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const r = resizeRef.current;
      if (!r) return;
      if (r.kind === 'left') {
        updateLayout({ leftWidth: Math.max(200, Math.min(460, r.origSize + (e.clientX - r.startPos))) });
      } else if (r.kind === 'inspector') {
        updateLayout({ inspectorWidth: Math.max(260, Math.min(540, r.origSize - (e.clientX - r.startPos))) });
      } else if (r.kind === 'timeline') {
        updateLayout({ timelineHeight: Math.max(150, Math.min(460, r.origSize - (e.clientY - r.startPos))) });
      } else if (r.kind === 'mixer') {
        updateLayout({ mixerWidth: Math.max(168, Math.min(340, r.origSize - (e.clientX - r.startPos))) });
      }
    };
    const onUp = () => {
      resizeRef.current = null;
      setActiveSplitter(null);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [updateLayout]);

  const startResize = (
    kind: 'left' | 'inspector' | 'timeline' | 'mixer',
    startPos: number,
    origSize: number
  ) => {
    resizeRef.current = { kind, startPos, origSize };
    setActiveSplitter(kind);
  };

  // Auto-buffer completed export MP4 into a local Blob URL
  useEffect(() => {
    const jobId = exportJob?.status === 'done' ? exportJob.id : null;
    const dlUrl = exportJob?.status === 'done' ? exportJob.downloadUrl || exportJob.deliverables?.finalMp4Url : null;
    const fname = exportJob?.outputName || 'final.mp4';
    if ((!exportOpen && layout.workspacePage !== 'deliver') || !jobId || !dlUrl) return;
    if (readyMp4Blob?.jobId === jobId) return;

    let cancelled = false;
    setDownloading(true);
    setDownloadProg({ pct: 0, loaded: 0, total: exportJob?.sizeBytes || 0 });
    fetchToTypedBlobUrl(dlUrl, 'video/mp4', (pct, loaded, total) => {
      if (!cancelled) setDownloadProg({ pct, loaded, total });
    })
      .then((blobUrl) => {
        if (cancelled) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        if (mp4BlobUrlRef.current) URL.revokeObjectURL(mp4BlobUrlRef.current);
        mp4BlobUrlRef.current = blobUrl;
        setReadyMp4Blob({ jobId, blobUrl, filename: fname });
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setDownloading(false);
          setDownloadProg(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    exportOpen,
    layout.workspacePage,
    exportJob?.id,
    exportJob?.status,
    exportJob?.downloadUrl,
    exportJob?.deliverables?.finalMp4Url,
    exportJob?.outputName,
    exportJob?.sizeBytes,
    readyMp4Blob?.jobId,
  ]);

  useEffect(() => {
    return () => {
      if (mp4BlobUrlRef.current) URL.revokeObjectURL(mp4BlobUrlRef.current);
    };
  }, []);

  // Persist project
  useEffect(() => {
    if (!project) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    } catch {
      // ignore storage quota errors
    }
  }, [project]);

  // Boot media library & restore or create default project
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/media');
        if (!res.ok) throw new Error('Failed to load media library');
        const data = (await res.json()) as { media: MediaAsset[] };
        if (cancelled) return;
        setMedia(data.media);

        const validIds = new Set(data.media.map((m) => m.id));
        let restored: ProjectData | null = null;
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          if (raw) {
            const parsed = JSON.parse(raw) as ProjectData;
            const validClips = (parsed.clips || []).filter((c) => validIds.has(c.mediaId));
            if (validClips.length > 0) {
              restored = {
                ...parsed,
                clips: validClips,
                grade: { ...DEFAULT_GRADE, ...(parsed.grade || {}) },
                avatarUrl: parsed.avatarUrl || DEFAULT_AVATAR_URL,
                audio: {
                  ...parsed.audio,
                  mediaId:
                    parsed.audio?.mediaId && validIds.has(parsed.audio.mediaId)
                      ? parsed.audio.mediaId
                      : data.media.find((m) => m.type === 'audio')?.id || null,
                },
              };
            }
          }
        } catch {
          restored = null;
        }

        const initial = restored || buildDefaultProject(data.media);
        setProject(initial);
        if (initial.texts[0]) setSelectedTextId(initial.texts[0].id);
        const firstVideo =
          data.media.find((m) => m.id === initial.clips[0]?.mediaId) ||
          data.media.find((m) => m.type === 'video' && !isReferenceAssetName(m.name)) ||
          data.media[0] ||
          null;
        if (firstVideo) setSourceMediaId(firstVideo.id);
      } catch (err) {
        showNotice(err instanceof Error ? err.message : 'Failed to load studio');
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
      if (pollRef.current) window.clearTimeout(pollRef.current);
    };
  }, [showNotice]);

  // Core FFmpeg Render Helper
  const startRender = useCallback(
    async (
      proj: ProjectData,
      resolution: '720p' | '1080p' | '4k',
      fps: 30 | 60,
      onProgress: (st: RenderStatus) => void
    ): Promise<RenderStatus> => {
      const dims = { w: 1280, h: 720 };
      const { items: tItems, totalDuration: dur } = computeTimelineTimings(proj.clips, fps);
      const captionPlates = await Promise.all(
        proj.texts.map(async (ov, index) => {
          const isSplitEcho = ov.style === 'echo_serif' && ov.echoBack !== false && ov.behindSubject !== false;
          if (isSplitEcho) {
            const [echoPng, fgPng] = await Promise.all([
              renderTextOverlayPng(ov, dims.w, dims.h, proj.avatarUrl || DEFAULT_AVATAR_URL, 'echo_only'),
              renderTextOverlayPng(ov, dims.w, dims.h, proj.avatarUrl || DEFAULT_AVATAR_URL, 'fg_only'),
            ]);
            return { index, pngDataUrl: echoPng, fgPngDataUrl: fgPng };
          }
          const resolvedOv = ov.style === 'bg_giant_name' && ov.behindSubject === undefined
            ? { ...ov, behindSubject: true }
            : ov;
          return {
            index,
            pngDataUrl: await renderTextOverlayPng(resolvedOv, dims.w, dims.h, proj.avatarUrl || DEFAULT_AVATAR_URL),
          };
        })
      );

      let outroPlate: { pngDataUrl: string; startTime: number; endTime: number } | null = null;
      const outroIdx = proj.texts.findIndex((ov) => ov.style === 'outro_card');
      if (outroIdx >= 0) {
        const outroOv = proj.texts[outroIdx];
        const anchor = tItems[Math.min(tItems.length - 1, Math.max(0, outroOv.clipIndex))];
        if (anchor && captionPlates[outroIdx]) {
          const startTime = Math.max(0, anchor.start + (outroOv.delayIn || 0.14));
          const endTime = Math.min(dur, Math.max(startTime + 0.4, anchor.end));
          outroPlate = { pngDataUrl: captionPlates[outroIdx].pngDataUrl, startTime, endTime };
        }
      }

      const res = await fetch('/api/render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clips: proj.clips,
          texts: proj.texts,
          captionPlates,
          outroPlate,
          shotList: proj.shotList || [],
          bpm: proj.analysis?.bpm || 112,
          audio: proj.audio,
          grade: proj.grade,
          resolution,
          fps,
          projectName: proj.name,
        }),
      });
      const rawText = await res.text();
      let started: { jobId?: string; error?: string } = {};
      try {
        started = JSON.parse(rawText);
      } catch {
        throw new Error(`Render request failed (${res.status})`);
      }
      if (!res.ok || !started.jobId) {
        throw new Error(started.error || `Failed to start render (${res.status})`);
      }

      const jobId = started.jobId;
      return new Promise<RenderStatus>((resolve, reject) => {
        let consecutiveErrors = 0;
        const poll = async () => {
          try {
            const sr = await fetch(`/api/render/${jobId}`, { cache: 'no-store' });
            if (!sr.ok) {
              consecutiveErrors++;
              if (sr.status === 404 && consecutiveErrors >= 3) {
                reject(new Error('Render session expired — please retry export.'));
                return;
              }
              if (consecutiveErrors >= 6) {
                reject(new Error(`Server unavailable during render (${sr.status})`));
                return;
              }
              pollRef.current = window.setTimeout(poll, 1000);
              return;
            }
            const st = (await sr.json()) as RenderStatus;
            consecutiveErrors = 0;
            if (st && st.status) onProgress(st);
            if (st.status === 'done') resolve(st);
            else if (st.status === 'error') reject(new Error(st.error || 'Render failed'));
            else pollRef.current = window.setTimeout(poll, 500);
          } catch (e) {
            consecutiveErrors++;
            if (consecutiveErrors >= 6) {
              reject(e instanceof Error ? e : new Error('Lost connection to render server'));
              return;
            }
            pollRef.current = window.setTimeout(poll, 1000);
          }
        };
        poll();
      });
    },
    []
  );

  const handleRenderPreview = useCallback(async () => {
    if (!project || project.clips.length === 0 || isRendering) return;
    setIsRendering(true);
    setDirty(false);
    setRenderState({
      id: 'pending',
      status: 'running',
      progress: 2,
      stage: 'Preparing text plates...',
      duration: totalDuration,
      width: 1280,
      height: 720,
      fps: 30,
    });
    try {
      const done = await startRender(project, '720p', 30, (st) => setRenderState(st));
      setRenderState(done);
      setPreviewMode('mp4');
      showNotice('Rendered MP4 ready — switched Program Viewer to MP4 mode');
    } catch (err) {
      setRenderState(null);
      showNotice(err instanceof Error ? err.message : 'Render failed');
    } finally {
      setIsRendering(false);
    }
  }, [project, isRendering, startRender, totalDuration, showNotice]);

  const handleExport = async () => {
    if (!project || isExporting) return;
    if (project.clips.length === 0) {
      showNotice('Add at least one clip before exporting');
      return;
    }
    const w = exportRes === '4k' ? 3840 : exportRes === '1080p' ? 1920 : 1280;
    const h = exportRes === '4k' ? 2160 : exportRes === '1080p' ? 1080 : 720;
    setReadyMp4Blob(null);
    setIsExporting(true);
    setExportJob({
      id: 'exp',
      status: 'running',
      progress: 2,
      stage: `Preparing ${exportRes} ${exportFps}fps export...`,
      duration: totalDuration,
      width: w,
      height: h,
      fps: exportFps,
    });
    try {
      const done = await startRender(project, exportRes, exportFps, (st) => setExportJob(st));
      setExportJob(done);
      setRenderState(done);
      setDirty(false);
      showNotice(`Export ready (${exportRes} ${exportFps}fps)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export failed';
      setExportJob({
        id: 'exp_err',
        status: 'error',
        progress: 0,
        stage: 'Export failed',
        duration: totalDuration,
        width: w,
        height: h,
        fps: exportFps,
        error: msg,
      });
      showNotice(msg);
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownload = async (url?: string, filename?: string, mime = 'video/mp4') => {
    if (!url || !filename) return;
    if (mime === 'video/mp4' && readyMp4Blob && readyMp4Blob.jobId === exportJob?.id) {
      triggerDirectDownload(readyMp4Blob.blobUrl, filename);
      showNotice(`Saved ${filename}`);
      return;
    }
    setDownloading(true);
    setDownloadProg({ pct: 0, loaded: 0, total: 0 });
    try {
      const blobUrl = await fetchToTypedBlobUrl(url, mime, (pct, loaded, total) => {
        setDownloadProg({ pct, loaded, total });
      });
      if (mime === 'video/mp4' && exportJob?.id) {
        if (mp4BlobUrlRef.current) URL.revokeObjectURL(mp4BlobUrlRef.current);
        mp4BlobUrlRef.current = blobUrl;
        setReadyMp4Blob({ jobId: exportJob.id, blobUrl, filename });
      }
      triggerDirectDownload(blobUrl, filename);
      showNotice(`Saved ${filename}`);
      if (mime !== 'video/mp4') window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloading(false);
      setDownloadProg(null);
    }
  };

  const updateProject = useCallback((fn: (p: ProjectData) => ProjectData, skipHistory = false) => {
    setProject((prev) => {
      if (!prev) return prev;
      const next = fn(prev);
      if (next === prev) return prev;
      if (!skipHistory) {
        const now = Date.now();
        if (now - lastHistoryPushMsRef.current > 400 || undoStackRef.current.length === 0) {
          undoStackRef.current = [...undoStackRef.current.slice(-39), prev];
          lastHistoryPushMsRef.current = now;
        }
        redoStackRef.current = [];
        setCanUndo(undoStackRef.current.length > 0);
        setCanRedo(false);
      }
      return next;
    });
    setDirty(true);
    setPreviewMode((cur) => (cur === 'mp4' ? 'live' : cur));
  }, []);

  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return;
    const prevSnapshot = stack[stack.length - 1];
    undoStackRef.current = stack.slice(0, -1);
    setProject((cur) => {
      if (cur) redoStackRef.current = [...redoStackRef.current.slice(-39), cur];
      return prevSnapshot;
    });
    setCanUndo(undoStackRef.current.length > 0);
    setCanRedo(true);
    setDirty(true);
    showNotice('Undid last change');
  }, [showNotice]);

  const handleRedo = useCallback(() => {
    const stack = redoStackRef.current;
    if (stack.length === 0) return;
    const nextSnapshot = stack[stack.length - 1];
    redoStackRef.current = stack.slice(0, -1);
    setProject((cur) => {
      if (cur) undoStackRef.current = [...undoStackRef.current.slice(-39), cur];
      return nextSnapshot;
    });
    setCanUndo(true);
    setCanRedo(redoStackRef.current.length > 0);
    setDirty(true);
    showNotice('Redid change');
  }, [showNotice]);

  const updateClip = useCallback(
    (idx: number, patch: Partial<ClipItem>, skipHistory = false) => {
      updateProject(
        (p) => ({
          ...p,
          clips: p.clips.map((c, i) => (i === idx ? { ...c, ...patch } : c)),
        }),
        skipHistory
      );
    },
    [updateProject]
  );

  const reorderClip = useCallback(
    (fromIdx: number, toIdx: number) => {
      if (fromIdx === toIdx) return;
      updateProject((p) => {
        if (fromIdx < 0 || fromIdx >= p.clips.length || toIdx < 0 || toIdx >= p.clips.length) return p;
        const arr = [...p.clips];
        const [item] = arr.splice(fromIdx, 1);
        arr.splice(toIdx, 0, item);
        const remapIdx = (ci: number) => {
          if (ci === fromIdx) return toIdx;
          if (fromIdx < toIdx && ci > fromIdx && ci <= toIdx) return ci - 1;
          if (fromIdx > toIdx && ci >= toIdx && ci < fromIdx) return ci + 1;
          return ci;
        };
        return {
          ...p,
          clips: arr,
          texts: p.texts.map((t) => ({
            ...t,
            clipIndex: remapIdx(t.clipIndex),
            startFrame: undefined,
            endFrame: undefined,
          })),
        };
      });
      setSelectedClipIdx(toIdx);
    },
    [updateProject]
  );

  const moveClip = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (!project || nextIdx < 0 || nextIdx >= project.clips.length) return;
    reorderClip(idx, nextIdx);
  };

  const duplicateClip = (idx: number) => {
    updateProject((p) => {
      const c = p.clips[idx];
      if (!c) return p;
      const copy: ClipItem = {
        ...c,
        id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        nodes: c.nodes ? c.nodes.map((n) => ({ ...n, id: `n_${Date.now()}_${n.kind}` })) : [],
      };
      const arr = [...p.clips];
      arr.splice(idx + 1, 0, copy);
      return {
        ...p,
        clips: arr,
        texts: p.texts.map((t) => (t.clipIndex > idx ? { ...t, clipIndex: t.clipIndex + 1 } : t)),
      };
    });
    setSelectedClipIdx(idx + 1);
  };

  const deleteClip = useCallback(
    (idx: number) => {
      updateProject((p) => {
        if (p.clips.length <= 1) return p;
        const nextClips = p.clips.filter((_, i) => i !== idx);
        const nextTexts = p.texts
          .filter((t) => t.clipIndex !== idx)
          .map((t) => (t.clipIndex > idx ? { ...t, clipIndex: t.clipIndex - 1 } : t));
        return { ...p, clips: nextClips, texts: nextTexts };
      });
      setSelectedClipIdx((cur) => Math.max(0, Math.min(cur, (project?.clips.length || 2) - 2)));
    },
    [project?.clips.length, updateProject]
  );

  const splitClipAtPlayhead = useCallback(() => {
    if (!project || timings.length === 0) return;
    let targetTiming = timings.find((t) => currentTime > t.start + 0.1 && currentTime < t.end - 0.1);
    let localFrac = 0.5;
    if (targetTiming) {
      localFrac = Math.max(0.18, Math.min(0.82, (currentTime - targetTiming.start) / Math.max(0.2, targetTiming.duration)));
    } else {
      targetTiming = timings[selectedClipIdx] || timings[0];
    }
    if (!targetTiming) return;
    const c = targetTiming.clip;
    const span = c.sourceEnd - c.sourceStart;
    if (span < 0.34) {
      showNotice('Clip is too short to split further (min 0.17s per half)');
      return;
    }
    const midSrc = Number((c.sourceStart + span * localFrac).toFixed(3));
    const idx = targetTiming.index;
    const leftClip: ClipItem = { ...c, sourceEnd: midSrc };
    const rightClip: ClipItem = {
      ...c,
      id: `clip_${Date.now()}_split`,
      label: `${c.label} (B)`,
      sourceStart: midSrc,
      transitionIn: 'cut',
      transitionDuration: 0.12,
      nodes: c.nodes ? c.nodes.map((n) => ({ ...n, id: `n_${Date.now()}_${n.kind}` })) : [],
    };
    updateProject((p) => {
      const arr = [...p.clips];
      arr.splice(idx, 1, leftClip, rightClip);
      return {
        ...p,
        clips: arr,
        texts: p.texts.map((t) => (t.clipIndex > idx ? { ...t, clipIndex: t.clipIndex + 1 } : t)),
      };
    });
    setSelectedClipIdx(idx + 1);
    showNotice(`Split Clip #${idx + 1} at ${midSrc.toFixed(2)}s`);
  }, [project, timings, currentTime, selectedClipIdx, updateProject, showNotice]);

  const insertCutInAfter = (idx: number) => {
    if (!project) return;
    const refClip = project.clips[idx] || project.clips[0];
    const fallbackVid = media.find((m) => m.type === 'video' && !isReferenceAssetName(m.name));
    const mediaId = refClip && !refClip.blackCard ? refClip.mediaId : fallbackVid?.id;
    if (!mediaId) {
      showNotice('Upload a video first to insert a cut-in');
      return;
    }
    const asset = media.find((m) => m.id === mediaId);
    const maxD = asset?.duration || 20;
    const startSrc = Math.min(Math.max(0, maxD - 0.5), refClip && !refClip.blackCard ? refClip.sourceEnd + 0.6 : 2.0);
    const endSrc = Math.min(maxD, Number((startSrc + 0.32).toFixed(3)));
    const cutIn: ClipItem = {
      id: `cutin_${Date.now()}`,
      mediaId,
      label: 'Eye Cut-In',
      phase: 'volley',
      shotType: 'closeup',
      sourceStart: Number(startSrc.toFixed(3)),
      sourceEnd: endSrc,
      speed: 1.12,
      velocityCurve: 'ramp_up',
      transitionIn: 'cut',
      transitionDuration: 0.09,
      shake: 0.8,
      cutInZoom: 1.34,
      cutoutMode: 'none',
      keyframes: { scaleStart: 1.34, scaleEnd: 1.0, curve: 'ease_out_exp' },
      nodes: [
        { id: `n_${Date.now()}_s`, kind: 'shake_rot', enabled: true, strength: 0.8 },
        { id: `n_${Date.now()}_z`, kind: 'zoom_kick', enabled: true, strength: 0.72 },
      ],
      brightnessLift: 0.04,
      muted: true,
      volume: 0,
    };
    updateProject((p) => {
      const arr = [...p.clips];
      arr.splice(idx + 1, 0, cutIn);
      return {
        ...p,
        clips: arr,
        texts: p.texts.map((t) => (t.clipIndex > idx ? { ...t, clipIndex: t.clipIndex + 1 } : t)),
      };
    });
    setSelectedClipIdx(idx + 1);
    updateLayout({ inspectorTab: 'video', showInspector: true });
    showNotice('Inserted 0.28s Cut-In');
  };

  const insertBlackCardAfter = (idx: number) => {
    if (!project) return;
    const refClip = project.clips[idx] || project.clips[0];
    const fallbackVid = media.find((m) => m.type === 'video' && !isReferenceAssetName(m.name));
    const mediaId = refClip?.mediaId || fallbackVid?.id;
    if (!mediaId) return;
    const card: ClipItem = {
      id: `card_${Date.now()}`,
      mediaId,
      label: 'Black Title Card',
      phase: 'breather',
      shotType: 'wide',
      sourceStart: 0,
      sourceEnd: 0.8,
      speed: 1,
      velocityCurve: 'flat',
      transitionIn: 'cut',
      transitionDuration: 0.1,
      shake: 0,
      cutInZoom: 1,
      brightnessLift: 0,
      blackCard: true,
      muted: true,
      volume: 0,
    };
    const newTextId = `t_card_${Date.now()}`;
    const cardText: TextOverlay = {
      id: newTextId,
      clipIndex: idx + 1,
      text: 'ACT TITLE',
      subtext: 'SCENE BREAK',
      style: 'character_title',
      anim: 'pop',
      tone: 'white',
      positionY: 0.5,
      delayIn: 0.04,
      tailPad: 0.02,
    };
    updateProject((p) => {
      const arr = [...p.clips];
      arr.splice(idx + 1, 0, card);
      const shifted = p.texts.map((t) => (t.clipIndex > idx ? { ...t, clipIndex: t.clipIndex + 1 } : t));
      return { ...p, clips: arr, texts: [...shifted, cardText] };
    });
    setSelectedClipIdx(idx + 1);
    setSelectedTextId(newTextId);
    updateLayout({ inspectorTab: 'text', showInspector: true });
    showNotice('Inserted Black Title Card');
  };

  const addTextOnClip = (clipIdx: number) => {
    const id = `t_${Date.now()}`;
    const nt: TextOverlay = {
      id,
      clipIndex: clipIdx,
      text: 'NEW TEXT',
      style: 'thin_glow',
      anim: 'pop',
      tone: 'white',
      blendMode: 'screen',
      chromatic: true,
      positionX: 0.5,
      positionY: 0.5,
      delayIn: 0.08,
      tailPad: 0.04,
    };
    updateProject((p) => ({ ...p, texts: [...p.texts, nt] }));
    setSelectedTextId(id);
    updateLayout({ inspectorTab: 'text', showInspector: true });
    showNotice(`Added text overlay on Clip #${clipIdx + 1}`);
  };

  const duplicateText = (ov: TextOverlay) => {
    const id = `t_${Date.now()}`;
    const nextIdx = Math.min((project?.clips.length || 1) - 1, ov.clipIndex + 1);
    const copy: TextOverlay = { ...ov, id, clipIndex: nextIdx };
    updateProject((p) => ({ ...p, texts: [...p.texts, copy] }));
    setSelectedTextId(id);
    showNotice(`Duplicated text onto Clip #${nextIdx + 1}`);
  };

  const applyClipFxToAll = (idx: number) => {
    if (!project) return;
    const src = project.clips[idx];
    if (!src) return;
    updateProject((p) => ({
      ...p,
      clips: p.clips.map((c, i) =>
        i === idx || c.blackCard
          ? c
          : {
              ...c,
              transitionIn: i === 0 ? 'cut' : src.transitionIn,
              transitionDuration: src.transitionDuration,
              shake: src.shake,
              velocityCurve: src.velocityCurve,
              brightnessLift: src.brightnessLift,
              keyframes: src.keyframes ? { ...src.keyframes } : c.keyframes,
            }
      ),
    }));
    showNotice('Applied transition, velocity & shake style to all clips');
  };

  const quickClipFeedback = async (rating: 'approve' | 'reject', clip: ClipItem) => {
    try {
      const summary =
        rating === 'approve'
          ? `Liked "${clip.label}" (${clip.transitionIn}, ${(clip.cutInZoom || 1).toFixed(2)}x cut-in, ${clip.speed}x speed)`
          : `Avoid "${clip.label}" style (${clip.transitionIn}, ${clip.phase || 'volley'} phase, ${clip.speed}x speed)`;
      const lesson =
        rating === 'approve'
          ? `Repeat this ${clip.phase || 'volley'} craft choice: ${clip.transitionIn} transition with ${(clip.cutInZoom || 1).toFixed(2)}x zoom.`
          : `Avoid using ${clip.transitionIn} with ${clip.speed}x speed in ${clip.phase || 'volley'} sections like "${clip.label}".`;
      const res = await fetch('/api/brain/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rating,
          scope: clip.transitionIn !== 'cut' ? 'transition' : 'pacing',
          summary,
          lesson,
          clipLabel: clip.label,
        }),
      });
      if (res.ok) {
        setKbVersion((v) => v + 1);
        showNotice(
          rating === 'approve'
            ? `Saved positive preference for "${clip.label}"`
            : `Saved guardrail against "${clip.label}" style`
        );
      }
    } catch {
      showNotice('Could not save clip feedback');
    }
  };

  // Source Viewer Range Insertion / Replace
  const handleInsertFromSource = (asset: MediaAsset, inSec: number, outSec: number) => {
    if (asset.type === 'audio') {
      updateProject((p) => ({
        ...p,
        audio: { ...p.audio, mediaId: asset.id, startOffset: Number(inSec.toFixed(2)) },
      }));
      showNotice(`Loaded "${asset.displayName}" onto A1 at ${inSec.toFixed(2)}s`);
      return;
    }
    if (asset.type !== 'video') return;
    const safeIn = Math.max(0, inSec);
    const safeOut = Math.max(safeIn + 0.25, Math.min(asset.duration || safeIn + 3, outSec));
    const newClip: ClipItem = {
      id: `clip_${Date.now()}`,
      mediaId: asset.id,
      label: asset.displayName.slice(0, 18),
      phase: 'volley',
      shotType: 'action',
      sourceStart: Number(safeIn.toFixed(3)),
      sourceEnd: Number(safeOut.toFixed(3)),
      speed: 1,
      velocityCurve: 'flat',
      transitionIn: 'cut',
      transitionDuration: 0.14,
      shake: 0.4,
      cutInZoom: 1,
      brightnessLift: 0,
      muted: true,
      volume: 0.9,
    };
    const targetIdx = Math.min(project?.clips.length || 0, selectedClipIdx + 1);
    updateProject((p) => {
      const arr = [...p.clips];
      arr.splice(targetIdx, 0, newClip);
      return {
        ...p,
        clips: arr,
        texts: p.texts.map((t) => (t.clipIndex >= targetIdx ? { ...t, clipIndex: t.clipIndex + 1 } : t)),
      };
    });
    setSelectedClipIdx(targetIdx);
    showNotice(`Inserted "${newClip.label}" (${(safeOut - safeIn).toFixed(2)}s)`);
  };

  const handleOverwriteClipSource = (asset: MediaAsset, inSec: number, outSec: number) => {
    if (asset.type !== 'video' || !project) return;
    const safeIn = Math.max(0, inSec);
    const safeOut = Math.max(safeIn + 0.25, Math.min(asset.duration || safeIn + 3, outSec));
    updateClip(selectedClipIdx, {
      mediaId: asset.id,
      label: asset.displayName.slice(0, 18),
      sourceStart: Number(safeIn.toFixed(3)),
      sourceEnd: Number(safeOut.toFixed(3)),
      blackCard: false,
    });
    showNotice(`Replaced Clip #${selectedClipIdx + 1} with "${asset.displayName}"`);
  };

  const addClipFromMedia = (m: MediaAsset, insertAfterIdx?: number) => {
    if (m.type === 'audio') {
      updateProject((p) => ({ ...p, audio: { ...p.audio, mediaId: m.id, startOffset: 0 } }));
      showNotice(`Loaded audio "${m.displayName}"`);
      return;
    }
    if (m.type !== 'video') return;
    const newClip: ClipItem = {
      id: `clip_${Date.now()}`,
      mediaId: m.id,
      label: m.displayName.slice(0, 18),
      phase: 'volley',
      shotType: 'action',
      sourceStart: 0,
      sourceEnd: Math.min(m.duration || 3, 1.5),
      speed: 1,
      velocityCurve: 'flat',
      transitionIn: 'cut',
      transitionDuration: 0.14,
      shake: 0.45,
      cutInZoom: 1,
      brightnessLift: 0,
      muted: true,
      volume: 0.9,
    };
    const targetIdx = typeof insertAfterIdx === 'number' ? insertAfterIdx + 1 : project?.clips.length || 0;
    updateProject((p) => {
      const arr = [...p.clips];
      arr.splice(targetIdx, 0, newClip);
      return {
        ...p,
        clips: arr,
        texts: p.texts.map((t) => (t.clipIndex >= targetIdx ? { ...t, clipIndex: t.clipIndex + 1 } : t)),
      };
    });
    setSelectedClipIdx(targetIdx);
    showNotice(`Added "${newClip.label}" at Clip #${targetIdx + 1}`);
  };

  const handleAssignTransitionSfx = (sfx: TransitionSfxKind) => {
    if (!project) return;
    const clip = project.clips[selectedClipIdx];
    if (!clip) return;
    if (clip.aiTransition) {
      updateClip(selectedClipIdx, {
        aiTransition: {
          ...clip.aiTransition,
          sfx: { ...clip.aiTransition.sfx, kind: sfx },
        },
      });
      showNotice(`Assigned "${sfx}" SFX to Clip #${selectedClipIdx + 1}`);
    } else {
      showNotice(`Auditioned "${sfx}" — enable an AI transition on Clip #${selectedClipIdx + 1} to attach SFX`);
    }
  };

  const handleAddEffectNode = (kind: EffectNodeKind) => {
    if (!project) return;
    const clip = project.clips[selectedClipIdx];
    if (!clip) return;
    const existing = clip.nodes || [];
    if (existing.some((n) => n.kind === kind)) {
      updateClip(selectedClipIdx, {
        nodes: existing.map((n) => (n.kind === kind ? { ...n, enabled: true } : n)),
      });
    } else {
      updateClip(selectedClipIdx, {
        nodes: [...existing, { id: `n_${Date.now()}_${kind}`, kind, enabled: true, strength: 0.72 }],
      });
    }
    updateLayout({ inspectorTab: 'effects', showInspector: true });
    showNotice(`Applied ${kind.replace(/_/g, ' ')} to Clip #${selectedClipIdx + 1}`);
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const fd = new FormData();
        fd.append('file', file);
        const res = await fetch('/api/upload', { method: 'POST', body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Upload failed');
        const asset = data.media as MediaAsset;
        setMedia((prev) => [...prev, asset]);
        if (asset.type === 'image') {
          updateProject((p) => ({
            ...p,
            avatarUrl: asset.url,
            texts: p.texts.map((t) => (t.style === 'outro_card' ? { ...t, avatarUrl: asset.url } : t)),
          }));
          showNotice('Updated outro avatar image');
        } else if (asset.type === 'audio') {
          updateProject((p) => ({ ...p, audio: { ...p.audio, mediaId: asset.id, startOffset: 0 } }));
          showNotice(`Loaded audio "${asset.displayName}"`);
        } else {
          setSelectedVideoIds((prev) => (prev.includes(asset.id) ? prev : [...prev, asset.id]));
          setSourceMediaId(asset.id);
          showNotice(`Uploaded "${asset.displayName}"`);
        }
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleTranscribeAudio = async () => {
    if (isTranscribing || !project?.audio.mediaId) return;
    setIsTranscribing(true);
    showNotice('Transcribing master audio with word-level timestamps...');
    try {
      const res = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioId: project.audio.mediaId,
          startOffset: project.audio.startOffset || 0,
          duration: project.desiredLength || 30,
          fps: 30,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Transcription failed');
      const words = Array.isArray(data.words) ? data.words : [];
      if (words.length > 0) {
        setCustomLyrics(words.map((w: { word: string }) => w.word).join(', '));
        showNotice(`Transcribed ${words.length} timestamped words`);
      } else {
        showNotice('Instrumental track detected (no vocals)');
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Transcription failed');
    } finally {
      setIsTranscribing(false);
    }
  };

  useEffect(() => {
    if (!isAnalyzing) return;
    const t0 = performance.now();
    // Elapsed wall-clock seconds ONLY — progress % and stage label come strictly from backend events!
    const timer = window.setInterval(() => {
      setAutoEditElapsed((performance.now() - t0) / 1000);
    }, 200);
    return () => window.clearInterval(timer);
  }, [isAnalyzing]);

  const handleAutoEdit = async (styleOverride?: StylePresetId) => {
    if (isAnalyzing || isRendering) return;
    const style = styleOverride || activeStyle;
    const availVideos = media.filter((m) => m.type === 'video' && !isReferenceAssetName(m.name));
    const chosenIds =
      selectedVideoIds.length > 0
        ? selectedVideoIds.filter((id) => availVideos.some((v) => v.id === id))
        : availVideos.map((v) => v.id);

    if (chosenIds.length === 0) {
      showNotice('Import at least one video first');
      updateLayout({ leftBrowserTab: 'media_pool', showLeftPanel: true });
      return;
    }

    const t0 = performance.now();
    setIsAnalyzing(true);
    setAutoEditDone(null);
    setAutoEditProgress(0);
    setAutoEditElapsed(0);
    setAutoEditStage('Starting auto-edit pipeline...');
    if (styleOverride) setActiveStyle(styleOverride);
    try {
      const res = await fetch('/api/auto-edit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson',
        },
        body: JSON.stringify({
          videoIds: chosenIds,
          audioId: project?.audio.mediaId || null,
          style,
          editingStyle: project?.editingStyle,
          targetDuration: project?.desiredLength || 30,
          theme: project?.theme || '',
          customLyrics,
          creatorName: project?.creatorName || 'XADER',
          socialHandles: project?.socialHandles || '@tiktok · @instagram · @youtube',
          avatarUrl: project?.avatarUrl || DEFAULT_AVATAR_URL,
          fps: 30,
          stream: true,
        }),
      });

      const contentType = res.headers.get('content-type') || '';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let data: any = null;
      if (contentType.includes('application/x-ndjson') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            const msg = JSON.parse(line) as {
              type: 'progress' | 'result' | 'error';
              event?: { progress?: number; label?: string };
              data?: unknown;
              error?: string;
            };
            if (msg.type === 'progress' && msg.event) {
              if (typeof msg.event.progress === 'number') setAutoEditProgress(msg.event.progress);
              if (msg.event.label) setAutoEditStage(msg.event.label);
            } else if (msg.type === 'error') {
              throw new Error(msg.error || 'Auto-edit failed');
            } else if (msg.type === 'result') {
              data = msg.data;
            }
          }
        }
        if (buffer.trim()) {
          const msg = JSON.parse(buffer.trim()) as { type: string; data?: unknown; error?: string };
          if (msg.type === 'error') throw new Error(msg.error || 'Auto-edit failed');
          if (msg.type === 'result') data = msg.data;
        }
      } else {
        data = await res.json();
        if (!res.ok) throw new Error(data?.error || 'Auto-edit failed');
      }
      if (!data?.project) throw new Error('Auto-edit returned no project data.');
      const next = data.project as ProjectData;
      const elapsedSec = Number(((performance.now() - t0) / 1000).toFixed(1));
      const aiTransitions = next.clips.filter((c) => c.aiTransition?.enabled).length;
      const effects = next.clips.filter((c) => (c.nodes || []).some((n) => n.enabled)).length;
      const texts = next.texts.filter((t) => t.style !== 'outro_card').length;

      setAutoEditProgress(100);
      setProject(next);
      setSelectedClipIdx(0);
      setSelectedTextId(next.texts[0]?.id || null);
      setDirty(false);
      setPreviewMode('live');
      setSeekTarget({ time: 0, seq: Date.now() });
      const summary = {
        clips: next.clips.length,
        aiTransitions,
        effects,
        texts,
        bpm: next.analysis?.bpm ?? null,
        elapsedSec,
      };
      setAutoEditDone(summary);
      window.setTimeout(() => {
        setAutoEditDone((cur) => (cur === summary ? null : cur));
      }, 7500);
      showNotice(
        `Auto-edit ready in ${elapsedSec}s · ${next.clips.length} clips · ${aiTransitions} AI transitions · ${texts} texts`
      );
    } catch (err) {
      setAutoEditProgress(0);
      setAutoEditStage('');
      showNotice(err instanceof Error ? err.message : 'Auto-edit failed');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleSwitchStyle = (styleId: StylePresetId) => {
    setActiveStyle(styleId);
    const next = buildProjectForStyle(media, styleId);
    setProject(next);
    setSelectedClipIdx(0);
    setSelectedTextId(next.texts[0]?.id || null);
    setDirty(false);
    setPreviewMode('live');
    setSeekTarget({ time: 0, seq: Date.now() });
    const label = STYLE_PRESETS.find((s) => s.id === styleId)?.label || styleId;
    showNotice(`${label} timeline loaded`);
  };

  const handleApplyGradePreset = (presetKey: StylePresetId | 'natural') => {
    const preset = GRADE_PRESETS[presetKey];
    if (!preset) return;
    updateProject((p) => ({ ...p, grade: { ...preset.grade } }));
    showNotice(`Applied ${preset.label} color grade`);
  };

  const handleChangeGrade = (patch: Partial<ColorGrade>, skipHistory = false) => {
    updateProject((p) => ({ ...p, grade: { ...p.grade, ...patch } }), skipHistory);
  };

  const jumpToTime = useCallback(
    (sec: number, autoPlay = false) => {
      const safe = Math.max(0, Math.min(Math.max(0, totalDuration - 0.01), sec));
      setCurrentTime(safe);
      setSeekTarget({ time: safe, seq: Date.now(), autoPlay });
      if (mp4VideoRef.current) mp4VideoRef.current.currentTime = safe;
    },
    [totalDuration]
  );

  const handleLiveTimeChange = useCallback((t: number, activeIdx: number) => {
    setCurrentTime(t);
    setPlayingClipIdx((prev) => (prev === activeIdx ? prev : activeIdx));
  }, []);

  const handleToggleSolo = (track: 'a1' | 'a2' | 'a3') => {
    setSoloTrack((cur) => (cur === track ? null : track));
  };

  // Switch DaVinci Workspace Page (same shared project state!)
  const handleSelectWorkspacePage = (page: WorkspacePage) => {
    switch (page) {
      case 'media':
        updateLayout({
          workspacePage: page,
          showLeftPanel: true,
          leftBrowserTab: 'media_pool',
          viewerMode: 'source',
          showInspector: true,
          inspectorTab: 'video',
          showMixer: false,
        });
        break;
      case 'cut':
        updateLayout({
          workspacePage: page,
          showLeftPanel: false,
          viewerMode: 'dual',
          showInspector: false,
          showMixer: false,
        });
        break;
      case 'edit':
        updateLayout({
          workspacePage: page,
          showLeftPanel: true,
          leftBrowserTab: 'media_pool',
          viewerMode: 'dual',
          showInspector: true,
          showMixer: true,
        });
        break;
      case 'ai_studio':
        updateLayout({
          workspacePage: page,
          showLeftPanel: false,
          viewerMode: 'dual',
          showInspector: true,
          inspectorTab: 'ai',
          inspectorWidth: Math.max(layout.inspectorWidth, 400),
          showMixer: false,
        });
        break;
      case 'effects':
        updateLayout({
          workspacePage: page,
          showLeftPanel: true,
          leftBrowserTab: 'effects',
          viewerMode: 'dual',
          showInspector: true,
          inspectorTab: 'transitions',
          showMixer: false,
        });
        break;
      case 'color':
        updateLayout({
          workspacePage: page,
          showLeftPanel: false,
          viewerMode: 'program',
          showInspector: false,
          showMixer: false,
        });
        break;
      case 'audio':
        updateLayout({
          workspacePage: page,
          showLeftPanel: true,
          leftBrowserTab: 'sound_library',
          viewerMode: 'dual',
          showInspector: true,
          inspectorTab: 'audio',
          showMixer: true,
          mixerWidth: Math.max(layout.mixerWidth, 296),
        });
        break;
      case 'deliver':
        updateLayout({
          workspacePage: page,
          showLeftPanel: false,
          viewerMode: 'program',
          showInspector: false,
          showMixer: false,
        });
        break;
    }
  };

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (e.key.toLowerCase() === 'v' && !e.metaKey && !e.ctrlKey) {
        setToolMode('select');
        return;
      }
      if (e.key.toLowerCase() === 's' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        splitClipAtPlayhead();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        deleteClip(selectedClipIdx);
        return;
      }
      if (e.key === 'ArrowLeft' && project) {
        e.preventDefault();
        setSelectedClipIdx((cur) => Math.max(0, cur - 1));
        return;
      }
      if (e.key === 'ArrowRight' && project) {
        e.preventDefault();
        setSelectedClipIdx((cur) => Math.min(project.clips.length - 1, cur + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, splitClipAtPlayhead, deleteClip, selectedClipIdx, project]);

  if (booting || !project) {
    return (
      <div className="h-screen w-screen bg-[#111216] text-[#E8E9ED] flex flex-col items-center justify-center gap-3">
        <Loader2 className="w-6 h-6 animate-spin text-[#E44859]" />
        <span className="text-xs font-medium tracking-wide text-[#92949F]">Loading KinetiCut Studio...</span>
      </div>
    );
  }

  const sourceAsset =
    media.find((m) => m.id === sourceMediaId) ||
    media.find((m) => m.type === 'video' && !isReferenceAssetName(m.name)) ||
    media.find((m) => m.type === 'video') ||
    media[0] ||
    null;
  const selectedClip = project.clips[selectedClipIdx] || project.clips[0];
  const effectiveA1Muted = masterMuted || project.audio.muted || (soloTrack !== null && soloTrack !== 'a1');
  const effectiveA2Muted = masterMuted || muteA2 || (soloTrack !== null && soloTrack !== 'a2');
  const effectiveA3Muted = masterMuted || muteA3 || (soloTrack !== null && soloTrack !== 'a3');
  const aiActivityLabel = isAnalyzing
    ? 'Analyzing footage & beats...'
    : isRendering
      ? 'Rendering FFmpeg MP4...'
      : isTranscribing
        ? 'Transcribing vocals...'
        : null;

  const isColorPage = layout.workspacePage === 'color';
  const isDeliverPage = layout.workspacePage === 'deliver';
  const showSource = layout.viewerMode === 'dual' || layout.viewerMode === 'source';
  const showProgram = layout.viewerMode === 'dual' || layout.viewerMode === 'program';

  const leftToggleButtons: Array<{ id: LeftBrowserTab; label: string; icon: typeof FolderOpen }> = [
    { id: 'media_pool', label: 'Media Pool', icon: FolderOpen },
    { id: 'effects', label: 'Effects', icon: Sparkles },
    { id: 'edit_index', label: 'Edit Index', icon: ListOrdered },
    { id: 'sound_library', label: 'Sound', icon: Volume2 },
  ];

  const handleToggleBrowserTab = (id: LeftBrowserTab) => {
    if (layout.showLeftPanel && layout.leftBrowserTab === id) {
      updateLayout({ showLeftPanel: false });
    } else {
      updateLayout({ showLeftPanel: true, leftBrowserTab: id });
    }
  };

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-[#111216] text-[#E8E9ED] text-[12px]">
      {/* 1. COMPACT PROFESSIONAL APPLICATION TOOLBAR */}
      <header className="h-9 shrink-0 px-2 flex items-center justify-between gap-2 bg-[#191A20] border-b border-[#111216] select-none overflow-x-auto">
        {/* Left: Brand, Project Name & Save Status */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <div className="w-5 h-5 rounded-[3px] bg-[#E44859] flex items-center justify-center shrink-0">
              <Film className="w-3 h-3 text-white" />
            </div>
            <span className="font-semibold text-[12.5px] tracking-tight text-white whitespace-nowrap">
              KinetiCut
            </span>
          </div>
          <span className="text-[#343640]">/</span>
          <input
            value={project.name}
            onChange={(e) => updateProject((p) => ({ ...p, name: e.target.value }))}
            title="Rename project"
            className="bg-transparent hover:bg-[#22242B] focus:bg-[#111216] border border-transparent focus:border-[#4A4D5A] rounded-[2px] px-1.5 h-6 text-[11.5px] font-medium text-[#E8E9ED] focus:text-white focus:outline-none w-28 lg:w-36 truncate"
          />
          <span
            className={`text-[10px] whitespace-nowrap ${
              dirty ? 'text-[#E6C42C]' : 'text-[#7C7E8B]'
            }`}
          >
            {dirty ? 'Unsaved' : 'Saved'}
          </span>
        </div>

        {/* Center: Left Browser Panel Toggles */}
        <div className="flex items-center gap-0.5 shrink-0">
          {leftToggleButtons.map((btn) => {
            const Icon = btn.icon;
            const active = layout.showLeftPanel && layout.leftBrowserTab === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => handleToggleBrowserTab(btn.id)}
                className={`h-6 px-2 rounded-[2px] text-[10.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[#2B2E38] text-white border border-[#454856]'
                    : 'text-[#92949F] hover:text-white hover:bg-[#22242B] border border-transparent'
                }`}
              >
                <Icon className="w-3 h-3 shrink-0" />
                <span>{btn.label}</span>
              </button>
            );
          })}
        </div>

        {/* Right: AI Tools, History, Panel Toggles, Render & Export */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => updateLayout({ showInspector: true, inspectorTab: 'ai' })}
            className={`h-6 px-2 rounded-[2px] text-[10.5px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 border ${
              layout.showInspector && layout.inspectorTab === 'ai'
                ? 'bg-[#9B73E8]/25 border-[#9B73E8] text-[#EDE9FE]'
                : 'bg-[#211E2D] hover:bg-[#2C273D] border-[#3F3658] text-[#D8C8FA]'
            }`}
          >
            <Brain className="w-3 h-3 text-[#9B73E8] shrink-0" />
            <span>AI Brain</span>
          </button>

          <button
            type="button"
            disabled={isAnalyzing}
            onClick={() => handleAutoEdit()}
            className="h-6 px-2 rounded-[2px] text-[10.5px] font-medium bg-[#22242B] hover:bg-[#2C2F39] border border-[#343640] text-[#E8E9ED] flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {isAnalyzing ? (
              <Loader2 className="w-3 h-3 animate-spin text-[#9B73E8]" />
            ) : (
              <Wand2 className="w-3 h-3 text-[#9B73E8]" />
            )}
            <span>Auto-Edit</span>
          </button>

          <button
            type="button"
            onClick={() => setRefModalOpen(true)}
            title="Compare with reference footage"
            className="h-6 px-2 rounded-[2px] text-[10.5px] font-medium bg-[#22242B] hover:bg-[#2C2F39] border border-[#343640] text-[#C8CAD4] flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            <BookOpen className="w-3 h-3" />
            <span className="hidden xl:inline">Reference</span>
          </button>

          <span className="w-px h-4 bg-[#343640] mx-0.5" />

          <button
            type="button"
            onClick={handleUndo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            className="h-6 w-6 rounded-[2px] hover:bg-[#2A2C35] text-[#C8CAD4] flex items-center justify-center cursor-pointer disabled:opacity-30"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={!canRedo}
            title="Redo (Ctrl+Y)"
            className="h-6 w-6 rounded-[2px] hover:bg-[#2A2C35] text-[#C8CAD4] flex items-center justify-center cursor-pointer disabled:opacity-30"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>

          <span className="w-px h-4 bg-[#343640] mx-0.5" />

          <button
            type="button"
            onClick={() =>
              updateLayout({
                viewerMode: layout.viewerMode === 'dual' ? 'program' : 'dual',
              })
            }
            title={layout.viewerMode === 'dual' ? 'Switch to Single Viewer' : 'Show Dual View (Source + Program)'}
            className={`h-6 px-1.5 rounded-[2px] text-[10.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap border ${
              layout.viewerMode === 'dual'
                ? 'bg-[#2B2E38] border-[#4A4D5A] text-white'
                : 'border-transparent text-[#92949F] hover:text-white hover:bg-[#22242B]'
            }`}
          >
            <Columns2 className="w-3 h-3" />
            <span className="hidden lg:inline">Dual</span>
          </button>

          <button
            type="button"
            onClick={() => updateLayout({ showMixer: !layout.showMixer })}
            title="Toggle Audio Mixer"
            className={`h-6 px-1.5 rounded-[2px] text-[10.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap border ${
              layout.showMixer
                ? 'bg-[#2B2E38] border-[#4DA8C7]/60 text-[#BAE6FD]'
                : 'border-transparent text-[#92949F] hover:text-white hover:bg-[#22242B]'
            }`}
          >
            <Volume2 className="w-3 h-3" />
            <span className="hidden lg:inline">Mixer</span>
          </button>

          <button
            type="button"
            onClick={() => updateLayout({ showInspector: !layout.showInspector })}
            title="Toggle Inspector"
            className={`h-6 px-1.5 rounded-[2px] text-[10.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap border ${
              layout.showInspector
                ? 'bg-[#2B2E38] border-[#4A4D5A] text-white'
                : 'border-transparent text-[#92949F] hover:text-white hover:bg-[#22242B]'
            }`}
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span className="hidden lg:inline">Inspector</span>
          </button>

          <button
            type="button"
            onClick={() => setLayout(DEFAULT_LAYOUT)}
            title="Restore Default Workspace Layout"
            className="h-6 w-6 rounded-[2px] hover:bg-[#2A2C35] text-[#92949F] hover:text-white flex items-center justify-center cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
          </button>

          <span className="w-px h-4 bg-[#343640] mx-0.5" />

          <button
            type="button"
            onClick={handleRenderPreview}
            disabled={isRendering || project.clips.length === 0}
            className="h-6 px-2.5 rounded-[2px] text-[10.5px] font-semibold bg-[#E44859] hover:bg-[#EE5868] text-white flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {isRendering ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3 fill-current" />}
            <span>{isRendering ? `${renderState?.progress || 0}%` : 'Render MP4'}</span>
          </button>

          <button
            type="button"
            onClick={() => setExportOpen(true)}
            className="h-6 px-2 rounded-[2px] text-[10.5px] font-medium bg-[#2B2D36] hover:bg-[#383B47] border border-[#454856] text-white flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3 h-3" />
            <span>Export</span>
          </button>
        </div>
      </header>

      {/* Live Auto-Edit Progress Bar Banner */}
      {isAnalyzing && (
        <div className="fixed top-11 left-1/2 -translate-x-1/2 z-50 w-[340px] max-w-[90vw] px-3 py-2 bg-[#1A1826] border border-[#7C3AED] shadow-xl rounded-[4px] space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-[#EDE9FE] font-medium truncate flex items-center gap-1.5">
              <Loader2 className="w-3 h-3 animate-spin text-[#A78BFA] shrink-0" />
              {autoEditStage || 'Generating AI edit...'}
            </span>
            <span className="font-mono tabular-nums text-[#C4B5FD] text-[10px] shrink-0">
              {autoEditElapsed.toFixed(1)}s · {autoEditProgress}%
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-[#2A2640] overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#7C3AED] via-[#A78BFA] to-[#38BDF8] transition-all duration-200 ease-out"
              style={{ width: `${Math.max(4, Math.min(100, autoEditProgress))}%` }}
            />
          </div>
        </div>
      )}

      {/* Auto-Edit Completion Feedback Banner */}
      {!isAnalyzing && autoEditDone && (
        <div className="fixed top-11 left-1/2 -translate-x-1/2 z-50 w-[360px] max-w-[92vw] px-3 py-2 bg-[#0F1F18] border border-[#22543D] shadow-xl rounded-[4px] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold text-[#DCFCE7] flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#4ADE80] shrink-0" />
              <span>AI Edit Ready · {autoEditDone.elapsedSec}s</span>
            </div>
            <div className="text-[10px] font-mono tabular-nums text-[#BBF7D0] mt-0.5 truncate">
              {autoEditDone.clips} clips · {autoEditDone.aiTransitions} AI transitions · {autoEditDone.effects} FX · {autoEditDone.texts} texts
              {autoEditDone.bpm ? ` · ${autoEditDone.bpm} BPM` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setAutoEditDone(null)}
            title="Dismiss"
            className="text-[#6EE7B7] hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Notice Toast Strip */}
      {notice && !isAnalyzing && !autoEditDone && (
        <div className="fixed top-11 left-1/2 -translate-x-1/2 z-50 px-3 py-1 bg-[#22242B] border border-[#4A4D5A] text-[#E8E9ED] text-[11px] font-medium shadow-lg pointer-events-none">
          {notice}
        </div>
      )}

      {/* 2. UPPER WORKSPACE: Left Browser | Dual Viewers | Right Inspector (or Deliver) */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Dedicated Browser Panel */}
        {layout.showLeftPanel && !isDeliverPage && (
          <>
            <div style={{ width: layout.leftWidth }} className="h-full shrink-0 min-h-0 overflow-hidden">
              <MediaBrowserPanel
                activeTab={layout.leftBrowserTab}
                media={media}
                project={project}
                selectedMediaId={sourceMediaId}
                selectedClipIdx={selectedClipIdx}
                selectedVideoIds={selectedVideoIds}
                uploading={uploading}
                onSelectMedia={(asset) => setSourceMediaId(asset.id)}
                onAddClipFromMedia={addClipFromMedia}
                onToggleVideoId={(id) =>
                  setSelectedVideoIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
                }
                onSetProjectAudio={(mediaId) => {
                  updateProject((p) => ({ ...p, audio: { ...p.audio, mediaId, startOffset: 0 } }));
                  showNotice('Updated master audio track on A1');
                }}
                onUploadFiles={handleUploadFiles}
                onSelectClip={(idx, seekTo) => {
                  setSelectedClipIdx(idx);
                  if (typeof seekTo === 'number') jumpToTime(seekTo);
                }}
                onSelectText={(textId, seekTo) => {
                  setSelectedTextId(textId);
                  updateLayout({ showInspector: true, inspectorTab: 'text' });
                  if (typeof seekTo === 'number') jumpToTime(seekTo);
                }}
                onApplyTransition={(kind: TransitionKind) => {
                  if (selectedClipIdx > 0) {
                    updateClip(selectedClipIdx, { transitionIn: kind });
                    updateLayout({ showInspector: true, inspectorTab: 'transitions' });
                    showNotice(`Applied ${kind.replace(/_/g, ' ')} to Clip #${selectedClipIdx + 1}`);
                  } else {
                    showNotice('Select Clip #2 or later to apply an incoming transition');
                  }
                }}
                onOpenAiBlueprint={(_bp: TransitionBlueprintId) => {
                  updateLayout({ showInspector: true, inspectorTab: 'transitions' });
                  showNotice('Opened AI Transition Studio in Inspector');
                }}
                onAddEffectNode={handleAddEffectNode}
                onApplyTextStyle={(style: TextStyle) => {
                  if (selectedTextId) {
                    updateProject((p) => ({
                      ...p,
                      texts: p.texts.map((t) => (t.id === selectedTextId ? { ...t, style } : t)),
                    }));
                    updateLayout({ showInspector: true, inspectorTab: 'text' });
                  }
                }}
                onApplyGradePreset={handleApplyGradePreset}
                onAssignTransitionSfx={handleAssignTransitionSfx}
              />
            </div>

            {/* Resizable Splitter */}
            <div
              onMouseDown={(e) => startResize('left', e.clientX, layout.leftWidth)}
              className={`nle-splitter-v ${activeSplitter === 'left' ? 'nle-splitter-active' : ''}`}
            />
          </>
        )}

        {/* Center: Dual Source + Program Viewers */}
        <div className="flex-1 min-w-0 min-h-0 flex overflow-hidden bg-[#111216]">
          {showSource && (
            <div className={`${showProgram ? 'w-1/2 border-r border-[#1F212A]' : 'w-full'} h-full min-w-0 min-h-0`}>
              <SourceViewer
                asset={sourceAsset}
                allMedia={media}
                onSelectAsset={(asset) => setSourceMediaId(asset.id)}
                onInsertRange={handleInsertFromSource}
                onOverwriteSelectedClipRange={handleOverwriteClipSource}
                selectedClipLabel={selectedClip?.label}
                expanded={layout.viewerMode === 'source'}
                onToggleExpand={() =>
                  updateLayout({ viewerMode: layout.viewerMode === 'source' ? 'dual' : 'source' })
                }
              />
            </div>
          )}

          {showProgram && (
            <div className={`${showSource ? 'w-1/2' : 'w-full'} h-full min-w-0 min-h-0 relative`}>
              {previewMode === 'mp4' && renderState?.videoUrl ? (
                <div className="h-full flex flex-col bg-[#111216]">
                  <div className="h-7 shrink-0 px-2 bg-[#1A1B22] border-b border-[#111216] flex items-center justify-between text-[10.5px]">
                    <span className="font-semibold text-[#E8E9ED] flex items-center gap-1.5">
                      <Eye className="w-3 h-3 text-[#E44859]" />
                      Rendered MP4 Preview{dirty ? ' (outdated)' : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPreviewMode('live')}
                      className="h-5 px-2 bg-[#2B2E38] hover:bg-[#383B48] text-white rounded-[2px] cursor-pointer"
                    >
                      Back to Live
                    </button>
                  </div>
                  <div className="flex-1 min-h-0 bg-black flex items-center justify-center p-2">
                    <video
                      ref={mp4VideoRef}
                      src={renderState.videoUrl}
                      controls
                      playsInline
                      className="max-h-full max-w-full aspect-video bg-black"
                    />
                  </div>
                </div>
              ) : (
                <LivePreviewStage
                  project={project}
                  media={media}
                  seekTarget={seekTarget}
                  bypassTransitionClipId={bypassTransitionClipId}
                  fps={exportFps}
                  resolutionLabel={exportRes === '4k' ? '3840×2160' : exportRes === '1080p' ? '1920×1080' : '1280×720'}
                  previewMode={previewMode}
                  hasRenderedMp4={!!renderState?.videoUrl}
                  dirty={dirty}
                  onSetPreviewMode={setPreviewMode}
                  styleOptions={STYLE_OPTIONS}
                  activeStyle={activeStyle}
                  onSwitchStyle={handleSwitchStyle}
                  showVideoTrack={showVideoTrack}
                  showTextTrack={showTextTrack}
                  muteA1={effectiveA1Muted}
                  muteA2={effectiveA2Muted}
                  muteA3={effectiveA3Muted}
                  masterVolume={masterVolume}
                  expanded={layout.viewerMode === 'program'}
                  onToggleExpand={() =>
                    updateLayout({ viewerMode: layout.viewerMode === 'program' ? 'dual' : 'program' })
                  }
                  onMeterLevels={layout.showMixer ? setMeters : undefined}
                  externalCanvasRef={programCanvasRef}
                  onTimeChange={handleLiveTimeChange}
                  onUnmuteProjectAudio={() => {
                    setMasterMuted(false);
                    setSoloTrack((cur) => (cur && cur !== 'a1' ? null : cur));
                    updateProject((p) => ({ ...p, audio: { ...p.audio, muted: false } }), true);
                  }}
                  onVolumeChange={(v) => {
                    if (v > 0.001) {
                      setMasterMuted(false);
                    }
                    updateProject((p) => ({ ...p, audio: { ...p.audio, volume: v, muted: v <= 0.001 } }), true);
                  }}
                />
              )}
            </div>
          )}
        </div>

        {/* Right Panel: Contextual Inspector OR Deliver Render Console */}
        {isDeliverPage ? (
          <div className="w-[360px] shrink-0 h-full min-h-0 overflow-hidden">
            <DeliverWorkspacePanel
              project={project}
              totalDuration={totalDuration}
              exportRes={exportRes}
              exportFps={exportFps}
              isExporting={isExporting}
              exportJob={exportJob}
              renderState={renderState}
              downloading={downloading}
              downloadProg={downloadProg}
              readyMp4Blob={readyMp4Blob}
              onResChange={setExportRes}
              onFpsChange={setExportFps}
              onStartExport={handleExport}
              onDownload={handleDownload}
              onNotify={showNotice}
            />
          </div>
        ) : (
          layout.showInspector && (
            <>
              <div
                onMouseDown={(e) => startResize('inspector', e.clientX, layout.inspectorWidth)}
                className={`nle-splitter-v ${activeSplitter === 'inspector' ? 'nle-splitter-active' : ''}`}
              />
              <div style={{ width: layout.inspectorWidth }} className="h-full shrink-0 min-h-0 overflow-hidden">
                <InspectorPanel
                  tab={layout.inspectorTab}
                  onTabChange={(tab) => updateLayout({ inspectorTab: tab })}
                  project={project}
                  media={media}
                  timings={timings}
                  totalDuration={totalDuration}
                  selectedClipIdx={selectedClipIdx}
                  selectedTextId={selectedTextId}
                  selectedVideoIds={selectedVideoIds}
                  customLyrics={customLyrics}
                  kbVersion={kbVersion}
                  bypassTransitionClipId={bypassTransitionClipId}
                  isAnalyzing={isAnalyzing}
                  isRendering={isRendering}
                  isTranscribing={isTranscribing}
                  aiActivityLabel={aiActivityLabel}
                  onToggleVideoId={(id) =>
                    setSelectedVideoIds((prev) =>
                      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                    )
                  }
                  onUpdateProject={updateProject}
                  onUpdateClip={updateClip}
                  onSelectClip={(idx, seekTo) => {
                    setSelectedClipIdx(idx);
                    if (typeof seekTo === 'number') jumpToTime(seekTo);
                  }}
                  onSelectText={setSelectedTextId}
                  onMoveClip={moveClip}
                  onDuplicateClip={duplicateClip}
                  onDeleteClip={deleteClip}
                  onSplitClip={splitClipAtPlayhead}
                  onInsertCutIn={insertCutInAfter}
                  onInsertBlackCard={insertBlackCardAfter}
                  onAddTextOnClip={addTextOnClip}
                  onDuplicateText={duplicateText}
                  onApplyClipFxToAll={applyClipFxToAll}
                  onQuickClipFeedback={quickClipFeedback}
                  onBulkApplyTransitions={(updates: Array<{ clipIndex: number; transition: AITransitionSpec }>) => {
                    updateProject((p) => {
                      const map = new Map(updates.map((u) => [u.clipIndex, u.transition]));
                      return {
                        ...p,
                        clips: p.clips.map((c, i) => (map.has(i) ? { ...c, aiTransition: map.get(i) } : c)),
                      };
                    });
                    showNotice(`Applied ${updates.length} AI transitions`);
                  }}
                  onPreviewTransitionAt={(clipIdx, bypassAi) => {
                    const tm = timings[clipIdx];
                    if (!tm) return;
                    setBypassTransitionClipId(bypassAi ? tm.clip.id : null);
                    jumpToTime(Math.max(0, tm.start - 0.55), true);
                  }}
                  onSetBypassTransitionClipId={setBypassTransitionClipId}
                  onApplyDirectedProject={(next) => {
                    setProject(next);
                    setSelectedClipIdx(0);
                    setSelectedTextId(next.texts[0]?.id || null);
                    setDirty(true);
                    setPreviewMode('live');
                    setSeekTarget({ time: 0, seq: Date.now() });
                  }}
                  onApplyRefinedTimeline={(clips, grade) => {
                    updateProject((p) => ({ ...p, clips, grade }));
                    showNotice('Applied AI critique refinements');
                  }}
                  onMediaUploaded={(asset) => setMedia((prev) => [...prev, asset])}
                  onUploadFiles={handleUploadFiles}
                  onTranscribeAudio={handleTranscribeAudio}
                  onCustomLyricsChange={setCustomLyrics}
                  onNotify={showNotice}
                />
              </div>
            </>
          )
        )}
      </div>

      {/* Horizontal Splitter above Lower Dock */}
      <div
        onMouseDown={(e) => startResize('timeline', e.clientY, layout.timelineHeight)}
        className={`nle-splitter-h ${activeSplitter === 'timeline' ? 'nle-splitter-active' : ''}`}
      />

      {/* 3. LOWER DOCK: Color Workspace Console OR Multi-Track Timeline + Audio Mixer */}
      <div style={{ height: isColorPage ? Math.max(220, layout.timelineHeight) : layout.timelineHeight }} className="shrink-0 flex overflow-hidden">
        {isColorPage ? (
          <div className="w-full h-full min-h-0">
            <ColorWorkspacePanel
              grade={project.grade}
              programCanvasRef={programCanvasRef}
              currentTime={currentTime}
              onChangeGrade={handleChangeGrade}
              onApplyPreset={handleApplyGradePreset}
              onResetGrade={() => {
                updateProject((p) => ({ ...p, grade: { ...DEFAULT_GRADE } }));
                showNotice('Reset color grade to default');
              }}
            />
          </div>
        ) : (
          <>
            <div className="flex-1 min-w-0 h-full overflow-hidden">
              <TimelinePanel
                project={project}
                media={media}
                timings={timings}
                totalDuration={totalDuration}
                fps={exportFps}
                currentTime={currentTime}
                selectedClipIdx={selectedClipIdx}
                playingClipIdx={playingClipIdx}
                selectedTextId={selectedTextId}
                timelineZoom={layout.timelineZoom}
                trackHeight={layout.trackHeight}
                toolMode={toolMode}
                snapEnabled={layout.snapEnabled}
                rippleEnabled={layout.rippleEnabled}
                showKeyframes={layout.showKeyframes}
                showVideoTrack={showVideoTrack}
                showTextTrack={showTextTrack}
                muteA2={muteA2}
                muteA3={muteA3}
                soloTrack={soloTrack}
                onTimelineZoomChange={(z) => updateLayout({ timelineZoom: z })}
                onTrackHeightChange={(h) => updateLayout({ trackHeight: h })}
                onToolModeChange={setToolMode}
                onToggleSnap={() => updateLayout({ snapEnabled: !layout.snapEnabled })}
                onToggleRipple={() => updateLayout({ rippleEnabled: !layout.rippleEnabled })}
                onToggleKeyframes={() => updateLayout({ showKeyframes: !layout.showKeyframes })}
                onToggleVideoTrack={() => setShowVideoTrack((v) => !v)}
                onToggleTextTrack={() => setShowTextTrack((v) => !v)}
                onToggleA1Mute={() =>
                  updateProject((p) => ({ ...p, audio: { ...p.audio, muted: !p.audio.muted } }), true)
                }
                onToggleA2Mute={() => setMuteA2((v) => !v)}
                onToggleA3Mute={() => setMuteA3((v) => !v)}
                onToggleSolo={handleToggleSolo}
                onMasterVolumeChange={(v) =>
                  updateProject((p) => ({ ...p, audio: { ...p.audio, volume: v, muted: v <= 0.001 } }), true)
                }
                onSeek={(sec) => jumpToTime(sec)}
                onSelectClip={(idx, seekTo, openTab) => {
                  setSelectedClipIdx(idx);
                  if (typeof seekTo === 'number') jumpToTime(seekTo);
                  if (openTab) updateLayout({ showInspector: true, inspectorTab: openTab });
                }}
                onSelectText={(ov, seekTo) => {
                  setSelectedTextId(ov.id);
                  updateLayout({ showInspector: true, inspectorTab: 'text' });
                  if (typeof seekTo === 'number') jumpToTime(seekTo);
                }}
                onReorderClip={reorderClip}
                onMoveTextToClip={(textId, clipIdx) => {
                  updateProject((p) => ({
                    ...p,
                    texts: p.texts.map((t) =>
                      t.id === textId ? { ...t, clipIndex: clipIdx, startFrame: undefined, endFrame: undefined } : t
                    ),
                  }));
                  showNotice(`Moved title overlay to Clip #${clipIdx + 1}`);
                }}
                onUpdateTextTiming={(textId, startSec, endSec, skipHistory) => {
                  const CANONICAL_FPS = 30;
                  const safeStart = Math.max(0, startSec);
                  const safeEnd = Math.max(safeStart + 0.15, endSec);
                  const owner =
                    timings.find((tm) => safeStart >= tm.start - 0.001 && safeStart < tm.end) ||
                    timings[timings.length - 1];
                  const clipIndex = owner ? owner.index : 0;
                  const delayIn = owner ? Math.max(0, Number((safeStart - owner.start).toFixed(3))) : 0;
                  const tailPad = owner ? Math.max(0, Number((owner.end - safeEnd).toFixed(3))) : 0;
                  updateProject(
                    (p) => ({
                      ...p,
                      texts: p.texts.map((t) =>
                        t.id === textId
                          ? {
                              ...t,
                              clipIndex,
                              delayIn,
                              tailPad,
                              startFrame: Math.round(safeStart * CANONICAL_FPS),
                              endFrame: Math.round(safeEnd * CANONICAL_FPS),
                            }
                          : t
                      ),
                    }),
                    skipHistory
                  );
                }}
                onTrimClipEnd={(clipIdx, nextEnd, skip) => updateClip(clipIdx, { sourceEnd: nextEnd }, skip)}
                onTrimClipStart={(clipIdx, nextStart, skip) => updateClip(clipIdx, { sourceStart: nextStart }, skip)}
                onDropMediaAsset={(assetId, insertAfterIdx) => {
                  const asset = media.find((m) => m.id === assetId);
                  if (asset) addClipFromMedia(asset, insertAfterIdx);
                }}
                onSplitAtPlayhead={splitClipAtPlayhead}
                onInsertCutIn={() => insertCutInAfter(selectedClipIdx)}
                onInsertBlackCard={() => insertBlackCardAfter(selectedClipIdx)}
                onAddText={() => addTextOnClip(selectedClipIdx)}
                onDeleteClip={() => deleteClip(selectedClipIdx)}
                onOpenAudioInspector={() => updateLayout({ showInspector: true, inspectorTab: 'audio' })}
              />
            </div>

            {layout.showMixer && (
              <>
                <div
                  onMouseDown={(e) => startResize('mixer', e.clientX, layout.mixerWidth)}
                  className={`nle-splitter-v ${activeSplitter === 'mixer' ? 'nle-splitter-active' : ''}`}
                />
                <div style={{ width: layout.mixerWidth }} className="h-full shrink-0 overflow-hidden">
                  <AudioMixerPanel
                    meters={meters}
                    a1Volume={project.audio.volume}
                    a1Pan={project.audio.pan || 0}
                    a1Muted={project.audio.muted}
                    a2Volume={a2Volume}
                    a2Muted={muteA2}
                    a3Volume={a3Volume}
                    a3Muted={muteA3}
                    soloTrack={soloTrack}
                    masterVolume={masterVolume}
                    masterMuted={masterMuted}
                    expanded={layout.workspacePage === 'audio'}
                    onCollapse={() => updateLayout({ showMixer: false })}
                    onA1VolumeChange={(v) =>
                      updateProject((p) => ({ ...p, audio: { ...p.audio, volume: v, muted: v <= 0.001 } }), true)
                    }
                    onA1PanChange={(pan) =>
                      updateProject((p) => ({ ...p, audio: { ...p.audio, pan } }), true)
                    }
                    onToggleA1Mute={() =>
                      updateProject((p) => ({ ...p, audio: { ...p.audio, muted: !p.audio.muted } }), true)
                    }
                    onA2VolumeChange={setA2Volume}
                    onToggleA2Mute={() => setMuteA2((v) => !v)}
                    onA3VolumeChange={setA3Volume}
                    onToggleA3Mute={() => setMuteA3((v) => !v)}
                    onToggleSolo={handleToggleSolo}
                    onMasterVolumeChange={setMasterVolume}
                    onToggleMasterMute={() => setMasterMuted((v) => !v)}
                  />
                </div>
              </>
            )}
          </>
        )}
      </div>

      {/* 4. BOTTOM DAVINCI-STYLE WORKSPACE PAGE SWITCHER */}
      <footer className="h-8 shrink-0 bg-[#191A20] border-t border-[#111216] flex items-center justify-center gap-0.5 px-2 select-none overflow-x-auto">
        {WORKSPACE_PAGES.map((pg) => {
          const Icon = pg.icon;
          const active = layout.workspacePage === pg.id;
          return (
            <button
              key={pg.id}
              type="button"
              onClick={() => handleSelectWorkspacePage(pg.id)}
              className={`h-7 px-3 flex items-center gap-1.5 text-[10.5px] font-medium whitespace-nowrap cursor-pointer border-t-2 transition-colors ${
                active
                  ? pg.id === 'ai_studio'
                    ? 'border-[#9B73E8] text-white bg-[#22242B]'
                    : 'border-[#E44859] text-white bg-[#22242B]'
                  : 'border-transparent text-[#8F919E] hover:text-[#E8E9ED] hover:bg-[#1E2027]'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{pg.label}</span>
            </button>
          );
        })}
      </footer>

      {/* EXPORT MODAL */}
      {exportOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-[#191A20] border border-[#343640] shadow-2xl flex flex-col overflow-hidden">
            <div className="h-9 px-3 bg-[#1E2027] border-b border-[#111216] flex items-center justify-between">
              <span className="font-semibold text-[12px] text-white">Export MP4 &amp; Deliverables</span>
              <button
                type="button"
                onClick={() => setExportOpen(false)}
                className="p-1 text-[#92949F] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[10.5px] text-[#92949F]">Resolution</span>
                  <select
                    value={exportRes}
                    disabled={isExporting}
                    onChange={(e) => setExportRes(e.target.value as '720p' | '1080p' | '4k')}
                    className="w-full h-8 px-2 bg-[#111216] border border-[#343640] rounded-[2px] text-white text-[11.5px]"
                  >
                    <option value="720p">1280 × 720 (HD)</option>
                    <option value="1080p">1920 × 1080 (Full HD)</option>
                    <option value="4k">3840 × 2160 (4K UHD)</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[10.5px] text-[#92949F]">Frame Rate</span>
                  <select
                    value={exportFps}
                    disabled={isExporting}
                    onChange={(e) => setExportFps(Number(e.target.value) as 30 | 60)}
                    className="w-full h-8 px-2 bg-[#111216] border border-[#343640] rounded-[2px] text-white text-[11.5px]"
                  >
                    <option value={30}>30 fps CFR</option>
                    <option value={60}>60 fps CFR</option>
                  </select>
                </label>
              </div>

              {(exportJob?.verification || renderState?.verification) && (() => {
                const ver = (exportJob?.verification || renderState?.verification)!;
                return (
                  <div className="bg-[#111216] border border-[#2C2F39] p-2.5 space-y-1 text-[11px]">
                    <div className="flex items-center justify-between font-semibold text-white">
                      <span className="flex items-center gap-1.5">
                        {ver.passed ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                        )}
                        Verification ({ver.checks.filter((c) => c.passed).length}/{ver.checks.length})
                      </span>
                      <span className="font-mono text-[10px] text-[#92949F]">
                        {ver.totalCuts} cuts · {ver.captionCount} captions
                      </span>
                    </div>
                  </div>
                );
              })()}

              {exportJob?.status === 'running' && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-[#C8CAD4]">
                    <span>{exportJob.stage}</span>
                    <span className="font-mono text-white">{exportJob.progress}%</span>
                  </div>
                  <div className="h-1.5 bg-[#262832] overflow-hidden">
                    <div className="h-full bg-[#E44859]" style={{ width: `${exportJob.progress}%` }} />
                  </div>
                </div>
              )}

              {exportJob?.status === 'error' && (
                <div className="p-2.5 bg-[#2E1418] border border-[#E44859]/60 text-[11px] text-[#FECACA]">
                  {exportJob.error || 'Export failed.'}
                </div>
              )}

              {exportJob?.status === 'done' && exportJob.videoUrl && (
                <div className="space-y-2.5">
                  <video
                    key={exportJob.videoUrl}
                    src={readyMp4Blob?.jobId === exportJob.id ? readyMp4Blob.blobUrl : exportJob.videoUrl}
                    controls
                    playsInline
                    className="w-full aspect-video bg-black border border-[#343640]"
                  />
                  {readyMp4Blob?.jobId === exportJob.id ? (
                    <a
                      href={readyMp4Blob.blobUrl}
                      download={readyMp4Blob.filename}
                      onClick={() => showNotice(`Saving ${readyMp4Blob.filename}...`)}
                      className="w-full h-9 bg-emerald-500 hover:bg-emerald-400 text-[#07110C] font-semibold rounded-[2px] flex items-center justify-center gap-2 no-underline"
                    >
                      <Download className="w-4 h-4" />
                      <span>
                        Download MP4 Ready ({exportJob.height}p · {exportJob.fps}fps
                        {exportJob.sizeBytes ? ` · ${fmtBytes(exportJob.sizeBytes)}` : ''})
                      </span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={downloading}
                      onClick={() =>
                        handleDownload(
                          exportJob.downloadUrl || exportJob.deliverables?.finalMp4Url,
                          exportJob.outputName || 'final.mp4',
                          'video/mp4'
                        )
                      }
                      className="w-full h-9 bg-[#E8E9ED] hover:bg-white text-[#111216] font-semibold rounded-[2px] flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {downloading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                      <span>
                        {downloading
                          ? `Preparing MP4 ${downloadProg ? `${downloadProg.pct}%` : ''}`
                          : `Download MP4 (${exportJob.height}p · ${exportJob.fps}fps)`}
                      </span>
                    </button>
                  )}

                  {exportJob.deliverables && (
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          ['edit_decision_list.json', exportJob.deliverables.edlJsonUrl],
                          ['captions.json', exportJob.deliverables.captionsJsonUrl],
                          ['shot_list.json', exportJob.deliverables.shotListJsonUrl],
                        ] as const
                      ).map(([fname, url]) => (
                        <button
                          key={fname}
                          type="button"
                          onClick={() => handleDownload(url, fname, 'application/json')}
                          className="h-7 px-2 bg-[#22242B] hover:bg-[#2C2F39] border border-[#343640] rounded-[2px] text-[10px] font-mono text-[#E8E9ED] flex items-center justify-center gap-1 cursor-pointer truncate"
                        >
                          <FileJson className="w-3 h-3 text-[#E44859] shrink-0" />
                          <span className="truncate">{fname.replace('.json', '')}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {(!exportJob || exportJob.status === 'error') && (
                <button
                  type="button"
                  onClick={handleExport}
                  disabled={isExporting}
                  className="w-full h-9 bg-[#E44859] hover:bg-[#EE5868] text-white font-semibold rounded-[2px] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-4 h-4" />
                  {exportJob?.status === 'error' ? 'Retry Export' : `Render & Export (${exportRes} ${exportFps}fps)`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* REFERENCE FOOTAGE COMPARISON MODAL */}
      {refModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-4xl max-h-[90vh] bg-[#191A20] border border-[#343640] shadow-2xl flex flex-col overflow-hidden">
            <div className="h-9 px-3 bg-[#1E2027] border-b border-[#111216] flex items-center justify-between shrink-0">
              <span className="font-semibold text-[12px] text-white">Reference Edits &amp; Style Cues</span>
              <button
                type="button"
                onClick={() => setRefModalOpen(false)}
                className="p-1 text-[#92949F] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="bg-[#111216] border border-[#2C2F39] p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[12px] font-semibold text-white">Reference 1 · Monster Trio</div>
                    <div className="text-[10.5px] text-[#92949F]">Diagonal blade slices, whip-pans &amp; Shonen Punch</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setRefModalOpen(false);
                      handleSwitchStyle('monster_trio');
                    }}
                    className="h-6 px-2 bg-[#E44859] hover:bg-[#EE5868] text-white rounded-[2px] text-[10.5px] font-semibold cursor-pointer shrink-0"
                  >
                    Apply Style
                  </button>
                </div>
                <video
                  ref={refVideo1Ref}
                  src="/assets/aistudio/Screen_Recording_2026-12-26_045801_288c85bd.mp4"
                  controls
                  playsInline
                  preload="metadata"
                  className="w-full aspect-video bg-black border border-[#2C2F39]"
                />
                <div className="flex flex-wrap gap-1">
                  {[
                    ['0:04 Whip-Pan', 4],
                    ['0:07 Zoom Punch', 7],
                    ['0:09 Manga Bars', 9],
                    ['0:11 Diag Blade', 11],
                    ['0:13 Intertitle', 13],
                    ['0:24 Blade Slice', 24],
                  ].map(([lbl, sec]) => (
                    <button
                      key={lbl as string}
                      type="button"
                      onClick={() => {
                        if (refVideo1Ref.current) {
                          refVideo1Ref.current.currentTime = sec as number;
                          refVideo1Ref.current.play().catch(() => {});
                        }
                      }}
                      className="h-5 px-1.5 bg-[#22242B] hover:bg-[#2F323E] border border-[#343640] rounded-[2px] text-[10px] font-mono text-[#E8E9ED] cursor-pointer"
                    >
                      {lbl as string}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-[#111216] border border-[#2C2F39] p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[12px] font-semibold text-white">Reference 2 · Multi-Style Reel</div>
                    <div className="text-[10.5px] text-[#92949F]">Edgerunners flares, Big Three splits &amp; Like Him</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {(['edgerunners', 'big_three', 'like_him'] as StylePresetId[]).map((sid) => (
                      <button
                        key={sid}
                        type="button"
                        onClick={() => {
                          setRefModalOpen(false);
                          handleSwitchStyle(sid);
                        }}
                        className="h-6 px-1.5 bg-[#2B2E38] hover:bg-[#E44859] text-white rounded-[2px] text-[10px] font-medium cursor-pointer"
                      >
                        {sid === 'edgerunners' ? 'Edge' : sid === 'big_three' ? 'Big 3' : 'Like Him'}
                      </button>
                    ))}
                  </div>
                </div>
                <video
                  ref={refVideo2Ref}
                  src="/assets/aistudio/Screen_Recording_2026-12-26_051514_0d1bebb4.mp4"
                  controls
                  playsInline
                  preload="metadata"
                  className="w-full aspect-video bg-black border border-[#2C2F39]"
                />
                <div className="flex flex-wrap gap-1">
                  {[
                    ['0:02 45° Flares', 2],
                    ['0:16 Eye Portal', 16],
                    ['0:34 Big 3 Split', 34],
                    ['1:01 Ichigo Bars', 61],
                    ['1:39 Halftone', 99],
                    ['1:51 Embers', 111],
                  ].map(([lbl, sec]) => (
                    <button
                      key={lbl as string}
                      type="button"
                      onClick={() => {
                        if (refVideo2Ref.current) {
                          refVideo2Ref.current.currentTime = sec as number;
                          refVideo2Ref.current.play().catch(() => {});
                        }
                      }}
                      className="h-5 px-1.5 bg-[#22242B] hover:bg-[#2F323E] border border-[#343640] rounded-[2px] text-[10px] font-mono text-[#E8E9ED] cursor-pointer"
                    >
                      {lbl as string}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
