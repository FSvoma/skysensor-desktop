"use strict";

const { registerCompanionIpc } = require("../features/companion");
const { registerFirmwareIpc } = require("../features/firmware");
const { CompanionCredentialStore } = require("../core/credentials");
const { DEFAULT_BASE_URL, SkyApiClient, validateBaseUrl } = require("../core/api_client");
const { getTranslations } = require("../core/i18n");
const { DesktopUpdater } = require("../core/updater");

function registerDesktopIpc({ ipcMain, store, apiClient, updater = null }) {
  ipcMain.handle("desktop:i18n:get", (_ev, lang) => getTranslations(lang));
  ipcMain.handle("desktop:connection:load", () => {
    const saved = store.load();
    return {
      baseUrl: saved.baseUrl || DEFAULT_BASE_URL,
      hasToken: Boolean(saved.apiToken),
      stationKey: saved.stationKey,
    };
  });
  ipcMain.handle("desktop:connection:save", (_ev, payload = {}) => {
    const cleanUrl = validateBaseUrl(payload.baseUrl || DEFAULT_BASE_URL);
    const token = String(payload.apiToken || "").trim();
    const res = store.save({ baseUrl: cleanUrl, apiToken: token, mode: "cloud" });
    apiClient.setBaseUrl(cleanUrl);
    return { saved: true, encrypted: res.encrypted, baseUrl: cleanUrl, hasToken: Boolean(token) };
  });
  ipcMain.handle("desktop:connection:clear", () => {
    store.clear();
    return { cleared: true };
  });
  ipcMain.handle("desktop:updater:get", () => updater ? updater.getState() : { status: "idle" });
  ipcMain.handle("desktop:updater:setChannel", (_ev, ch) => updater ? updater.setChannel(ch) : { status: "idle" });
  ipcMain.handle("desktop:updater:check", () => updater ? updater.checkForUpdates() : { ok: false, error: "Updater unavailable" });
  ipcMain.handle("desktop:updater:download", () => updater ? updater.downloadUpdate() : { ok: false, error: "Updater unavailable" });
  ipcMain.handle("desktop:updater:install", (_ev, opts) => updater ? updater.installNow(opts) : { ok: false, error: "Updater unavailable" });
}

function bootstrap() {
  const path = require("path");
  const { app, BrowserWindow, ipcMain, safeStorage, shell } = require("electron");
  const pkg = require("../../package.json");
  const userDataDir = app.getPath("userData");
  const store = new CompanionCredentialStore(userDataDir, safeStorage);
  const initial = store.load();
  const apiClient = new SkyApiClient({
    baseUrl: initial.baseUrl || DEFAULT_BASE_URL,
    getToken: async () => store.load().apiToken || null,
  });
  const updater = new DesktopUpdater({
    app,
    pkgVersion: pkg.version,
    userDataDir,
    openPathImpl: (p) => shell.openPath(p),
  });
  updater.on("state", (st) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (w && !w.isDestroyed()) {
        w.webContents.send("desktop:updater:state", st);
      }
    }
  });

  registerDesktopIpc({ ipcMain, store, apiClient, updater });
  registerCompanionIpc({ ipcMain, apiClient, updater });
  registerFirmwareIpc({ ipcMain, apiClient, updater });

  ipcMain.handle("desktop:openExternal", (_ev, url) => {
    const safe = validateBaseUrl(url);
    return shell.openExternal(safe + (new URL(url).pathname || "/"));
  });

  function createWindow() {
    const win = new BrowserWindow({
      width: 1120,
      height: 760,
      minWidth: 780,
      minHeight: 560,
      backgroundColor: "#0A0A0A",
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  }

  app.whenReady().then(createWindow);
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
}

if (require.main === module) {
  bootstrap();
}

module.exports = { registerDesktopIpc, bootstrap };
