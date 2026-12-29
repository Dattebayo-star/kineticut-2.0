import { useState } from 'react';
import { ChevronRight, Volume2 } from 'lucide-react';
import type { AudioMeterSnapshot } from '../types';
import { ampToMeterPct, gainToDb } from '../utils/timecode';

interface ChannelStripProps {
  id: string;
  label: string;
  sublabel: string;
  volume: number; // 0..1.4
  pan: number; // -1..1
  muted: boolean;
  solo: boolean;
  levelL: number;
  levelR: number;
  isMaster?: boolean;
  expanded?: boolean;
  onVolumeChange: (v: number) => void;
  onPanChange: (p: number) => void;
  onToggleMute: () => void;
  onToggleSolo?: () => void;
}

function MeterBar({ level }: { level: number }) {
  const pct = ampToMeterPct(level);
  return (
    <div className="w-[5px] h-full bg-[#0E0F12] border border-[#24262E] relative overflow-hidden flex flex-col justify-end">
      {/* Real live LED meter gradient responding strictly to actual Web Audio level */}
      <div
        className="w-full transition-[height] duration-75"
        style={{
          height: `${pct}%`,
          background: 'linear-gradient(to top, #1EBE53 0%, #37D660 58%, #E6C42C 82%, #E44859 100%)',
        }}
      />
      {/* Subtle segment hairlines */}
      <div
        className="absolute inset-0 pointer-events-none opacity-35"
        style={{
          backgroundImage: 'repeating-linear-gradient(to bottom, #0E0F12 0px, #0E0F12 1px, transparent 1px, transparent 4px)',
        }}
      />
    </div>
  );
}

function ChannelStrip({
  label,
  sublabel,
  volume,
  pan,
  muted,
  solo,
  levelL,
  levelR,
  isMaster = false,
  expanded = false,
  onVolumeChange,
  onPanChange,
  onToggleMute,
  onToggleSolo,
}: ChannelStripProps) {
  const dbText = muted ? '-∞' : gainToDb(volume);
  const effL = muted ? 0 : levelL;
  const effR = muted ? 0 : levelR;

  return (
    <div
      className={`h-full flex flex-col items-center border-r border-[#111216] shrink-0 select-none ${
        expanded ? 'w-[76px]' : 'w-[54px]'
      } ${isMaster ? 'bg-[#1D1E25]' : 'bg-[#18191F]'}`}
    >
      {/* Top Track Badge */}
      <div className="w-full h-5 bg-[#20222A] border-b border-[#111216] flex items-center justify-center">
        <span className={`text-[9.5px] font-semibold font-mono ${isMaster ? 'text-[#E44859]' : 'text-[#4DA8C7]'}`}>
          {label}
        </span>
      </div>

      {/* Pan Readout / Mini Slider */}
      <div className="w-full px-1 py-1 border-b border-[#24262F] flex flex-col items-center gap-0.5">
        <input
          type="range"
          min={-1}
          max={1}
          step={0.05}
          value={pan}
          onChange={(e) => onPanChange(Number(e.target.value))}
          title={`Pan: ${pan === 0 ? 'Center' : pan < 0 ? `L ${Math.round(-pan * 100)}` : `R ${Math.round(pan * 100)}`}`}
          className="studio-slider-audio !h-[2px]"
        />
        <span className="text-[8.5px] font-mono tabular-nums text-[#7C7E8B]">
          {Math.abs(pan) < 0.04 ? 'C' : pan < 0 ? `L${Math.round(-pan * 100)}` : `R${Math.round(pan * 100)}`}
        </span>
      </div>

      {/* Sublabel */}
      <div className="w-full px-1 py-0.5 text-center truncate text-[9px] text-[#B8BAC4] border-b border-[#22242C]">
        {sublabel}
      </div>

      {/* Solo / Mute Buttons */}
      <div className="flex items-center gap-1 py-1">
        {onToggleSolo ? (
          <button
            type="button"
            onClick={onToggleSolo}
            title="Solo track"
            className={`w-4 h-4 rounded-[2px] border text-[8.5px] font-semibold flex items-center justify-center cursor-pointer ${
              solo
                ? 'bg-[#D99B26] border-[#F0B843] text-[#111216]'
                : 'bg-[#14151A] border-[#343640] text-[#92949F] hover:text-white'
            }`}
          >
            S
          </button>
        ) : (
          <span className="w-4 h-4" />
        )}
        <button
          type="button"
          onClick={onToggleMute}
          title={muted ? 'Unmute track' : 'Mute track'}
          className={`w-4 h-4 rounded-[2px] border text-[8.5px] font-semibold flex items-center justify-center cursor-pointer ${
            muted
              ? 'bg-[#E44859] border-[#EE5868] text-white'
              : 'bg-[#14151A] border-[#343640] text-[#92949F] hover:text-white'
          }`}
        >
          M
        </button>
      </div>

      {/* dB Readout */}
      <div className="font-mono tabular-nums text-[9px] text-[#C8CAD4] pb-0.5">{dbText}</div>

      {/* Fader + Dual Live LED Peak Meters */}
      <div className="flex-1 min-h-0 w-full px-1 pb-1.5 flex items-stretch justify-center gap-1.5">
        {expanded && (
          <div className="flex flex-col justify-between text-[7.5px] font-mono tabular-nums text-[#6C6E7A] py-0.5 select-none">
            <span>0</span>
            <span>-6</span>
            <span>-12</span>
            <span>-24</span>
            <span>-48</span>
          </div>
        )}
        <div className="h-full flex items-center justify-center">
          <input
            type="range"
            aria-label={`${label} volume fader`}
            min={0}
            max={1.4}
            step={0.02}
            value={volume}
            onChange={(e) => onVolumeChange(Number(e.target.value))}
            className="mixer-fader-v"
          />
        </div>
        <div className="h-full flex items-stretch gap-[2px] py-0.5">
          <MeterBar level={effL} />
          <MeterBar level={effR} />
        </div>
      </div>
    </div>
  );
}

