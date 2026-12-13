const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, clipboard, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const fss = require('fs');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { initUpdater } = require('./updater');

// אילוץ כיוון ה-UI של Chromium ל-RTL, כדי שכפתורי החלון יופיעו בצד שמאל
app.commandLine.appendSwitch('force-ui-direction', 'rtl');

// סכימה מאובטחת משלנו כדי ש-web workers ו-ES modules יעבדו כמו באתר רגיל
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const windows = new Set();
let lastFocusedWindow = null;
const pendingByWebContents = new Map(); // wcId -> { file } או { payload }

function firstPdfArg(argv) {
  return argv.slice(1).find((a) => !a.startsWith('-') && a.toLowerCase().endsWith('.pdf')) || null;
}

function targetWindow() {
  if (lastFocusedWindow && !lastFocusedWindow.isDestroyed()) return lastFocusedWindow;
  return [...windows][0] || null;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', async (_event, argv) => {
    const file = firstPdfArg(argv);
    const win = targetWindow();
    if (!win) {
      createWindow(file ? { file } : null);
      return;
    }
    if (win.isMinimized()) win.restore();
    win.focus();
    if (file) sendFile(win, file);
  });

  app.whenReady().then(() => {
    protocol.handle('app', (request) => {
      const { pathname } = new URL(request.url);
      const target = path.normalize(path.join(__dirname, decodeURIComponent(pathname)));
      if (!target.startsWith(__dirname)) {
        return new Response('forbidden', { status: 403 });
      }
      return net.fetch(pathToFileURL(target).toString());
    });
    const file = firstPdfArg(process.argv);
    createWindow(file ? { file } : null);
    initUpdater();
  });
}

function createWindow(pending = null) {
  const win = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 600,
    minHeight: 400,
    backgroundColor: '#202124',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    // שורת כותרת מותאמת: Windows מצייר רק את כפתורי החלון,
    // והשאר — שם הקובץ במרכז והתפריטים — מצויר על ידינו ב-HTML
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1a1b1e', symbolColor: '#e8eaed', height: 48 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  windows.add(win);
  lastFocusedWindow = win;
  if (pending) pendingByWebContents.set(win.webContents.id, pending);

  win.setMenuBarVisibility(false);
  win.on('focus', () => { lastFocusedWindow = win; });
  win.on('closed', () => {
    windows.delete(win);
    if (lastFocusedWindow === win) lastFocusedWindow = null;
  });

  const testParams = new URLSearchParams();
  if (process.env.PDF_TEST_QUERY) testParams.set('q', process.env.PDF_TEST_QUERY);
  if (process.env.PDF_TEST_OPEN2) testParams.set('open2', process.env.PDF_TEST_OPEN2);
  if (process.env.PDF_TEST_WELCOME) testParams.set('welcome', '1');
  if (process.env.PDF_TEST_ZOOMDD) testParams.set('zoomdd', '1');
  const qs = testParams.toString();
  win.loadURL('app://bundle/index.html' + (qs ? `?${qs}` : ''));

  // מצב בדיקה: צילום החלון אחרי שהחיפוש הסתיים ויציאה
  if (process.env.PDF_TEST_SHOT) {
    win.webContents.on('console-message', async (_e, _level, message) => {
      if (typeof message === 'string' && message.includes('TEST_SEARCH_DONE')) {
        for (let i = 0; i < 5; i++) {
          try {
            await new Promise((r) => setTimeout(r, 400));
            const image = await win.webContents.capturePage();
            require('fs').writeFileSync(process.env.PDF_TEST_SHOT, image.toPNG());
            console.log('TEST_SHOT_SAVED');
            break;
          } catch (err) {
            console.log('TEST_SHOT_RETRY:', err.message);
          }
        }
        app.quit();
      }
    });
  }
  return win;
}

async function readPdfPayload(filePath) {
  const data = await fs.readFile(filePath);
  return { name: path.basename(filePath), path: filePath, data };
}

async function sendFile(win, filePath) {
  try {
    win.webContents.send('open-pdf', await readPdfPayload(filePath));
  } catch (err) {
    dialog.showErrorBox('שגיאה בפתיחת קובץ', `לא ניתן לקרוא את הקובץ:\n${filePath}\n\n${err.message}`);
  }
}

ipcMain.on('renderer-ready', (event) => {
  const pending = pendingByWebContents.get(event.sender.id);
  if (!pending) return;
  pendingByWebContents.delete(event.sender.id);
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  if (pending.payload) {
    event.sender.send('open-pdf', pending.payload);
  } else if (pending.file) {
    sendFile(win, pending.file);
  }
});

