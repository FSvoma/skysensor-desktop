"use strict";

const backupEngine = require("./core/backup_engine");
const diagnosticsEngine = require("./core/diagnostics_engine");
const { verifySignedLicense } = require("./core/license_verifier");

/**
 * Decoupled Companion feature module (IPC namespace: companion:*).
 * Strictly uses shared HTTPS-only apiClient (zero mDNS / direct Ethernet in Beta).
 */
function registerCompanionIpc({ ipcMain, apiClient, updater = null }) {
  const registered = [];
  const handle = (ch, fn) => {
    registered.push(ch);
    ipcMain.handle(ch, fn);
  };

  handle("companion:status", async () => ({
    feature: "companion",
    namespace: "companion:*",
    baseUrl: apiClient?.baseUrl || "https://skysensor.me",
    backupSchemaVersion: backupEngine.BACKUP_SCHEMA_VERSION,
    repairActions: Object.keys(diagnosticsEngine.ALLOWLISTED_REPAIR_ACTIONS || {}),
    ready: true,
  }));

  handle("companion:diagnostics:run", async (_ev, snapshot = null) => {
    if (snapshot) return { ok: true, report: diagnosticsEngine.evaluateDiagnostics(snapshot) };
    const baseUrl = apiClient?.baseUrl || "";
    const local = await diagnosticsEngine.collectLocalWindowsFacts({ baseUrl, checkDns: true });
    let token = null;
    try {
      token = apiClient?.getToken ? await apiClient.getToken() : null;
    } catch {
      token = null;
    }
    const hasToken = Boolean(String(token || "").trim());

    if (!apiClient || !hasToken) {
      const report = diagnosticsEngine.evaluateDiagnostics({
        ok: false,
        authenticated: false,
        hasToken: false,
        baseUrl,
        mode: "cloud",
        local,
      });
      return { ok: true, report };
    }

    try {
      const data = await apiClient.request("/api/v1/diagnostics");
      const diagPayload = data?.data || data || {};
      const report = diagnosticsEngine.evaluateDiagnostics({
        ok: true,
        authenticated: true,
        hasToken: true,
        httpStatus: 200,
        baseUrl,
        mode: "cloud",
        diagnosticsSnapshot: diagPayload,
        modulesSnapshot: Array.isArray(diagPayload.modules) ? diagPayload.modules : [],
        deviceIdentity: diagPayload.deviceIdentity || { apiVersion: diagPayload.api_version || null, verifiedViaHttps: true },
        local,
      });
      return { ok: true, report };
    } catch (err) {
      const report = diagnosticsEngine.evaluateDiagnostics({
        ok: false,
        authenticated: false,
        hasToken: true,
        httpStatus: err.status || 0,
        networkError: err.status ? null : (err.message || "unreachable"),
        baseUrl,
        mode: "cloud",
        local,
      });
      return { ok: true, report };
    }
  });

  handle("companion:diagnostics:redact", async (_ev, report) => {
    return { ok: true, text: diagnosticsEngine.exportAnonymizedReport(report || {}) };
  });

  handle("companion:diagnostics:repairs", async () => ({
    ok: true,
    actions: diagnosticsEngine.ALLOWLISTED_REPAIR_ACTIONS,
  }));

  handle("companion:backup:categories", async () => ({
    ok: true,
    schemaVersion: backupEngine.BACKUP_SCHEMA_VERSION,
    categories: backupEngine.BACKUP_CATEGORIES,
    forbidden: [...backupEngine.FORBIDDEN_CATEGORY_IDS],
  }));

  handle("companion:backup:export", async (_ev, opts = {}) => {
    if (updater) updater.setBusy(true, "backup_export");
    try {
      return backupEngine.createBackupArchive(opts);
    } finally {
      if (updater) updater.setBusy(false);
    }
  });

  handle("companion:backup:verify", async (_ev, opts = {}) => {
    return backupEngine.openAndVerifyArchive(opts);
  });

  handle("companion:backup:preview", async (_ev, opts = {}) => {
    return backupEngine.previewImport(opts);
  });

  handle("companion:backup:list", async () => ({
    ok: true,
    backups: [],
  }));

  handle("companion:license:verify", async (_ev, opts = {}) => {
    return verifySignedLicense(opts);
  });

  return registered;
}

module.exports = { registerCompanionIpc };
