'use strict';

const { app, BrowserWindow, Tray, Menu, shell, dialog, Notification, nativeImage, globalShortcut, ipcMain, screen } = require('electron');
const { spawn, execFileSync } = require('child_process');
const { zstdCompressSync } = require('node:zlib');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const yaml = require('js-yaml');

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------
const PORT = 3080;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const HOME = os.homedir();
const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh');
const PROFILES_DIR = path.join(DSH_HOME, 'profiles');
const LOG_PATH = path.join(DSH_HOME, 'dsh-web.log');

// 快捷功能常量
const GLOBAL_SHORTCUT = 'CommandOrControl+Shift+Space';
const GLOBAL_SHORTCUT_LABEL = '⌘⇧Space';
const DEFAULT_QUICK_MODELS = ['deepseek-v4-pro', 'deepseek-v4', 'deepseek-reasoner', 'deepseek-chat'];
const APP_STATE_PATH = path.join(DSH_HOME, 'desktop-state.json');
const SESSIONS_DIR = path.join(DSH_HOME, 'sessions');
const PROJECTION_CACHE = path.join(DSH_HOME, 'storages', 'session_projcache.json');

// ---------------------------------------------------------------------------
// 状态
// ---------------------------------------------------------------------------
let mainWindow = null;
let tray = null;
let dshProc = null;       // 由本 App 直接 spawn 的服务（未 detach 时）
let quitting = false;
let currentProfile = 'web';
let advancedMode = false;  // 高级模式（vibrancy + 无边框）
let updateMenuItem = null;
let tokenMenuItem = null;
let memoryMenuItem = null;
let shortcutEnabled = true;  // 全局快捷键是否开启（持久化到 desktop-state.json）
let windowBounds = null;     // 记住的窗口大小/位置（持久化到 desktop-state.json）

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------

function portOpen(host, port, timeout = 500) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port, timeout });
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('timeout', () => { sock.destroy(); resolve(false); });
    sock.once('error', () => { sock.destroy(); resolve(false); });
  });
}

let _proxyCache = { value: null, at: 0 };
function detectProxy() {
  // 缓存 10 分钟，避免每次 buildEnv 都 spawn 多个 lsof 子进程
  const now = Date.now();
  if (now - _proxyCache.at < 10 * 60 * 1000) return _proxyCache.value;
  const { execSync } = require('child_process');
  let proxy = null;
  for (const p of [7890, 7897, 7891, 1080, 10808, 9090]) {
    try {
      execSync(`lsof -i :${p} -sTCP:LISTEN >/dev/null 2>&1`, { stdio: 'ignore' });
      proxy = `http://127.0.0.1:${p}`;
      break;
    } catch (_) { /* 该端口无监听 */ }
  }
  _proxyCache = { value: proxy, at: now };
  return proxy;
}

function buildEnv() {
  const env = { ...process.env };
  // 优先暴露捆绑的 arm64 node 与 pnpm，保证 dsh plugin 的 pnpm 子进程能自举
  const parts = [
    path.join(app.getAppPath(), 'runtime'),            // 捆绑的 node
    path.join(app.getAppPath(), 'node_modules', '.bin'), // 捆绑的 pnpm
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin',
  ];
  env.PATH = parts.join(':') + (env.PATH ? ':' + env.PATH : '');
  const proxy = detectProxy();
  if (proxy) {
    env.HTTP_PROXY = env.HTTPS_PROXY = env.http_proxy = env.https_proxy = proxy;
  }
  return env;
}

/**
 * 解析运行 DSH 的方式：
 *  1) 环境变量 DSH_BIN 直接指定 bin.js
 *  2) 打包内置 node_modules 里的 @deepseek-ai/dsh（用捆绑的独立 arm64 Node 跑）
 *  3) 回退：npx -y @deepseek-ai/dsh（开发期）
 */
function dshNodePath() {
  const candidates = [
    path.join(app.getAppPath(), 'runtime', 'node'),
    process.resourcesPath ? path.join(process.resourcesPath, 'runtime', 'node') : '',
  ];
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  return 'node'; // 回退系统 node
}

