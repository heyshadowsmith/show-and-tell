// What the page can ask the app for. Only the recorder page itself gets this: frames inside it (the
// Canvas) don't run the preload, and main.js checks who is calling as well.
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => {
  const h = (_e, v) => fn(v);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};
contextBridge.exposeInMainWorld('showAndTellApp', {
  open: (size) => ipcRenderer.invoke('term:open', size),
  write: (data) => ipcRenderer.send('term:write', data),
  resize: (size) => ipcRenderer.send('term:resize', size),
  folder: () => ipcRenderer.invoke('folder:get'),
  chooseFolder: () => ipcRenderer.invoke('folder:choose'),
  startClaude: () => ipcRenderer.invoke('claude:start'),
  stopClaude: () => ipcRenderer.invoke('claude:stop'),
  busy: (on) => ipcRenderer.send('app:busy', !!on),   // recording: keep full speed in the background
  approvals: () => ipcRenderer.invoke('approval:pending'),
  answer: (id, choice) => ipcRenderer.invoke('approval:answer', { id, choice }),
  onAsk: on('approval:ask'), onGone: on('approval:gone'),
  onData: on('term:data'), onExit: on('term:exit'), onClaude: on('term:claude'), onStarting: on('term:starting'), onToggle: on('term:toggle'),
});
