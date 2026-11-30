const { app, BrowserWindow, Menu, session, shell } = require("electron");
const path = require("node:path");

const APP_URL = String(process.env.AILIS_APP_URL || "https://ailis.cc.cd/app").trim();
const APP_ORIGIN = new URL(APP_URL).origin;
const PARTITION = "persist:ailis-agent";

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
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  });

  win.once("ready-to-show", () => win.show());
  win.loadURL(APP_URL);
  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId("cc.cd.ailis.agent");
    Menu.setApplicationMenu(null);

    const appSession = session.fromPartition(PARTITION);
    appSession.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(["notifications", "clipboard-read", "clipboard-sanitized-write", "media"].includes(permission));
    });

    app.on("web-contents-created", (_event, contents) => configureContents(contents));

    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
