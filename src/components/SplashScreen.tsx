import { useCallback, useEffect, useRef, useState } from 'react';
// Bundled (not CDN) so the production CSP's font-src 'self' allows them.
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import { getUiPreferences } from '@/lib/preferences';
import { SplashField } from './splashField';

/** Fired by Settings → "Preview" to replay the boot splash in place. */
export const REPLAY_SPLASH_EVENT = 'modelprobe:replay-splash';

const APP_VERSION =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.0';

const TITLE = 'ModelProbe';
/** "Model" is set light, "Probe" heavy. */
const TITLE_HEAVY_FROM = 5;
const GLYPHS = '01<>/\\[]{}#*+=?^~ABCDEFXZ';

/** Timeline, in ms from mount. Mirrors the keyframe delays in index.css. */
const T_TITLE_START = 560;
const T_TITLE_STEP = 58;
const T_PROGRESS_START = 600;
const T_PROGRESS_END = 2150;
const T_SWEEP_START = 500;
/** Radar sweep speed, degrees per ms (one turn ≈ 1.2s). */
const SWEEP_SPEED = 0.3;
const T_EXIT = 2400;
const EXIT_MS = 720;

const BOOT_LINES: Array<{ op: string; target: string; status: string }> = [
  { op: 'INIT', target: 'core.runtime', status: 'OK' },
  { op: 'LOAD', target: 'models.dev catalog', status: 'OK' },
  { op: 'LINK', target: 'ipc.bridge', status: 'OK' },
  { op: 'ARM', target: 'probe.engine', status: 'READY' },
];

/**
 * Endpoints the sweep "discovers". `angle` is clockwise from 12 o'clock,
 * `r` the blip's distance from the radar centre (radar radius is 110).
 */
const BLIPS: Array<{ name: string; ms: number; angle: number; r: number }> = [
  { name: 'OPENAI', ms: 212, angle: 50, r: 84 },
  { name: 'CLAUDE', ms: 340, angle: 118, r: 92 },
  { name: 'GEMINI', ms: 188, angle: 242, r: 88 },
  { name: 'DEEPSEEK', ms: 96, angle: 298, r: 80 },
  { name: 'GROK', ms: 251, angle: 342, r: 94 },
];
const LABEL_R = 150;

// Pulse waveform of the app icon, in the radar's 240×240 space.
const PULSE_PATH =
  'M22 126 H84 L93 134 L108 56 L124 178 L138 100 L148 138 L156 122 H192';

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function shouldPlayOnBoot(): boolean {
  return getUiPreferences().launchAnimation && !prefersReducedMotion();
}

/** Cheap deterministic hash so a glyph only changes every ~45ms, not every frame. */
function glyphAt(index: number, bucket: number): string {
  const h = Math.imul(index * 374761393 + bucket * 668265263, 1274126177);
  return GLYPHS[Math.abs(h ^ (h >>> 15)) % GLYPHS.length]!;
}

type CharState = 'hidden' | 'scramble' | 'done';

function titleChars(t: number): Array<{ state: CharState; glyph: string }> {
  return Array.from(TITLE, (_, i) => {
    const settleAt = T_TITLE_START + 260 + i * T_TITLE_STEP;
    const appearAt = T_TITLE_START + i * (T_TITLE_STEP / 2);
    if (t >= settleAt) return { state: 'done', glyph: '' };
    if (t >= appearAt)
      return { state: 'scramble', glyph: glyphAt(i, Math.floor(t / 45)) };
    return { state: 'hidden', glyph: '' };
  });
}

function progressAt(t: number): number {
  const x = Math.min(
    1,
    Math.max(0, (t - T_PROGRESS_START) / (T_PROGRESS_END - T_PROGRESS_START)),
  );
  // easeInOutCubic, so the counter hesitates then races to 100 like a real boot.
  const eased = x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  return Math.round(eased * 100);
}

function sweepAngle(t: number): number {
  return Math.max(0, t - T_SWEEP_START) * SWEEP_SPEED;
}

function polar(angleDeg: number, r: number): [number, number] {
  const a = (angleDeg * Math.PI) / 180;
  return [Math.sin(a) * r, -Math.cos(a) * r];
}

