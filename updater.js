// עדכון אוטומטי מ-GitHub Releases.
// האפליקציה בודקת בהפעלה ואחת לכמה שעות, מורידה ברקע,
// ומודיעה למשתמש רק כשהעדכון מוכן להתקנה.

const { app, ipcMain, BrowserWindow } = require('electron');

let autoUpdater = null;
let manualCheck = false;

function broadcast(payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('update-status', payload);
  }
}

function initUpdater() {
  // בדיקות עדכון רק בגרסה מותקנת — בפיתוח אין חבילה להשוות אליה
  if (app.isPackaged) {
    try {
      ({ autoUpdater } = require('electron-updater'));
    } catch {
      autoUpdater = null;
    }
  }

  if (autoUpdater) {
    autoUpdater.autoDownload = true;          // הורדה שקטה ברקע
    autoUpdater.autoInstallOnAppQuit = true;  // התקנה בסגירה אם לא הופעל מחדש
    autoUpdater.logger = null;

    autoUpdater.on('checking-for-update', () => broadcast({ state: 'checking', manual: manualCheck }));
    autoUpdater.on('update-available', (info) =>
      broadcast({ state: 'downloading', version: info?.version, percent: 0, manual: manualCheck }));
    autoUpdater.on('update-not-available', () => {
      broadcast({ state: 'none', manual: manualCheck });
      manualCheck = false;
    });
    autoUpdater.on('download-progress', (p) =>
      broadcast({ state: 'downloading', percent: Math.round(p?.percent || 0) }));
    autoUpdater.on('update-downloaded', (info) => {
      broadcast({ state: 'ready', version: info?.version });
      manualCheck = false;
    });
    autoUpdater.on('error', (err) => {
      broadcast({ state: 'error', message: String(err?.message || err), manual: manualCheck });
      manualCheck = false;
    });

    const check = () => autoUpdater.checkForUpdates().catch(() => {});
    setTimeout(check, 10000);                       // אחרי שהחלון עלה והתייצב
    setInterval(check, 6 * 60 * 60 * 1000);         // ואז אחת ל-6 שעות
  }

  // הנתיבים נרשמים תמיד, גם בפיתוח, כדי שהממשק לא ייפול
  ipcMain.handle('update-check', async () => {
    if (!autoUpdater) return { ok: false, dev: true };
    manualCheck = true;
    try {
      await autoUpdater.checkForUpdates();
      return { ok: true };
    } catch (e) {
      manualCheck = false;
      return { ok: false, error: String(e?.message || e) };
    }
  });

  ipcMain.handle('update-install', () => {
    if (!autoUpdater) return { ok: false, dev: true };
    // יוצאים מהלולאה הנוכחית כדי שה-IPC יספיק לחזור לפני הסגירה
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
    return { ok: true };
  });

  ipcMain.handle('app-version', () => app.getVersion());
}

module.exports = { initUpdater };
