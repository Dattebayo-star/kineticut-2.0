import { AlertTriangle, CheckCircle2, Download, FileJson, Loader2, Play } from 'lucide-react';
import type { ProjectData, RenderStatus } from '../types';
import { fmtBytes, fmtShortSec } from '../utils/timecode';

interface DeliverWorkspacePanelProps {
  project: ProjectData;
  totalDuration: number;
  exportRes: '720p' | '1080p' | '4k';
  exportFps: 30 | 60;
  isExporting: boolean;
  exportJob: RenderStatus | null;
  renderState: RenderStatus | null;
  downloading: boolean;
  downloadProg: { pct: number; loaded: number; total: number } | null;
  readyMp4Blob: { jobId: string; blobUrl: string; filename: string } | null;
  onResChange: (res: '720p' | '1080p' | '4k') => void;
  onFpsChange: (fps: 30 | 60) => void;
  onStartExport: () => void;
  onDownload: (url?: string, filename?: string, mime?: string) => void;
  onNotify: (msg: string) => void;
}

export function DeliverWorkspacePanel({
  project,
  totalDuration,
  exportRes,
  exportFps,
  isExporting,
  exportJob,
  renderState,
  downloading,
  downloadProg,
  readyMp4Blob,
  onResChange,
  onFpsChange,
  onStartExport,
  onDownload,
  onNotify,
}: DeliverWorkspacePanelProps) {
  const ver = exportJob?.verification || renderState?.verification;

  return (
    <div className="h-full bg-[#191A20] border-l border-[#111216] flex flex-col min-h-0 overflow-hidden select-none">
      {/* Header */}
      <div className="h-8 shrink-0 px-3 bg-[#1E2027] border-b border-[#111216] flex items-center justify-between">
        <span className="text-[11px] font-semibold text-[#E8E9ED] uppercase tracking-wider">
          Render Settings
        </span>
        <span className="font-mono text-[10px] text-[#92949F]">H.264 MP4</span>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
        {/* Format & Quality */}
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-[10px] text-[#92949F] uppercase tracking-wide">Resolution</span>
            <select
              value={exportRes}
              disabled={isExporting}
              onChange={(e) => onResChange(e.target.value as '720p' | '1080p' | '4k')}
              className="w-full h-7 px-2 bg-[#111216] border border-[#343640] rounded-[2px] text-[11px] text-[#E8E9ED] focus:outline-none focus:border-[#E44859]"
            >
              <option value="720p">1280 × 720 (HD)</option>
              <option value="1080p">1920 × 1080 (Full HD)</option>
              <option value="4k">3840 × 2160 (4K UHD)</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[10px] text-[#92949F] uppercase tracking-wide">Frame Rate</span>
            <select
              value={exportFps}
              disabled={isExporting}
              onChange={(e) => onFpsChange(Number(e.target.value) as 30 | 60)}
              className="w-full h-7 px-2 bg-[#111216] border border-[#343640] rounded-[2px] text-[11px] text-[#E8E9ED] focus:outline-none focus:border-[#E44859]"
            >
              <option value={30}>30 fps CFR</option>
              <option value={60}>60 fps CFR</option>
            </select>
          </label>
        </div>

        {/* Timeline Summary */}
        <div className="grid grid-cols-4 border border-[#2C2E38] bg-[#131419] divide-x divide-[#2C2E38] text-center">
          <div className="py-1.5 px-1">
            <div className="text-[11px] font-mono font-semibold tabular-nums text-[#E8E9ED]">{project.clips.length}</div>
            <div className="text-[9px] text-[#848794]">Clips</div>
          </div>
          <div className="py-1.5 px-1">
            <div className="text-[11px] font-mono font-semibold tabular-nums text-[#E8E9ED]">
              {fmtShortSec(totalDuration)}
            </div>
            <div className="text-[9px] text-[#848794]">Duration</div>
          </div>
          <div className="py-1.5 px-1">
            <div className="text-[11px] font-mono font-semibold tabular-nums text-[#E8E9ED]">{project.texts.length}</div>
            <div className="text-[9px] text-[#848794]">Titles</div>
          </div>
          <div className="py-1.5 px-1">
            <div className="text-[11px] font-mono font-semibold tabular-nums text-[#E8E9ED]">
              {project.analysis?.bpm || 112}
            </div>
            <div className="text-[9px] text-[#848794]">BPM</div>
          </div>
        </div>

        {/* Progress Bar */}
        {exportJob?.status === 'running' && (
          <div className="p-2.5 bg-[#131419] border border-[#2C2E38] space-y-1.5">
            <div className="flex justify-between text-[10.5px]">
              <span className="text-[#C8CAD4] truncate">{exportJob.stage}</span>
              <span className="font-mono tabular-nums text-white font-semibold">{exportJob.progress}%</span>
            </div>
            <div className="h-1.5 bg-[#252732] overflow-hidden">
              <div
                className="h-full bg-[#E44859] transition-all duration-200"
                style={{ width: `${exportJob.progress}%` }}
              />
            </div>
          </div>
        )}

        {/* Error */}
        {exportJob?.status === 'error' && (
          <div className="p-2.5 bg-[#2E1418] border border-[#E44859]/60 text-[11px] text-[#FECACA] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-[#E44859] shrink-0 mt-0.5" />
            <div>{exportJob.error || 'Render failed. Retry or select 720p.'}</div>
          </div>
        )}

        {/* Verification Report */}
        {ver && (
          <div className="bg-[#131419] border border-[#2C2E38] p-2.5 space-y-1.5 text-[10.5px]">
            <div className="flex items-center justify-between font-semibold text-[#E8E9ED]">
              <span className="flex items-center gap-1.5">
                {ver.passed ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                )}
                Verification ({ver.checks.filter((c) => c.passed).length}/{ver.checks.length})
              </span>
              <span className="font-mono text-[9.5px] text-[#848794]">
                {ver.totalCuts} cuts
              </span>
            </div>
            <div className="space-y-1">
              {ver.checks.map((c) => (
                <div key={c.id} className="flex items-start gap-1.5 text-[10px]">
                  <span className={c.passed ? 'text-emerald-400 font-bold' : 'text-amber-400 font-bold'}>
                    {c.passed ? '✓' : '!'}
                  </span>
                  <div className="leading-snug text-[#92949F]">
                    <span className="text-[#E8E9ED] font-medium">{c.label}:</span> {c.detail}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Completed Output */}
        {exportJob?.status === 'done' && exportJob.videoUrl && (
          <div className="space-y-2">
            {readyMp4Blob?.jobId === exportJob.id ? (
              <a
                href={readyMp4Blob.blobUrl}
                download={readyMp4Blob.filename}
                onClick={() => onNotify(`Saving ${readyMp4Blob.filename}...`)}
                className="w-full h-8 bg-emerald-500 hover:bg-emerald-400 text-[#07110C] font-semibold text-[11px] rounded-[2px] flex items-center justify-center gap-1.5 no-underline"
              >
                <Download className="w-3.5 h-3.5" />
                <span>
                  Download Ready ({exportJob.height}p · {exportJob.fps}fps
                  {exportJob.sizeBytes ? ` · ${fmtBytes(exportJob.sizeBytes)}` : ''})
                </span>
              </a>
            ) : (
              <button
                type="button"
                disabled={downloading}
                onClick={() =>
                  onDownload(
                    exportJob.downloadUrl || exportJob.deliverables?.finalMp4Url,
                    exportJob.outputName || 'final.mp4',
                    'video/mp4'
                  )
                }
                className="w-full h-8 bg-[#E8E9ED] hover:bg-white text-[#111216] font-semibold text-[11px] rounded-[2px] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                <span>
                  {downloading
                    ? `Preparing MP4 ${downloadProg ? `${downloadProg.pct}%` : ''}`
                    : `Download MP4 (${exportJob.height}p · ${exportJob.fps}fps)`}
                </span>
              </button>
            )}

            {exportJob.deliverables && (
              <div className="grid grid-cols-3 gap-1.5">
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
                    onClick={() => onDownload(url, fname, 'application/json')}
                    className="h-7 px-1.5 bg-[#22242B] hover:bg-[#2C2F39] border border-[#343640] rounded-[2px] text-[9.5px] font-mono text-[#E8E9ED] flex items-center justify-center gap-1 cursor-pointer truncate"
                  >
                    <FileJson className="w-3 h-3 text-[#E44859] shrink-0" />
                    <span className="truncate">{fname.replace('.json', '')}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Action Footer */}
      <div className="p-2.5 bg-[#15161B] border-t border-[#111216] shrink-0">
        <button
          type="button"
          onClick={onStartExport}
          disabled={isExporting || project.clips.length === 0}
          className="w-full h-8 bg-[#E44859] hover:bg-[#EE5868] text-white font-semibold text-[11.5px] rounded-[2px] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          {isExporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
          <span>{isExporting ? 'Rendering...' : `Add & Render (${exportRes} ${exportFps}fps)`}</span>
        </button>
      </div>
    </div>
  );
}
