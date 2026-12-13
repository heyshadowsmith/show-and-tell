// Show & Tell board kit: put <script src="/vendor/board/board.js"></script> in a Canvas page's <head>.
// It gives the page, with nothing else to write:
//   - Tailwind (in-browser build, vendored) themed with the house colours: bg, panel, line, ink, muted, lime, rec.
//     Any layout is still possible; this only saves writing CSS.
//   - Dark base styles (background, text, font, padding) so a bare page already looks right.
//   - Optional shortcut tags, mixable with any HTML:
//       <st-option tag="A" title="Studio" vibe="A pro tool" pick="Text sent on Pick">…any HTML…</st-option>
//       <st-window title="Show & Tell" right="0:41" body="grid grid-cols-[22%_1fr_26%]">…panes…</st-window>
//       <st-ring style="left:40%;top:50%;width:60px;height:34px"></st-ring>   (inside a position:relative box)
//       <st-lines n="3"></st-lines>                                           (placeholder text lines)
//       <st-pick text="Option B">Pick B</st-pick>                             (one-click answer)
//       <st-foot pick="Do B" label="Do B">My pick: …</st-foot>                (recommendation box)
//   - /kit.js (Pick buttons, pointing), loaded for you.
//   - Streaming and live patches: while the page is on the Canvas, the recorder sends the file's text as it
//     grows or is edited, and the parts of <body> that changed are swapped in place, without a reload.
(function () {
  if (window.__stBoard) return;
  window.__stBoard = true;

  const THEME = `@theme {
  --color-bg: #0b0d12; --color-panel: #141821; --color-panel2: #10141b; --color-line: #2a303c;
  --color-ink: #e8e6df; --color-muted: #9aa0ab; --color-lime: #c4f141; --color-rec: #e5484d;
  --font-sans: ui-sans-serif, system-ui, -apple-system, sans-serif;
}`;
  const BASE = `
  html { color-scheme: dark; }
  body { margin: 0; background: #0b0d12; color: #e8e6df; font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif; padding: 30px 34px 48px; }
  h1 { font-size: 23px; margin: 0 0 6px; line-height: 1.25; }
  code { font: 0.9em ui-monospace, SFMono-Regular, Menlo, monospace; }
  st-option { display: flex; flex-direction: column; gap: 10px; background: #141821; border: 1px solid #2a303c; border-radius: 14px; padding: 16px; min-width: 0; }
  st-option > .st-h { display: flex; align-items: baseline; gap: 10px; }
  st-option > .st-h .st-tag { font: 800 13px ui-monospace, monospace; color: #0b0d12; background: #c4f141; border-radius: 6px; padding: 2px 8px; }
  st-option > .st-h h2 { font-size: 17px; margin: 0; }
  st-option > .st-vibe { color: #c4f141; font-size: 13px; margin: -6px 0 0; }
  st-option p { margin: 0; color: #9aa0ab; font-size: 13.5px; } st-option p b, st-option li b { color: #e8e6df; }
  st-option ul { list-style: disc; margin: 0; padding-left: 18px; color: #9aa0ab; font-size: 13px; }
  .st-pick, st-pick > button { align-self: flex-start; margin-top: auto; font: 700 14px ui-sans-serif, system-ui, sans-serif; color: #0b0d12; background: #c4f141; border: 0; border-radius: 999px; padding: 8px 18px; cursor: pointer; }
  st-pick { display: contents; }
  st-window { display: grid; grid-template-rows: 24px 1fr; position: relative; aspect-ratio: 16 / 10; border: 1px solid #2a303c; border-radius: 10px; overflow: hidden; background: #0e1016; font-size: 9.5px; }
  st-window > .st-top { display: flex; align-items: center; gap: 8px; padding: 0 9px; border-bottom: 1px solid #2a303c; font-weight: 700; font-size: 10px; white-space: nowrap; }
  st-window > .st-top .st-r { margin-left: auto; font-weight: 500; color: #9aa0ab; }
  st-window > .st-top .st-dot { width: 7px; height: 7px; border-radius: 2px; background: #c4f141; transform: rotate(45deg); }
  st-window > .st-body { position: relative; min-height: 0; }
  st-ring { position: absolute; display: block; border: 1.5px solid #c4f141; border-radius: 50%; box-shadow: 0 0 0 3px rgba(196,241,65,.15); pointer-events: none; }
  st-lines { display: block; } st-lines i { display: block; height: 5px; border-radius: 3px; background: #2a303c; margin: 5px 0; }
  st-foot { display: block; margin-top: 20px; padding: 14px 16px; border: 1px solid #2a303c; border-radius: 12px; background: #141821; color: #9aa0ab; max-width: 110ch; }
  st-foot b { color: #e8e6df; } st-foot .st-pick { margin-left: 10px; }
  /* each part fades in as it arrives: on load, while streaming, and where a patch changed something */
  @keyframes st-in { from { opacity: 0; transform: translateY(6px); } }
  .st-in { animation: st-in .5s cubic-bezier(.2, .7, .2, 1) both; }
  @media (prefers-reduced-motion: reduce) { .st-in { animation-duration: .01s; } }`;

  // Theme + base first, then Tailwind itself, synchronously while the <head> is parsing.
  const css = document.createElement('style'); css.textContent = BASE; document.head.appendChild(css);
  const tw = document.createElement('style'); tw.type = 'text/tailwindcss'; tw.textContent = THEME; document.head.appendChild(tw);
  if (document.readyState === 'loading') document.write('<script src="/vendor/tailwind/tailwind.js"><\/script>');
  else { const s = document.createElement('script'); s.src = '/vendor/tailwind/tailwind.js'; document.head.appendChild(s); }
  if (!document.querySelector('script[src="/kit.js"]')) {
    const k = document.createElement('script'); k.src = '/kit.js'; k.defer = true; document.head.appendChild(k);
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const once = (el) => { if (el.__st) return false; el.__st = true; return true; };
  const pickBtn = (text, label) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'st-pick'; b.dataset.pick = text; b.textContent = label; return b; };

  // Light-DOM tags: they wrap the HTML written inside them, so anything goes in there.
  const define = (name, render) => customElements.get(name) || customElements.define(name, class extends HTMLElement {
    // While the page is still parsing, the tag is connected before its contents exist: wait for them.
    connectedCallback() {
      if (document.readyState !== 'loading') { if (once(this)) render(this); return; }
      document.addEventListener('DOMContentLoaded', () => { if (this.isConnected && once(this)) render(this); }, { once: true });
    }
  });
  define('st-option', (el) => {
    const kids = [...el.childNodes];
    const h = document.createElement('div'); h.className = 'st-h';
    h.innerHTML = (el.getAttribute('tag') ? `<span class="st-tag">${esc(el.getAttribute('tag'))}</span>` : '') + `<h2>${esc(el.getAttribute('title'))}</h2>`;
    el.prepend(h);
    if (el.getAttribute('vibe')) { const v = document.createElement('p'); v.className = 'st-vibe'; v.textContent = el.getAttribute('vibe'); h.after(v); }
    if (el.getAttribute('pick')) el.append(pickBtn(el.getAttribute('pick'), 'Pick ' + (el.getAttribute('tag') || 'this')));
    void kids;
  });
  define('st-window', (el) => {
    const body = document.createElement('div'); body.className = 'st-body ' + (el.getAttribute('body') || '');
    body.append(...el.childNodes);
    const top = document.createElement('div'); top.className = 'st-top';
    top.innerHTML = `<span class="st-dot"></span>${esc(el.getAttribute('title') ?? 'Show & Tell')}<span class="st-r">${esc(el.getAttribute('right'))}</span>`;
    el.append(top, body);
  });
  define('st-lines', (el) => {
    const n = Math.min(+el.getAttribute('n') || 3, 20), w = ['92%', '74%', '55%', '83%', '64%'];
    el.innerHTML = Array.from({ length: n }, (_, i) => `<i style="width:${w[i % w.length]}"></i>`).join('');
  });
  define('st-pick', (el) => { el.append(pickBtn(el.getAttribute('text') || el.textContent.trim(), el.textContent.trim() || 'Pick')); [...el.childNodes].slice(0, -1).forEach((n) => n.remove()); });
  define('st-ring', () => {});
  define('st-foot', (el) => { if (el.getAttribute('pick')) el.append(pickBtn(el.getAttribute('pick'), el.getAttribute('label') || 'Do this')); });

  const fadeIn = (els) => els.forEach((el, i) => { el.style.animationDelay = Math.min(i * 70, 700) + 'ms'; el.classList.add('st-in'); });
  document.addEventListener('DOMContentLoaded', () => {
    // Runs before the st-* tags render, so this is each part's source: streaming compares against it.
    [...document.body.children].forEach((n) => { n.__src = n.outerHTML; });
    const els = [];
    for (const part of [...document.body.children].filter((n) => !/^(SCRIPT|STYLE|TEMPLATE)$/.test(n.tagName))) {
      const cards = part.matches('st-option') ? [] : [...part.querySelectorAll(':scope > st-option, :scope > * > st-option')];
      cards.length ? els.push(...cards) : els.push(part);
    }
    fadeIn(els);
  });
  // Mark what's new in a part (compared with the part's previous source): the topmost elements that are
  // entirely new fade in; anything unchanged is left still.
  const mark = (el, prev) => {
    if (prev.has(el.outerHTML)) return;
    const kids = [...el.children];
    if (prev.size && kids.some((k) => prev.has(k.outerHTML))) kids.forEach((k) => mark(k, prev));
    else el.classList.add('st-in');
  };
  const sources = (html) => {
    const s = new Set(); if (!html) return s;
    const t = document.createElement('template'); t.innerHTML = html;
    t.content.querySelectorAll('*').forEach((e) => s.add(e.outerHTML));
    return s;
  };

  // Streaming. The recorder posts the file's text as it grows; we keep <body> in step, append-only:
  // the last part we showed may have been cut off mid-write, so it's replaced, and anything after it is added.
  const shown = () => [...document.body.children].filter((n) => !/^(SCRIPT|STYLE|TEMPLATE)$/.test(n.tagName) && !n.classList.contains('sat-mark'));
  let parts = null;
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.showAndTell !== 'stream' || typeof d.html !== 'string' || e.source !== parent) return;
    const doc = new DOMParser().parseFromString(d.html, 'text/html');
    const next = [...doc.body.children].filter((n) => !/^(SCRIPT|STYLE|TEMPLATE)$/.test(n.tagName));
    if (!parts) parts = shown();
    if (!next.length) return;
    const html = (n) => n.outerHTML;
    if (!parts.primed) {  // what loaded is a prefix of the file: all but the last part are already right
      parts.primed = true;
      parts.forEach((p, i) => { if (!p.__src && i < parts.length - 1 && next[i]) p.__src = html(next[i]); });
    }
    // Replace what changed (a part cut off mid-write, or a later edit), add what's new...
    for (let i = 0; i < next.length; i++) {
      if (parts[i] && parts[i].__src === html(next[i])) continue;
      const src = html(next[i]);
      mark(next[i], sources(parts[i] && parts[i].__src));
      const fresh = document.importNode(next[i], true);
      fresh.__src = src;
      if (parts[i]) parts[i].replaceWith(fresh);
      else { const last = parts[i - 1]; last ? last.after(fresh) : document.body.prepend(fresh); }
      parts[i] = fresh;
    }
    // ...and, once the file is complete, drop parts an edit removed.
    if (d.done) parts.splice(next.length).forEach((p) => p.remove());
    const t = doc.querySelector('title'); if (t && t.textContent !== document.title) document.title = t.textContent;
    if (d.done) {  // the file is finished: run any scripts it gained while streaming (imported ones don't run)
      const have = new Set([...document.scripts].map((s) => s.src || s.textContent));
      for (const s of doc.querySelectorAll('script')) {
        const key = s.getAttribute('src') ? new URL(s.getAttribute('src'), location.href).href : s.textContent;
        if (have.has(key) || (s.getAttribute('src') || '').includes('board.js')) continue;
        const n = document.createElement('script');
        for (const a of s.attributes) n.setAttribute(a.name, a.value);
        n.textContent = s.textContent; document.body.append(n); have.add(key);
      }
    }
  });
})();