function resolveDsh() {
  if (process.env.DSH_BIN) {
    return { bin: process.env.DSH_NODE || 'node', args: [process.env.DSH_BIN], runAsNode: false };
  }
  const bundled = path.join(app.getAppPath(), 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  if (fs.existsSync(bundled)) {
    return { bin: dshNodePath(), args: [bundled], runAsNode: false };
  }
  return { bin: 'npx', args: ['-y', '@deepseek-ai/dsh'], runAsNode: false };
}

function spawnDsh(args, opts = {}) {
  const d = resolveDsh();
  const env = { ...buildEnv(), ...(opts.env || {}) };
  if (d.runAsNode) env.ELECTRON_RUN_AS_NODE = '1';
  const child = spawn(d.bin, [...d.args, ...args], {
    env,
    stdio: opts.capture ? 'pipe' : 'ignore',
    detached: !!opts.detach,
  });
  if (opts.detach) child.unref();
  return child;
}

function runDshSync(args, opts = {}) {
  return new Promise((resolve) => {
    const d = resolveDsh();
    const env = { ...buildEnv(), ...(opts.env || {}) };
    if (d.runAsNode) env.ELECTRON_RUN_AS_NODE = '1';
    const child = spawn(d.bin, [...d.args, ...args], { env });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('close', (code) => resolve({ code, stdout: out, stderr: err }));
  });
}

function currentVersion() {
  try {
    const p = path.join(PROFILES_DIR, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return j.version || null;
  } catch (_) {
    return null;
  }
}

function listProfiles() {
  try {
    return fs.readdirSync(PROFILES_DIR).filter((n) => {
      const s = fs.statSync(path.join(PROFILES_DIR, n));
      return s.isDirectory() && !n.startsWith('.');
    });
  } catch (_) {
    return [];
  }
}

// ---------------------------------------------------------------------------
// 模型切换 / Token 用量
// ---------------------------------------------------------------------------

function readSettings() {
  try {
    const p = path.join(DSH_HOME, 'settings.yaml');
    if (!fs.existsSync(p)) return {};
    return yaml.load(fs.readFileSync(p, 'utf8')) || {};
  } catch (_) {
    return {};
  }
}

function writeSettings(settings) {
  try {
    const p = path.join(DSH_HOME, 'settings.yaml');
    fs.writeFileSync(p, yaml.dump(settings), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

function currentModel() {
  const s = readSettings();
  const m = s['agent-default-model'];
  return m && m.model ? m.model : null;
}

function switchModel(model) {
  const s = readSettings();
  const prev = { ...(s['agent-default-model'] || {}) };
  s['agent-default-model'] = { ...prev, model };
  const ok = writeSettings(s);
  if (ok) {
    new Notification({
      title: 'DeepSeek Harness',
      body: `默认模型已切换为 ${model}（新会话生效）`,
    }).show();
    rebuildTrayMenu();
  }
  return ok;
}

function currentLocale() {
  const s = readSettings();
  const l = s.locale;
  return l && (l.preference === 'zh' || l.preference === 'en') ? l.preference : null;
}

function switchLocale(locale) {
  const s = readSettings();
  s.locale = { ...(s.locale || {}), preference: locale };
  const ok = writeSettings(s);
  if (ok) {
    // settings-file 用 chokidar 监听，稍等让 Host 生效后刷新窗口应用语言
    setTimeout(() => {
      if (mainWindow) mainWindow.loadURL(BASE_URL);
    }, 600);
    rebuildTrayMenu();
  }
  return ok;
}

let _tokenCache = { mtime: 0, value: 0 };
function totalOutputTokens() {
  try {
    const p = PROJECTION_CACHE;
    if (!fs.existsSync(p)) return 0;
    const st = fs.statSync(p);
    // 文件未变则直接返回缓存，避免每 60s 重新解析 JSON
    if (st.mtimeMs === _tokenCache.mtime) return _tokenCache.value;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    let total = 0;
    const sessions = j.tables && j.tables.sessions;
    if (sessions) {
      for (const sid of Object.keys(sessions)) {
        const stats = sessions[sid] && sessions[sid].rows && sessions[sid].rows.sessionStats;
        const val = stats && stats.val;
        if (val && typeof val.decodeTokens === 'number') total += val.decodeTokens;
      }
    }
    _tokenCache = { mtime: st.mtimeMs, value: total };
    return total;
  } catch (_) {
    return 0;
  }
}

// 汇总本 App（主进程 + 各渲染/子进程）的内存占用，用于托盘显示
function appMemoryMB() {
  try {
    let bytes = 0;
    for (const m of app.getAppMetrics()) {
      if (m.memory && typeof m.memory.workingSetSize === 'number') bytes += m.memory.workingSetSize;
    }
    return Math.round(bytes / 1024 / 1024);
  } catch (_) {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// 可配置快捷模型 + 桌面端自身状态持久化
// ---------------------------------------------------------------------------

function quickModels() {
  const p = path.join(DSH_HOME, 'quick-models.json');
  try {
    if (fs.existsSync(p)) {
      const arr = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (Array.isArray(arr) && arr.length) return arr.filter((m) => typeof m === 'string');
    }
  } catch (_) { /* 忽略，回退默认 */ }
  try {
    fs.writeFileSync(p, JSON.stringify(DEFAULT_QUICK_MODELS, null, 2), 'utf8');
  } catch (_) { /* 忽略 */ }
  return DEFAULT_QUICK_MODELS;
}

function readAppState() {
  try {
    if (fs.existsSync(APP_STATE_PATH)) {
      return JSON.parse(fs.readFileSync(APP_STATE_PATH, 'utf8'));
    }
  } catch (_) { /* 忽略 */ }
  return {};
}

function writeAppState(state) {
  try {
    fs.writeFileSync(APP_STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
  } catch (_) { /* 忽略 */ }
}

function loadAppState() {
  const s = readAppState();
  if (typeof s.globalShortcut === 'boolean') shortcutEnabled = s.globalShortcut;
  if (s.windowBounds) windowBounds = s.windowBounds;
}

function persistState() {
  const s = readAppState();
  s.globalShortcut = shortcutEnabled;
  writeAppState(s);
}

// 窗口位置是否落在某个显示器的可视区域内（防止显示器变化后窗口跑出屏幕）
function isBoundsVisible(b) {
  if (!b || typeof b.x !== 'number' || typeof b.width !== 'number') return false;
  try {
    return screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return b.x < a.x + a.width && b.x + b.width > a.x &&
             b.y < a.y + a.height && b.y + b.height > a.y;
    });
  } catch (_) { return false; }
}

function saveWindowBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const b = mainWindow.getBounds();
  const s = readAppState();
  s.windowBounds = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: mainWindow.isMaximized() };
  writeAppState(s);
}

// ---------------------------------------------------------------------------
// 会话管理
// ---------------------------------------------------------------------------

function listSessions() {
  const sessions = [];
  const seen = new Set();
  // 从 projection cache 读取元数据（标题/目录/时间/统计）
  try {
    const j = JSON.parse(fs.readFileSync(PROJECTION_CACHE, 'utf8'));
    const t = j.tables && j.tables.sessions;
    if (t) {
      for (const id of Object.keys(t)) {
        const e = t[id];
        const rows = e.rows || {};
        const title = rows.title && rows.title.val;
        const stats = rows.sessionStats && rows.sessionStats.val;
        const meta = rows.sessionListMetadata && rows.sessionListMetadata.val;
        seen.add(id);
        sessions.push({
          id,
          title: (title && String(title).trim()) ? String(title) : '(未命名)',
          cwd: (e.identity && e.identity.cwd) || '',
          createdAt: (e.identity && e.identity.createdAt) || null,
          lastPromptAt: (meta && meta.lastPromptAt) || null,
          turns: (stats && stats.turns) || 0,
          decodeTokens: (stats && stats.decodeTokens) || 0,
        });
      }
    }
  } catch (_) { /* 忽略 */ }
  // 补扫目录里未被索引的会话
  try {
    const roots = fs.readdirSync(SESSIONS_DIR);
    for (const root of roots) {
      const rp = path.join(SESSIONS_DIR, root);
      let st;
      try { st = fs.statSync(rp); } catch (_) { continue; }
      if (!st.isDirectory()) continue;
      const dirs = fs.readdirSync(rp);
      for (const dir of dirs) {
        if (!dir.startsWith('session-') || seen.has(dir)) continue;
        sessions.push({
          id: dir, title: '(未索引)', cwd: '', createdAt: null, lastPromptAt: null, turns: 0, decodeTokens: 0,
        });
      }
    }
  } catch (_) { /* 忽略 */ }
  sessions.sort((a, b) => (b.lastPromptAt || 0) - (a.lastPromptAt || 0));
  return sessions;
}

function findSessionDir(id) {
  try {
    const roots = fs.readdirSync(SESSIONS_DIR);
    for (const root of roots) {
      const dir = path.join(SESSIONS_DIR, root, id);
      if (fs.existsSync(dir)) return dir;
    }
  } catch (_) { /* 忽略 */ }
  return null;
}

function deleteSession(id) {
  let removedDir = false;
  const dir = findSessionDir(id);
  if (dir) {
    try { fs.rmSync(dir, { recursive: true, force: true }); removedDir = true; } catch (_) {}
  }
  // 尽力同步清理 projection cache（可能被服务端覆盖，属可接受）
  try {
    const j = JSON.parse(fs.readFileSync(PROJECTION_CACHE, 'utf8'));
    if (j.tables && j.tables.sessions && j.tables.sessions[id]) {
      delete j.tables.sessions[id];
      fs.writeFileSync(PROJECTION_CACHE, JSON.stringify(j, null, 2), 'utf8');
    }
  } catch (_) { /* 忽略 */ }
  return { ok: removedDir, dir };
}

function revealSession(id) {
  const dir = findSessionDir(id);
  if (dir) shell.showItemInFolder(dir);
  return !!dir;
}

function normalizeTitle(text) {
  let s = String(text || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')   // 控制字符
    .replace(/\s+/g, ' ').trim();
  // 按 UTF-8 字节截断到 80 字节，避免切断多字节字符
  let truncated = '';
  let bytes = 0;
  for (const ch of s) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > 80) break;
    truncated += ch;
    bytes += b;
  }
  return truncated.trimEnd();
}

function zstdBinary() {
  for (const p of ['/opt/homebrew/bin/zstd', '/usr/local/bin/zstd']) {
    if (fs.existsSync(p)) return p;
  }
  return 'zstd';
}

function renameSession(id, title) {
  const dir = findSessionDir(id);
  if (!dir) return { ok: false, error: '会话目录不存在' };
  const file = path.join(dir, 'session.jsonl.zstd');
  if (!fs.existsSync(file)) return { ok: false, error: '会话文件不存在' };

  const normalized = normalizeTitle(title);
  if (!normalized) return { ok: false, error: '标题不能为空' };

  // 解压整文件只为取最大 seq（标题事件需单调递增的 seq）
  let maxSeq = 0;
  try {
    const text = execFileSync(zstdBinary(), ['-dc', file], { encoding: 'utf8', maxBuffer: 1 << 30 });
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const j = JSON.parse(line);
        if (typeof j.seq === 'number') maxSeq = Math.max(maxSeq, j.seq);
      } catch (_) { /* 跳过非 JSON 行 */ }
    }
  } catch (e) {
    return { ok: false, error: '读取会话失败（需系统 zstd）：' + e.message };
  }

  const event = {
    type: 'session/title',
    seq: maxSeq + 1,
    time: Date.now(),
    data: { title: normalized, messageSeqs: [], source: { kind: 'user' } },
  };
  const frame = zstdCompressSync(Buffer.from(JSON.stringify(event) + '\n', 'utf8'));

  // 追加一帧到文件末尾（文件本就是多帧 zstd 拼接）
  try {
    fs.appendFileSync(file, frame);
  } catch (e) {
    return { ok: false, error: '写入失败：' + e.message };
  }

  // 尽力同步 projection cache，让会话列表立即反映新标题
  try {
    const j = JSON.parse(fs.readFileSync(PROJECTION_CACHE, 'utf8'));
    const row = j.tables && j.tables.sessions && j.tables.sessions[id] && j.tables.sessions[id].rows && j.tables.sessions[id].rows.title;
    if (row) {
      row.val = normalized;
      fs.writeFileSync(PROJECTION_CACHE, JSON.stringify(j, null, 2), 'utf8');
    }
  } catch (_) { /* 忽略 */ }

  return { ok: true, title: normalized };
}

let sessionWindow = null;

function openSessionManager() {
  if (sessionWindow && !sessionWindow.isDestroyed()) {
    sessionWindow.show();
    sessionWindow.focus();
    return;
  }
  sessionWindow = new BrowserWindow({
    width: 720,
    height: 560,
    minWidth: 480,
    minHeight: 360,
    title: '会话管理',
    webPreferences: {
      preload: path.join(__dirname, 'sessions-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true,
      spellcheck: false,
    },
  });
  sessionWindow.loadFile(path.join(__dirname, 'sessions.html'));
  sessionWindow.on('closed', () => { sessionWindow = null; });
}

// ---------------------------------------------------------------------------
// 服务管理
// ---------------------------------------------------------------------------

// 服务启动超时：弹出错误提示，引导查看日志，支持重试
function showServiceError() {
  const logPath = LOG_PATH;
  let tail = '';
  try {
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
    tail = lines.slice(-8).join('\n');
  } catch (_) { /* 忽略 */ }
  const detail = (tail ? `最近日志：\n\n${tail}\n\n` : '') + `完整日志：${logPath}`;
  dialog.showMessageBox({
    type: 'error',
    title: 'DeepSeek Harness',
    message: '服务启动超时',
    detail,
    buttons: ['打开日志', '重试', '取消'],
    defaultId: 0,
    cancelId: 2,
  }).then(({ response }) => {
    if (response === 0) {
      shell.openPath(logPath);
    } else if (response === 1) {
      ensureServiceRunning().then((ok) => {
        if (ok && mainWindow) mainWindow.loadURL(BASE_URL);
      });
    }
  });
}

async function ensureServiceRunning() {
  if (await portOpen('127.0.0.1', PORT)) return true;
  // 启动服务（detach，独立于 App 生命周期）
  const log = fs.openSync(LOG_PATH, 'a');
  const d = resolveDsh();
  const env = { ...buildEnv(), ...(d.runAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}) };
  const args = currentProfile === 'web' ? ['web'] : ['--profile', currentProfile];
  dshProc = spawn(d.bin, [...d.args, ...args], {
    env,
    stdio: ['ignore', log, log],
    detached: true,
  });
  dshProc.unref();
  fs.closeSync(log);

  // 轮询就绪（最多 3 分钟）
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    if (await portOpen('127.0.0.1', PORT)) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  showServiceError();
  return false;
}

async function stopService() {
  // 停掉 3080 上由我们启动/继承的服务
  try {
    const { execSync } = require('child_process');
    const pid = execSync(`lsof -nP -iTCP:${PORT} -sTCP:LISTEN -t 2>/dev/null | head -1`, { encoding: 'utf8' }).trim();
    if (pid) {
      execSync(`kill ${pid}`);
      await new Promise((r) => setTimeout(r, 1500));
    }
  } catch (_) { /* 忽略 */ }
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------

function createWindow() {
  const winOpts = {
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'DeepSeek Harness',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true,
      spellcheck: false,
    },
  };

  if (advancedMode) {
    // 高级模式：无边框 + macOS vibrancy + 原生拖动区域（见 preload 注入的 CSS）
    winOpts.titleBarStyle = 'hiddenInset';
    winOpts.vibrancy = 'under-window';
    winOpts.visualEffectState = 'active';
    winOpts.transparent = false;
  }

  // 恢复上次的窗口大小/位置（仅当仍落在某个显示器可视区域内）
  if (windowBounds && isBoundsVisible(windowBounds)) {
    winOpts.x = windowBounds.x;
    winOpts.y = windowBounds.y;
    winOpts.width = windowBounds.width;
    winOpts.height = windowBounds.height;
  }

  const win = new BrowserWindow(winOpts);
  win.loadURL(BASE_URL);

  // 记住窗口大小/位置（防抖 500ms，避免拖动/缩放时频繁写盘）
  let boundsTimer = null;
  const scheduleBoundsSave = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => saveWindowBounds(), 500);
  };
  win.on('resize', scheduleBoundsSave);
  win.on('move', scheduleBoundsSave);

  if (advancedMode) {
    // 高级模式：注入顶部拖动区（可拖动窗口，高度可调）
    win.webContents.on('did-finish-load', () => {
      const js = `
        if (!document.getElementById('dsh-drag-strip')) {
          var d = document.createElement('div');
          d.id = 'dsh-drag-strip';
          d.setAttribute('style', 'position:fixed;top:0;left:0;right:0;height:28px;-webkit-app-region:drag;z-index:2147483647;');
          document.documentElement.appendChild(d);
        }
      `;
      win.webContents.executeJavaScript(js).catch(() => {});
    });
  }

  win.once('ready-to-show', () => {
    if (windowBounds && windowBounds.maximized) win.maximize();
    win.show();
  });
  // 关窗隐藏到托盘
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => { mainWindow = null; });
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  return win;
}

