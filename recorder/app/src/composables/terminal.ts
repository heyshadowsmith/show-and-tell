// The Mac app's terminal (desktop/): the panel under the Canvas, and the Claude the app runs in it
// (started when the app opens, stopped when it closes). In a browser there's no bridge, so none of this shows.
import { computed, nextTick, reactive, watch } from 'vue';
import { ui, server, conn, toast } from '../store';

type Size = { cols: number; rows: number };
type Off = () => void;
export type AppBridge = {
  open(size: Size): Promise<{ seq: number; buffer: string; claude: boolean; starting?: boolean }>;
  write(data: string): void; resize(size: Size): void;
  folder(): Promise<string>; chooseFolder(): Promise<string>; startClaude(): Promise<boolean>; stopClaude(): Promise<boolean>;
  approvals(): Promise<Approval[]>; answer(id: string, choice: 'allow' | 'deny' | 'terminal'): Promise<boolean>;
  onAsk(fn: (a: Approval) => void): Off; onGone(fn: (id: string) => void): Off;
  onData(fn: (d: { seq: number; data: string }) => void): Off; onExit(fn: () => void): Off;
  onClaude(fn: (on: boolean) => void): Off; onStarting?(fn: (on: boolean) => void): Off; onToggle(fn: () => void): Off;
};
/** A permission request from Claude (desktop/approvals.js), waiting for Allow or Deny. */
export type Approval = { id: string; tool: string; input: Record<string, any>; cwd: string; at: number };
export const bridge = (window as any).showAndTellApp as AppBridge | undefined;
export const inApp = !!bridge;

export const terminal = reactive({
  open: false,
  used: false,     // it has been opened: it stays mounted after that, only hidden
  ready: false,    // the shell is attached
  claude: false,   // a connected Claude is running in it
  starting: false,  // Start was pressed
  launching: false, // the app is starting Claude (on open, or again after it ended)
  folder: '',
  focus: 0,        // goes up when the panel should take the keyboard
  stopping: false,
  endedAt: 0,      // when the app's own Claude last ended: its listener can still look connected for a bit
  startedAt: 0,    // when Start was pressed: a start that takes long offers the log
  approvals: [] as Approval[],
});

/** No Claude to answer: none listening (or lately), none working, none running in the terminal. */
export const needsClaude = computed(() => inApp && ui.loaded && !conn.lost && !ui.ended && !!server.claudeAway
  && !terminal.claude && !terminal.launching && !terminal.starting && !server.messages.some((m) => m.state === 'claimed'));

export function toggleTerminal(on = !terminal.open) {
  terminal.open = on;
  if (on) { terminal.used = true; nextTick(() => { terminal.focus++; }); }
}
export async function chooseFolder() { terminal.folder = await bridge!.chooseFolder(); }

export async function startClaude() {
  if (terminal.starting) return;
  terminal.starting = true;
  try {
    // The terminal stays out of sight: the session panel shows how it's going, "Show log" opens it.
    terminal.startedAt = Date.now();
    if (!(await bridge!.startClaude())) { toast('Something is running in the terminal. Finish it first'); toggleTerminal(true); }
  } finally { terminal.starting = false; }
}
export async function stopClaude() {
  if (terminal.stopping) return;
  terminal.stopping = true;
  try { await bridge!.stopClaude(); } finally { terminal.stopping = false; }
}
/** Allow or deny a request; 'terminal' lets Claude Code ask in the terminal as usual (and opens it). */
export async function answer(id: string, choice: 'allow' | 'deny' | 'terminal') {
  terminal.approvals = terminal.approvals.filter((a) => a.id !== id);
  await bridge!.answer(id, choice);
  if (choice === 'terminal') toggleTerminal(true);
}

if (bridge) {
  document.body.setAttribute('data-app', '');
  bridge.folder().then((f) => { terminal.folder = f; });
  bridge.onClaude((on) => { if (terminal.claude && !on) terminal.endedAt = Date.now(); terminal.claude = on; });
  bridge.onStarting?.((on) => { terminal.launching = on; });
  bridge.onToggle(() => toggleTerminal());
  bridge.approvals().then((list) => { terminal.approvals = list; });
  bridge.onAsk((a) => { if (!terminal.approvals.some((x) => x.id === a.id)) terminal.approvals = [...terminal.approvals, a]; });
  bridge.onGone((id) => { terminal.approvals = terminal.approvals.filter((a) => a.id !== id); });
  // Hidden on every launch (it opens when asked, ⌃` or Show log, or when Claude needs it), but kept open
  // across a reload: sessionStorage lasts as long as the window does.
  localStorage.removeItem('st-term');
  if (sessionStorage.getItem('st-term')) toggleTerminal(true);
  watch(() => terminal.open, (o) => { if (o) sessionStorage.setItem('st-term', '1'); else sessionStorage.removeItem('st-term'); });
}
