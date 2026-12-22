"use strict";

const catalog = require("./core/catalog");
const { validateConfig } = require("./core/validator");
const { generateProject, materializeProject, autoAssignWiring } = require("./core/generator");
const { parseFirmwareManifest } = require("./core/manifest");
const platformio = require("./engines/platformio");
const ports = require("./engines/ports");

/**
 * Decoupled Firmware Builder feature module (IPC namespace: firmware:*).
 */
function registerFirmwareIpc({ ipcMain, apiClient, updater = null }) {
  const registered = [];
  const handle = (ch, fn) => {
    registered.push(ch);
    ipcMain.handle(ch, fn);
  };

  handle("firmware:status", async () => ({
    feature: "firmware",
    namespace: "firmware:*",
    baseUrl: apiClient?.baseUrl || "https://skysensor.me",
    boards: catalog.boards.length,
    sensors: catalog.sensors.length,
    transports: catalog.transports.length,
    ready: true,
  }));

  handle("firmware:catalog:summary", async () => ({
    ok: true,
    boards: catalog.boards.length,
    sensors: catalog.sensors.length,
    transports: catalog.transports.length,
  }));

  handle("firmware:catalog:boards", async () => catalog.boards);
  handle("firmware:catalog:sensors", async () => catalog.sensors);
  handle("firmware:catalog:transports", async () => catalog.transports);

  handle("firmware:pickDir", async () => {
    try {
      const { dialog } = require("electron");
      const res = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
      if (res.canceled || !res.filePaths?.length) return { ok: false, canceled: true, path: "" };
      return { ok: true, canceled: false, path: res.filePaths[0] };
    } catch (err) {
      return { ok: false, canceled: false, error: err?.message || "Dialog unavailable", path: "" };
    }
  });

  handle("firmware:validate", async (_ev, config) => {
    return validateConfig(config || {});
  });

  handle("firmware:autowire", async (_ev, config) => {
    return autoAssignWiring(config || {});
  });

  handle("firmware:manifest:import", async (_ev, rawManifest) => {
    return parseFirmwareManifest(rawManifest);
  });

  handle("firmware:generate", async (_ev, config, targetDir = null, credentials = null) => {
    const project = generateProject(config || {});
    if (!project.ok) {
      return {
        ok: false,
        errors: project.validation?.errors || [],
        warnings: project.validation?.warnings || [],
        validation: project.validation || null,
        files: [],
        fileContents: {},
        meta: project.meta || {},
      };
    }
    if (targetDir) {
      const cleanCredentials = credentials && typeof credentials === "object" ? credentials : null;
      materializeProject(project.files || {}, targetDir, cleanCredentials);
      const wroteSecrets = Boolean(cleanCredentials && Object.values(cleanCredentials).some((v) => String(v ?? "").trim() !== ""));
      return {
        ok: true,
        targetDir,
        wroteSecrets,
        fileCount: Object.keys(project.files || {}).length + (wroteSecrets ? 1 : 0),
        files: Object.keys(project.files || {}),
        validation: project.validation || null,
        meta: project.meta || {},
      };
    }
    return {
      ok: true,
      files: Object.keys(project.files || {}),
      fileContents: project.files || {},
      validation: project.validation || null,
      meta: project.meta || {},
    };
  });

  handle("firmware:toolchain:check", async () => {
    return platformio.detectToolchains();
  });

  handle("firmware:toolchain:install", async () => {
    if (updater) updater.setBusy(true, "platformio_install");
    try {
      return await platformio.installPlatformIO();
    } finally {
      if (updater) updater.setBusy(false);
    }
  });

  handle("firmware:ports:list", async () => {
    return ports.listComPorts();
  });

  handle("firmware:build", async (_ev, opts = {}) => {
    if (updater) updater.setBusy(true, "firmware_build");
    try {
      return await platformio.compileProject(opts.projectDir, opts.envName, opts.onLog);
    } finally {
      if (updater) updater.setBusy(false);
    }
  });

  handle("firmware:flash", async (_ev, opts = {}) => {
    if (updater) updater.setBusy(true, "firmware_flash");
    try {
      return await platformio.flashProject(opts.projectDir, opts.port, opts.envName, opts.onLog);
    } finally {
      if (updater) updater.setBusy(false);
    }
  });

  return registered;
}

module.exports = { registerFirmwareIpc };
