import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import './style.css';
import './files.js';
import { webmcpAvailable } from '@framelumo/webmcp/detect';
import { defineBrandElement } from '@framelumo/media/brand';

// Logo link with the hover menu of every tool (the same one the tools show).
defineBrandElement();

// Tools for AI agents in the browser (WebMCP): the list of tools and My files. Loaded only when the
// browser offers WebMCP.
if (webmcpAvailable()) void import('@framelumo/webmcp/site').then((m) => m.registerSiteTools(''));

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

/* ---------- Hero: flowing ribbons of light ---------- */

const canvas = document.querySelector('.hero-canvas');
const ctx = canvas?.getContext('2d');

if (canvas && ctx) {
  const ribbons = [
    { color: [124, 92, 255], y: 0.5, amp: 0.16, freq: 1.1, speed: 0.13, phase: 0 },
    { color: [34, 211, 238], y: 0.56, amp: 0.12, freq: 1.6, speed: -0.1, phase: 2 },
    { color: [255, 79, 139], y: 0.62, amp: 0.14, freq: 0.9, speed: 0.08, phase: 4 },
    { color: [255, 181, 71], y: 0.68, amp: 0.09, freq: 1.9, speed: -0.06, phase: 1 },
  ];
  const STRANDS = 14;
  let width = 0;
  let height = 0;
  let pointerX = 0.5;
  let pointerY = 0.5;
  let smoothX = 0.5;
  let smoothY = 0.5;
  let running = false;
  let visible = true;
  let raf = 0;

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const rect = canvas.getBoundingClientRect();
    width = rect.width;
    height = rect.height;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const draw = (time) => {
    const t = time / 1000;
    smoothX += (pointerX - smoothX) * 0.04;
    smoothY += (pointerY - smoothY) * 0.04;
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'lighter';
    const step = Math.max(6, width / 160);
    const lift = (smoothY - 0.5) * 0.08;

    for (const r of ribbons) {
      const [cr, cg, cb] = r.color;
      for (let s = 0; s < STRANDS; s++) {
        const k = s / (STRANDS - 1) - 0.5; // -0.5 .. 0.5 across the ribbon
        ctx.beginPath();
        for (let x = -step; x <= width + step; x += step) {
          const u = x / width;
          // Ribbon twists: strands spread apart and pinch together along the width.
          const twist = Math.sin(u * Math.PI * r.freq * 1.3 + t * r.speed * 3 + r.phase);
          const y =
            (r.y + lift) * height +
            Math.sin(u * Math.PI * 2 * r.freq + t * r.speed * 4 + r.phase) * r.amp * height +
            Math.sin(u * Math.PI * 5 + t * 0.5 + r.phase + (smoothX - 0.5) * 2) * 0.02 * height +
            k * twist * 0.09 * height;
          if (x === -step) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        const edge = 1 - Math.abs(k) * 1.6;
        ctx.strokeStyle = `rgba(${cr},${cg},${cb},${0.05 + 0.13 * Math.max(edge, 0)})`;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  };

  const loop = (time) => {
    draw(time);
    raf = requestAnimationFrame(loop);
  };

  const update = () => {
    const shouldRun = visible && !document.hidden && !reduceMotion.matches;
    if (shouldRun && !running) {
      running = true;
      raf = requestAnimationFrame(loop);
    } else if (!shouldRun && running) {
      running = false;
      cancelAnimationFrame(raf);
    }
    if (!shouldRun) draw(8000); // one still frame
  };

  resize();
  update();
  new ResizeObserver(() => {
    resize();
    if (!running) draw(8000);
  }).observe(canvas);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  }).observe(canvas);
  document.addEventListener('visibilitychange', update);
  reduceMotion.addEventListener('change', update);
  window.addEventListener(
    'pointermove',
    (e) => {
      pointerX = e.clientX / window.innerWidth;
      pointerY = e.clientY / window.innerHeight;
    },
    { passive: true },
  );
}

/* ---------- Cards: spotlight that follows the cursor ---------- */

for (const card of document.querySelectorAll('.card')) {
  card.addEventListener('pointermove', (e) => {
    const rect = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
    card.style.setProperty('--my', `${e.clientY - rect.top}px`);
  });
}
