"use strict";

const { EventEmitter } = require("events");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

/**
 * Cryptographically verify a downloaded update artifact and optional signed manifest.
 * Fails closed on missing hash, mismatched SHA-256, missing signature, or tampered bytes.
 */
function verifyUpdateArtifact({
  artifactPath,
  expectedSha256,
  manifestBytes = null,
  signatureBytes = null,
  publicKeyPem = null,
  requireSignature = true,
} = {}) {
  const cleanExpected = String(expectedSha256 || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanExpected)) {
    return { ok: false, code: "MISSING_HASH", error: "Missing or invalid expected SHA-256 digest." };
  }
  if (!artifactPath || !fs.existsSync(artifactPath)) {
    return { ok: false, code: "ARTIFACT_NOT_FOUND", error: "Downloaded update artifact does not exist." };
  }
  const actualHex = crypto.createHash("sha256").update(fs.readFileSync(artifactPath)).digest("hex");
  const aBuf = Buffer.from(actualHex, "hex");
  const eBuf = Buffer.from(cleanExpected, "hex");
  if (aBuf.length !== eBuf.length || !crypto.timingSafeEqual(aBuf, eBuf)) {
    return {
      ok: false,
      code: "HASH_MISMATCH",
      error: `SHA-256 mismatch (expected ${cleanExpected.slice(0, 12)}…, got ${actualHex.slice(0, 12)}…).`,
    };
  }

  if (requireSignature || manifestBytes || signatureBytes || publicKeyPem) {
    if (!signatureBytes || (Buffer.isBuffer(signatureBytes) ? signatureBytes.length === 0 : String(signatureBytes).trim() === "")) {
      return { ok: false, code: "MISSING_SIGNATURE", error: "Missing manifest signature." };
    }
    if (!manifestBytes || !publicKeyPem) {
      return { ok: false, code: "MISSING_MANIFEST_OR_KEY", error: "Missing manifest payload or verification public key." };
    }
    const mBuf = Buffer.isBuffer(manifestBytes) ? manifestBytes : Buffer.from(String(manifestBytes), "utf8");
    const sBuf = Buffer.isBuffer(signatureBytes) ? signatureBytes : Buffer.from(String(signatureBytes), "base64");
    try {
      const keyObj = crypto.createPublicKey(publicKeyPem);
      const alg = keyObj.asymmetricKeyType === "ed25519" ? null : "sha256";
      const valid = crypto.verify(alg, mBuf, keyObj, sBuf);
      if (!valid) {
        return { ok: false, code: "INVALID_SIGNATURE", error: "Manifest signature verification failed (tampered payload or wrong key)." };
      }
    } catch (err) {
      return { ok: false, code: "INVALID_SIGNATURE", error: `Signature check error: ${err.message}` };
    }
  }

  return { ok: true, sha256: actualHex };
}

/**
 * Unified Safe Auto-Updater for SkySensor Desktop.
 * - Beta/Stable channels with beta.yml -> latest.yml HTTP 404 fallback.
 * - Clean single-line error messages (never raw stack traces or bare "error").
 * - Offline-safe, allowDowngrade=false, busy guard, and UNSIGNED_BUILD_GUARD.
 */
class DesktopUpdater extends EventEmitter {
  constructor({ app, pkgVersion, userDataDir, autoUpdaterImpl = null } = {}) {
    super();
    this.app = app;
    this.currentVersion = pkgVersion || "0.1.0-alpha.1";
    this.userDataDir = userDataDir || process.cwd();
    this.prefsPath = path.join(this.userDataDir, "desktop-updater-prefs.json");
    this.busy = false;
    this.busyReason = null;
    this.isSigned = Boolean(app && app.isPackaged && process.env.SKYSENSOR_SIGNED_BUILD === "1");
    this.autoUpdater = null;
    this.state = {
      status: "idle", // idle | checking | available | not_available | downloading | downloaded | offline | error
      channel: this._loadChannel(),
      currentVersion: this.currentVersion,
      availableVersion: null,
      releaseNotes: "",
      progressPct: 0,
      isSigned: this.isSigned,
      allowUnattendedInstall: this.isSigned,
      deferred: false,
      error: null,
    };

    try {
      const au = autoUpdaterImpl || require("electron-updater").autoUpdater;
      this.autoUpdater = au;
      this.autoUpdater.autoDownload = false;
      this.autoUpdater.autoInstallOnAppQuit = false;
      this.autoUpdater.allowDowngrade = false;
      this.autoUpdater.allowPrerelease = this.state.channel === "beta";
      this.autoUpdater.channel = this.state.channel === "beta" ? "beta" : "latest";
      this._wireEvents();
    } catch (err) {
      this.state.error = `Updater unavailable in dev mode: ${err.message}`;
    }
  }

  _loadChannel() {
    try {
      if (fs.existsSync(this.prefsPath)) {
        const d = JSON.parse(fs.readFileSync(this.prefsPath, "utf8"));
        if (d.channel === "beta" || d.channel === "stable") return d.channel;
      }
    } catch {}
    return /-(alpha|beta|rc)\./i.test(String(this.currentVersion || "")) ? "beta" : "stable";
  }

  setChannel(ch) {
    const next = ch === "beta" ? "beta" : "stable";
    this.state.channel = next;
    try {
      fs.mkdirSync(path.dirname(this.prefsPath), { recursive: true });
      fs.writeFileSync(this.prefsPath, JSON.stringify({ channel: next }, null, 2));
    } catch {}
    if (this.autoUpdater) {
      this.autoUpdater.allowPrerelease = next === "beta";
      this.autoUpdater.channel = next === "beta" ? "beta" : "latest";
    }
    this._emitState();
    return this.getState();
  }

