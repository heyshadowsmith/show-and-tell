// Saved things: ☆ keeps what's on the Canvas; ⌘K opens the quick switcher to bring one back.
import { nextTick } from 'vue';
import { ui, post, toast, poll, HDR, type SavedItem } from '../store';

export const swList = (): SavedItem[] => {
  const q = ui.switcher.filter.trim().toLowerCase();
  return ui.switcher.items.filter((it) => !q || it.title.toLowerCase().includes(q));
};
export const ago = (t: number) => {
  const m = Math.round((Date.now() / 1000 - t) / 60);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

export async function openSwitcher() {
  ui.switcher.open = true; ui.switcher.filter = ''; ui.switcher.sel = 0; ui.switcher.confirm = '';
  try { ui.switcher.items = ((await (await fetch('/api/saved', { cache: 'no-store' })).json()).items || []) as SavedItem[]; }
  catch { ui.switcher.items = []; }
  await nextTick();
  (document.getElementById('swFilter') as HTMLInputElement | null)?.focus();
}
export function closeSwitcher() { ui.switcher.open = false; }
export const toggleSwitcher = () => (ui.switcher.open ? closeSwitcher() : openSwitcher());

export async function swOpen(id: string) {
  closeSwitcher();
  if (!(await post('/api/saved/open', { id }, HDR))) return toast('Could not open that');
  poll();
}
let confirmTimer: ReturnType<typeof setTimeout> | undefined;
/** Removing needs a second click, so a stray click can't lose something you saved. */
export async function swRemove(id: string) {
  if (ui.switcher.confirm !== id) {
    ui.switcher.confirm = id;
    clearTimeout(confirmTimer);
    confirmTimer = setTimeout(() => { ui.switcher.confirm = ''; }, 2500);
    return;
  }
  ui.switcher.confirm = '';
  await post('/api/saved/delete', { id }, HDR);
  ui.switcher.items = ui.switcher.items.filter((it) => it.id !== id);
  (document.getElementById('swFilter') as HTMLInputElement | null)?.focus();
}

export async function saveCanvas() {
  if (ui.saved) return openSwitcher();
  const m = await post<any>('/api/saved/save', { title: ui.canvas.now?.title }, HDR);
  if (!m) return toast('Could not save that');
  ui.saved = true;
  toast('Saved · ' + m.title + ' (⌘K to open)');
}
