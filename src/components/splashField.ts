/**
 * Canvas layer of the boot splash: particles spiral in from the edges and
 * converge on the radar ("signal acquisition"), fine dust drifts while the
 * boot log runs, and on exit everything bursts outward as warp streaks.
 *
 * Pure drawing, no React: `SplashScreen` drives it from its rAF loop.
 */

interface Converger {
  theta: number;
  startR: number;
  spin: number;
  delay: number;
  duration: number;
  hue: number;
  width: number;
}

interface Dust {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  phase: number;
}

interface Streak {
  theta: number;
  r0: number;
  speed: number;
  hue: number;
}

const CONVERGERS = 170;
const DUST = 70;
const STREAKS = 240;

/** Seeded PRNG so a replay looks identical to the boot run. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const easeInCubic = (x: number) => x * x * x;

export class SplashField {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private convergers: Converger[] = [];
  private dust: Dust[] = [];
  private streaks: Streak[] = [];

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d canvas unavailable');
    this.ctx = ctx;
    this.resize();
    const rand = mulberry32(0x6d70);
    for (let i = 0; i < CONVERGERS; i++) {
      this.convergers.push({
        theta: rand() * Math.PI * 2,
        startR: 0.55 + rand() * 0.6,
        spin: (rand() < 0.5 ? -1 : 1) * (0.5 + rand() * 0.9),
        delay: rand() * 380,
        duration: 650 + rand() * 450,
        // Cyan (190) → indigo (235) → magenta (295), the icon gradient.
        hue: 190 + rand() * 105,
        width: 0.6 + rand() * 1.4,
      });
    }
    for (let i = 0; i < DUST; i++) {
      this.dust.push({
        x: rand(),
        y: rand(),
        vx: (rand() - 0.5) * 0.012,
        vy: -0.004 - rand() * 0.014,
        r: 0.4 + rand() * 1.2,
        phase: rand() * Math.PI * 2,
      });
    }
    for (let i = 0; i < STREAKS; i++) {
      this.streaks.push({
        theta: rand() * Math.PI * 2,
        r0: 10 + rand() * 180,
        speed: 0.7 + rand() * 0.9,
        hue: 185 + rand() * 120,
      });
    }
  }

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = this.canvas.clientWidth;
    this.h = this.canvas.clientHeight;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /**
   * @param t     ms since the splash started
   * @param cx    radar centre in CSS px
   * @param cy
   * @param exitT ms since the exit began, or null while still booting
   */
  draw(t: number, cx: number, cy: number, exitT: number | null): void {
    const { ctx, w, h } = this;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const reach = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy));

    if (exitT === null) {
      this.drawConvergers(t, cx, cy, reach);
      this.drawDust(t);
    } else {
      this.drawWarp(exitT, cx, cy, reach);
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawConvergers(t: number, cx: number, cy: number, reach: number) {
    const { ctx } = this;
    for (const p of this.convergers) {
      const local = (t - p.delay) / p.duration;
      if (local <= 0 || local >= 1) continue;
      const pos = (q: number) => {
        const e = easeInCubic(q);
        const r = p.startR * reach * (1 - e) + 26 * e;
        const a = p.theta + p.spin * e;
        return [cx + Math.cos(a) * r, cy + Math.sin(a) * r] as const;
      };
      const [x1, y1] = pos(local);
      const [x0, y0] = pos(Math.max(0, local - 0.09));
      const alpha = Math.min(1, local * 3) * (1 - Math.pow(local, 6));
      ctx.strokeStyle = `hsla(${p.hue}, 95%, 70%, ${alpha * 0.85})`;
      ctx.lineWidth = p.width;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  }

  private drawDust(t: number) {
    const { ctx, w, h } = this;
    const fade = Math.min(1, Math.max(0, (t - 500) / 600));
    if (fade <= 0) return;
    for (const d of this.dust) {
      const x = (((d.x + d.vx * (t / 100)) % 1) + 1) % 1;
      const y = (((d.y + d.vy * (t / 100)) % 1) + 1) % 1;
      const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(d.phase + t / 380));
      ctx.fillStyle = `rgba(165, 216, 255, ${0.5 * twinkle * fade})`;
      ctx.beginPath();
      ctx.arc(x * w, y * h, d.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawWarp(exitT: number, cx: number, cy: number, reach: number) {
    const { ctx } = this;
    const k = Math.min(1, exitT / 620);
    const alpha = 1 - Math.pow(k, 2);
    if (alpha <= 0) return;
    for (const s of this.streaks) {
      const travel = Math.pow(k, 1.6) * reach * 1.3 * s.speed;
      const head = s.r0 + travel;
      const len = 8 + k * 220 * s.speed;
      const tail = Math.max(0, head - len);
      const cos = Math.cos(s.theta);
      const sin = Math.sin(s.theta);
      const grad = ctx.createLinearGradient(
        cx + cos * tail,
        cy + sin * tail,
        cx + cos * head,
        cy + sin * head,
      );
      grad.addColorStop(0, `hsla(${s.hue}, 95%, 70%, 0)`);
      grad.addColorStop(1, `hsla(${s.hue}, 100%, 82%, ${alpha})`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = 0.8 + k * 1.6 * s.speed;
      ctx.beginPath();
      ctx.moveTo(cx + cos * tail, cy + sin * tail);
      ctx.lineTo(cx + cos * head, cy + sin * head);
      ctx.stroke();
    }
  }
}
