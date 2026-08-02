import { useEffect, useRef, useState } from 'react';
import { SpaceScene, type HudState, type TargetLock } from './space/scene';

const INITIAL_HUD: HudState = {
  speed: 0,
  boost: false,
  galaxy: '—',
  galaxyType: '—',
  sector: '0, 0, 0',
  density: 0,
  streamed: 0,
  star: '—',
  spectral: '—',
  bodies: 0,
  nearest: 'Deep Space',
  distance: 0,
  inSystem: false,
  warp: false,
  warpPhase: 'idle',
  warpProgress: 0,
  warpTargetKind: null,
  warpTargetName: '',
  target: null,
};

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hud, setHud] = useState<HudState>(INITIAL_HUD);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    if (!canvasRef.current) return;
    const scene = new SpaceScene(canvasRef.current);
    scene.onHud = setHud;
    scene.start();
    return () => {
      scene.dispose();
    };
  }, []);

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-black font-mono text-cyan-100 select-none">
      <canvas ref={canvasRef} className="block h-full w-full" />

      {/* Start overlay */}
      {!started && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/70 backdrop-blur-sm">
          <div className="mb-2 text-xs tracking-[0.5em] text-cyan-400/70">
            VOXEL FRONTIER · INFINITE PROCEDURAL UNIVERSE
          </div>
          <h1 className="mb-6 bg-gradient-to-r from-cyan-300 via-sky-200 to-indigo-300 bg-clip-text text-5xl font-bold tracking-tight text-transparent md:text-7xl">
            NO&nbsp;VOXEL&apos;S&nbsp;SKY
          </h1>
          <p className="mb-8 max-w-lg text-center text-sm text-cyan-200/60">
            Every galaxy, star, world and grain of voxel terrain derives from a
            single 64-bit seed chain — universe → galaxy → sector → system →
            body. Nothing is stored, nothing is bounded. Fly in any direction
            forever and new sectors stream in from pure math. Point your nose at
            a distant star to lock on, then press F to jump straight to it — or
            coast in manually and watch the system materialise around you.
          </p>
          <button
            onClick={() => {
              setStarted(true);
              canvasRef.current?.requestPointerLock();
            }}
            className="rounded-md border border-cyan-400/40 bg-cyan-500/10 px-8 py-3 text-sm font-semibold tracking-widest text-cyan-100 transition hover:bg-cyan-400/20 hover:shadow-[0_0_30px_rgba(34,211,238,0.35)]"
          >
            ▶ LAUNCH
          </button>
          <Controls />
        </div>
      )}

      {/* Hyperjump overlay — charge (converging lines + tunnel vignette) ->
          flash (screen whites out, hiding the instant teleport) ->
          arrive (burst radiates outward, settles). Fully driven by
          hud.warpProgress so it stays frame-accurate with the 3D FOV kick. */}
      <WarpOverlay
        phase={hud.warpPhase}
        progress={hud.warpProgress}
        kind={hud.warpTargetKind}
        name={hud.warpTargetName}
      />

      {/* HUD */}
      {started && (
        <>
          <div className="pointer-events-none absolute inset-6 z-10 rounded-lg border border-cyan-400/10" />

          {/* Center reticle */}
          <div className="pointer-events-none absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2">
            <div className="h-8 w-8 rounded-full border border-cyan-400/40" />
            <div className="absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-cyan-300" />
          </div>

          {/* Target-lock UI (follows the star on screen) */}
          <TargetReticle target={hud.target} />

          {/* Top-left: galaxy / system readout */}
          <div className="pointer-events-none absolute left-8 top-8 z-10 space-y-1 text-xs">
            <div className="text-[10px] tracking-[0.4em] text-fuchsia-400/60">
              GALAXY · {hud.galaxyType.toUpperCase()}
            </div>
            <div className="text-sm font-bold tracking-wide text-fuchsia-200/90">
              {hud.galaxy}
            </div>
            <div className="mt-3 text-[10px] tracking-[0.4em] text-cyan-500/60">
              {hud.inSystem ? `SYSTEM · CLASS ${hud.spectral}` : 'INTERSTELLAR'}
            </div>
            <div className="text-base font-bold tracking-wide text-cyan-100">
              {hud.inSystem ? hud.star : 'Deep Space'}
            </div>
            <div className="text-[10px] tracking-widest text-cyan-400/70">
              SECTOR [{hud.sector}] · {hud.bodies} BODIES
            </div>
            {/* live sector star density */}
            <div className="flex items-center gap-2 pt-1">
              <span className="text-[9px] tracking-widest text-cyan-500/50">
                DENSITY
              </span>
              <div className="h-1 w-20 overflow-hidden rounded-full bg-cyan-950/70">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-fuchsia-400 transition-all"
                  style={{ width: `${Math.min(100, hud.density * 100)}%` }}
                />
              </div>
              <span className="text-[9px] text-cyan-400/60">
                {hud.streamed} SYS
              </span>
            </div>
          </div>

          {/* Bottom-left telemetry */}
          <div className="pointer-events-none absolute bottom-8 left-8 z-10 space-y-1 text-xs">
            <Row label="VELOCITY" value={`${hud.speed.toFixed(0)} u/s`} />
            <div className="mt-1 h-1.5 w-40 overflow-hidden rounded-full bg-cyan-950/60">
              <div
                className={`h-full rounded-full transition-all ${
                  hud.boost
                    ? 'bg-gradient-to-r from-orange-400 to-amber-300'
                    : 'bg-gradient-to-r from-cyan-500 to-sky-300'
                }`}
                style={{ width: `${Math.min(100, (hud.speed / 160) * 100)}%` }}
              />
            </div>
            {hud.boost && (
              <div className="mt-1 animate-pulse text-[10px] font-bold tracking-widest text-orange-300">
                ⚡ PULSE DRIVE ENGAGED
              </div>
            )}
          </div>

          {/* Bottom-right nav */}
          <div className="pointer-events-none absolute bottom-8 right-8 z-10 text-right text-xs">
            <div className="text-[10px] tracking-widest text-cyan-500/60">
              NEAREST BODY
            </div>
            <div className="text-lg font-bold tracking-wide text-cyan-100">
              {hud.nearest}
            </div>
            <div className="text-cyan-300/70">
              {hud.distance > 9000 ? '∞' : `${hud.distance.toFixed(0)} u`}
            </div>
          </div>

          {/* Controls hint */}
          <div className="pointer-events-none absolute right-8 top-8 z-10 text-right text-[10px] leading-relaxed text-cyan-400/40">
            <div>W/S · THRUST</div>
            <div>A/D · STRAFE-ROLL</div>
            <div>SPACE/C · UP/DOWN</div>
            <div>SHIFT · PULSE DRIVE</div>
            <div>F · JUMP TO LOCKED TARGET</div>
            <div>MOUSE · AIM / STEER</div>
          </div>
        </>
      )}
    </div>
  );
}

