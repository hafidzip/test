/**
 * Heads-up display & screens, rendered in React:
 * loading screen, title / pause menu, crosshair, hotbar, debug stats,
 * selected-item toast, underwater tint and cinematic vignette.
 */

import { useEffect, useState } from 'react';
import {
  Box, Droplets, Footprints, Gauge, Hammer, Keyboard, Layers, Moon, Mountain,
  Mouse, Play, Rocket, Sparkles, Sun, TreePine, Volume2, VolumeX, Waves,
} from 'lucide-react';
import type { HotbarItem, HudStats } from '../game/engine';

export interface HudProps {
  phase: 'loading' | 'ready';
  locked: boolean;
  hasPlayed: boolean;
  progress: number;
  label: string;
  selected: number;
  items: HotbarItem[];
  stats: HudStats | null;
  seed: number;
  onPlay: () => void;
}

const TIPS = [
  'Did you know? Every texture is painted by code.',
  'Tip: hold Shift to sprint across the plains.',
  'Tip: the scroll wheel changes your hotbar slot.',
  'The world is generated from a single random seed.',
  'Snowy taigas hide the tallest spruce trees.',
  'Try building underwater — glass looks great.',
];

function Crosshair() {
  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center mix-blend-difference">
      <div className="h-[2px] w-[18px] bg-white" />
      <div className="absolute h-[18px] w-[2px] bg-white" />
    </div>
  );
}

