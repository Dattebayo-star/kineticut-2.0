import { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  ChevronRight,
  Film,
  Folder,
  FolderOpen,
  Grid2X2,
  Image as ImageIcon,
  List,
  Music,
  Play,
  Plus,
  Search,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Type,
  Upload,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import {
  AI_BLUEPRINT_META,
  NODE_LABELS,
  TEXT_STYLE_LABELS,
  TRANSITION_LABELS,
  computeTimelineTimings,
  type EffectNodeKind,
  type LeftBrowserTab,
  type MediaAsset,
  type ProjectData,
  type StylePresetId,
  type TextStyle,
  type TransitionBlueprintId,
  type TransitionKind,
  type TransitionSfxKind,
} from '../types';
import { GRADE_PRESETS, isReferenceAssetName } from '../data/defaultProject';
import { fmtShortSec, fmtTimecode } from '../utils/timecode';
import { playTransitionSfx } from '../utils/transitionSfx';

type BinId = 'master' | 'video' | 'audio' | 'images' | 'references' | 'smart_used' | 'smart_unused';
type SortKey = 'name' | 'duration' | 'type';

interface MediaBrowserPanelProps {
  activeTab: LeftBrowserTab;
  media: MediaAsset[];
  project: ProjectData;
  selectedMediaId: string | null;
  selectedClipIdx: number;
  selectedVideoIds: string[];
  uploading: boolean;
  onSelectMedia: (asset: MediaAsset) => void;
  onAddClipFromMedia: (asset: MediaAsset, insertAfterIdx?: number) => void;
  onToggleVideoId: (id: string) => void;
  onSetProjectAudio: (mediaId: string) => void;
  onUploadFiles: (files: FileList | null) => void;
  onSelectClip: (idx: number, seekTo?: number) => void;
  onSelectText: (textId: string, seekTo?: number) => void;
  onApplyTransition: (kind: TransitionKind) => void;
  onOpenAiBlueprint: (bp: TransitionBlueprintId) => void;
  onAddEffectNode: (kind: EffectNodeKind) => void;
  onApplyTextStyle: (style: TextStyle) => void;
  onApplyGradePreset: (presetKey: StylePresetId | 'natural') => void;
  onAssignTransitionSfx: (sfx: TransitionSfxKind) => void;
}

const SFX_LIST: Array<{ kind: TransitionSfxKind; label: string; desc: string }> = [
  { kind: 'whoosh', label: 'Whip Whoosh', desc: 'High-speed directional air sweep' },
  { kind: 'impact', label: 'Cinema Impact', desc: 'Transient punch for hard beat hits' },
  { kind: 'bass_hit', label: 'Sub Bass Hit', desc: 'Deep low-end drop reinforcement' },
  { kind: 'swish', label: 'Fast Swish', desc: 'Crisp short movement accent' },
  { kind: 'riser', label: 'Build Riser', desc: 'Tension sweep into a cut drop' },
  { kind: 'glitch', label: 'Digital Glitch', desc: 'Electronic stutter & scanline hit' },
];

const TRANSITION_GROUPS: Array<{ title: string; kinds: TransitionKind[] }> = [
  {
    title: 'Cut & Beat Locks',
    kinds: ['cut', 'slow_pan', 'black_dip', 'fade', 'ghost_dissolve'],
  },
  {
    title: 'Whips & Motion',
    kinds: ['whip_left', 'whip_right', 'whip_up', 'whip_down', 'smooth_left', 'smooth_right', 'spin_whip', 'speed_wipe'],
  },
  {
    title: 'Zoom & Warps',
    kinds: ['zoom_punch', 'zoom_in', 'zoom_warp', 'kaleidoscope_warp', 'depth_push_3d', 'iris_portal', 'circle_open'],
  },
  {
    title: 'Impact & Flashes',
    kinds: ['flash', 'exposure_flash', 'impact_bw', 'invert_hit', 'strobe_finale', 'light_leak', 'burn_bloom'],
  },
  {
    title: 'Slices & Glitch',
    kinds: ['manga_split', 'manga_bars', 'venetian_diag', 'slice_h', 'slice_v', 'diag_wipe', 'collage_grid', 'paper_tear', 'glitch', 'vhs_crt', 'pixel_pop'],
  },
];

export function MediaBrowserPanel({
  activeTab,
  media,
  project,
  selectedMediaId,
  selectedClipIdx,
  selectedVideoIds,
  uploading,
  onSelectMedia,
  onAddClipFromMedia,
  onToggleVideoId,
  onSetProjectAudio,
  onUploadFiles,
  onSelectClip,
  onSelectText,
  onApplyTransition,
  onOpenAiBlueprint,
  onAddEffectNode,
  onApplyTextStyle,
  onApplyGradePreset,
  onAssignTransitionSfx,
}: MediaBrowserPanelProps) {
  const [activeBin, setActiveBin] = useState<BinId>('master');
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [thumbScale, setThumbScale] = useState(2); // 1=small, 2=medium, 3=large
  const [effectCategory, setEffectCategory] = useState<'transitions' | 'ai_fx' | 'nodes' | 'titles' | 'looks'>('transitions');
  const [indexFilter, setIndexFilter] = useState<'clips' | 'texts'>('clips');

  const usedMediaIds = useMemo(() => {
    const set = new Set<string>();
    project.clips.forEach((c) => set.add(c.mediaId));
    if (project.audio.mediaId) set.add(project.audio.mediaId);
    return set;
  }, [project.clips, project.audio.mediaId]);

  const counts = useMemo(() => {
    const video = media.filter((m) => m.type === 'video' && !isReferenceAssetName(m.name)).length;
    const audio = media.filter((m) => m.type === 'audio').length;
    const images = media.filter((m) => m.type === 'image').length;
    const references = media.filter((m) => m.type === 'video' && isReferenceAssetName(m.name)).length;
    const used = media.filter((m) => usedMediaIds.has(m.id)).length;
    const unused = Math.max(0, media.length - used);
    return { master: media.length, video, audio, images, references, used, unused };
  }, [media, usedMediaIds]);

  const filteredMedia = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = media.filter((m) => {
      if (activeBin === 'video') return m.type === 'video' && !isReferenceAssetName(m.name);
      if (activeBin === 'audio') return m.type === 'audio';
      if (activeBin === 'images') return m.type === 'image';
      if (activeBin === 'references') return m.type === 'video' && isReferenceAssetName(m.name);
      if (activeBin === 'smart_used') return usedMediaIds.has(m.id);
      if (activeBin === 'smart_unused') return !usedMediaIds.has(m.id);
      return true;
    });
    if (q) {
      list = list.filter((m) => m.displayName.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
    }
    return [...list].sort((a, b) => {
      if (sortKey === 'duration') return (b.duration || 0) - (a.duration || 0);
      if (sortKey === 'type') return a.type.localeCompare(b.type) || a.displayName.localeCompare(b.displayName);
      return a.displayName.localeCompare(b.displayName);
    });
  }, [media, activeBin, search, sortKey, usedMediaIds]);

  const { items: timings } = useMemo(() => computeTimelineTimings(project.clips, 30), [project.clips]);

  const binItems: Array<{ id: BinId; label: string; count: number; isSmart?: boolean }> = [
    { id: 'master', label: 'Master', count: counts.master },
    { id: 'video', label: 'Footage', count: counts.video },
    { id: 'audio', label: 'Audio', count: counts.audio },
    { id: 'images', label: 'Graphics', count: counts.images },
    { id: 'references', label: 'References', count: counts.references },
    { id: 'smart_used', label: 'In Timeline', count: counts.used, isSmart: true },
    { id: 'smart_unused', label: 'Unused', count: counts.unused, isSmart: true },
  ];

  const activeBinLabel = binItems.find((b) => b.id === activeBin)?.label || 'Master';

  // ---------------- MEDIA POOL ----------------
  if (activeTab === 'media_pool') {
    const gridCols =
      thumbScale === 1 ? 'grid-cols-3' : thumbScale === 2 ? 'grid-cols-2' : 'grid-cols-1';

    return (
      <div className="h-full flex flex-col bg-[#191A20] text-[#E8E9ED] select-none min-w-0 min-h-0">
        {/* Compact Top Toolbar */}
        <div className="h-8 shrink-0 px-2 bg-[#1E2027] border-b border-[#111216] flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1 min-w-0">
            <span className="text-[11px] font-semibold text-[#E8E9ED] truncate">{activeBinLabel}</span>
            <span className="text-[10px] font-mono tabular-nums text-[#6C6E7A]">{filteredMedia.length}</span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setSortKey((k) => (k === 'name' ? 'duration' : k === 'duration' ? 'type' : 'name'))}
              title={`Sort by: ${sortKey} (click to cycle)`}
              className="h-5 px-1.5 rounded-[2px] bg-[#22242B] hover:bg-[#2F323C] text-[10px] text-[#B8BAC4] flex items-center gap-1 cursor-pointer"
            >
              <ArrowUpDown className="w-2.5 h-2.5" />
              <span className="capitalize">{sortKey}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}
              title={viewMode === 'grid' ? 'Switch to list view' : 'Switch to thumbnail grid'}
              className="w-5 h-5 rounded-[2px] bg-[#22242B] hover:bg-[#2F323C] text-[#B8BAC4] flex items-center justify-center cursor-pointer"
            >
              {viewMode === 'grid' ? <List className="w-3 h-3" /> : <Grid2X2 className="w-3 h-3" />}
            </button>
            <label
              title="Import video, audio, or image assets"
              className="h-5 px-1.5 rounded-[2px] bg-[#E44859] hover:bg-[#EE5868] text-white text-[10px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-2.5 h-2.5" />
              <span>{uploading ? '...' : 'Import'}</span>
              <input
                type="file"
                multiple
                accept="video/*,audio/*,image/*"
                className="hidden"
                onChange={(e) => {
                  onUploadFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>

        {/* Search + Thumb scale */}
        <div className="h-7 shrink-0 px-2 bg-[#16171C] border-b border-[#262831] flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3 h-3 text-[#6C6E7A] absolute left-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search media..."
              className="w-full h-5 pl-6 pr-5 bg-[#111216] border border-[#2B2D36] rounded-[2px] text-[10.5px] text-[#E8E9ED] placeholder-[#6C6E7A] focus:outline-none focus:border-[#E44859]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-1 top-1/2 -translate-y-1/2 text-[#6C6E7A] hover:text-white cursor-pointer"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            )}
          </div>
          {viewMode === 'grid' && (
            <div className="flex items-center gap-1 shrink-0" title="Thumbnail size">
              <button
                type="button"
                onClick={() => setThumbScale((s) => Math.max(1, s - 1))}
                className="text-[10px] text-[#92949F] hover:text-white px-0.5 cursor-pointer"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => setThumbScale((s) => Math.min(3, s + 1))}
                className="text-[10px] text-[#92949F] hover:text-white px-0.5 cursor-pointer"
              >
                +
              </button>
            </div>
          )}
        </div>

        {/* Split Bins Sidebar + Asset Browser */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Bins Column */}
          <div className="w-[96px] shrink-0 bg-[#15161B] border-r border-[#262831] overflow-y-auto py-1 flex flex-col">
            {binItems.slice(0, 5).map((b) => {
              const active = activeBin === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setActiveBin(b.id)}
                  className={`h-6 px-1.5 flex items-center justify-between gap-1 text-left text-[10.5px] cursor-pointer transition-colors ${
                    active ? 'bg-[#2C2F3A] text-white' : 'text-[#92949F] hover:bg-[#1E2027] hover:text-[#E8E9ED]'
                  }`}
                >
                  <span className="flex items-center gap-1 min-w-0">
                    {active ? (
                      <FolderOpen className="w-3 h-3 text-[#E44859] shrink-0" />
                    ) : (
                      <Folder className="w-3 h-3 text-[#6C6E7A] shrink-0" />
                    )}
                    <span className="truncate">{b.label}</span>
                  </span>
                  <span className="text-[9.5px] font-mono tabular-nums text-[#6C6E7A] shrink-0">{b.count}</span>
                </button>
              );
            })}
            <div className="mt-2 px-2 pb-1 text-[9.5px] font-medium text-[#6C6E7A] border-t border-[#24262F] pt-1.5">
              Smart Bins
            </div>
            {binItems.slice(5).map((b) => {
              const active = activeBin === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setActiveBin(b.id)}
                  className={`h-6 px-1.5 flex items-center justify-between gap-1 text-left text-[10.5px] cursor-pointer transition-colors ${
                    active ? 'bg-[#2C2F3A] text-white' : 'text-[#92949F] hover:bg-[#1E2027] hover:text-[#E8E9ED]'
                  }`}
                >
                  <span className="truncate">{b.label}</span>
                  <span className="text-[9.5px] font-mono tabular-nums text-[#6C6E7A] shrink-0">{b.count}</span>
                </button>
              );
            })}
          </div>

          {/* Assets Grid / List */}
          <div className="flex-1 min-w-0 min-h-0 overflow-y-auto p-1.5 bg-[#191A20]">
            {filteredMedia.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-4 text-[#6C6E7A] gap-1.5">
                <Film className="w-5 h-5 opacity-50" />
                <span className="text-[11px]">No assets match this bin</span>
              </div>
            ) : viewMode === 'grid' ? (
              <div className={`grid ${gridCols} gap-1.5`}>
                {filteredMedia.map((asset) => {
                  const selected = selectedMediaId === asset.id;
                  const isUsed = usedMediaIds.has(asset.id);
                  const isRef = isReferenceAssetName(asset.name);
                  const isAutoEditPicked =
                    asset.type === 'video' && !isRef && (selectedVideoIds.length === 0 || selectedVideoIds.includes(asset.id));
                  return (
                    <div
                      key={asset.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-kineticut-media', asset.id);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={() => onSelectMedia(asset)}
                      onDoubleClick={() => {
                        if (asset.type === 'video' && !isRef) onAddClipFromMedia(asset, selectedClipIdx);
                        else if (asset.type === 'audio') onSetProjectAudio(asset.id);
                      }}
                      title={`${asset.displayName}\n${asset.type.toUpperCase()} · ${fmtShortSec(asset.duration)}${asset.width ? ` · ${asset.width}×${asset.height}` : ''}\nClick to preview · Double-click or drag to timeline`}
                      className={`group cursor-pointer rounded-[2px] overflow-hidden border transition-colors ${
                        selected
                          ? 'bg-[#262832] border-[#E44859]'
                          : 'bg-[#14151A] border-[#262831] hover:border-[#434654]'
                      }`}
                    >
                      <div className="relative aspect-video bg-[#0B0C0F] overflow-hidden">
                        {asset.thumbnailUrl ? (
                          <img
                            src={asset.thumbnailUrl}
                            alt={asset.displayName}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : asset.type === 'image' ? (
                          <img
                            src={asset.url}
                            alt={asset.displayName}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : asset.type === 'audio' ? (
                          <div className="w-full h-full bg-[#16272E] flex items-center justify-center">
                            <Music className="w-5 h-5 text-[#4DA8C7]" />
                          </div>
                        ) : (
                          <div className="w-full h-full bg-[#1B1D24] flex items-center justify-center">
                            <Film className="w-4 h-4 text-[#6C6E7A]" />
                          </div>
                        )}

                        {/* Duration stamp bottom-right */}
                        <span className="absolute bottom-0.5 right-0.5 px-1 bg-black/80 text-[9px] font-mono tabular-nums text-[#E8E9ED] rounded-[1px]">
                          {fmtShortSec(asset.duration)}
                        </span>

                        {/* Used bar along top like DaVinci Resolve */}
                        {isUsed && (
                          <span className="absolute top-0 left-0 right-0 h-[2px] bg-[#E44859]" />
                        )}

                        {/* Quick Add hover button */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (asset.type === 'video' && !isRef) onAddClipFromMedia(asset, selectedClipIdx);
                            else if (asset.type === 'audio') onSetProjectAudio(asset.id);
                          }}
                          title={asset.type === 'audio' ? 'Set as Master Audio (A1)' : 'Append to timeline'}
                          className="absolute top-1 right-1 w-4 h-4 rounded-[2px] bg-black/80 hover:bg-[#E44859] text-white opacity-0 group-hover:opacity-100 flex items-center justify-center cursor-pointer transition-opacity"
                        >
                          <Plus className="w-2.5 h-2.5" />
                        </button>

                        {/* Auto-edit inclusion checkbox for video footage */}
                        {asset.type === 'video' && !isRef && (
                          <input
                            type="checkbox"
                            checked={isAutoEditPicked}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => onToggleVideoId(asset.id)}
                            title="Include in Auto-Edit"
                            className="absolute top-1 left-1 w-3 h-3 accent-[#9B73E8] opacity-75 group-hover:opacity-100 cursor-pointer"
                          />
                        )}
                      </div>
                      <div className="px-1.5 py-1 flex items-center justify-between gap-1">
                        <span className="text-[10px] text-[#D8DAE2] truncate leading-tight">{asset.displayName}</span>
                        {asset.type === 'audio' && (
                          <Music className="w-2.5 h-2.5 text-[#4DA8C7] shrink-0" />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-col divide-y divide-[#22242C]">
                {filteredMedia.map((asset) => {
                  const selected = selectedMediaId === asset.id;
                  const isRef = isReferenceAssetName(asset.name);
                  return (
                    <div
                      key={asset.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-kineticut-media', asset.id);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={() => onSelectMedia(asset)}
                      onDoubleClick={() => {
                        if (asset.type === 'video' && !isRef) onAddClipFromMedia(asset, selectedClipIdx);
                        else if (asset.type === 'audio') onSetProjectAudio(asset.id);
                      }}
                      className={`h-7 px-1.5 flex items-center gap-2 cursor-pointer text-[10.5px] ${
                        selected ? 'bg-[#2C2428] text-white' : 'hover:bg-[#22242B] text-[#C8CAD4]'
                      }`}
                    >
                      {asset.type === 'video' ? (
                        <Film className="w-3 h-3 text-[#E44859] shrink-0" />
                      ) : asset.type === 'audio' ? (
                        <Music className="w-3 h-3 text-[#4DA8C7] shrink-0" />
                      ) : (
                        <ImageIcon className="w-3 h-3 text-[#9B73E8] shrink-0" />
                      )}
                      <span className="truncate flex-1">{asset.displayName}</span>
                      <span className="font-mono tabular-nums text-[9.5px] text-[#92949F] shrink-0">
                        {asset.width && asset.height ? `${asset.height}p` : asset.type}
                      </span>
                      <span className="font-mono tabular-nums text-[9.5px] text-[#92949F] w-10 text-right shrink-0">
                        {fmtShortSec(asset.duration)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ---------------- EFFECTS LIBRARY ----------------
  if (activeTab === 'effects') {
    const q = search.trim().toLowerCase();
    return (
      <div className="h-full flex flex-col bg-[#191A20] text-[#E8E9ED] select-none min-w-0 min-h-0">
        <div className="h-8 shrink-0 px-2 bg-[#1E2027] border-b border-[#111216] flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold">Effects Library</span>
          <span className="text-[9.5px] font-mono text-[#6C6E7A]">Clip #{selectedClipIdx + 1}</span>
        </div>

        <div className="h-7 shrink-0 px-2 bg-[#16171C] border-b border-[#262831] flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3 h-3 text-[#6C6E7A] absolute left-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search effects..."
              className="w-full h-5 pl-6 pr-2 bg-[#111216] border border-[#2B2D36] rounded-[2px] text-[10.5px] text-[#E8E9ED] placeholder-[#6C6E7A] focus:outline-none focus:border-[#E44859]"
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div className="w-[96px] shrink-0 bg-[#15161B] border-r border-[#262831] py-1 flex flex-col text-[10.5px]">
            {([
              ['transitions', 'Transitions', Shuffle],
              ['ai_fx', 'AI Motion', Sparkles],
              ['nodes', 'FX Nodes', Wand2],
              ['titles', 'Titles', Type],
              ['looks', 'Color Looks', SlidersHorizontal],
            ] as const).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setEffectCategory(id)}
                className={`h-7 px-2 flex items-center gap-1.5 text-left cursor-pointer ${
                  effectCategory === id
                    ? 'bg-[#2C2F3A] text-white'
                    : 'text-[#92949F] hover:bg-[#1E2027] hover:text-white'
                }`}
              >
                <Icon className={`w-3 h-3 shrink-0 ${id === 'ai_fx' ? 'text-[#9B73E8]' : ''}`} />
                <span className="truncate">{label}</span>
              </button>
            ))}
          </div>

          <div className="flex-1 min-w-0 overflow-y-auto p-1.5 space-y-2">
            {effectCategory === 'transitions' &&
              TRANSITION_GROUPS.map((grp) => {
                const items = grp.kinds.filter(
                  (k) => !q || TRANSITION_LABELS[k].toLowerCase().includes(q) || k.includes(q)
                );
                if (items.length === 0) return null;
                return (
                  <div key={grp.title}>
                    <div className="text-[9.5px] font-semibold text-[#92949F] px-1 py-0.5 border-b border-[#262831] mb-1">
                      {grp.title}
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {items.map((k) => {
                        const active = project.clips[selectedClipIdx]?.transitionIn === k;
                        return (
                          <button
                            key={k}
                            type="button"
                            onClick={() => onApplyTransition(k)}
                            title={`Apply ${TRANSITION_LABELS[k]} to Clip #${selectedClipIdx + 1}`}
                            className={`h-6 px-1.5 rounded-[2px] flex items-center justify-between text-left text-[10.5px] cursor-pointer ${
                              active
                                ? 'bg-[#3A2024] text-white border border-[#E44859]/70'
                                : 'text-[#D0D2DC] hover:bg-[#22242B]'
                            }`}
                          >
                            <span className="truncate">{TRANSITION_LABELS[k]}</span>
                            <ChevronRight className="w-2.5 h-2.5 text-[#6C6E7A] shrink-0" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

            {effectCategory === 'ai_fx' &&
              (Object.keys(AI_BLUEPRINT_META) as TransitionBlueprintId[])
                .filter((id) => id !== 'custom')
                .filter((id) => !q || AI_BLUEPRINT_META[id].label.toLowerCase().includes(q))
                .map((id) => {
                  const meta = AI_BLUEPRINT_META[id];
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onOpenAiBlueprint(id)}
                      className="w-full p-2 rounded-[2px] bg-[#1E1B2A] hover:bg-[#272238] border border-[#3B3156] text-left cursor-pointer space-y-0.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-[#E9DFFF]">{meta.label}</span>
                        <Sparkles className="w-3 h-3 text-[#9B73E8] shrink-0" />
                      </div>
                      <p className="text-[10px] text-[#A29DB8] leading-snug">{meta.description}</p>
                    </button>
                  );
                })}

            {effectCategory === 'nodes' &&
              (Object.keys(NODE_LABELS) as EffectNodeKind[])
                .filter((k) => !q || NODE_LABELS[k].toLowerCase().includes(q))
                .map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => onAddEffectNode(k)}
                    className="w-full h-7 px-2 rounded-[2px] bg-[#1E2027] hover:bg-[#282B34] border border-[#2C2F39] text-left flex items-center justify-between text-[10.5px] text-[#E8E9ED] cursor-pointer"
                  >
                    <span className="truncate">{NODE_LABELS[k]}</span>
                    <Plus className="w-3 h-3 text-[#E44859] shrink-0" />
                  </button>
                ))}

            {effectCategory === 'titles' &&
              (Object.keys(TEXT_STYLE_LABELS) as TextStyle[])
                .filter((s) => !q || TEXT_STYLE_LABELS[s].toLowerCase().includes(q))
                .map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => onApplyTextStyle(s)}
                    className="w-full h-7 px-2 rounded-[2px] bg-[#1E2027] hover:bg-[#282B34] border border-[#2C2F39] text-left flex items-center justify-between text-[10.5px] text-[#E8E9ED] cursor-pointer"
                  >
                    <span className="truncate">{TEXT_STYLE_LABELS[s]}</span>
                    <Type className="w-3 h-3 text-[#9B73E8] shrink-0" />
                  </button>
                ))}

            {effectCategory === 'looks' &&
              (Object.entries(GRADE_PRESETS) as Array<[StylePresetId | 'natural', { label: string }]>)
                .filter(([, p]) => !q || p.label.toLowerCase().includes(q))
                .map(([key, preset]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => onApplyGradePreset(key)}
                    className="w-full h-8 px-2.5 rounded-[2px] bg-[#1E2027] hover:bg-[#2A2C36] border border-[#30323D] text-left flex items-center justify-between text-[11px] text-[#E8E9ED] cursor-pointer"
                  >
                    <span className="font-medium truncate">{preset.label}</span>
                    <span className="text-[9.5px] font-mono text-[#E44859]">Apply</span>
                  </button>
                ))}
          </div>
        </div>
      </div>
    );
  }

  // ---------------- EDIT INDEX ----------------
  if (activeTab === 'edit_index') {
    const q = search.trim().toLowerCase();
    return (
      <div className="h-full flex flex-col bg-[#191A20] text-[#E8E9ED] select-none min-w-0 min-h-0">
        <div className="h-8 shrink-0 px-2 bg-[#1E2027] border-b border-[#111216] flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold">Edit Index</span>
          <div className="flex items-center bg-[#111216] rounded-[2px] p-0.5">
            <button
              type="button"
              onClick={() => setIndexFilter('clips')}
              className={`h-4 px-1.5 text-[9.5px] rounded-[1px] cursor-pointer ${
                indexFilter === 'clips' ? 'bg-[#343640] text-white' : 'text-[#92949F]'
              }`}
            >
              Clips ({project.clips.length})
            </button>
            <button
              type="button"
              onClick={() => setIndexFilter('texts')}
              className={`h-4 px-1.5 text-[9.5px] rounded-[1px] cursor-pointer ${
                indexFilter === 'texts' ? 'bg-[#343640] text-white' : 'text-[#92949F]'
              }`}
            >
              Titles ({project.texts.length})
            </button>
          </div>
        </div>

        <div className="h-7 shrink-0 px-2 bg-[#16171C] border-b border-[#262831] flex items-center">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3 h-3 text-[#6C6E7A] absolute left-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter index..."
              className="w-full h-5 pl-6 pr-2 bg-[#111216] border border-[#2B2D36] rounded-[2px] text-[10.5px] text-[#E8E9ED] placeholder-[#6C6E7A] focus:outline-none focus:border-[#E44859]"
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-auto">
          {indexFilter === 'clips' ? (
            <table className="w-full text-[10px] border-collapse">
              <thead className="sticky top-0 bg-[#1E2027] text-[#92949F] border-b border-[#2E303A]">
                <tr>
                  <th className="py-1 px-1.5 text-left font-medium w-6">#</th>
                  <th className="py-1 px-1.5 text-left font-medium">Name</th>
                  <th className="py-1 px-1.5 text-right font-medium">Rec In</th>
                  <th className="py-1 px-1.5 text-right font-medium">Dur</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#22242C]">
                {timings
                  .filter((t) => !q || t.clip.label.toLowerCase().includes(q) || t.clip.transitionIn.includes(q))
                  .map((t) => {
                    const active = selectedClipIdx === t.index;
                    return (
                      <tr
                        key={t.clip.id}
                        onClick={() => onSelectClip(t.index, t.start)}
                        className={`cursor-pointer ${active ? 'bg-[#3A2024] text-white' : 'hover:bg-[#22242B] text-[#C8CAD4]'}`}
                      >
                        <td className="py-1 px-1.5 font-mono tabular-nums text-[#92949F]">{t.index + 1}</td>
                        <td className="py-1 px-1.5 truncate max-w-[110px]">
                          <div className="truncate font-medium">{t.clip.label}</div>
                          <div className="text-[9px] text-[#7C7E8B] truncate">
                            {t.clip.aiTransition?.enabled ? t.clip.aiTransition.name : t.clip.transitionIn}
                          </div>
                        </td>
                        <td className="py-1 px-1.5 text-right font-mono tabular-nums text-[#92949F]">
                          {fmtTimecode(t.start, 30).slice(3)}
                        </td>
                        <td className="py-1 px-1.5 text-right font-mono tabular-nums">{t.duration.toFixed(2)}s</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          ) : (
            <div className="divide-y divide-[#22242C]">
              {project.texts
                .filter((ov) => !q || ov.text.toLowerCase().includes(q))
                .map((ov) => {
                  const anchor = timings[Math.min(timings.length - 1, Math.max(0, ov.clipIndex))];
                  return (
                    <button
                      key={ov.id}
                      type="button"
                      onClick={() => onSelectText(ov.id, anchor?.start)}
                      className="w-full px-2 py-1.5 text-left hover:bg-[#22242B] flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-[10.5px] font-medium text-[#E8E9ED] truncate">
                          {ov.text.replace(/\n/g, ' / ')}
                        </div>
                        <div className="text-[9px] text-[#9B73E8] truncate">{TEXT_STYLE_LABELS[ov.style]}</div>
                      </div>
                      <span className="text-[9.5px] font-mono tabular-nums text-[#92949F] shrink-0">
                        #{ov.clipIndex + 1}
                      </span>
                    </button>
                  );
                })}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ---------------- SOUND LIBRARY ----------------
  const audioAssets = media.filter((m) => m.type === 'audio');
  return (
    <div className="h-full flex flex-col bg-[#191A20] text-[#E8E9ED] select-none min-w-0 min-h-0">
      <div className="h-8 shrink-0 px-2 bg-[#1E2027] border-b border-[#111216] flex items-center justify-between">
        <span className="text-[11px] font-semibold">Sound Library</span>
        <span className="text-[9.5px] font-mono text-[#4DA8C7]">{audioAssets.length + SFX_LIST.length} sounds</span>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-3">
        <div className="space-y-1">
          <div className="text-[9.5px] font-semibold text-[#92949F] border-b border-[#262831] pb-1">
            Music Tracks (A1 Master)
          </div>
          {audioAssets.length === 0 ? (
            <div className="text-[10.5px] text-[#6C6E7A] py-2">No audio tracks imported yet.</div>
          ) : (
            audioAssets.map((a) => {
              const active = project.audio.mediaId === a.id;
              return (
                <div
                  key={a.id}
                  onClick={() => onSelectMedia(a)}
                  className={`p-1.5 rounded-[2px] border flex items-center justify-between gap-2 cursor-pointer ${
                    active ? 'bg-[#172B33] border-[#4DA8C7]' : 'bg-[#14151A] border-[#262831] hover:border-[#3A4A54]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Music className="w-3.5 h-3.5 text-[#4DA8C7] shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[10.5px] font-medium truncate">{a.displayName}</div>
                      <div className="text-[9px] font-mono tabular-nums text-[#92949F]">
                        {fmtShortSec(a.duration)}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSetProjectAudio(a.id);
                    }}
                    className={`h-5 px-1.5 rounded-[2px] text-[9.5px] font-medium cursor-pointer shrink-0 ${
                      active ? 'bg-[#4DA8C7] text-[#0B1215]' : 'bg-[#22242B] hover:bg-[#4DA8C7] hover:text-[#0B1215] text-[#C8CAD4]'
                    }`}
                  >
                    {active ? 'Active' : 'Load'}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="space-y-1">
          <div className="text-[9.5px] font-semibold text-[#92949F] border-b border-[#262831] pb-1">
            Transition SFX (A3 Bus)
          </div>
          {SFX_LIST.map((s) => (
            <div
              key={s.kind}
              className="p-1.5 rounded-[2px] bg-[#14151A] border border-[#262831] hover:border-[#3A3D4A] flex items-center justify-between gap-2"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <Volume2 className="w-3 h-3 text-[#4DA8C7] shrink-0" />
                <div className="min-w-0">
                  <div className="text-[10.5px] font-medium text-[#E8E9ED] truncate">{s.label}</div>
                  <div className="text-[9px] text-[#7D808D] truncate">{s.desc}</div>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => playTransitionSfx({ kind: s.kind, volume: 0.75, timingOffsetSec: 0, pitch: 1 })}
                  title="Audition SFX"
                  className="w-5 h-5 rounded-[2px] bg-[#22242B] hover:bg-[#343640] text-[#E8E9ED] flex items-center justify-center cursor-pointer"
                >
                  <Play className="w-2.5 h-2.5 fill-current" />
                </button>
                <button
                  type="button"
                  onClick={() => onAssignTransitionSfx(s.kind)}
                  title={`Assign ${s.label} to Clip #${selectedClipIdx + 1} transition`}
                  className="h-5 px-1.5 rounded-[2px] bg-[#22242B] hover:bg-[#4DA8C7] hover:text-[#0B1215] text-[9.5px] text-[#C8CAD4] cursor-pointer"
                >
                  Add
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
