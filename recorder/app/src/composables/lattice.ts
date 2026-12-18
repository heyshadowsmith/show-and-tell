// The empty Canvas's background: contours. Faint topographic lines drift slowly; near the pointer the
// nearest lines light up lime and ripple. (It replaced the corner lattice; the name stayed.)
// Drawn only while the empty Canvas shows. Energy: it draws once and holds still; it animates only
// while the pointer's light moves or settles (a full-window canvas redrawn every frame kept the GPU
// process at ~110% CPU), and not at all for prefers-reduced-motion.
export function lattice(stage: HTMLElement, field: HTMLElement) {
  const cv = field.querySelector('canvas')!, ctx = cv.getContext('2d')!;
  const STEP = 6, GAP = 46, R = 120;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let tx = 0, ty = 0, x = -999, y = -999, lit = 0, want = 0, raf = 0;
  let clock = 0, last = 0;  // time that runs only while it animates, so the lines never jump on restart
  const draw = (t: number) => {
    const W = cv.clientWidth, H = cv.clientHeight, dpr = 1;  // Energy/memory: faint lines don't need Retina (¼ the pixels)
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    ctx.lineWidth = 1; ctx.lineJoin = 'round';
    const time = still.matches ? 0 : t;
    const n = Math.ceil(H / GAP) + 1;
    for (let i = 0; i < n; i++) {
      const row = (i + 0.5) * GAP;
      const q = lit * Math.max(0, 1 - Math.abs(row - y) / (R * 0.75));  // how lit this line is
      ctx.beginPath();
      for (let px = 0; px <= W + STEP; px += STEP) {
        const base = row + 9 * Math.sin(px / 70 + i * 0.8 + time / 3000) + 6 * Math.sin(px / 31 - i);
        const k = lit * Math.max(0, 1 - Math.hypot(px - x, base - y) / R);
        const py = base + k * 14 * Math.sin(px / 9 - time / 180);
        if (px) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      }
      ctx.strokeStyle = q > 0.05 ? `rgba(196,241,65,${(0.12 + q * 0.6).toFixed(3)})` : 'rgba(255,255,255,.06)';
      ctx.stroke();
    }
  };
  const tick = (t: number) => {
    raf = 0;
    if (field.offsetParent === null || document.hidden) return;  // something is on the Canvas, or the tab is away
    x += (tx - x) * 0.16; y += (ty - y) * 0.16; lit += (want - lit) * 0.08;
    if (last) clock += Math.min(t - last, 50);
    last = t;
    draw(clock);
    // Only while the pointer's light moves or settles; then it holds still and costs nothing.
    if (Math.abs(tx - x) + Math.abs(ty - y) > 0.3 || Math.abs(want - lit) > 0.01 || (!still.matches && lit > 0.01)) raf = requestAnimationFrame(tick);
    else last = 0;
  };
  const kick = () => { if (!raf) raf = requestAnimationFrame(tick); };
  stage.addEventListener('pointermove', (e: PointerEvent) => {
    if (field.offsetParent === null) return;
    const r = stage.getBoundingClientRect();
    tx = e.clientX - r.left; ty = e.clientY - r.top;
    if (want === 0 && lit < 0.05) { x = tx; y = ty; }  // arriving: start under the pointer
    want = 1; kick();
  });
  stage.addEventListener('pointerleave', () => { want = 0; kick(); });
  document.addEventListener('visibilitychange', kick);
  // Shown again (the Canvas was cleared) or resized: start drawing.
  new ResizeObserver(kick).observe(field);
  new MutationObserver(kick).observe(stage, { attributes: true, subtree: false });
  kick();
}