function showWindow() {
  if (!mainWindow) mainWindow = createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  if (app.dock) app.dock.show();
}

function registerShortcut() {
  try {
    globalShortcut.register(GLOBAL_SHORTCUT, () => showWindow());
  } catch (_) { /* 已被占用则忽略 */ }
}

// ---------------------------------------------------------------------------
// 托盘
// ---------------------------------------------------------------------------

function createTrayIcon() {
  const p1 = path.join(__dirname, 'assets', 'tray.png');
  const p2 = path.join(__dirname, 'assets', 'tray@2x.png');
  const img1 = nativeImage.createFromPath(p1);
  if (!img1.isEmpty()) {
    // 加 1x + 2x 表示，保证 Retina 菜单栏清晰
    const img = nativeImage.createEmpty();
    img.addRepresentation({ scaleFactor: 1.0, width: 22, height: 22, buffer: img1.toPNG() });
    const img2 = nativeImage.createFromPath(p2);
    if (!img2.isEmpty()) {
      img.addRepresentation({ scaleFactor: 2.0, width: 44, height: 44, buffer: img2.toPNG() });
    }
    img.setTemplateImage(true);
    return img;
  }
  // 回退：画一个圆点
  const size = 18;
  const buf = Buffer.alloc(size * size * 4);
  const r = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - r + 0.5;
      const dy = y - r + 0.5;
      if (dx * dx + dy * dy <= r * r) {
        const i = (y * size + x) * 4;
        buf[i] = 0; buf[i + 1] = 0; buf[i + 2] = 0; buf[i + 3] = 255;
      }
    }
  }
  const fb = nativeImage.createFromBuffer(buf, { width: size, height: size });
  fb.setTemplateImage(true);
  return fb;
}

