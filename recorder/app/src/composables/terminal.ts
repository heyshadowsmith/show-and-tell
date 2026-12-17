// The Mac app's terminal (desktop/): the panel under the Canvas, and starting a Claude that's already
// connected. In a browser there's no bridge, so none of this shows.
import { computed, nextTick, reactive, watch } from 'vue';
import { ui, server, conn, toast } from '../store';

type Size = { cols: number; rows: number };
type Off = () => void;
export type AppBridge = {
  open(size: Size): Promise<{ seq: number; buffer: string; claude: boolean }>;
  write(data: string): void; resize(size: Size): void;
  folder(): Promise<string>; chooseFolder(): Promise<string>; startClaude(): Promise<boolean>;
  onData(fn: (d: { seq: number; data: string }) => void): Off; onExit(fn: () => void): Off;
  onClaude(fn: (on: boolean) => void): Off; onToggle(fn: () => void): Off;
};
export const bridge = (window as any).showAndTellApp as AppBridge | undefined;
export const inApp = !!bridge;

export const terminal = reactive({
  open: false,
  used: false,     // it has been opened: it stays mounted after that, only hidden
  ready: false,    // the shell is attached
  claude: false,   // a connected Claude is running in it
  starting: false,
  folder: '',
  focus: 0,        // goes up when the panel should take the keyboard
});

/** No Claude to answer: none listening (or lately), none working, none running in the terminal. */
export const needsClaude = computed(() => inApp && ui.loaded && !conn.lost && !ui.ended && !!server.claudeAway
  && !terminal.claude && !server.messages.some((m) => m.state === 'claimed'));

export function toggleTerminal(on = !terminal.open) {
  terminal.open = on;
  if (on) { terminal.used = true; nextTick(() => { terminal.focus++; }); }
}
export async function chooseFolder() { terminal.folder = await bridge!.chooseFolder(); }

export async function startClaude() {
  if (terminal.starting) return;
  terminal.starting = true;
  try {
    toggleTerminal(true);
    // The panel attaches first, so Claude Code draws at the right size from the start.
    if (!terminal.ready) await new Promise<void>((res) => { const stop = watch(() => terminal.ready, (r) => { if (r) { stop(); res(); } }); setTimeout(() => { stop(); res(); }, 4000); });
    if (!(await bridge!.startClaude())) toast('Something is running in the terminal. Finish it first');
  } finally { terminal.starting = false; }
}

if (bridge) {
  document.body.setAttribute('data-app', '');
  bridge.folder().then((f) => { terminal.folder = f; });
  bridge.onClaude((on) => { terminal.claude = on; });
  bridge.onToggle(() => toggleTerminal());
  if (localStorage.getItem('st-term')) toggleTerminal(true);
  watch(() => terminal.open, (o) => { if (o) localStorage.setItem('st-term', '1'); else localStorage.removeItem('st-term'); });
}
