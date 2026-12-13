// UI SDK's agent bridge: every UI SDK component on the page (the dock's buttons, Record ▾ and its items,
// the header tooltips, the ⌘K dialog) can be read and operated by name, through each component's own
// API and change callbacks, not by faking clicks. Claude uses it from the terminal with
// `record.py --ui snapshot` / `record.py --ui act '<steps>'` (through the recorder Chrome's DevTools).
import { createAgent } from '@ui-sdk/vue/agent';

export const agent = createAgent();
(window as any).__uiAgent = agent;