function buildTrayMenu() {
  const curModel = currentModel() || 'deepseek-v4-pro';
  const modelItems = [curModel, ...quickModels().filter((m) => m !== curModel)].map((m) => ({
    label: m,
    type: 'radio',
    checked: m === curModel,
    click: () => { if (m !== curModel) switchModel(m); },
  }));

  const profileItems = listProfiles().map((p) => ({
    label: p === currentProfile ? `✓ ${p}` : p,
    type: 'radio',
    checked: p === currentProfile,
    click: () => switchProfile(p),
  }));

  const menu = Menu.buildFromTemplate([
    { label: '打开 DeepSeek Harness', click: showWindow },
    { label: '会话管理…', click: openSessionManager },
    { type: 'separator' },
    { label: '模型', submenu: modelItems },
    { label: '语言 / Language', submenu: [
      { label: '中文', type: 'radio', checked: currentLocale() === 'zh', click: () => switchLocale('zh') },
      { label: 'English', type: 'radio', checked: currentLocale() === 'en', click: () => switchLocale('en') },
    ]},
    tokenMenuItem = { label: `Token 用量(输出): ${totalOutputTokens()}`, enabled: false },
    memoryMenuItem = { label: `内存占用: ${appMemoryMB()} MB`, enabled: false },
    { type: 'separator' },
    { label: '模式', submenu: [
      { label: '兼容模式', type: 'radio', checked: !advancedMode, click: () => setMode(false) },
      { label: '高级模式', type: 'radio', checked: advancedMode, click: () => setMode(true) },
    ]},
    { label: 'Profile', submenu: [
      ...profileItems,
      { type: 'separator' },
      { label: '新建 desktop profile', click: () => createProfile('desktop') },
      { label: '新建 web profile', click: () => createProfile('web') },
    ]},
    { label: '打开 DSH 终端', click: openTerminal },
    { type: 'separator' },
    updateMenuItem = { label: '检查更新…', click: checkForUpdates },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: (it) => app.setLoginItemSettings({ openAtLogin: it.checked }),
    },
    {
      label: `全局快捷键 ${GLOBAL_SHORTCUT_LABEL}`,
      type: 'checkbox',
      checked: shortcutEnabled,
      click: (it) => {
        shortcutEnabled = it.checked;
        if (it.checked) registerShortcut(); else globalShortcut.unregister(GLOBAL_SHORTCUT);
        persistState();
      },
    },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]);
  return menu;
}

