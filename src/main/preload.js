"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("skyDesktop", {
  desktop: {
    getTranslations: (lang) => ipcRenderer.invoke("desktop:i18n:get", lang),
    loadConnection: () => ipcRenderer.invoke("desktop:connection:load"),
    saveConnection: (payload) => ipcRenderer.invoke("desktop:connection:save", payload),
    clearConnection: () => ipcRenderer.invoke("desktop:connection:clear"),
    openExternal: (url) => ipcRenderer.invoke("desktop:openExternal", url),
  },
  updater: {
    getState: () => ipcRenderer.invoke("desktop:updater:get"),
    setChannel: (ch) => ipcRenderer.invoke("desktop:updater:setChannel", ch),
    checkForUpdates: () => ipcRenderer.invoke("desktop:updater:check"),
    downloadUpdate: () => ipcRenderer.invoke("desktop:updater:download"),
    installNow: (opts) => ipcRenderer.invoke("desktop:updater:install", opts),
    onState: (cb) => {
      if (typeof cb !== "function") return () => {};
      const handler = (_ev, st) => cb(st);
      ipcRenderer.on("desktop:updater:state", handler);
      return () => ipcRenderer.removeListener("desktop:updater:state", handler);
    },
  },
  companion: {
    getStatus: () => ipcRenderer.invoke("companion:status"),
    runDiagnostics: (snapshot) => ipcRenderer.invoke("companion:diagnostics:run", snapshot),
    redactDiagnostics: (report) => ipcRenderer.invoke("companion:diagnostics:redact", report),
    getRepairActions: () => ipcRenderer.invoke("companion:diagnostics:repairs"),
    getBackupCategories: () => ipcRenderer.invoke("companion:backup:categories"),
    exportBackup: (opts) => ipcRenderer.invoke("companion:backup:export", opts),
    verifyBackup: (opts) => ipcRenderer.invoke("companion:backup:verify", opts),
    previewBackup: (opts) => ipcRenderer.invoke("companion:backup:preview", opts),
    listBackups: () => ipcRenderer.invoke("companion:backup:list"),
    verifyLicense: (opts) => ipcRenderer.invoke("companion:license:verify", opts),
  },
  firmware: {
    getStatus: () => ipcRenderer.invoke("firmware:status"),
    getCatalogSummary: () => ipcRenderer.invoke("firmware:catalog:summary"),
    getBoards: () => ipcRenderer.invoke("firmware:catalog:boards"),
    getSensors: () => ipcRenderer.invoke("firmware:catalog:sensors"),
    getTransports: () => ipcRenderer.invoke("firmware:catalog:transports"),
    pickDir: () => ipcRenderer.invoke("firmware:pickDir"),
    validateConfig: (cfg) => ipcRenderer.invoke("firmware:validate", cfg),
    autoWire: (cfg) => ipcRenderer.invoke("firmware:autowire", cfg),
    importManifest: (raw) => ipcRenderer.invoke("firmware:manifest:import", raw),
    generateProject: (cfg, dir, credentials) => ipcRenderer.invoke("firmware:generate", cfg, dir, credentials),
    checkToolchain: () => ipcRenderer.invoke("firmware:toolchain:check"),
    installToolchain: () => ipcRenderer.invoke("firmware:toolchain:install"),
    listPorts: () => ipcRenderer.invoke("firmware:ports:list"),
    buildProject: (opts) => ipcRenderer.invoke("firmware:build", opts),
    flashProject: (opts) => ipcRenderer.invoke("firmware:flash", opts),
  },
});