  setBusy(busy, reason = null) {
    this.busy = Boolean(busy);
    this.busyReason = busy ? (reason || "critical_operation") : null;
  }

  getState() {
    return { ...this.state, busy: this.busy, busyReason: this.busyReason };
  }

  _emitState() {
    this.emit("state", this.getState());
  }

  _formatError(err) {
    const raw = String(err?.message || err || "Unknown error");
    const firstLine = raw.split(/\r?\n/)[0].trim();
    if (/ENOTFOUND|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|ETIMEDOUT|net::ERR_/i.test(raw)) {
      return { status: "offline", message: null };
    }
    if (/\b404\b/i.test(raw) && /latest\.yml|beta\.yml|releases\/download/i.test(raw)) {
      return {
        status: "not_available",
        message: `No update manifest found for ${this.state.channel} channel (HTTP 404).`,
      };
    }
    return { status: "error", message: firstLine.slice(0, 180) || "Update check failed." };
  }

  _applyError(err) {
    const parsed = this._formatError(err);
    this.state.status = parsed.status;
    this.state.error = parsed.message;
    return parsed;
  }

  _wireEvents() {
    if (!this.autoUpdater || typeof this.autoUpdater.on !== "function") return;
    this.autoUpdater.on("checking-for-update", () => {
      this.state.status = "checking";
      this.state.error = null;
      this._emitState();
    });
    this.autoUpdater.on("update-available", (info) => {
      this.state.status = "available";
      this.state.availableVersion = info?.version || null;
      this.state.releaseNotes = typeof info?.releaseNotes === "string" ? info.releaseNotes : "";
      this.state.deferred = false;
      this._emitState();
    });
    this.autoUpdater.on("update-not-available", () => {
      this.state.status = "not_available";
      this.state.availableVersion = null;
      this._emitState();
    });
    this.autoUpdater.on("download-progress", (p) => {
      this.state.status = "downloading";
      this.state.progressPct = Math.round(p?.percent || 0);
      this._emitState();
    });
    this.autoUpdater.on("update-downloaded", (info) => {
      this.state.status = "downloaded";
      this.state.availableVersion = info?.version || this.state.availableVersion;
      this.state.progressPct = 100;
      this._emitState();
    });
    this.autoUpdater.on("error", (err) => {
      this._applyError(err);
      this._emitState();
    });
  }

  async checkForUpdates() {
    if (!this.autoUpdater || !this.app?.isPackaged) {
      this.state.status = "not_available";
      this.state.error = null;
      this._emitState();
      return { ok: true, devMode: true, state: this.getState() };
    }
    const isBeta = this.state.channel === "beta";
    this.autoUpdater.allowPrerelease = isBeta;
    this.autoUpdater.channel = isBeta ? "beta" : "latest";
    try {
      await this.autoUpdater.checkForUpdates();
      return { ok: true, state: this.getState() };
    } catch (err) {
      const raw = String(err?.message || err || "");
      if (isBeta && /\b404\b/i.test(raw) && /beta\.yml/i.test(raw)) {
        try {
          this.autoUpdater.channel = "latest";
          this.autoUpdater.allowPrerelease = true;
          await this.autoUpdater.checkForUpdates();
          return { ok: true, fallbackChannel: "latest", state: this.getState() };
        } catch (err2) {
          const parsed2 = this._applyError(err2);
          this._emitState();
          return { ok: parsed2.status === "not_available", error: parsed2.message, state: this.getState() };
        } finally {
          this.autoUpdater.channel = "beta";
        }
      }
      const parsed = this._applyError(err);
      this._emitState();
      return { ok: parsed.status === "not_available", error: parsed.message, state: this.getState() };
    }
  }

  async downloadUpdate() {
    if (this.busy) return { ok: false, error: `Cannot download update during ${this.busyReason}` };
    if (!this.autoUpdater || this.state.status !== "available") {
      return { ok: false, error: "No update available to download." };
    }
    try {
      await this.autoUpdater.downloadUpdate();
      return { ok: true, state: this.getState() };
    } catch (err) {
      const parsed = this._applyError(err);
      this._emitState();
      return { ok: false, error: parsed.message, state: this.getState() };
    }
  }

  installNow({ forceUnsignedConfirmed = false, verification = null } = {}) {
    if (this.busy) {
      return { ok: false, error: `Update installation blocked during active operation: ${this.busyReason}` };
    }
    if (verification) {
      const check = verifyUpdateArtifact(verification);
      if (!check.ok) {
        this.state.status = "error";
        this.state.error = check.error;
        this._emitState();
        return { ok: false, code: check.code, error: check.error };
      }
    }
    if (!this.isSigned && !forceUnsignedConfirmed) {
      return {
        ok: false,
        code: "UNSIGNED_BUILD_GUARD",
        error: "Unattended auto-install is disabled because this build is not Authenticode-signed.",
      };
    }
    if (this.autoUpdater && this.state.status === "downloaded") {
      this.autoUpdater.quitAndInstall(false, true);
      return { ok: true };
    }
    return { ok: false, error: "No downloaded update ready to install." };
  }
}

module.exports = { DesktopUpdater, verifyUpdateArtifact };
