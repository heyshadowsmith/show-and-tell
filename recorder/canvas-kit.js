// canvas-kit.js: makes a Canvas page clickable. Load it in a page shown with
// `record.py --canvas` (<script src="/kit.js"></script>). Then:
//
//   <button data-pick="Option B: the scribble">Pick</button>
//       sends that text to Claude as the user's choice.
//   <form data-send="Feedback"><textarea></textarea><button>Send</button></form>
//       sends whatever the user typed, prefixed with the label.
//   <meta name="show-and-tell:keys">
//       the page uses the keyboard (a game): Space, the arrows and letter keys come to the page even when
//       the recorder has focus, so they never start a clip (⌥Space still records).
//
// The page runs sandboxed in its own origin, so it can't reach the recorder's
// API. It posts to the recorder page, which checks the message came from the
// canvas and adds it to the conversation as a message from the user.
(() => {
  const send = (text) => parent.postMessage({ showAndTell: 'send', text: String(text).slice(0, 2000) }, '*');
  // A page that uses the keyboard says so; the recorder then hands its keys over (see page.ts).
  if (document.querySelector('meta[name="show-and-tell:keys"]')) {
    parent.postMessage({ showAndTell: 'keys' }, '*');
    addEventListener('message', (e) => {
      if (e.source !== parent || e.data?.showAndTell !== 'key') return;
      const { type, key, code } = e.data;
      (document.activeElement || document.body).dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true }));
    });
  }
  // ⌘K inside the Canvas opens the recorder's quick switcher for saved things.
  addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); parent.postMessage({ showAndTell: 'cmdk' }, '*'); } });

  const style = document.createElement('style');
  style.textContent = `
    [data-pick] { cursor: pointer; }
    [data-pick][data-sent], form[data-send][data-sent] button { background: #c4f141 !important; color: #0b0d12 !important; border-color: #c4f141 !important; }
    form[data-send][data-sent] textarea { opacity: .6; }
    /* Feedback boxes look like the recorder's own chat composer. */
    form.sat-composer { display: grid !important; gap: 8px; margin-top: 16px; font: 15px/1.45 system-ui, sans-serif; }
    form.sat-composer .sat-row { display: flex; gap: 8px; align-items: flex-end; background: #000; border: 1px solid #2a2f3a;
      border-radius: 12px; padding: 6px 6px 6px 12px; transition: border-color .15s; }
    form.sat-composer .sat-row:focus-within { border-color: #c4f141; }
    form.sat-composer textarea { flex: 1; resize: none; border: 0 !important; outline: 0; background: transparent !important; color: #e9ebef;
      font: inherit; line-height: 1.45; padding: 6px 0 !important; margin: 0; max-height: 160px; min-height: 22px !important; box-shadow: none !important; }
    form.sat-composer button.sat-send { flex: none; width: 34px; height: 34px; padding: 0 !important; border-radius: 9px; border: 0; display: grid;
      place-items: center; cursor: pointer; background: #c4f141; color: #0b0d12; }
    form.sat-composer button.sat-send:disabled { background: #1c2029; color: #4a505b; cursor: default; }
    form.sat-composer button.sat-send svg { width: 16px; height: 16px; }
    form.sat-composer .sat-hint { font-size: 12px; color: #94a3b8; }
    form.sat-composer kbd { font: 11px ui-monospace, Menlo, monospace; border: 1px solid #2a2f3a; border-radius: 4px; padding: 0 4px; }`;
  document.head.append(style);

  const ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
  const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>';
  function upgrade(form) {
    const field = form.querySelector('textarea, input[type=text]');
    if (!field || form.classList.contains('sat-composer')) return;
    const ta = document.createElement('textarea');
    ta.rows = 1;
    ta.placeholder = (field.placeholder || 'Say or type anything…').replace(/\s*\(⌘↵ to send\)\s*/, '');
    ta.setAttribute('aria-label', form.dataset.send || 'Message');
    const btn = document.createElement('button');
    btn.className = 'sat-send'; btn.type = 'submit'; btn.disabled = true; btn.innerHTML = ARROW;
    btn.setAttribute('aria-label', 'Send');
    const row = document.createElement('div'); row.className = 'sat-row'; row.append(ta, btn);
    const hint = document.createElement('div'); hint.className = 'sat-hint';
    hint.innerHTML = '<kbd>Enter</kbd> to send, <kbd>Shift</kbd> <kbd>Enter</kbd> for a new line';
    form.replaceChildren(row, hint);
    form.classList.add('sat-composer');
    const size = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; btn.disabled = !ta.value.trim() || form.hasAttribute('data-sent'); };
    ta.addEventListener('input', size);
  }
  const upgradeAll = () => document.querySelectorAll('form[data-send]').forEach(upgrade);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', upgradeAll); else upgradeAll();

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-pick]');
    if (!el) return;
    e.preventDefault();
    if (el.hasAttribute('data-sent')) return;
    send(el.dataset.pick);
    el.setAttribute('data-sent', '');
    el.dataset.label = el.textContent;
    el.textContent = 'Sent ✓';
  });

  // The Canvas runs sandboxed without allow-forms, so the browser never fires "submit" there: send
  // straight from the button and from Enter instead (the submit listener covers pages opened elsewhere).
  function sendForm(form) {
    if (form.hasAttribute('data-sent')) return;
    const field = form.querySelector('textarea, input[type=text]');
    const text = field ? field.value.trim() : '';
    if (!text) return;
    send((form.dataset.send ? form.dataset.send + ': ' : '') + text);
    form.setAttribute('data-sent', '');
    const btn = form.querySelector('button');
    if (btn) { btn.innerHTML = CHECK; btn.disabled = true; }
    if (field) field.readOnly = true;
  }
  document.addEventListener('submit', (e) => {
    const form = e.target.closest('form[data-send]');
    if (!form) return;
    e.preventDefault();
    sendForm(form);
  });
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('form[data-send] button');
    if (!btn || btn.type === 'button') return;
    e.preventDefault();
    sendForm(btn.closest('form'));
  });

  // Claude pointing back: the recorder sends {showAndTell: 'point', marks: [{selector, label}]}
  // and we draw a pulsing lime ring around each element, scrolling the first into view.
  const ringStyle = document.createElement('style');
  ringStyle.textContent = `
    .sat-mark { position: absolute; pointer-events: none; z-index: 2147483647; border: 2.5px dashed #c4f141; border-radius: 20px;
      background: rgba(196,241,65,.05); animation: sat-in .35s ease-out, sat-pulse 1.6s ease-in-out .35s infinite; }
    .sat-mark b { position: absolute; left: -3px; bottom: calc(100% + 8px); white-space: nowrap; background: #c4f141; color: #0b0d12;
      font: 600 13px system-ui, sans-serif; padding: 3px 10px; border-radius: 999px; box-shadow: 0 4px 14px rgba(0,0,0,.4); }
    @keyframes sat-in { from { transform: scale(1.15); opacity: 0; } }
    @keyframes sat-pulse { 50% { border-color: rgba(196,241,65,.45); } }`;
  document.head.append(ringStyle);
  let marks = [];
  function drawMarks() {
    document.querySelectorAll('.sat-mark').forEach((el) => el.remove());
    marks.forEach((m) => {
      let target;
      try { target = document.querySelector(m.selector); } catch { return; }
      if (!target) return;
      const r = target.getBoundingClientRect(), pad = 12;  // clear of the element's own border
      const ring = document.createElement('div');
      ring.className = 'sat-mark';
      Object.assign(ring.style, { left: r.left + scrollX - pad + 'px', top: r.top + scrollY - pad + 'px',
                                  width: r.width + pad * 2 + 'px', height: r.height + pad * 2 + 'px' });
      if (m.label) { const b = document.createElement('b'); b.textContent = m.label; ring.append(b); }
      document.body.append(ring);
    });
  }
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || e.data.showAndTell !== 'point') return;
    marks = Array.isArray(e.data.marks) ? e.data.marks : [];
    drawMarks();
    const first = marks.length && (() => { try { return document.querySelector(marks[0].selector); } catch { return null; } })();
    if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  addEventListener('resize', drawMarks);

  // Drawing on the Canvas: the recorder asks what each of the user's marks is about
  // ({showAndTell: 'elementsAt', id, queries}) and gets back, per query, up to three candidates
  // (selector, tag, visible text, score: lower is better). Two kinds of query:
  //   {box: {x, y, w, h}}  something drawn around: the element whose box best matches it
  //   {x, y}               something pointed at (an arrow's tip): the nearest element, up to 120px,
  //                        with buttons, links, fields, headings and text winning close calls
  const pathOf = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.body && parts.length < 5; n = n.parentElement) {
      if (n.id) { parts.unshift(n.tagName.toLowerCase() + '#' + CSS.escape(n.id)); break; }
      let s = n.tagName.toLowerCase() + [...n.classList].slice(0, 2).map((c) => '.' + CSS.escape(c)).join('');
      const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [];
      if (same.length > 1) s += `:nth-of-type(${same.indexOf(n) + 1})`;
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const GENERIC = /^(div|section|main|article|aside|header|footer|nav|ul|ol|form|span|figure)$/;
  const SKIP = /^(script|style|link|meta|br|svg|path|g|defs|template|noscript)$/i;
  const info = (el, score) => {
    const text = (el.innerText || el.getAttribute('alt') || el.getAttribute('aria-label') || el.value || '').trim().replace(/\s+/g, ' ');
    return { selector: pathOf(el), tag: el.tagName.toLowerCase(), text: text.slice(0, 80), score: Math.round(score) };
  };
  const visible = () => [...document.body.querySelectorAll('*')].slice(0, 4000).filter((el) => {
    if (SKIP.test(el.tagName) || el.closest('.sat-mark')) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 4 && r.height >= 4 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  });
  const top3 = (list) => list.sort((a, b) => a.score - b.score).slice(0, 3);
  function aroundBox(b, els) {  // best overlap (intersection over union) with what was drawn around
    const out = [];
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const iw = Math.min(r.right, b.x + b.w) - Math.max(r.left, b.x), ih = Math.min(r.bottom, b.y + b.h) - Math.max(r.top, b.y);
      if (iw <= 0 || ih <= 0) continue;
      const inter = iw * ih, iou = inter / (r.width * r.height + b.w * b.h - inter);
      if (iou > 0.08) out.push(info(el, (1 - iou) * 100));
    }
    return top3(out);
  }
  function nearPoint(x, y, els) {  // nearest edge, not just what's directly under the point
    const out = [];
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
      if (d > 120) continue;
      const inside = d === 0;
      // inside: the innermost wins (bigger boxes around it score worse); outside: distance, plain boxes +30
      const score = inside ? Math.sqrt(r.width * r.height) / 20 : d + (GENERIC.test(el.tagName.toLowerCase()) ? 30 : 0);
      out.push(info(el, score));
    }
    return top3(out);
  }
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || e.data.showAndTell !== 'elementsAt') return;
    const els = visible();
    const items = (e.data.queries || e.data.points || []).map((q) => (!q ? [] : q.box ? aroundBox(q.box, els) : nearPoint(q.x, q.y, els)));
    parent.postMessage({ showAndTell: 'elements', id: e.data.id, items }, '*');
  });

  // Enter sends, Shift+Enter adds a line, as in the recorder's chat.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !e.target.closest('form[data-send]')) return;
    e.preventDefault();
    sendForm(e.target.closest('form'));
  });
})();