interface AudioMixerPanelProps {
  meters: AudioMeterSnapshot;
  a1Volume: number;
  a1Pan: number;
  a1Muted: boolean;
  a2Volume: number;
  a2Muted: boolean;
  a3Volume: number;
  a3Muted: boolean;
  soloTrack: 'a1' | 'a2' | 'a3' | null;
  masterVolume: number;
  masterMuted: boolean;
  expanded?: boolean;
  onCollapse?: () => void;
  onA1VolumeChange: (v: number) => void;
  onA1PanChange: (p: number) => void;
  onToggleA1Mute: () => void;
  onA2VolumeChange: (v: number) => void;
  onToggleA2Mute: () => void;
  onA3VolumeChange: (v: number) => void;
  onToggleA3Mute: () => void;
  onToggleSolo: (track: 'a1' | 'a2' | 'a3') => void;
  onMasterVolumeChange: (v: number) => void;
  onToggleMasterMute: () => void;
}

export function AudioMixerPanel({
  meters,
  a1Volume,
  a1Pan,
  a1Muted,
  a2Volume,
  a2Muted,
  a3Volume,
  a3Muted,
  soloTrack,
  masterVolume,
  masterMuted,
  expanded = false,
  onCollapse,
  onA1VolumeChange,
  onA1PanChange,
  onToggleA1Mute,
  onA2VolumeChange,
  onToggleA2Mute,
  onA3VolumeChange,
  onToggleA3Mute,
  onToggleSolo,
  onMasterVolumeChange,
  onToggleMasterMute,
}: AudioMixerPanelProps) {
  const [a2Pan, setA2Pan] = useState(0);
  const [a3Pan, setA3Pan] = useState(0);
  const [masterPan, setMasterPan] = useState(0);

  return (
    <div className="h-full flex flex-col bg-[#16171C] border-l border-[#111216] min-h-0 select-none">
      {/* Mixer Header */}
      <div className="h-7 shrink-0 px-2 bg-[#1E2027] border-b border-[#111216] flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[10.5px] font-semibold text-[#E8E9ED]">
          <Volume2 className="w-3 h-3 text-[#4DA8C7]" />
          Mixer
        </span>
        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            title="Hide Audio Mixer"
            className="w-5 h-5 rounded-[2px] hover:bg-[#2A2C35] text-[#92949F] hover:text-white flex items-center justify-center cursor-pointer"
          >
            <ChevronRight className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Channel Strips */}
      <div className="flex-1 min-h-0 flex overflow-x-auto">
        <ChannelStrip
          id="a1"
          label="A1"
          sublabel="Music"
          volume={a1Volume}
          pan={a1Pan}
          muted={a1Muted || (soloTrack !== null && soloTrack !== 'a1')}
          solo={soloTrack === 'a1'}
          levelL={meters.a1L}
          levelR={meters.a1R}
          expanded={expanded}
          onVolumeChange={onA1VolumeChange}
          onPanChange={onA1PanChange}
          onToggleMute={onToggleA1Mute}
          onToggleSolo={() => onToggleSolo('a1')}
        />
        <ChannelStrip
          id="a2"
          label="A2"
          sublabel="Clips"
          volume={a2Volume}
          pan={a2Pan}
          muted={a2Muted || (soloTrack !== null && soloTrack !== 'a2')}
          solo={soloTrack === 'a2'}
          levelL={meters.a2L}
          levelR={meters.a2R}
          expanded={expanded}
          onVolumeChange={onA2VolumeChange}
          onPanChange={setA2Pan}
          onToggleMute={onToggleA2Mute}
          onToggleSolo={() => onToggleSolo('a2')}
        />
        <ChannelStrip
          id="a3"
          label="A3"
          sublabel="SFX"
          volume={a3Volume}
          pan={a3Pan}
          muted={a3Muted || (soloTrack !== null && soloTrack !== 'a3')}
          solo={soloTrack === 'a3'}
          levelL={meters.a3L}
          levelR={meters.a3R}
          expanded={expanded}
          onVolumeChange={onA3VolumeChange}
          onPanChange={setA3Pan}
          onToggleMute={onToggleA3Mute}
          onToggleSolo={() => onToggleSolo('a3')}
        />
        <ChannelStrip
          id="m1"
          label="M1"
          sublabel="Main 1"
          volume={masterVolume}
          pan={masterPan}
          muted={masterMuted}
          solo={false}
          levelL={meters.masterL}
          levelR={meters.masterR}
          isMaster
          expanded={expanded}
          onVolumeChange={onMasterVolumeChange}
          onPanChange={setMasterPan}
          onToggleMute={onToggleMasterMute}
        />
      </div>
    </div>
  );
}