function rebuildTrayMenu() {
  if (tray) tray.setContextMenu(buildTrayMenu());
}

// ---------------------------------------------------------------------------
// 模式切换 / Profile / 终端
// ---------------------------------------------------------------------------

async function setMode(advanced) {
  advancedMode = advanced;
  rebuildTrayMenu();
  const wasVisible = mainWindow && mainWindow.isVisible();
  if (mainWindow) { mainWindow.destroy(); mainWindow = null; }
  mainWindow = createWindow();
  if (wasVisible) mainWindow.show();
}

async function switchProfile(name) {
  currentProfile = name;
  rebuildTrayMenu();
  await stopService();
  const ok = await ensureServiceRunning();
  if (ok && mainWindow) mainWindow.loadURL(BASE_URL);
}

async function createProfile(name) {
  // 用 dsh plugin 初始化 profile（会生成默认模板）
  await runDshSync(['plugin', '--profile', name, 'install'], { capture: true });
  rebuildTrayMenu();
  dialog.showMessageBox({
    type: 'info',
    title: 'Profile 已创建',
    message: `已创建 profile「${name}」。可在托盘 Profile 菜单切换。`,
  });
}

function openTerminal() {
  const cmd = `cd "$HOME" && clear; echo "DeepSeek Harness 终端（当前 profile: ${currentProfile}）"; echo "dsh plugin --profile ${currentProfile} <add|remove|update> 管理插件"; exec $SHELL`;
  const script = `tell application "Terminal" to do script ${JSON.stringify(cmd)}`;
  spawn('osascript', ['-e', script], { env: buildEnv() });
}

