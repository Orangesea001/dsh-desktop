'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sessionsApi', {
  list: () => ipcRenderer.invoke('sessions:list'),
  delete: (id) => ipcRenderer.invoke('sessions:delete', id),
  reveal: (id) => ipcRenderer.invoke('sessions:reveal', id),
  rename: (id, title) => ipcRenderer.invoke('sessions:rename', id, title),
  openMain: () => ipcRenderer.invoke('sessions:openMain'),
});
