const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { isNewerVersion, resolveUpdateUrl } = require("./update");
const { createBadgePng } = require("./badge");
const { isReloadShortcut } = require("./shortcuts");

const APP_URL = String(process.env.AILIS_APP_URL || "https://ailis.cc.cd/app").trim();
const APP_ORIGIN = new URL(APP_URL).origin;
const UPDATE_META_URL = new URL("/downloads/latest.json", APP_URL).toString();
const PARTITION = "persist:ailis-agent";
const START_HIDDEN = process.argv.includes("--hidden");

let mainWindow = null;
let tray = null;
let isQuitting = false;
let checkingUpdate = false;
let trayHintShown = false;
let updateTimer = null;

function isInternalUrl(target) {
  try {
    return new URL(target).origin === APP_ORIGIN;
  } catch {
    return false;
  }
}

function openExternal(target) {
  if (!/^https?:\/\//i.test(target)) return;
  shell.openExternal(target).catch(() => {});
}

function configureContents(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (isInternalUrl(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 1100,
          height: 820,
          minWidth: 900,
          minHeight: 600,
          autoHideMenuBar: true,
          backgroundColor: "#171219",
          webPreferences: {
            partition: PARTITION,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            spellcheck: true
          }
        }
      };
    }
    openExternal(url);
    return { action: "deny" };
  });

  contents.on("will-navigate", (event, url) => {
    if (isInternalUrl(url)) return;
    event.preventDefault();
    openExternal(url);
  });

  contents.on("before-input-event", (event, input) => {
    const mode = isReloadShortcut(input);
    if (!mode) return;
    event.preventDefault();
    reloadWindow(mode);
  });
}

function reloadWindow(mode = "reload") {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const contents = mainWindow.webContents;
  if (mode !== "force") {
    contents.reload();
    return;
  }
  session.fromPartition(PARTITION).clearCache()
    .catch(() => {})
    .finally(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reloadIgnoringCache();
    });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: "AILIS 客服端",
    backgroundColor: "#171219",
    autoHideMenuBar: true,
    icon: path.join(__dirname, "assets", "icon.ico"),
    webPreferences: {
      partition: PARTITION,
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  });

  win.once("ready-to-show", () => {
    if (!START_HIDDEN) win.show();
  });

  win.on("close", event => {
    if (isQuitting) return;
    event.preventDefault();
    win.hide();
    if (!trayHintShown && process.platform === "win32" && tray) {
      trayHintShown = true;
      try {
        tray.displayBalloon({
          title: "AILIS 客服端仍在运行",
          content: "窗口已最小化到托盘，有新客户消息会继续提醒。"
        });
      } catch {}
    }
  });

  win.on("focus", () => {
    if (process.platform === "win32") win.flashFrame(false);
  });

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.loadURL(APP_URL);
  mainWindow = win;
  return win;
}

const badgeCache = new Map();

function applyUnreadBadge(count) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const unread = Math.max(0, Math.floor(Number(count) || 0));
  if (unread <= 0) {
    mainWindow.setOverlayIcon(null, "");
    return;
  }
  let image = badgeCache.get(unread);
  if (!image) {
    image = nativeImage.createFromBuffer(createBadgePng(unread));
    badgeCache.set(unread, image);
  }
  mainWindow.setOverlayIcon(image, `${unread} 条未读消息`);
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function loginItemEnabled() {
  try {
    return Boolean(app.getLoginItemSettings({ path: process.execPath, args: ["--hidden"] }).openAtLogin);
  } catch {
    return false;
  }
}

function setLoginItemEnabled(enabled) {
  if (process.platform !== "win32" && process.platform !== "darwin") return;
  app.setLoginItemSettings({
    openAtLogin: Boolean(enabled),
    path: process.execPath,
    args: ["--hidden"]
  });
  refreshTrayMenu();
}

function quitApp() {
  isQuitting = true;
  app.quit();
}

function refreshTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "打开客服端", click: showWindow },
    { label: "刷新界面 (F5)", click: () => reloadWindow("reload") },
    { label: "清除缓存并刷新 (Ctrl+Shift+R)", click: () => reloadWindow("force") },
    { type: "separator" },
    { label: "检查更新", click: () => checkForUpdates({ manual: true }) },
    {
      label: "开机启动",
      type: "checkbox",
      checked: loginItemEnabled(),
      click: item => setLoginItemEnabled(item.checked)
    },
    { type: "separator" },
    { label: "退出", click: quitApp }
  ]));
}

function createTray() {
  const icon = path.join(__dirname, "assets", process.platform === "win32" ? "icon.ico" : "icon.png");
  try {
    tray = new Tray(icon);
  } catch {
    return;
  }
  tray.setToolTip(`AILIS 客服端 v${app.getVersion()}`);
  refreshTrayMenu();
  tray.on("double-click", showWindow);
  tray.on("click", () => {
    if (process.platform === "win32") showWindow();
  });
}

function messageBox(options) {
  return mainWindow && !mainWindow.isDestroyed()
    ? dialog.showMessageBox(mainWindow, options)
    : dialog.showMessageBox(options);
}