// פתיחת קובץ בחלון חדש (לפי הגדרת המשתמש)
ipcMain.handle('open-new-window', (_event, payload) => {
  createWindow({ payload });
});

ipcMain.handle('choose-pdf', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    title: 'פתיחת קובץ PDF',
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return readPdfPayload(result.filePaths[0]);
});

ipcMain.handle('read-pdf', async (_event, filePath) => {
  try {
    return await readPdfPayload(filePath);
  } catch {
    return null;
  }
});

// שמירת PDF ערוך — דריסת הקובץ הקיים
ipcMain.handle('save-pdf', async (_event, { path: filePath, data }) => {
  try {
    await fs.writeFile(filePath, Buffer.from(data));
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// שמירת PDF ערוך בשם — בחירת יעד חדש
ipcMain.handle('save-pdf-as', async (event, { data, defaultName }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showSaveDialog(win, {
    title: 'שמירת PDF בשם',
    defaultPath: defaultName || 'document.pdf',
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  try {
    await fs.writeFile(result.filePath, Buffer.from(data));
    return { ok: true, path: result.filePath, name: path.basename(result.filePath) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// שמירת תמונת PNG בשם
ipcMain.handle('save-image-as', async (event, { data, defaultName }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showSaveDialog(win, {
    title: 'שמירת תמונה',
    defaultPath: defaultName || 'page.png',
    filters: [{ name: 'PNG', extensions: ['png'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  try {
    await fs.writeFile(result.filePath, Buffer.from(data));
    return { ok: true, path: result.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// בחירת תיקיית יעד (לייצוא כל העמודים)
ipcMain.handle('choose-folder', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    title: 'בחירת תיקייה לשמירת התמונות',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// כתיבת קובץ לתיקייה נתונה (ייצוא באצ')
ipcMain.handle('write-file-in', async (_event, { folder, name, data }) => {
  try {
    await fs.writeFile(path.join(folder, name), Buffer.from(data));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// פקודות עריכה עבור תפריט הקליק-ימני
ipcMain.handle('edit-command', (event, cmd) => {
  const wc = event.sender;
  if (cmd === 'cut') wc.cut();
  else if (cmd === 'copy') wc.copy();
  else if (cmd === 'paste') wc.paste();
  else if (cmd === 'selectAll') wc.selectAll();
  return { ok: true };
});

// העתקת טקסט ללוח (מתבצע ב-main כי preload רץ ב-sandbox)
ipcMain.handle('copy-text', (_event, text) => {
  clipboard.writeText(text || '');
  return { ok: true };
});

// העתקת הקובץ עצמו ללוח (CF_HDROP) — כך אפשר להדביק אותו כקובץ בוואטסאפ/מייל/תיקייה
ipcMain.handle('copy-file', (_event, filePath) => new Promise((resolve) => {
  if (!filePath) { resolve({ ok: false }); return; }
  const safe = String(filePath).replace(/'/g, "''");
  const child = spawn('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', `Set-Clipboard -LiteralPath '${safe}'`], { windowsHide: true });
  child.on('exit', (code) => resolve({ ok: code === 0 }));
  child.on('error', (e) => resolve({ ok: false, error: e.message }));
}));

/* ---------------- Google Drive ---------------- */

const GDRIVE_CFG = () => path.join(app.getPath('userData'), 'gdrive.json');
function gdriveRead() {
  try { return JSON.parse(fss.readFileSync(GDRIVE_CFG(), 'utf8')); } catch { return {}; }
}
function gdriveWrite(cfg) {
  try { fss.writeFileSync(GDRIVE_CFG(), JSON.stringify(cfg)); } catch { /* לא קריטי */ }
}

// בקשת HTTPS שמחזירה JSON; body יכול להיות מחרוזת או Buffer
function httpsRequest(options, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (d) => (data += d));
      res.on('end', () => {
        let parsed; try { parsed = JSON.parse(data); } catch { parsed = data; }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(parsed);
        else reject(new Error((parsed && parsed.error_description) || (parsed && parsed.error && parsed.error.message) || `HTTP ${res.statusCode}`));
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function gdriveToken(params) {
  const body = new URLSearchParams(params).toString();
  return httpsRequest({
    hostname: 'oauth2.googleapis.com', path: '/token', method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
  }, body);
}

async function gdriveAccessToken() {
  const cfg = gdriveRead();
  if (!cfg.refreshToken) throw new Error('לא מחובר ל-Google Drive');
  const t = await gdriveToken({
    client_id: cfg.clientId, client_secret: cfg.clientSecret,
    refresh_token: cfg.refreshToken, grant_type: 'refresh_token',
  });
  return t.access_token;
}

ipcMain.handle('gdrive-status', () => {
  const cfg = gdriveRead();
  return { connected: !!cfg.refreshToken, hasCreds: !!(cfg.clientId && cfg.clientSecret) };
});

ipcMain.handle('gdrive-disconnect', () => {
  const cfg = gdriveRead();
  gdriveWrite({ clientId: cfg.clientId, clientSecret: cfg.clientSecret });
  return { ok: true };
});

// חיבור: OAuth דרך שרת loopback מקומי
ipcMain.handle('gdrive-connect', (_event, { clientId, clientSecret }) => {
  return new Promise((resolve) => {
    if (!clientId || !clientSecret) { resolve({ ok: false, error: 'חסרים Client ID / Secret' }); return; }
    const server = http.createServer();
    server.on('error', (e) => resolve({ ok: false, error: e.message }));
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const redirectUri = `http://127.0.0.1:${port}`;
      const scope = 'https://www.googleapis.com/auth/drive.file';
      const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?'
        + `client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}`
        + `&response_type=code&scope=${encodeURIComponent(scope)}&access_type=offline&prompt=consent`;
      const timeout = setTimeout(() => { try { server.close(); } catch { /**/ } resolve({ ok: false, error: 'תם הזמן להתחברות' }); }, 300000);
      server.on('request', async (req, res) => {
        const u = new URL(req.url, redirectUri);
        const code = u.searchParams.get('code');
        const err = u.searchParams.get('error');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html dir="rtl"><body style="font-family:sans-serif;background:#202124;color:#e8eaed;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><h2>ההתחברות הושלמה — אפשר לחזור לאפליקציה ✓</h2></body></html>');
        clearTimeout(timeout);
        try { server.close(); } catch { /**/ }
        if (err || !code) { resolve({ ok: false, error: err || 'בוטל' }); return; }
        try {
          const tok = await gdriveToken({
            code, client_id: clientId, client_secret: clientSecret,
            redirect_uri: redirectUri, grant_type: 'authorization_code',
          });
          if (!tok.refresh_token) { resolve({ ok: false, error: 'לא התקבל refresh token — נסה שוב עם prompt=consent' }); return; }
          gdriveWrite({ clientId, clientSecret, refreshToken: tok.refresh_token });
          const win = BrowserWindow.fromWebContents(_event.sender);
          if (win && !win.isDestroyed()) { win.focus(); }
          resolve({ ok: true });
        } catch (e) { resolve({ ok: false, error: e.message }); }
      });
      shell.openExternal(authUrl);
    });
  });
});

// העלאת קובץ ל-Drive, הפיכתו לשיתופי, והחזרת קישור
ipcMain.handle('gdrive-upload', async (_event, { path: filePath }) => {
  try {
    const token = await gdriveAccessToken();
    const fileData = await fs.readFile(filePath);
    const boundary = 'boundary' + Date.now();
    const meta = JSON.stringify({ name: path.basename(filePath) });
    const pre = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`;
    const post = `\r\n--${boundary}--`;
    const body = Buffer.concat([Buffer.from(pre, 'utf8'), fileData, Buffer.from(post, 'utf8')]);
    const uploaded = await httpsRequest({
      hostname: 'www.googleapis.com', path: '/upload/drive/v3/files?uploadType=multipart&fields=id', method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}`, 'Content-Length': body.length },
    }, body);
    const id = uploaded.id;
    const permBody = JSON.stringify({ role: 'reader', type: 'anyone' });
    await httpsRequest({
      hostname: 'www.googleapis.com', path: `/drive/v3/files/${id}/permissions`, method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(permBody) },
    }, permBody);
    const info = await httpsRequest({
      hostname: 'www.googleapis.com', path: `/drive/v3/files/${id}?fields=webViewLink`, method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    return { ok: true, link: info.webViewLink };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// פתיחת קישור חיצוני (mailto / whatsapp) בדפדפן/אפליקציה המתאימה
ipcMain.handle('open-external', async (_event, url) => {
  try { await shell.openExternal(url); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// הצגת הקובץ בתיקייה (Explorer) — לצירוף ידני
ipcMain.handle('show-in-folder', (_event, filePath) => {
  if (filePath) shell.showItemInFolder(filePath);
});

// בחירת תמונת חתימה מהדיסק
ipcMain.handle('choose-image', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    title: 'בחירת תמונת חתימה',
    filters: [{ name: 'תמונות', extensions: ['png', 'jpg', 'jpeg'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const p = result.filePaths[0];
  try {
    const buf = await fs.readFile(p);
    const ext = path.extname(p).slice(1).toLowerCase();
    const mime = ext === 'png' ? 'image/png' : 'image/jpeg';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
});

app.on('window-all-closed', () => app.quit());
