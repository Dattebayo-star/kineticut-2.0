import { useEffect, useRef, useState } from 'react';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { ColorGrade, StylePresetId } from '../types';
import { GRADE_PRESETS } from '../data/defaultProject';

interface ColorWorkspacePanelProps {
  grade: ColorGrade;
  programCanvasRef: { current: HTMLCanvasElement | null };
  currentTime: number;
  onChangeGrade: (patch: Partial<ColorGrade>, skipHistory?: boolean) => void;
  onApplyPreset: (presetKey: StylePresetId | 'natural') => void;
  onResetGrade: () => void;
}

type ScopeMode = 'waveform' | 'histogram';

export function ColorWorkspacePanel({
  grade,
  programCanvasRef,
  currentTime,
  onChangeGrade,
  onApplyPreset,
  onResetGrade,
}: ColorWorkspacePanelProps) {
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [scopeMode, setScopeMode] = useState<ScopeMode>('waveform');

  // Real live RGB Histogram & Luma Waveform Scope reading directly from Program Viewer canvas
  useEffect(() => {
    const drawScope = () => {
      const src = programCanvasRef.current;
      const dst = scopeCanvasRef.current;
      if (!dst) return;
      const ctx = dst.getContext('2d');
      if (!ctx) return;

      const W = dst.width;
      const H = dst.height;
      ctx.fillStyle = '#0C0D10';
      ctx.fillRect(0, 0, W, H);

      // Graticule lines (0, 25, 50, 75, 100 IRE)
      ctx.strokeStyle = '#1E212B';
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        const y = Math.round((H / 4) * i) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
      }

      if (!src || src.width === 0 || src.height === 0) return;

      if (!sampleCanvasRef.current) {
        sampleCanvasRef.current = document.createElement('canvas');
        sampleCanvasRef.current.width = 160;
        sampleCanvasRef.current.height = 90;
      }
      const sCanvas = sampleCanvasRef.current;
      const sCtx = sCanvas.getContext('2d', { willReadFrequently: true });
      if (!sCtx) return;

      try {
        sCtx.drawImage(src, 0, 0, 160, 90);
        const img = sCtx.getImageData(0, 0, 160, 90).data;

        if (scopeMode === 'waveform') {
          ctx.globalCompositeOperation = 'lighter';
          for (let x = 0; x < 160; x++) {
            const dx = Math.round((x / 160) * W);
            for (let y = 0; y < 90; y += 2) {
              const i = (y * 160 + x) * 4;
              const r = img[i];
              const g = img[i + 1];
              const b = img[i + 2];
              const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
              const ly = H - Math.round((luma / 255) * (H - 4)) - 2;
              ctx.fillStyle = `rgba(${Math.round(r * 0.4 + 40)}, ${Math.round(g * 0.4 + 55)}, ${Math.round(b * 0.4 + 45)}, 0.16)`;
              ctx.fillRect(dx, ly, 2, 2);
            }
          }
          ctx.globalCompositeOperation = 'source-over';
        } else {
          const binsR = new Uint32Array(128);
          const binsG = new Uint32Array(128);
          const binsB = new Uint32Array(128);
          let maxBin = 1;
          for (let i = 0; i < img.length; i += 4) {
            const br = img[i] >> 1;
            const bg = img[i + 1] >> 1;
            const bb = img[i + 2] >> 1;
            binsR[br]++;
            binsG[bg]++;
            binsB[bb]++;
            if (binsR[br] > maxBin) maxBin = binsR[br];
            if (binsG[bg] > maxBin) maxBin = binsG[bg];
            if (binsB[bb] > maxBin) maxBin = binsB[bb];
          }
          const drawChannel = (bins: Uint32Array, color: string) => {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.moveTo(0, H);
            for (let i = 0; i < 128; i++) {
              const x = (i / 127) * W;
              const h = (bins[i] / maxBin) * (H - 8);
              ctx.lineTo(x, H - h);
            }
            ctx.lineTo(W, H);
            ctx.closePath();
            ctx.fill();
          };
          ctx.globalCompositeOperation = 'screen';
          drawChannel(binsR, 'rgba(228, 72, 89, 0.55)');
          drawChannel(binsG, 'rgba(72, 204, 128, 0.5)');
          drawChannel(binsB, 'rgba(77, 168, 199, 0.55)');
          ctx.globalCompositeOperation = 'source-over';
        }
      } catch {
        // Ignore tainted canvas if cross-origin media ever appears
      }
    };

    drawScope();
    const id = window.setInterval(drawScope, 120);
    return () => window.clearInterval(id);
  }, [programCanvasRef, currentTime, scopeMode, grade]);

  const sliders: Array<{
    key: keyof ColorGrade;
    label: string;
    min: number;
    max: number;
    step: number;
    fallback: number;
  }> = [
    { key: 'brightness', label: 'Lift / Brightness', min: -0.2, max: 0.3, step: 0.01, fallback: 0.03 },
    { key: 'gamma', label: 'Gamma / Mids', min: 0.85, max: 1.35, step: 0.01, fallback: 1.04 },
    { key: 'contrast', label: 'Contrast', min: 0.85, max: 1.35, step: 0.01, fallback: 1.15 },
    { key: 'saturation', label: 'Saturation', min: 0, max: 1.8, step: 0.02, fallback: 1.25 },
    { key: 'warmth', label: 'Temp / Warmth', min: -0.35, max: 0.35, step: 0.01, fallback: 0 },
    { key: 'sharpness', label: 'Sharpness', min: 0, max: 1, step: 0.02, fallback: 0.45 },
    { key: 'vignette', label: 'Vignette', min: 0, max: 0.5, step: 0.01, fallback: 0.14 },
    { key: 'halation', label: 'Halation Bloom', min: 0, max: 1, step: 0.02, fallback: 0.3 },
    { key: 'chromatic', label: 'Impact RGB Split', min: 0, max: 1, step: 0.02, fallback: 0.7 },
  ];

  return (
    <div className="h-full bg-[#191A20] border-t border-[#111216] grid grid-cols-1 lg:grid-cols-[310px_1fr_280px] min-h-0 overflow-hidden select-none">
      {/* Left: Live Scopes */}
      <div className="border-r border-[#111216] p-2.5 flex flex-col gap-2 min-h-0 bg-[#15161B]">
        <div className="flex items-center justify-between">
          <span className="text-[10.5px] font-semibold text-[#E8E9ED] uppercase tracking-wider">
            Scopes
          </span>
          <div className="flex items-center bg-[#111216] border border-[#2C2F39] rounded-[2px] p-0.5 text-[9.5px]">
            <button
              type="button"
              onClick={() => setScopeMode('waveform')}
              className={`px-1.5 h-4 rounded-[1px] cursor-pointer ${
                scopeMode === 'waveform' ? 'bg-[#343640] text-white font-semibold' : 'text-[#7C7E8B]'
              }`}
            >
              Waveform
            </button>
            <button
              type="button"
              onClick={() => setScopeMode('histogram')}
              className={`px-1.5 h-4 rounded-[1px] cursor-pointer ${
                scopeMode === 'histogram' ? 'bg-[#343640] text-white font-semibold' : 'text-[#7C7E8B]'
              }`}
            >
              RGB
            </button>
          </div>
        </div>
        <div className="flex-1 min-h-[110px] border border-[#2B2D38] bg-[#0C0D10] relative overflow-hidden">
          <canvas ref={scopeCanvasRef} width={300} height={150} className="w-full h-full block" />
          <div className="absolute left-1.5 top-1 text-[8px] font-mono text-[#6E707D] pointer-events-none">100</div>
          <div className="absolute left-1.5 top-1/2 -translate-y-1/2 text-[8px] font-mono text-[#6E707D] pointer-events-none">50</div>
          <div className="absolute left-1.5 bottom-1 text-[8px] font-mono text-[#6E707D] pointer-events-none">0</div>
        </div>
      </div>

      {/* Center: Primary Color Sliders */}
      <div className="p-2.5 overflow-y-auto flex flex-col gap-2 min-h-0">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[10.5px] font-semibold text-[#E8E9ED] uppercase tracking-wider">
            <SlidersHorizontal className="w-3 h-3 text-[#E44859]" />
            Primary Color Grading
          </span>
          <button
            type="button"
            onClick={onResetGrade}
            className="h-5 px-2 rounded-[2px] bg-[#24262F] hover:bg-[#323440] border border-[#343640] text-[10px] text-[#C8CAD4] flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-2.5 h-2.5" />
            Reset Grade
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-x-4 gap-y-2.5 pt-1">
          {sliders.map((s) => {
            const val = Number(grade[s.key] ?? s.fallback);
            return (
              <div key={s.key} className="space-y-1">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-[#B8BAC4]">{s.label}</span>
                  <span className="font-mono tabular-nums text-[#E8E9ED]">{val.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={s.min}
                  max={s.max}
                  step={s.step}
                  value={val}
                  onChange={(e) => onChangeGrade({ [s.key]: Number(e.target.value) })}
                  className="studio-slider"
                />
              </div>
            );
          })}
        </div>
      </div>

      {/* Right: Look Presets */}
      <div className="border-l border-[#111216] p-2.5 overflow-y-auto bg-[#15161B] space-y-2 min-h-0">
        <div className="text-[10.5px] font-semibold text-[#E8E9ED] uppercase tracking-wider">
          Look Presets
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {(Object.entries(GRADE_PRESETS) as Array<[StylePresetId | 'natural', { label: string; grade: ColorGrade }]>).map(
            ([key, preset]) => (
              <button
                key={key}
                type="button"
                onClick={() => onApplyPreset(key)}
                className="p-2 text-left bg-[#1E2027] hover:bg-[#292C36] border border-[#323540] hover:border-[#E44859] rounded-[2px] cursor-pointer transition-colors"
              >
                <div className="text-[10.5px] font-semibold text-[#E8E9ED] truncate">{preset.label}</div>
                <div className="text-[9px] font-mono tabular-nums text-[#848794] mt-0.5">
                  C {preset.grade.contrast.toFixed(2)} · S {preset.grade.saturation.toFixed(2)}
                </div>
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
}
