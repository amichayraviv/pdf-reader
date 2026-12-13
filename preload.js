const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  choosePdf: () => ipcRenderer.invoke('choose-pdf'),
  readPdf: (filePath) => ipcRenderer.invoke('read-pdf', filePath),
  openInNewWindow: (payload) => ipcRenderer.invoke('open-new-window', payload),
  onOpenPdf: (callback) => ipcRenderer.on('open-pdf', (_event, payload) => callback(payload)),
  savePdf: (payload) => ipcRenderer.invoke('save-pdf', payload),
  savePdfAs: (payload) => ipcRenderer.invoke('save-pdf-as', payload),
  saveImageAs: (payload) => ipcRenderer.invoke('save-image-as', payload),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  writeFileIn: (payload) => ipcRenderer.invoke('write-file-in', payload),
  chooseImage: () => ipcRenderer.invoke('choose-image'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  showInFolder: (filePath) => ipcRenderer.invoke('show-in-folder', filePath),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  copyFile: (filePath) => ipcRenderer.invoke('copy-file', filePath),
  editCommand: (cmd) => ipcRenderer.invoke('edit-command', cmd),
  update: {
    check: () => ipcRenderer.invoke('update-check'),
    install: () => ipcRenderer.invoke('update-install'),
    version: () => ipcRenderer.invoke('app-version'),
    onStatus: (callback) => ipcRenderer.on('update-status', (_e, payload) => callback(payload)),
  },
  gdrive: {
    status: () => ipcRenderer.invoke('gdrive-status'),
    connect: (creds) => ipcRenderer.invoke('gdrive-connect', creds),
    disconnect: () => ipcRenderer.invoke('gdrive-disconnect'),
    upload: (payload) => ipcRenderer.invoke('gdrive-upload', payload),
  },
  ready: () => ipcRenderer.send('renderer-ready'),
});