function RadarBlips({ sweep }: { sweep: number }) {
  return (
    <svg viewBox="-220 -220 440 440" className="mp-splash-blips">
      {BLIPS.map((b) => {
        if (sweep < b.angle) return null;
        const [bx, by] = polar(b.angle, b.r);
        const [ex, ey] = polar(b.angle, LABEL_R - 22);
        const right = ex >= 0;
        const lx = ex + (right ? 18 : -18);
        return (
          <g key={b.name} className="mp-splash-blip">
            <circle className="mp-splash-blip-ping" cx={bx} cy={by} r="4" />
            <circle className="mp-splash-blip-dot" cx={bx} cy={by} r="2.6" />
            <polyline
              className="mp-splash-blip-lead"
              points={`${bx},${by} ${ex},${ey} ${lx},${ey}`}
              pathLength={100}
            />
            <text
              className="mp-splash-blip-name"
              x={lx + (right ? 4 : -4)}
              y={ey - 3}
              textAnchor={right ? 'start' : 'end'}
            >
              {b.name}
            </text>
            <text
              className="mp-splash-blip-ms"
              x={lx + (right ? 4 : -4)}
              y={ey + 9}
              textAnchor={right ? 'start' : 'end'}
            >
              {`${b.ms}ms · LOCK`}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function SplashRun({ onDone }: { onDone: () => void }) {
  const [t, setT] = useState(0);
  const [exiting, setExiting] = useState(false);
  const [shockAt, setShockAt] = useState<{ x: number; y: number } | null>(null);
  const radarRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const startRef = useRef<number | null>(null);
  const centreRef = useRef<{ x: number; y: number } | null>(null);
  const exitAtRef = useRef<number | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  const radarCentre = useCallback(() => {
    const rect = radarRef.current?.getBoundingClientRect();
    return rect
      ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  }, []);

  const beginExit = useCallback(() => {
    if (exitAtRef.current !== null) return;
    exitAtRef.current = performance.now();
    // The stage blurs out on exit, so the shockwave lives outside it and is
    // pinned to wherever the radar centre was laid out.
    setShockAt(radarCentre());
    setExiting(true);
    window.setTimeout(() => doneRef.current(), EXIT_MS);
  }, [radarCentre]);

  useEffect(() => {
    let field: SplashField | null = null;
    try {
      if (canvasRef.current) field = new SplashField(canvasRef.current);
    } catch {
      field = null; // No 2D canvas (e.g. jsdom): the DOM layers still play.
    }
    const onResize = () => field?.resize();
    window.addEventListener('resize', onResize);

    let raf = 0;
    const tick = (now: number) => {
      if (startRef.current === null) startRef.current = now;
      const elapsed = now - startRef.current;
      const exitT = exitAtRef.current === null ? null : now - exitAtRef.current;
      if (exitT === null) setT(elapsed);
      if (field) {
        // Freeze the centre once the stage starts zooming out on exit.
        if (exitT === null || !centreRef.current) {
          centreRef.current = radarCentre();
        }
        field.draw(elapsed, centreRef.current.x, centreRef.current.y, exitT);
      }
      if (exitT === null && elapsed >= T_EXIT) beginExit();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const skip = () => beginExit();
    window.addEventListener('keydown', skip);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', skip);
      window.removeEventListener('resize', onResize);
    };
  }, [beginExit, radarCentre]);

  const progress = exiting ? 100 : progressAt(t);
  const sweep = sweepAngle(t);
  const chars = titleChars(t);

  return (
    <div
      className="mp-splash"
      data-exiting={exiting || undefined}
      aria-hidden
      onClick={beginExit}
    >
      <div className="mp-splash-grid" />
      <canvas ref={canvasRef} className="mp-splash-canvas" />
      <div className="mp-splash-vignette" />
      <div className="mp-splash-scan" />

      <div className="mp-splash-hud">
        <span className="mp-splash-corner mp-splash-corner--tl">
          MP://BOOT.SEQ
        </span>
        <span className="mp-splash-corner mp-splash-corner--tr">
          BUILD v{APP_VERSION}
        </span>
        <span className="mp-splash-corner mp-splash-corner--bl">
          {t < 1150 ? 'SIGNAL ◌ ACQUIRING' : 'SIGNAL ▲ LOCKED'}
        </span>
        <span className="mp-splash-corner mp-splash-corner--br">
          T+{(Math.min(t, T_EXIT) / 1000).toFixed(2)}s
        </span>
      </div>

      <div className="mp-splash-stage">
        <div ref={radarRef} className="mp-splash-radar">
          <svg viewBox="0 0 240 240" className="mp-splash-hudring">
            <circle
              className="mp-splash-hudring-ticks"
              cx="120"
              cy="120"
              r="124"
            />
            <g className="mp-splash-hudring-arcs">
              <path d="M120 -12 A132 132 0 0 1 252 120" />
              <path d="M120 252 A132 132 0 0 1 -12 120" />
            </g>
            <g className="mp-splash-hudring-arcs mp-splash-hudring-arcs--rev">
              <path d="M27 27 A132 132 0 0 1 72 -3" />
              <path d="M213 213 A132 132 0 0 1 168 243" />
            </g>
          </svg>

          <svg viewBox="0 0 240 240" className="mp-splash-rings">
            <line
              className="mp-splash-axis mp-splash-axis--h"
              x1="0"
              y1="120"
              x2="240"
              y2="120"
            />
            <line
              className="mp-splash-axis mp-splash-axis--v"
              x1="120"
              y1="0"
              x2="120"
              y2="240"
            />
            {[46, 78, 110].map((r, i) => (
              <circle
                key={r}
                className="mp-splash-ring"
                style={{ animationDelay: `${120 + i * 110}ms` }}
                cx="120"
                cy="120"
                r={r}
              />
            ))}
            {[0, 90, 180, 270].map((deg) => (
              <line
                key={deg}
                className="mp-splash-tick"
                x1="120"
                y1="4"
                x2="120"
                y2="16"
                transform={`rotate(${deg} 120 120)`}
              />
            ))}
          </svg>

          <div
            className="mp-splash-sweep"
            style={{
              transform: `rotate(${sweep}deg)`,
              opacity: Math.min(1, Math.max(0, (t - T_SWEEP_START) / 250)),
            }}
          />

          <RadarBlips sweep={sweep} />

          <svg viewBox="0 0 240 240" className="mp-splash-pulse">
            <defs>
              <linearGradient id="mp-splash-grad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#38bdf8" />
                <stop offset="55%" stopColor="#818cf8" />
                <stop offset="100%" stopColor="#e879f9" />
              </linearGradient>
              <filter
                id="mp-splash-glow"
                x="-20%"
                y="-20%"
                width="140%"
                height="140%"
              >
                <feGaussianBlur stdDeviation="4" />
              </filter>
            </defs>
            <path
              className="mp-splash-wave mp-splash-wave--glow"
              d={PULSE_PATH}
              pathLength={1000}
              filter="url(#mp-splash-glow)"
            />
            <path className="mp-splash-wave" d={PULSE_PATH} pathLength={1000} />
            <path
              className="mp-splash-comet"
              d={PULSE_PATH}
              pathLength={1000}
            />
            <circle className="mp-splash-ping" cx="199" cy="122" r="7" />
            <circle
              className="mp-splash-ping mp-splash-ping--late"
              cx="199"
              cy="122"
              r="7"
            />
            <circle className="mp-splash-dot" cx="199" cy="122" r="6.5" />
          </svg>

          <div className="mp-splash-flare" />
        </div>

        <div className="mp-splash-title">
          {chars.map((c, i) => (
            <span
              key={i}
              data-state={c.state}
              className={
                i >= TITLE_HEAVY_FROM
                  ? 'mp-splash-char mp-splash-char--heavy'
                  : 'mp-splash-char'
              }
            >
              <span className="mp-splash-char-final">{TITLE[i]}</span>
              <span className="mp-splash-char-glyph">{c.glyph}</span>
            </span>
          ))}
        </div>
        <div className="mp-splash-tagline">LLM ENDPOINT PROBE</div>

        <div className="mp-splash-boot">
          {BOOT_LINES.map((line, i) => (
            <div
              key={line.op}
              className="mp-splash-line"
              style={{ animationDelay: `${900 + i * 280}ms` }}
            >
              <span className="mp-splash-op">{line.op}</span>
              <span className="mp-splash-target">{line.target}</span>
              <span className="mp-splash-leader" />
              <span
                className="mp-splash-status"
                style={{ animationDelay: `${1080 + i * 280}ms` }}
              >
                {line.status}
              </span>
            </div>
          ))}
          <div className="mp-splash-progress">
            <div className="mp-splash-bar">
              <div
                className="mp-splash-bar-fill"
                style={{ transform: `scaleX(${progress / 100})` }}
              />
            </div>
            <span className="mp-splash-pct">
              {String(progress).padStart(3, '0')}%
            </span>
          </div>
        </div>
      </div>

      {shockAt && (
        <>
          <div
            className="mp-splash-shock"
            style={{ left: shockAt.x, top: shockAt.y }}
          />
          <div
            className="mp-splash-shock mp-splash-shock--late"
            style={{ left: shockAt.x, top: shockAt.y }}
          />
        </>
      )}
      <div className="mp-splash-whiteout" />
    </div>
  );
}

/**
 * Cold-start boot sequence for the main window: particles converge on the
 * radar, the sweep tags endpoints, the icon's pulse traces in and ignites,
 * the wordmark decodes with a glitch, a mock boot log ticks to 100%, then the
 * scene jumps to warp and bursts away. ~2.4s, skippable with a click or any
 * key, and off for reduced motion or when disabled in Settings.
 */
export function SplashScreen() {
  const [run, setRun] = useState<number | null>(() =>
    shouldPlayOnBoot() ? 0 : null,
  );

  useEffect(() => {
    const replay = () => setRun((n) => (n ?? 0) + 1);
    window.addEventListener(REPLAY_SPLASH_EVENT, replay);
    return () => window.removeEventListener(REPLAY_SPLASH_EVENT, replay);
  }, []);

  if (run === null) return null;
  return <SplashRun key={run} onDone={() => setRun(null)} />;
}