function TargetReticle({ target }: { target: TargetLock | null }) {
  if (!target || !target.onScreen) return null;
  const left = `${(target.sx * 100).toFixed(2)}%`;
  const top = `${(target.sy * 100).toFixed(2)}%`;
  const locked = target.locked;
  const color = target.color;
  const distKu = target.distance / 1000;

  return (
    <div
      className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2 transition-transform duration-75"
      style={{ left, top }}
    >
      {/* Rotating bracket ring */}
      <div
        className={`relative h-24 w-24 ${locked ? 'animate-none' : 'lock-spin'}`}
      >
        {/* four corner brackets */}
        {[
          'left-0 top-0 border-l-2 border-t-2',
          'right-0 top-0 border-r-2 border-t-2',
          'left-0 bottom-0 border-l-2 border-b-2',
          'right-0 bottom-0 border-r-2 border-b-2',
        ].map((c, i) => (
          <div
            key={i}
            className={`absolute h-5 w-5 ${c}`}
            style={{ borderColor: locked ? color : 'rgba(103,232,249,0.55)' }}
          />
        ))}
        {/* inner ring pulses when locked */}
        <div
          className={`absolute left-1/2 top-1/2 h-14 w-14 -translate-x-1/2 -translate-y-1/2 rounded-full border ${
            locked ? 'animate-ping' : ''
          }`}
          style={{
            borderColor: locked ? color : 'rgba(103,232,249,0.35)',
            opacity: locked ? 0.5 : 0.3,
          }}
        />
        {/* solid dot */}
        <div
          className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{ background: color }}
        />
      </div>

      {/* Label card */}
      <div
        className="absolute left-1/2 top-full mt-2 w-max -translate-x-1/2 rounded-md border px-3 py-1.5 text-left font-mono backdrop-blur-sm"
        style={{
          borderColor: locked ? color : 'rgba(103,232,249,0.3)',
          background: 'rgba(3,6,16,0.65)',
          boxShadow: locked ? `0 0 20px ${color}66` : 'none',
        }}
      >
        <div className="flex items-center gap-2">
          <span
            className="inline-block h-2 w-2 rounded-full"
            style={{ background: color }}
          />
          <span
            className="text-[9px] font-bold tracking-[0.3em]"
            style={{ color: locked ? color : 'rgba(103,232,249,0.7)' }}
          >
            {target.kind === 'planet' ? 'PLANET' : 'STAR'}
          </span>
          <span
            className="text-xs font-bold tracking-wide"
            style={{ color: locked ? color : '#a5f3fc' }}
          >
            {target.name}
          </span>
          <span className="rounded bg-white/10 px-1 text-[9px] font-bold text-white/70">
            {target.spectral}
          </span>
        </div>
        <div className="mt-0.5 flex items-center gap-3 text-[9px] tracking-widest text-cyan-300/60">
          <span>
            {distKu >= 1
              ? `${distKu.toFixed(1)} ku`
              : `${target.distance.toFixed(0)} u`}
          </span>
          {target.kind === 'star' && <span>{target.bodies} BODIES</span>}
        </div>
        <div
          className="mt-1 text-[9px] font-bold tracking-[0.3em]"
          style={{ color: locked ? color : 'rgba(103,232,249,0.4)' }}
        >
          {locked
            ? target.kind === 'planet'
              ? '◆ LOCKED · [F] APPROACH'
              : '◆ LOCKED · [F] HYPERJUMP'
            : 'ACQUIRING…'}
        </div>
      </div>
    </div>
  );
}