function Hotbar({ items, selected }: { items: HotbarItem[]; selected: number }) {
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!items.length) return;
    setToast(items[selected].name);
    const t = setTimeout(() => setToast(null), 1400);
    return () => clearTimeout(t);
  }, [selected, items]);

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex flex-col items-center gap-3">
      {toast && (
        <div key={selected + toast} className="toast font-pixel text-[11px] text-white/95 [text-shadow:2px_2px_0_rgba(0,0,0,0.8)]">
          {toast}
        </div>
      )}
      <div className="flex gap-1 rounded-md border-2 border-black/60 bg-black/45 p-1 backdrop-blur-sm">
        {items.map((it, i) => (
          <div
            key={it.id}
            className={`relative flex h-12 w-12 items-center justify-center rounded-sm border-2 transition-all duration-100 ${
              i === selected
                ? 'scale-110 border-white bg-white/15 shadow-[0_0_12px_rgba(255,255,255,0.25)]'
                : 'border-neutral-500/70 bg-neutral-800/60'
            }`}
          >
            <img src={it.icon} alt={it.name} className="pixelated h-9 w-9" draggable={false} />
            <span className="absolute left-0.5 top-0 font-vt text-xs leading-none text-white/80 [text-shadow:1px_1px_0_#000]">
              {i + 1}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function StatChip({ stats, seed }: { stats: HudStats; seed: number }) {
  return (
    <div className="pointer-events-none absolute left-4 top-4 z-20 flex flex-col gap-1.5 font-vt text-sm leading-none text-white/90">
      <div className="flex items-center gap-3 rounded bg-black/40 px-2.5 py-1.5 backdrop-blur-sm">
        <span className="text-emerald-300">{stats.fps} FPS</span>
        <span className="text-white/50">|</span>
        <span>
          XYZ {stats.x} / {stats.y} / {stats.z}
        </span>
      </div>
      <div className="flex items-center gap-2 rounded bg-black/40 px-2.5 py-1.5 backdrop-blur-sm">
        <Mountain className="h-3.5 w-3.5 text-amber-300" />
        <span>{stats.biome}</span>
        <span className="text-white/50">|</span>
        {stats.isDay ? <Sun className="h-3.5 w-3.5 text-yellow-300" /> : <Moon className="h-3.5 w-3.5 text-indigo-300" />}
        <span>{stats.isDay ? 'Day' : 'Night'}</span>
        <span className="text-white/50">|</span>
        {stats.muted ? <VolumeX className="h-3.5 w-3.5 text-red-300" /> : <Volume2 className="h-3.5 w-3.5 text-sky-300" />}
        <span className="text-white/40">seed {seed}</span>
      </div>
    </div>
  );
}

/** cockpit readout while flying */
function PilotChip({ stats }: { stats: HudStats }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-24 z-20 flex flex-col items-center gap-2">
      <div className="flex items-center gap-4 rounded-md border-2 border-cyan-400/40 bg-slate-950/70 px-4 py-2 font-vt text-lg leading-none text-cyan-200 backdrop-blur-sm">
        <Rocket className="h-4 w-4 text-cyan-300" />
        <span className="text-cyan-50">{stats.shipSpeed} b/s</span>
        <span className="text-white/40">|</span>
        <span>ALT {stats.shipAlt}</span>
        <span className="text-white/40">|</span>
        <span className="text-cyan-300/90">ION DRIVE</span>
      </div>
      <div className="font-vt rounded bg-black/40 px-3 py-1 text-sm text-white/70">
        <b className="text-white/90">W/S</b> thrust · <b className="text-white/90">A/D</b> strafe ·{' '}
        <b className="text-white/90">Space</b> rise · <b className="text-white/90">Shift</b> drop ·{' '}
        <b className="text-cyan-300">E</b> disembark
      </div>
    </div>
  );
}

/** "press E to board" proximity prompt */
function BoardPrompt() {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-1/3 z-20 flex justify-center">
      <div className="flex animate-pulse items-center gap-2 rounded-md border border-cyan-300/50 bg-slate-950/70 px-4 py-2 font-vt text-lg text-cyan-100 backdrop-blur-sm">
        <Rocket className="h-4 w-4 text-cyan-300" />
        Press <b className="mx-1 rounded border border-white/40 bg-white/10 px-1.5 text-white">E</b> to board the spaceship
      </div>
    </div>
  );
}

function ControlsHint() {
  return (
    <div className="pointer-events-none absolute bottom-4 right-4 z-20 hidden flex-col gap-1 rounded bg-black/35 px-3 py-2 font-vt text-sm leading-tight text-white/70 backdrop-blur-sm md:flex">
      <span><b className="text-white/90">LMB</b> mine · <b className="text-white/90">RMB</b> place</span>
      <span><b className="text-white/90">Bucket</b>: RMB pour · scoop</span>
      <span><b className="text-white/90">Shift</b> sprint · <b className="text-white/90">M</b> mute</span>
      <span><b className="text-white/90">Esc</b> release cursor</span>
    </div>
  );
}

function LoadingScreen({ progress, label }: { progress: number; label: string }) {
  const [tip] = useState(() => TIPS[Math.floor(Math.random() * TIPS.length)]);
  return (
    <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-[#0b0e14]">
      <div className="absolute inset-0 opacity-40 [background:radial-gradient(ellipse_at_center,rgba(60,90,160,0.35),transparent_65%)]" />
      <h1 className="font-pixel text-center text-3xl leading-relaxed text-white md:text-5xl [text-shadow:4px_4px_0_rgba(0,0,0,0.75)]">
        MINECRAFT
        <span className="block text-lg text-emerald-400 md:text-2xl">REACT CLONE</span>
      </h1>
      <div className="mt-10 w-72 md:w-96">
        <div className="font-pixel mb-3 text-center text-[10px] text-white/70">{label}…</div>
        <div className="h-5 rounded-sm border-2 border-black bg-neutral-800 shadow-[inset_0_2px_6px_rgba(0,0,0,0.7)]">
          <div
            className="h-full bg-gradient-to-b from-emerald-300 via-emerald-500 to-emerald-700 transition-[width] duration-150"
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>
        <div className="font-vt mt-2 text-center text-sm text-white/50">{Math.round(progress * 100)}%</div>
      </div>
      <div className="font-vt absolute bottom-8 px-6 text-center text-base text-white/45">{tip}</div>
    </div>
  );
}

function MenuScreen({ paused, onPlay, stats, seed }: { paused: boolean; onPlay: () => void; stats: HudStats | null; seed: number }) {
  return (
    <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-black/45 backdrop-blur-[3px]">
      <h1 className="font-pixel text-center text-2xl leading-relaxed text-white md:text-5xl [text-shadow:4px_4px_0_rgba(0,0,0,0.8)]">
        {paused ? 'PAUSED' : (
          <>
            MINECRAFT
            <span className="block text-base text-emerald-400 md:text-2xl">REACT CLONE</span>
          </>
        )}
      </h1>

      <button
        onClick={onPlay}
        className="group font-pixel mt-10 flex items-center gap-3 rounded-md border-b-4 border-emerald-800 bg-emerald-600 px-8 py-4 text-xs text-white transition-all duration-100 hover:bg-emerald-500 hover:shadow-[0_0_30px_rgba(16,185,129,0.45)] active:translate-y-0.5 active:border-b-2 md:text-sm"
      >
        <Play className="h-4 w-4 transition-transform group-hover:scale-125" />
        {paused ? 'CLICK TO RESUME' : 'CLICK TO PLAY'}
      </button>

      <div className="mt-10 grid grid-cols-2 gap-x-10 gap-y-2.5 font-vt text-base text-white/75 md:grid-cols-3 md:text-lg">
        <span className="flex items-center gap-2"><Keyboard className="h-4 w-4 text-sky-300" /> WASD — move</span>
        <span className="flex items-center gap-2"><Mouse className="h-4 w-4 text-sky-300" /> Mouse — look</span>
        <span className="flex items-center gap-2"><Footprints className="h-4 w-4 text-sky-300" /> Space — jump / swim</span>
        <span className="flex items-center gap-2"><Gauge className="h-4 w-4 text-sky-300" /> Shift — sprint</span>
        <span className="flex items-center gap-2"><Hammer className="h-4 w-4 text-sky-300" /> Left click — mine</span>
        <span className="flex items-center gap-2"><Box className="h-4 w-4 text-sky-300" /> Right click — place</span>
        <span className="flex items-center gap-2"><Layers className="h-4 w-4 text-sky-300" /> 1–9 / wheel — select</span>
        <span className="flex items-center gap-2"><Droplets className="h-4 w-4 text-sky-300" /> Bucket — pour / scoop</span>
        <span className="flex items-center gap-2"><Rocket className="h-4 w-4 text-cyan-300" /> E — board spaceship</span>
        <span className="flex items-center gap-2">
          {stats?.muted ? <VolumeX className="h-4 w-4 text-red-300" /> : <Volume2 className="h-4 w-4 text-sky-300" />} M — mute
        </span>
      </div>

      <div className="mt-8 flex items-center gap-4 font-vt text-sm text-white/45">
        <span className="flex items-center gap-1.5"><TreePine className="h-3.5 w-3.5" /> 5 biomes</span>
        <span className="flex items-center gap-1.5"><Waves className="h-3.5 w-3.5" /> dynamic water</span>
        <span className="flex items-center gap-1.5"><Sparkles className="h-3.5 w-3.5" /> day/night cycle</span>
        <span className="text-white/30">seed {seed}</span>
      </div>
    </div>
  );
}

export function HUD({ phase, locked, hasPlayed, progress, label, selected, items, stats, seed, onPlay }: HudProps) {
  const playing = phase === 'ready' && locked;
  const showMenu = phase === 'ready' && !locked;

  return (
    <>
      {/* permanent cinematic vignette */}
      <div className="pointer-events-none absolute inset-0 z-10 [background:radial-gradient(ellipse_at_center,transparent_55%,rgba(0,0,0,0.42)_100%)]" />

      {/* underwater tint */}
      {stats?.underwater && playing && (
        <div className="pointer-events-none absolute inset-0 z-10 bg-blue-600/25 backdrop-blur-[1px]" />
      )}

      {playing && (
        <>
          {stats?.piloting ? (
            <PilotChip stats={stats} />
          ) : (
            <>
              <Crosshair />
              <Hotbar items={items} selected={selected} />
              <ControlsHint />
            </>
          )}
          {stats?.shipNear && <BoardPrompt />}
          {stats && <StatChip stats={stats} seed={seed} />}
        </>
      )}

      {phase === 'loading' && <LoadingScreen progress={progress} label={label} />}
      {showMenu && <MenuScreen paused={hasPlayed} onPlay={onPlay} stats={stats} seed={seed} />}
    </>
  );
}
