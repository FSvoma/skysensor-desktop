"use strict";

const { EventEmitter } = require("events");
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DEFAULT_GITHUB_REPO = "FSvoma/skysensor-desktop";
const DEFAULT_RELEASES_API_URL = `https://api.github.com/repos/${DEFAULT_GITHUB_REPO}/releases?per_page=20`;

/**
 * Parse semver string with optional leading 'v'/'V' and prerelease identifiers.
 * Example: "v0.1.0-alpha.2" -> { major: 0, minor: 1, patch: 0, prerelease: ["alpha", 2], raw: "0.1.0-alpha.2" }
 */
function parseSemver(input) {
  const clean = String(input || "").trim().replace(/^v/i, "");
  const m = clean.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return null;
  const prerelease = m[4]
    ? m[4].split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part.toLowerCase()))
    : [];
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease,
    isPrerelease: prerelease.length > 0,
    raw: clean,
  };
}

/**
 * Compare two semver strings according to SemVer 2.0.0.
 * Returns -1 if a < b, 0 if a == b, 1 if a > b.
 */
function compareSemver(aStr, bStr) {
  const a = typeof aStr === "object" ? aStr : parseSemver(aStr);
  const b = typeof bStr === "object" ? bStr : parseSemver(bStr);
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  for (const field of ["major", "minor", "patch"]) {
    if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1;
  }
  const ap = a.prerelease;
  const bp = b.prerelease;
  if (ap.length === 0 && bp.length === 0) return 0;
  if (ap.length === 0) return 1; // stable > prerelease
  if (bp.length === 0) return -1;
  const len = Math.max(ap.length, bp.length);
  for (let i = 0; i < len; i++) {
    if (i >= ap.length) return -1;
    if (i >= bp.length) return 1;
    const x = ap[i];
    const y = bp[i];
    if (x === y) continue;
    const xNum = typeof x === "number";
    const yNum = typeof y === "number";
    if (xNum && yNum) return x < y ? -1 : 1;
    if (xNum) return -1;
    if (yNum) return 1;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}

/**
 * Pick the highest eligible release from a GitHub Releases API array.
 * - `stable` channel strictly excludes prereleases.
 * - `beta` channel includes both stable and prerelease builds (alpha/beta/rc).
 */
function selectLatestRelease(releases, currentVersion, channel = "stable") {
  const current = parseSemver(currentVersion);
  const allowPre = channel === "beta";
  let best = null;
  for (const rel of Array.isArray(releases) ? releases : []) {
    if (!rel || rel.draft) continue;
    const ver = parseSemver(rel.tag_name || rel.name || "");
    if (!ver) continue;
    const isPre = Boolean(rel.prerelease) || ver.isPrerelease;
    if (!allowPre && isPre) continue;
    if (current && compareSemver(ver, current) <= 0) continue;
    if (!best || compareSemver(ver, best.ver) > 0) {
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const exeAsset = assets.find((a) => /\.exe$/i.test(a.name || "")) || null;
      best = {
        ver,
        version: ver.raw,
        tagName: rel.tag_name || `v${ver.raw}`,
        name: rel.name || rel.tag_name || ver.raw,
        prerelease: isPre,
        releaseNotes: String(rel.body || ""),
        htmlUrl: String(rel.html_url || ""),
        downloadUrl: exeAsset ? String(exeAsset.browser_download_url || "") : "",
        assetName: exeAsset ? String(exeAsset.name || "") : "",
        assetSize: exeAsset ? Number(exeAsset.size || 0) : 0,
      };
    }
  }
  return best;
}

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
 * - Uses GitHub Releases API directly when electron-updater is absent (supports prereleases
 *   and real v-prefixed SemVer tags on Beta/Stable channels without requiring beta.yml/latest.yml).
 * - Still supports injected electron-updater implementation for unit tests or signed builds.
 * - Never returns `not_available` when a check actually failed due to network or HTTP errors.
 */
class DesktopUpdater extends EventEmitter {
  constructor({
    app,
    pkgVersion,
    userDataDir,
    autoUpdaterImpl = null,
    fetchImpl = null,
    openPathImpl = null,
    releasesApiUrl = DEFAULT_RELEASES_API_URL,
  } = {}) {
    super();
    this.app = app;
    this.currentVersion = pkgVersion || "0.1.0-alpha.5";
    this.userDataDir = userDataDir || process.cwd();
    this.prefsPath = path.join(this.userDataDir, "desktop-updater-prefs.json");
    this.logPath = path.join(this.userDataDir, "updater.log");
    this.releasesApiUrl = releasesApiUrl;
    this._fetchImpl = fetchImpl || (typeof fetch === "function" ? fetch : null);
    this._openPathImpl = openPathImpl || null;
    this._spawnImpl = null;
    this.busy = false;
    this.busyReason = null;
    this.isSigned = Boolean(app && app.isPackaged && process.env.SKYSENSOR_SIGNED_BUILD === "1");
    this.autoUpdater = null;
    this._githubCandidate = null;
    this.downloadedPath = null;
    this._downloading = false;
    this.state = {
      status: "idle", // idle | checking | available | not_available | downloading | downloaded | offline | error
      phase: "IDLE", // IDLE | CHECKING | UPDATE_AVAILABLE | PREPARING_DOWNLOAD | DOWNLOADING | VERIFYING | DOWNLOAD_COMPLETE | INSTALLING | RESTART_REQUIRED | ERROR
      channel: this._loadChannel(),
      currentVersion: this.currentVersion,
      availableVersion: null,
      releaseUrl: null,
      downloadUrl: null,
      assetName: null,
      assetSize: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      speedBps: 0,
      downloadedPath: null,
      releaseNotes: "",
      progressPct: 0,
      isSigned: this.isSigned,
      allowUnattendedInstall: this.isSigned,
      deferred: false,
      error: null,
    };

    if (autoUpdaterImpl) {
      this.autoUpdater = autoUpdaterImpl;
      this.autoUpdater.autoDownload = false;
      this.autoUpdater.autoInstallOnAppQuit = false;
      this.autoUpdater.allowDowngrade = false;
      this.autoUpdater.allowPrerelease = this.state.channel === "beta";
      this.autoUpdater.channel = this.state.channel === "beta" ? "beta" : "latest";
      this._wireEvents();
    } else {
      try {
        const au = require("electron-updater").autoUpdater;
        this.autoUpdater = au;
        this.autoUpdater.autoDownload = false;
        this.autoUpdater.autoInstallOnAppQuit = false;
        this.autoUpdater.allowDowngrade = false;
        this.autoUpdater.allowPrerelease = this.state.channel === "beta";
        this.autoUpdater.channel = this.state.channel === "beta" ? "beta" : "latest";
        this._wireEvents();
      } catch {
        // Fallback to direct GitHub Releases API checker (no error state!)
        this.autoUpdater = null;
      }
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

  _log(event, detail = "") {
    try {
      fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
      const safe = String(detail || "")
        .replace(/sks_[A-Za-z0-9_-]{8,}/g, "[REDACTED_TOKEN]")
        .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
      fs.appendFileSync(this.logPath, `${new Date().toISOString()} [${event}] ${safe}\n`, "utf8");
    } catch {}
  }

  _formatError(err) {
    const raw = String(err?.message || err || "Unknown error");
    const firstLine = raw.split(/\r?\n/)[0].trim();
    if (/ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ERR_INTERNET_DISCONNECTED|ETIMEDOUT|fetch failed|network|net::ERR_/i.test(raw)) {
      return { status: "offline", message: firstLine.slice(0, 180) || "Network unavailable." };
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
    this.state.phase = parsed.status === "offline" ? "ERROR" : (parsed.status === "error" ? "ERROR" : this.state.phase);
    this.state.error = parsed.message;
    this.state.speedBps = 0;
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

  async checkViaGitHubApi() {
    if (!this._fetchImpl) {
      this.state.status = "error";
      this.state.error = "HTTP fetch API unavailable.";
      this._emitState();
      return { ok: false, error: this.state.error, state: this.getState() };
    }
    this.state.status = "checking";
    this.state.error = null;
    this._emitState();

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
    try {
      const res = await this._fetchImpl(this.releasesApiUrl, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": `SkySensor-Desktop/${this.currentVersion}`,
        },
        signal: controller ? controller.signal : undefined,
      });
      if (!res || !res.ok) {
        const status = res?.status || 0;
        throw new Error(`GitHub Releases API returned HTTP ${status}.`);
      }
      const releases = await res.json();
      const candidate = selectLatestRelease(releases, this.currentVersion, this.state.channel);
      this._githubCandidate = candidate;
      if (candidate) {
        this.state.status = "available";
        this.state.phase = "UPDATE_AVAILABLE";
        this.state.availableVersion = candidate.version;
        this.state.releaseUrl = candidate.htmlUrl;
        this.state.downloadUrl = candidate.downloadUrl;
        this.state.assetName = candidate.assetName;
        this.state.assetSize = candidate.assetSize;
        this.state.downloadedBytes = 0;
        this.state.totalBytes = candidate.assetSize || 0;
        this.state.speedBps = 0;
        this.state.progressPct = 0;
        this.state.releaseNotes = candidate.releaseNotes;
        this.state.deferred = false;
        this.state.error = null;
      } else {
        this.state.status = "not_available";
        this.state.phase = "IDLE";
        this.state.availableVersion = null;
        this.state.releaseUrl = null;
        this.state.downloadUrl = null;
        this.state.assetName = null;
        this.state.assetSize = 0;
        this.state.downloadedBytes = 0;
        this.state.totalBytes = 0;
        this.state.speedBps = 0;
        this.state.progressPct = 0;
        this.state.releaseNotes = "";
        this.state.error = null;
      }
      this._emitState();
      return { ok: true, source: "github_api", state: this.getState() };
    } catch (err) {
      const parsed = this._applyError(err);
      this._emitState();
      return { ok: false, error: parsed.message, state: this.getState() };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async checkForUpdates() {
    if (!this.autoUpdater) {
      return this.checkViaGitHubApi();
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
    if (this._downloading) {
      return { ok: false, code: "DOWNLOAD_IN_PROGRESS", error: "Download is already in progress." };
    }
    if (this.state.status !== "available" && !((this.state.status === "error" || this.state.status === "offline") && this.state.downloadUrl)) {
      return { ok: false, error: "No update available to download." };
    }
    if (!this.autoUpdater) {
      if (!this.state.downloadUrl || !this._fetchImpl) {
        return { ok: false, error: "No downloadable installer asset found for this release." };
      }
      this._downloading = true;
      this.state.status = "downloading";
      this.state.phase = "PREPARING_DOWNLOAD";
      this.state.progressPct = 0;
      this.state.downloadedBytes = 0;
      this.state.totalBytes = Number(this.state.assetSize || 0);
      this.state.speedBps = 0;
      this.state.error = null;
      this._log("download_prepare", this.state.downloadUrl);
      this._emitState();

      const outDir = path.join(this.userDataDir, "updates");
      const safeName = path.basename(this.state.assetName || `SkySensor-Desktop-${this.state.availableVersion}.exe`);
      const dest = path.join(outDir, safeName);
      const tmpDest = `${dest}.part`;
      let writer = null;

      try {
        const res = await this._fetchImpl(this.state.downloadUrl, {
          headers: { "User-Agent": `SkySensor-Desktop/${this.currentVersion}` },
        });
        if (!res || !res.ok) {
          throw new Error(`Download failed with HTTP ${res?.status || 0}.`);
        }
        const hdrLen = Number(res.headers?.get?.("content-length") || 0);
        const totalBytes = hdrLen > 0 ? hdrLen : Number(this.state.assetSize || 0);
        fs.mkdirSync(outDir, { recursive: true });
        this.state.phase = "DOWNLOADING";
        this.state.totalBytes = totalBytes;
        this.state.downloadedBytes = 0;
        const startedAt = Date.now();
        let lastEmitAt = 0;
        let lastEmitPct = -1;
        let received = 0;
        let firstTwo = null;

        if (res.body && typeof res.body.getReader === "function") {
          writer = fs.createWriteStream(tmpDest);
          const reader = res.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.length === 0) continue;
            const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
            if (!firstTwo) {
              firstTwo = Buffer.from(chunk.subarray(0, 2));
            }
            if (!writer.write(chunk)) {
              await new Promise((r) => writer.once("drain", r));
            }
            received += chunk.length;
            const elapsedS = Math.max(0.05, (Date.now() - startedAt) / 1000);
            const pct = totalBytes > 0 ? Math.min(99, Math.round((received / totalBytes) * 100)) : 0;
            const now = Date.now();
            if ((now - lastEmitAt) >= 120 || pct !== lastEmitPct) {
              lastEmitAt = now;
              lastEmitPct = pct;
              this.state.downloadedBytes = received;
              this.state.totalBytes = totalBytes;
              this.state.progressPct = pct;
              this.state.speedBps = Math.round(received / elapsedS);
              this._emitState();
            }
          }
          await new Promise((resolve, reject) => {
            writer.end((err) => (err ? reject(err) : resolve()));
          });
          writer = null;
        } else {
          const buf = Buffer.from(await res.arrayBuffer());
          received = buf.length;
          firstTwo = buf.subarray(0, 2);
          fs.writeFileSync(tmpDest, buf);
          this.state.downloadedBytes = received;
          this.state.totalBytes = totalBytes || received;
          this.state.progressPct = 99;
          this.state.speedBps = Math.round(received / Math.max(0.05, (Date.now() - startedAt) / 1000));
          this._emitState();
        }

        if (received < 1024 || !firstTwo || firstTwo[0] !== 0x4D || firstTwo[1] !== 0x5A) {
          throw new Error("Downloaded update file is not a valid Windows executable (.exe).");
        }

        // Verification phase
        this.state.phase = "VERIFYING";
        this.state.downloadedBytes = received;
        this.state.progressPct = 100;
        this.state.speedBps = 0;
        this._emitState();

        const shaMatch = String(this.state.releaseNotes || "").match(/SHA-256[^a-fA-F0-9]{0,16}([a-fA-F0-9]{64})/i);
        if (shaMatch) {
          const check = verifyUpdateArtifact({
            artifactPath: tmpDest,
            expectedSha256: shaMatch[1].toLowerCase(),
            requireSignature: false,
          });
          if (!check.ok) {
            throw new Error(check.error);
          }
          this._log("download_sha_ok", check.sha256);
        }

        fs.renameSync(tmpDest, dest);
        this.downloadedPath = dest;
        this.state.downloadedPath = dest;
        this.state.progressPct = 100;
        this.state.status = "downloaded";
        this.state.phase = "DOWNLOAD_COMPLETE";
        this.state.error = null;
        this._log("download_complete", `${dest} (${received} B)`);
        this._emitState();
        return { ok: true, path: dest, state: this.getState() };
      } catch (err) {
        if (writer) {
          try { writer.destroy(); } catch {}
        }
        try { if (fs.existsSync(tmpDest)) fs.unlinkSync(tmpDest); } catch {}
        const parsed = this._applyError(err);
        this.state.phase = "ERROR";
        this._log("download_error", parsed.message || String(err));
        this._emitState();
        return { ok: false, error: parsed.message, state: this.getState() };
      } finally {
        this._downloading = false;
      }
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

  async installNow({ forceUnsignedConfirmed = false, verification = null } = {}) {
    if (this.busy) {
      const msg = `Update installation blocked during active operation: ${this.busyReason}`;
      this._log("install_blocked", msg);
      return { ok: false, error: msg };
    }
    if (verification) {
      const check = verifyUpdateArtifact(verification);
      if (!check.ok) {
        this.state.status = "error";
        this.state.error = check.error;
        this._log("install_verify_failed", check.error);
        this._emitState();
        return { ok: false, code: check.code, error: check.error };
      }
    }
    if (!this.isSigned && !forceUnsignedConfirmed) {
      this._log("install_unsigned_guard", "Awaiting user confirmation for unsigned build");
      return {
        ok: false,
        code: "UNSIGNED_BUILD_GUARD",
        error: "Unattended auto-install is disabled because this build is not Authenticode-signed.",
      };
    }
    if (this.autoUpdater && this.state.status === "downloaded") {
      this._log("install_electron_updater", this.state.availableVersion || "");
      this.autoUpdater.quitAndInstall(false, true);
      return { ok: true, mode: "electron_updater" };
    }
    const targetPath = this.downloadedPath || this.state.downloadedPath || "";
    if (!targetPath || this.state.status !== "downloaded") {
      this._log("install_no_file", `status=${this.state.status}`);
      return { ok: false, code: "NO_UPDATE_FILE", error: "No downloaded update ready to install." };
    }
    if (!fs.existsSync(targetPath)) {
      const msg = `Downloaded installer file not found: ${path.basename(targetPath)}`;
      this.state.status = "error";
      this.state.error = msg;
      this._log("install_missing_file", targetPath);
      this._emitState();
      return { ok: false, code: "ARTIFACT_NOT_FOUND", error: msg };
    }

    // Re-verify PE header and declared SHA-256 right before launching
    try {
      const fd = fs.openSync(targetPath, "r");
      const hdr = Buffer.alloc(2);
      fs.readSync(fd, hdr, 0, 2, 0);
      fs.closeSync(fd);
      if (hdr[0] !== 0x4D || hdr[1] !== 0x5A) {
        throw new Error("Installer file is not a valid Windows executable (.exe).");
      }
    } catch (err) {
      this.state.status = "error";
      this.state.error = err.message;
      this._log("install_bad_pe", err.message);
      this._emitState();
      return { ok: false, code: "INVALID_EXECUTABLE", error: err.message };
    }
    const shaMatch = String(this.state.releaseNotes || "").match(/SHA-256[^a-fA-F0-9]{0,16}([a-fA-F0-9]{64})/i);
    if (shaMatch) {
      const check = verifyUpdateArtifact({
        artifactPath: targetPath,
        expectedSha256: shaMatch[1].toLowerCase(),
        requireSignature: false,
      });
      if (!check.ok) {
        this.state.status = "error";
        this.state.error = check.error;
        this._log("install_sha_mismatch", check.error);
        this._emitState();
        return { ok: false, code: check.code, error: check.error };
      }
      this._log("install_sha_ok", check.sha256);
    }

    const spawner = this._spawnImpl || spawn;
    this._log("spawn_start", targetPath);
    this.state.phase = "INSTALLING";
    this._emitState();
    let launched = false;
    let launchError = null;
    try {
      const child = spawner(targetPath, [], {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      });
      if (child && typeof child.once === "function") {
        launched = await new Promise((resolve) => {
          let settled = false;
          const finish = (ok, err = null) => {
            if (settled) return;
            settled = true;
            if (err) launchError = err;
            resolve(ok);
          };
          child.once("spawn", () => finish(true));
          child.once("error", (err) => finish(false, err));
          // Safety timeout if a custom mock child doesn't emit 'spawn'
          setTimeout(() => finish(true), 250);
        });
      } else {
        launched = true;
      }
      if (launched && child && typeof child.unref === "function") child.unref();
    } catch (err) {
      launchError = err;
      launched = false;
    }

    // Windows fallback: if direct spawn failed (e.g. UAC/EACCES/SmartScreen), use shell.openPath
    if (!launched && this._openPathImpl) {
      this._log("shell_fallback_start", launchError?.message || "spawn_failed");
      try {
        const openErr = await this._openPathImpl(targetPath);
        if (!openErr) {
          launched = true;
          this._log("shell_fallback_ok", targetPath);
        } else {
          launchError = new Error(String(openErr));
          this._log("shell_fallback_error", String(openErr));
        }
      } catch (err) {
        launchError = err;
        this._log("shell_fallback_exception", err.message);
      }
    }

    if (!launched) {
      const reason = launchError?.message || "Windows refused to launch the installer.";
      this.state.status = "error";
      this.state.error = reason;
      this._log("install_failed", reason);
      this._emitState();
      return { ok: false, code: "LAUNCH_FAILED", error: reason };
    }

    this._log("install_launched", targetPath);
    this.state.phase = "RESTART_REQUIRED";
    this._emitState();
    if (this.app && typeof this.app.quit === "function") {
      setTimeout(() => {
        try {
          this._log("app_quit", "Closing old instance for installer");
          this.app.quit();
        } catch {}
      }, 350);
    }
    return { ok: true, path: targetPath, mode: "spawned_installer" };
  }
}

module.exports = {
  DesktopUpdater,
  verifyUpdateArtifact,
  parseSemver,
  compareSemver,
  selectLatestRelease,
};
