// canvas-kit.js: makes a Canvas page clickable. Load it in a page shown with
// `record.py --canvas` (<script src="/kit.js"></script>). Then:
//
//   <button data-pick="Option B: the scribble">Pick</button>
//       sends that text to Claude as the user's choice.
//   <form data-send="Feedback"><textarea></textarea><button>Send</button></form>
//       sends whatever the user typed, prefixed with the label.
//
// The page runs sandboxed in its own origin, so it can't reach the recorder's
// API. It posts to the recorder page, which checks the message came from the
// canvas and adds it to the conversation as a message from the user.
(() => {
  const send = (text) => parent.postMessage({ showAndTell: 'send', text: String(text).slice(0, 2000) }, '*');

  const style = document.createElement('style');
  style.textContent = `
    [data-pick] { cursor: pointer; }
    [data-pick][data-sent], form[data-send][data-sent] button { background: #c4f141 !important; color: #0b0d12 !important; border-color: #c4f141 !important; }
    form[data-send][data-sent] textarea { opacity: .6; }`;
  document.head.append(style);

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

  document.addEventListener('submit', (e) => {
    const form = e.target.closest('form[data-send]');
    if (!form) return;
    e.preventDefault();
    const field = form.querySelector('textarea, input[type=text]');
    const text = field ? field.value.trim() : '';
    if (!text) return;
    send((form.dataset.send ? form.dataset.send + ': ' : '') + text);
    form.setAttribute('data-sent', '');
    const btn = form.querySelector('button');
    if (btn) btn.textContent = 'Sent ✓';
    if (field) field.readOnly = true;
  });

  // Enter sends from a single-line field; Cmd/Ctrl+Enter from a textarea.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.closest('form[data-send]')) return;
    if (e.target.tagName === 'TEXTAREA' && !(e.metaKey || e.ctrlKey)) return;
    e.preventDefault();
    e.target.closest('form').requestSubmit();
  });
})();