function WarpOverlay({
  phase,
  progress,
  kind,
  name,
}: {
  phase: HudState['warpPhase'];
  progress: number;
  kind: HudState['warpTargetKind'];
  name: string;
}) {
  if (phase === 'idle') return null;

  const destLabel = kind === 'planet' ? 'APPROACHING' : 'JUMPING TO';
  const lineCount = 18;

  return (
    <div className="pointer-events-none absolute inset-0 z-40 overflow-hidden">
      {/* Tunnel vignette — closes in during charge, stays tight through the
          flash, then opens back up as you arrive. */}
      <div
        className="absolute inset-0 transition-opacity"
        style={{
          background:
            'radial-gradient(circle at center, transparent 0%, rgba(3,8,20,0.2) 45%, rgba(2,4,12,0.92) 100%)',
          opacity:
            phase === 'charge' ? progress * 0.9 :
            phase === 'flash' ? 0.9 :
            Math.max(0, 0.9 * (1 - progress)),
        }}
      />

      {/* Charge: thin lines racing inward from the rim toward the ship */}
      {phase === 'charge' && (
        <div className="absolute left-1/2 top-1/2 h-0 w-0">
          {Array.from({ length: lineCount }).map((_, i) => {
            const rot = (i * 360) / lineCount;
            const dist = 8 + (1 - progress) * 62; // % of viewport — shrinks inward
            return (
              <div
                key={i}
                className="absolute origin-center rounded-full bg-cyan-100"
                style={{
                  width: `${2 + progress * 10}vmin`,
                  height: 2,
                  left: 0,
                  top: 0,
                  transform: `rotate(${rot}deg) translateX(${dist}vmin)`,
                  opacity: 0.25 + progress * 0.65,
                  boxShadow: '0 0 10px rgba(165,243,252,0.85)',
                }}
              />
            );
          })}
        </div>
      )}

      {/* Flash: instant white/cyan bloom hides the teleport itself */}
      {phase === 'flash' && (
        <div
          className="absolute inset-0 bg-white"
          style={{ opacity: 0.15 + Math.sin(progress * Math.PI) * 0.85 }}
        />
      )}

      {/* Arrive: burst of streaks radiating back out, fading as it settles */}
      {phase === 'arrive' && (
        <div className="absolute left-1/2 top-1/2 h-0 w-0">
          {Array.from({ length: lineCount }).map((_, i) => {
            const rot = (i * 360) / lineCount + 10;
            const dist = progress * 70;
            const fade = Math.max(0, 1 - progress * 1.3);
            return (
              <div
                key={i}
                className="absolute origin-center rounded-full bg-cyan-100"
                style={{
                  width: `${4 + progress * 16}vmin`,
                  height: 2,
                  left: 0,
                  top: 0,
                  transform: `rotate(${rot}deg) translateX(${dist}vmin)`,
                  opacity: fade * 0.8,
                  boxShadow: '0 0 10px rgba(165,243,252,0.7)',
                }}
              />
            );
          })}
        </div>
      )}

      {/* Status readout */}
      <div
        className="absolute left-1/2 top-[62%] -translate-x-1/2 text-center transition-opacity"
        style={{ opacity: phase === 'flash' ? 0 : 1 }}
      >
        <div className="text-sm font-bold tracking-[0.4em] text-cyan-200">
          {phase === 'charge' && 'CHARGING HYPERDRIVE'}
          {phase === 'arrive' && (kind === 'planet' ? 'APPROACH COMPLETE' : 'HYPERJUMP COMPLETE')}
        </div>
        {phase === 'charge' && (
          <>
            <div className="mt-2 text-[10px] tracking-widest text-cyan-400/70">
              {destLabel} {name.toUpperCase()}
            </div>
            <div className="mx-auto mt-3 h-1 w-56 overflow-hidden rounded-full bg-cyan-950/70">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-white"
                style={{ width: `${progress * 100}%` }}
              />
            </div>
          </>
        )}
        {phase === 'arrive' && (
          <div className="mt-2 text-[10px] tracking-widest text-cyan-400/70">
            {name.toUpperCase()}
          </div>
        )}
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-[10px] tracking-widest text-cyan-500/60">
        {label}
      </span>
      <span className="font-bold text-cyan-100">{value}</span>
    </div>
  );
}

function Controls() {
  const items = [
    ['W / S', 'Thrust forward / back'],
    ['A / D', 'Strafe & roll'],
    ['SPACE / C', 'Ascend / descend'],
    ['SHIFT', 'Pulse drive (boost)'],
    ['F', 'Hyperjump to locked star'],
    ['MOUSE', 'Aim at a star to lock'],
  ];
  return (
    <div className="mt-10 grid grid-cols-1 gap-1 text-[11px] text-cyan-300/50 sm:grid-cols-2">
      {items.map(([k, d]) => (
        <div key={k} className="flex items-center gap-2">
          <span className="rounded border border-cyan-400/20 bg-cyan-400/5 px-2 py-0.5 font-bold text-cyan-200/70">
            {k}
          </span>
          <span>{d}</span>
        </div>
      ))}
    </div>
  );
}