async function fetchLatestVersion() {
  const response = await fetch(UPDATE_META_URL, {
    cache: "no-store",
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) throw new Error(`更新信息读取失败：HTTP ${response.status}`);
  return response.json();
}

function psQuote(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

async function fileSha256(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

async function downloadAndApplyUpdate(meta) {
  if (!app.isPackaged || process.platform !== "win32") {
    throw new Error("自动更新只在 Windows 安装包中启用。");
  }
  const updateUrl = resolveUpdateUrl(meta, APP_ORIGIN);
  if (!updateUrl) throw new Error("更新地址无效。");

  const zipPath = path.join(app.getPath("temp"), `ailis-agent-update-${meta.version}-${Date.now()}.zip`);
  mainWindow?.setProgressBar(0.4);
  try {
    const response = await fetch(updateUrl, {
      redirect: "follow",
      signal: AbortSignal.timeout(10 * 60 * 1000)
    });
    if (!response.ok || !response.body) throw new Error(`下载失败：HTTP ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(zipPath));
    if (meta.sha256) {
      const actual = await fileSha256(zipPath);
      if (actual.toLowerCase() !== String(meta.sha256).toLowerCase()) {
        throw new Error("更新包校验失败，请稍后重试。");
      }
    }
    mainWindow?.setProgressBar(0.8);

    await messageBox({
      type: "info",
      title: "更新已下载",
      message: `新版本 ${meta.version} 已下载`,
      detail: "点击“立即重启”后，客户端会自动替换文件并重新打开。",
      buttons: ["立即重启"],
      defaultId: 0
    });

    const appDir = path.dirname(process.execPath);
    const destination = path.dirname(appDir);
    const exePath = process.execPath;
    const script = [
      "$ErrorActionPreference='Stop'",
      "Start-Sleep -Seconds 2",
      `Expand-Archive -LiteralPath ${psQuote(zipPath)} -DestinationPath ${psQuote(destination)} -Force`,
      `Remove-Item -LiteralPath ${psQuote(zipPath)} -Force -ErrorAction SilentlyContinue`,
      `Start-Process -FilePath ${psQuote(exePath)}`
    ].join("; ");
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const updater = spawn("powershell.exe", [
      "-NoProfile",
      "-ExecutionPolicy", "Bypass",
      "-WindowStyle", "Hidden",
      "-EncodedCommand", encoded
    ], { detached: true, stdio: "ignore" });
    updater.unref();
    isQuitting = true;
    app.quit();
  } catch (error) {
    mainWindow?.setProgressBar(-1);
    try { fs.rmSync(zipPath, { force: true }); } catch {}
    throw error;
  }
}

async function checkForUpdates({ manual = false } = {}) {
  if (checkingUpdate) return;
  checkingUpdate = true;
  try {
    const meta = await fetchLatestVersion();
    if (!meta?.version || !isNewerVersion(meta.version, app.getVersion())) {
      if (manual) {
        showWindow();
        await messageBox({
          type: "info",
          title: "检查更新",
          message: "当前已是最新版本",
          detail: `当前版本 ${app.getVersion()}`
        });
      }
      return;
    }

    showWindow();
    const { response } = await messageBox({
      type: "info",
      title: "发现新版本",
      message: `发现新版本 ${meta.version}`,
      detail: `当前版本 ${app.getVersion()}。是否现在下载并更新？`,
      buttons: ["立即更新", "稍后"],
      defaultId: 0,
      cancelId: 1
    });
    if (response !== 0) return;
    await downloadAndApplyUpdate(meta);
  } catch (error) {
    mainWindow?.setProgressBar(-1);
    if (manual) {
      dialog.showErrorBox("检查更新失败", error?.message || String(error));
    }
  } finally {
    checkingUpdate = false;
  }
}

function scheduleUpdateChecks() {
  setTimeout(() => checkForUpdates(), 15_000).unref?.();
  updateTimer = setInterval(() => checkForUpdates(), 6 * 60 * 60 * 1000);
  updateTimer.unref?.();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", showWindow);

  app.whenReady().then(() => {
    app.setAppUserModelId("cc.cd.ailis.agent");
    Menu.setApplicationMenu(null);
    ipcMain.on("ailis:show-window", showWindow);
    ipcMain.on("ailis:flash-frame", () => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) {
        mainWindow.flashFrame(true);
      }
    });
    ipcMain.on("ailis:unread-count", (_event, count) => applyUnreadBadge(count));

    const appSession = session.fromPartition(PARTITION);
    appSession.clearCache().catch(() => {});
    appSession.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(["notifications", "clipboard-read", "clipboard-sanitized-write", "media"].includes(permission));
    });

    app.on("web-contents-created", (_event, contents) => configureContents(contents));

    createWindow();
    createTray();
    scheduleUpdateChecks();

    app.on("activate", showWindow);
  });

  app.on("before-quit", () => {
    isQuitting = true;
    if (updateTimer) clearInterval(updateTimer);
  });

  app.on("window-all-closed", () => {
    if (!tray && process.platform !== "darwin") app.quit();
  });
}