// ---------------------------------------------------------------------------
// 更新检查
// ---------------------------------------------------------------------------

async function fetchLatestVersion() {
  const env = buildEnv();
  const cmd = `curl -s --max-time 20 https://registry.npmjs.org/@deepseek-ai/dsh/latest | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{console.log(JSON.parse(d).version)}catch(e){process.exit(1)}})"`;
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', cmd], { env });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.on('close', (code) => resolve(code === 0 ? out.trim() : null));
  });
}

// ---------------------------------------------------------------------------
// 桌面端自更新（可选，需自备一个返回 {version,url} 的 JSON 端点）
// 配置文件：~/.dsh/self-update.json  →  { "url": "https://.../latest.json" }
// ---------------------------------------------------------------------------

function selfUpdateConfig() {
  try {
    const p = path.join(DSH_HOME, 'self-update.json');
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (_) { /* 忽略 */ }
  return null;
}

async function checkSelfUpdate() {
  const cfg = selfUpdateConfig();
  if (!cfg || !cfg.url) return; // 未配置则静默跳过
  try {
    const res = await fetch(cfg.url);
    const meta = await res.json();
    const latest = meta && meta.version;
    if (latest && latest !== app.getVersion()) {
      new Notification({
        title: 'DeepSeek Harness 桌面端有新版',
        body: `v${latest} 已发布，点击查看下载`,
      }).show();
      if (meta.url) shell.openExternal(meta.url);
    }
  } catch (_) { /* 静默 */ }
}

async function checkForUpdates() {
  const current = currentVersion() || '未知';
  const latest = await fetchLatestVersion();
  if (!latest) {
    dialog.showMessageBox({
      type: 'warning',
      title: '检查更新',
      message: '检查更新失败',
      detail: '无法访问 npm registry，请确认代理或网络。',
    });
    return;
  }
  if (latest === current) {
    updateMenuItem.label = '检查更新…';
    rebuildTrayMenu();
    dialog.showMessageBox({
      type: 'info',
      title: '检查更新',
      message: `已是最新版本 v${current}`,
    });
  } else {
    updateMenuItem.label = `检查更新（新版本 v${latest}）`;
    rebuildTrayMenu();
    const r = await dialog.showMessageBox({
      type: 'info',
      title: '检查更新',
      message: `发现新版本 v${latest}（当前 v${current}）`,
      detail: '是否更新插件并重启服务？',
      buttons: ['立即更新', '取消'],
      defaultId: 0,
      cancelId: 1,
    });
    if (r.response === 0) await performUpdate();
  }
}

async function performUpdate() {
  // 1) 更新 profile 插件（走捆绑的 DSH + pnpm）
  await runDshSync(['plugin', '--profile', currentProfile, 'update']);
  // 2) 停旧服务并重启（ensureServiceRunning 用捆绑运行时重新拉起）
  await stopService();
  const ok = await ensureServiceRunning();
  if (ok && mainWindow) mainWindow.loadURL(BASE_URL);
  new Notification({
    title: 'DeepSeek Harness',
    body: ok ? '更新完成，窗口已刷新。' : '更新失败，请稍后重试。',
  }).show();
}

// ---------------------------------------------------------------------------
// 应用生命周期
// ---------------------------------------------------------------------------

// 内存/性能：关闭用不到的 Chromium 特性（翻译 UI、媒体路由、拼写建议后台）
app.commandLine.appendSwitch('disable-features', 'Translate,MediaRouter,OptimizationHints');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(async () => {
    try { fs.mkdirSync(DSH_HOME, { recursive: true }); } catch (_) {}
    loadAppState();

    mainWindow = createWindow();
    tray = new Tray(createTrayIcon());
    tray.setToolTip('DeepSeek Harness');
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', () => showWindow());

    app.on('activate', () => showWindow());

    // 全局快捷键（按持久化状态决定是否开启）
    if (shortcutEnabled) registerShortcut();

    // 会话管理 IPC
    ipcMain.handle('sessions:list', () => listSessions());
    ipcMain.handle('sessions:delete', (_e, id) => deleteSession(id));
    ipcMain.handle('sessions:reveal', (_e, id) => revealSession(id));
    ipcMain.handle('sessions:rename', (_e, id, title) => renameSession(id, title));
    ipcMain.handle('sessions:openMain', () => { showWindow(); return true; });

    // 定期刷新 Token/内存（轻量：token 带 mtime 缓存）
    setInterval(() => {
      if (tokenMenuItem) tokenMenuItem.label = `Token 用量(输出): ${totalOutputTokens()}`;
      if (memoryMenuItem) memoryMenuItem.label = `内存占用: ${appMemoryMB()} MB`;
      if (tray) tray.setToolTip(`DeepSeek Harness · ${currentModel() || ''} · ${totalOutputTokens()} tok · ${appMemoryMB()} MB`);
    }, 60000);

    // 自动更新：启动 30s 后首查 + 每 6 小时
    setTimeout(() => { checkForUpdates().catch(() => {}); checkSelfUpdate().catch(() => {}); }, 30000);
    setInterval(() => { checkForUpdates().catch(() => {}); checkSelfUpdate().catch(() => {}); }, 6 * 3600 * 1000);

    // 启动服务并加载
    ensureServiceRunning().then((ok) => {
      if (ok) mainWindow && mainWindow.loadURL(BASE_URL);
    });
  });

  app.on('before-quit', () => { quitting = true; saveWindowBounds(); });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => {
    // 关窗只隐藏，不退出（macOS 语义）
  });
}
