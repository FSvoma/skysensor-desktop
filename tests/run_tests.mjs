import assert from "node:assert";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { DICT, t } = require("../src/core/i18n");
const { validateBaseUrl, SkyApiClient } = require("../src/core/api_client");
const { CompanionCredentialStore } = require("../src/core/credentials");
const { DesktopUpdater, verifyUpdateArtifact, compareSemver, selectLatestRelease } = require("../src/core/updater");
const { registerDesktopIpc } = require("../src/main/main");
const { registerCompanionIpc } = require("../src/features/companion");
const { registerFirmwareIpc } = require("../src/features/firmware");

console.log("=== 1. CS/EN i18n Key Parity ===");
const csKeys = Object.keys(DICT.cs).sort();
const enKeys = Object.keys(DICT.en).sort();
assert.deepStrictEqual(csKeys, enKeys, "CS and EN keys must match 100%");
assert.ok(t("updaterCheckBtn", "en") === "Check for updates");
console.log(`  i18n OK: ${csKeys.length} keys with 100% CS/EN parity`);

console.log("=== 2. HTTPS-Only API Client (Zero mDNS / Local in Beta) ===");
assert.strictEqual(validateBaseUrl("https://skysensor.me/"), "https://skysensor.me");
assert.throws(() => validateBaseUrl("http://skysensor.me"), /HTTPS/);
assert.throws(() => validateBaseUrl("https://skysensor.local"), /mDNS/);
assert.throws(() => validateBaseUrl("https://192.168.50.2"), /mDNS/);
console.log("  api_client OK: rejects http://, .local, and 192.168.50.2");

console.log("=== 3. Shared DPAPI Credential Store ===");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skysensor-desktop-test-"));
const mockSafe = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s, "utf8").toString("base64"), "utf8"),
  decryptString: (b) => Buffer.from(b.toString("utf8"), "base64").toString("utf8"),
};
const store = new CompanionCredentialStore(tmpDir, mockSafe);
const saved = store.save({ baseUrl: "https://skysensor.me", apiToken: "sks_test_dummy_value" });
assert.strictEqual(saved.encrypted, true);
assert.strictEqual(store.load().apiToken, "sks_test_dummy_value");
store.clear();
console.log("  Shared credential store OK (encrypted roundtrip + clear)");

console.log("=== 4. Unified DesktopUpdater (Beta/Stable, beta.yml->latest.yml 404 fallback, clean errors) ===");
const fakeAu = new EventEmitter();
fakeAu.calls = [];
fakeAu.checkForUpdates = async () => {
  fakeAu.calls.push(fakeAu.channel);
  if (fakeAu.channel === "beta") {
    throw new Error("HttpError: 404 Cannot find beta.yml in latest release\nstack line 2");
  }
  fakeAu.emit("update-not-available", {});
};
fakeAu.downloadUpdate = async () => {};
fakeAu.quitAndInstall = () => {};

const updater = new DesktopUpdater({
  app: { isPackaged: true },
  pkgVersion: "0.1.0-beta.1",
  userDataDir: tmpDir,
  autoUpdaterImpl: fakeAu,
});
assert.strictEqual(updater.getState().channel, "beta");
const updRes = await updater.checkForUpdates();
assert.strictEqual(updRes.ok, true);
assert.strictEqual(updRes.fallbackChannel, "latest");
assert.deepStrictEqual(fakeAu.calls, ["beta", "latest"]);

// Clean readable error (no multiline stack trace)
const errParsed = updater._formatError(new Error("HttpError: 503 Service Unavailable\n    at foo.js:10:5"));
assert.strictEqual(errParsed.status, "error");
assert.ok(!errParsed.message.includes("\n"), "Error message must be single-line");
assert.ok(errParsed.message.includes("503"));

// Unsigned build guard + busy guard
const installGuard = await updater.installNow();
assert.strictEqual(installGuard.code, "UNSIGNED_BUILD_GUARD");
updater.setBusy(true, "firmware_flash");
const busyGuard = await updater.installNow({ forceUnsignedConfirmed: true });
assert.ok(/firmware_flash/.test(busyGuard.error));
updater.setBusy(false);
console.log("  DesktopUpdater OK (beta.yml->latest.yml fallback, readable errors, guards)");

console.log("=== 4b. Update Download Verification Chain (SHA-256 + Ed25519 Signature) ===");
const artPath = path.join(tmpDir, "fake-installer.exe");
const artBytes = Buffer.from("SkySensor-Desktop-Authentic-Payload-v0.1.0");
fs.writeFileSync(artPath, artBytes);
const artHash = crypto.createHash("sha256").update(artBytes).digest("hex");

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const pubPem = publicKey.export({ type: "spki", format: "pem" });
const manifestBytes = Buffer.from(JSON.stringify({ version: "0.1.0", sha256: artHash }));
const sigBytes = crypto.sign(null, manifestBytes, privateKey);

// Valid case
const okVer = verifyUpdateArtifact({ artifactPath: artPath, expectedSha256: artHash, manifestBytes, signatureBytes: sigBytes, publicKeyPem: pubPem });
assert.strictEqual(okVer.ok, true);
assert.strictEqual(okVer.sha256, artHash);

// Tampered artifact (hash mismatch)
const badArtPath = path.join(tmpDir, "tampered-installer.exe");
fs.writeFileSync(badArtPath, Buffer.from("TAMPERED-BYTES"));
const badHashRes = verifyUpdateArtifact({ artifactPath: badArtPath, expectedSha256: artHash, manifestBytes, signatureBytes: sigBytes, publicKeyPem: pubPem });
assert.strictEqual(badHashRes.ok, false);
assert.strictEqual(badHashRes.code, "HASH_MISMATCH");

// Tampered manifest with old signature
const tamperedManifest = Buffer.from(JSON.stringify({ version: "0.1.0", sha256: artHash, evil: true }));
const badSigRes = verifyUpdateArtifact({ artifactPath: artPath, expectedSha256: artHash, manifestBytes: tamperedManifest, signatureBytes: sigBytes, publicKeyPem: pubPem });
assert.strictEqual(badSigRes.ok, false);
assert.strictEqual(badSigRes.code, "INVALID_SIGNATURE");

// Missing signature
const missSigRes = verifyUpdateArtifact({ artifactPath: artPath, expectedSha256: artHash, manifestBytes, signatureBytes: null, publicKeyPem: pubPem });
assert.strictEqual(missSigRes.ok, false);
assert.strictEqual(missSigRes.code, "MISSING_SIGNATURE");

// Missing expected SHA-256
const missHashRes = verifyUpdateArtifact({ artifactPath: artPath, expectedSha256: "", manifestBytes, signatureBytes: sigBytes, publicKeyPem: pubPem });
assert.strictEqual(missHashRes.ok, false);
assert.strictEqual(missHashRes.code, "MISSING_HASH");

// installNow blocks tampered update BEFORE invoking quitAndInstall
let quitCalled = false;
fakeAu.quitAndInstall = () => { quitCalled = true; };
updater.state.status = "downloaded";
const blockedInstall = await updater.installNow({
  forceUnsignedConfirmed: true,
  verification: { artifactPath: badArtPath, expectedSha256: artHash, manifestBytes, signatureBytes: sigBytes, publicKeyPem: pubPem },
});
assert.strictEqual(blockedInstall.ok, false);
assert.strictEqual(blockedInstall.code, "HASH_MISMATCH");
assert.strictEqual(quitCalled, false, "quitAndInstall MUST NOT run on tampered artifact");
console.log("  Update verification OK (valid accepted; HASH_MISMATCH, INVALID_SIGNATURE, MISSING_SIGNATURE, MISSING_HASH all fail closed)");

console.log("=== 4c. GitHub Releases API Updater (SemVer, Beta/Stable, Network Error) ===");
assert.strictEqual(compareSemver("v0.1.0-alpha.1", "v0.1.0-alpha.2"), -1);
assert.strictEqual(compareSemver("0.1.0-alpha.2", "0.1.0-alpha.2"), 0);
assert.strictEqual(compareSemver("0.1.0-alpha.2", "0.1.0-beta.1"), -1);
assert.strictEqual(compareSemver("0.1.0-beta.1", "0.1.0"), -1);

const fakeReleases = [
  { tag_name: "v0.1.0-alpha.2", prerelease: true, draft: false, body: "Alpha 2", html_url: "https://example/a2", assets: [{ name: "SkySensor.Desktop.Setup.0.1.0-alpha.2.exe", size: 100, browser_download_url: "https://example/a2.exe" }] },
  { tag_name: "v0.1.0-alpha.1", prerelease: true, draft: false, body: "Alpha 1", html_url: "https://example/a1", assets: [] },
];
const ghBeta = new DesktopUpdater({
  app: { isPackaged: true },
  pkgVersion: "0.1.0-alpha.1",
  userDataDir: path.join(tmpDir, "upd-gh-beta"),
  fetchImpl: async () => ({ ok: true, json: async () => fakeReleases }),
});
const resBetaAvail = await ghBeta.checkViaGitHubApi();
assert.strictEqual(resBetaAvail.ok, true);
assert.strictEqual(resBetaAvail.state.status, "available");
assert.strictEqual(resBetaAvail.state.availableVersion, "0.1.0-alpha.2");

const ghLatest = new DesktopUpdater({
  app: { isPackaged: true },
  pkgVersion: "0.1.0-alpha.2",
  userDataDir: path.join(tmpDir, "upd-gh-latest"),
  fetchImpl: async () => ({ ok: true, json: async () => fakeReleases }),
});
const resUpToDate = await ghLatest.checkViaGitHubApi();
assert.strictEqual(resUpToDate.ok, true);
assert.strictEqual(resUpToDate.state.status, "not_available");

const ghStable = new DesktopUpdater({
  app: { isPackaged: true },
  pkgVersion: "0.1.0-alpha.1",
  userDataDir: path.join(tmpDir, "upd-gh-stable"),
  fetchImpl: async () => ({ ok: true, json: async () => fakeReleases }),
});
ghStable.setChannel("stable");
const resStable = await ghStable.checkViaGitHubApi();
assert.strictEqual(resStable.ok, true);
assert.strictEqual(resStable.state.status, "not_available", "Stable channel must ignore alpha prereleases");

const ghOffline = new DesktopUpdater({
  app: { isPackaged: true },
  pkgVersion: "0.1.0-alpha.1",
  userDataDir: path.join(tmpDir, "upd-gh-offline"),
  fetchImpl: async () => { throw new Error("fetch failed: ENOTFOUND api.github.com"); },
});
const resOffline = await ghOffline.checkViaGitHubApi();
assert.strictEqual(resOffline.ok, false, "Network error must NOT report ok=true");
assert.strictEqual(resOffline.state.status, "offline", "Network error must NOT report not_available");
console.log("  GitHub Releases API updater OK (alpha.1->alpha.2 available, up-to-date, stable ignores alpha, offline error)");

// Verify real download, PE header check, SHA-256 check, and detached installer spawn + app.quit()
const fakeExeBuf = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(2048, 0x90)]);
const fakeExeHash = crypto.createHash("sha256").update(fakeExeBuf).digest("hex");
let spawnedPath = null;
let appQuitCalled = false;
const ghFlow = new DesktopUpdater({
  app: { isPackaged: true, quit: () => { appQuitCalled = true; } },
  pkgVersion: "0.1.0-alpha.3",
  userDataDir: path.join(tmpDir, "upd-gh-flow"),
  fetchImpl: async (url) => {
    if (String(url).includes("/releases")) {
      return {
        ok: true,
        json: async () => [{
          tag_name: "v0.1.0-alpha.4",
          prerelease: true,
          draft: false,
          body: `SHA-256: \`${fakeExeHash}\``,
          html_url: "https://example/a4",
          assets: [{ name: "SkySensor.Desktop.Setup.0.1.0-alpha.4.exe", size: fakeExeBuf.length, browser_download_url: "https://example/a4.exe" }],
        }],
      };
    }
    return { ok: true, arrayBuffer: async () => fakeExeBuf };
  },
});
ghFlow._spawnImpl = (p) => { spawnedPath = p; return { unref() {} }; };
const fChk = await ghFlow.checkForUpdates();
assert.strictEqual(fChk.state.status, "available");
assert.strictEqual(fChk.state.availableVersion, "0.1.0-alpha.4");
const fDl = await ghFlow.downloadUpdate();
assert.strictEqual(fDl.ok, true);
assert.strictEqual(fDl.state.status, "downloaded");
assert.ok(fs.existsSync(fDl.path));
const fGuard = await ghFlow.installNow();
assert.strictEqual(fGuard.code, "UNSIGNED_BUILD_GUARD");
const fInst = await ghFlow.installNow({ forceUnsignedConfirmed: true });
assert.strictEqual(fInst.ok, true);
assert.strictEqual(fInst.mode, "spawned_installer");
assert.strictEqual(spawnedPath, fDl.path);
await new Promise((r) => setTimeout(r, 420));
assert.strictEqual(appQuitCalled, true, "App must quit after spawning installer");

// Real async spawn failure must NOT quit the app and must fall back cleanly or return LAUNCH_FAILED
let quitOnFail = false;
const ghFail = new DesktopUpdater({
  app: { isPackaged: true, quit: () => { quitOnFail = true; } },
  pkgVersion: "0.1.0-alpha.4",
  userDataDir: path.join(tmpDir, "upd-gh-fail"),
});
ghFail.downloadedPath = fDl.path;
ghFail.state.status = "downloaded";
ghFail._spawnImpl = () => {
  const e = new EventEmitter();
  setTimeout(() => e.emit("error", new Error("EACCES: permission denied")), 10);
  return e;
};
const failRes = await ghFail.installNow({ forceUnsignedConfirmed: true });
assert.strictEqual(failRes.ok, false);
assert.strictEqual(failRes.code, "LAUNCH_FAILED");
await new Promise((r) => setTimeout(r, 400));
assert.strictEqual(quitOnFail, false, "App must NOT quit when installer failed to launch");
console.log("  GitHub updater download + PE/SHA-256 + async spawn + failure guard OK");

// Streaming error / interrupted download / invalid SHA-256 / safe retry
const badHashExe = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(2048, 0x42)]);
const goodHash = crypto.createHash("sha256").update(badHashExe).digest("hex");
let dlAttempt = 0;
const ghRetry = new DesktopUpdater({
  app: { isPackaged: true },
  pkgVersion: "0.1.0-alpha.7",
  userDataDir: path.join(tmpDir, "upd-gh-retry"),
  fetchImpl: async (url) => {
    if (String(url).includes("/releases")) {
      return {
        ok: true,
        json: async () => [{
          tag_name: "v0.1.0-alpha.8",
          prerelease: true,
          draft: false,
          body: `SHA-256: \`${goodHash}\``,
          html_url: "https://example/a8",
          assets: [{ name: "SkySensor.Desktop.Setup.0.1.0-alpha.8.exe", size: badHashExe.length, browser_download_url: "https://example/a8.exe" }],
        }],
      };
    }
    dlAttempt++;
    if (dlAttempt === 1) {
      // Interrupted stream midway
      let i = 0;
      return {
        ok: true,
        headers: { get: () => String(badHashExe.length) },
        body: {
          getReader: () => ({
            read: async () => {
              if (i++ === 0) return { done: false, value: badHashExe.subarray(0, 1024) };
              throw new Error("network stream aborted");
            },
          }),
        },
      };
    }
    if (dlAttempt === 2) {
      // Corrupted bytes (SHA-256 mismatch)
      const corrupt = Buffer.from(badHashExe);
      corrupt[100] ^= 0xff;
      return { ok: true, arrayBuffer: async () => corrupt };
    }
    // Attempt 3: valid download succeeds
    return { ok: true, arrayBuffer: async () => badHashExe };
  },
});
const rChk = await ghRetry.checkForUpdates();
assert.strictEqual(rChk.state.phase, "UPDATE_AVAILABLE");
const rInt = await ghRetry.downloadUpdate();
assert.strictEqual(rInt.ok, false);
assert.strictEqual(rInt.state.phase, "ERROR");
assert.ok(!fs.existsSync(path.join(tmpDir, "upd-gh-retry", "updates", "SkySensor.Desktop.Setup.0.1.0-alpha.8.exe.part")), "Partial .part file must be cleaned up");
const rBadHash = await ghRetry.downloadUpdate();
assert.strictEqual(rBadHash.ok, false);
assert.strictEqual(rBadHash.state.phase, "ERROR");
assert.ok(/SHA-256/i.test(rBadHash.error));
const rOk = await ghRetry.downloadUpdate();
assert.strictEqual(rOk.ok, true);
assert.strictEqual(rOk.state.phase, "DOWNLOAD_COMPLETE");
console.log("  Stream interrupt + bad SHA-256 cleanup + safe retry OK");

console.log("=== 5. Decoupled IPC Namespaces & Real Ported Engines ===");
const channels = new Map();
const fakeIpc = {
  handle: (ch, fn) => {
    assert.ok(!channels.has(ch), `Duplicate IPC channel: ${ch}`);
    channels.set(ch, fn);
  },
};
const apiClient = new SkyApiClient({ baseUrl: "https://skysensor.me" });
registerDesktopIpc({ ipcMain: fakeIpc, store, apiClient, updater });
const compCh = registerCompanionIpc({ ipcMain: fakeIpc, apiClient, updater });
const fwCh = registerFirmwareIpc({ ipcMain: fakeIpc, apiClient, updater });
assert.ok(compCh.every((c) => c.startsWith("companion:")));
assert.ok(fwCh.every((c) => c.startsWith("firmware:")));

// Invoke real firmware catalog & companion backup categories
const fwCat = await channels.get("firmware:catalog:summary")();
assert.strictEqual(fwCat.boards, 49);
assert.strictEqual(fwCat.sensors, 84);
assert.strictEqual(fwCat.transports, 8);

const compBak = await channels.get("companion:backup:categories")();
assert.ok(compBak.categories.length > 0);
assert.ok(compBak.forbidden.length > 0);

const compDiag = await channels.get("companion:diagnostics:redact")({}, { host: "192.168.1.10", secret: "abc" });
assert.ok(!compDiag.text.includes("192.168.1.10"));
assert.ok(!compDiag.text.includes("abc"));

const fwTc = await channels.get("firmware:toolchain:check")();
assert.ok(fwTc && typeof fwTc === "object");

const fwTransports = await channels.get("firmware:catalog:transports")();
assert.strictEqual(fwTransports.length, 8);
assert.ok(channels.has("firmware:pickDir"));

// Verify multi-transport validation + full bundle export with secret-free config.h
const exportDir = path.join(tmpDir, "fw-export-test");
const fwGen = await channels.get("firmware:generate")(
  {},
  {
    nodeId: "test-outdoor-1",
    intervalSeconds: 120,
    keyVersion: 3,
    endpoints: { gatewayMac: "AA:BB:CC:DD:EE:FF" },
    transports: ["cloudflare_https", "mqtts", "ble"],
    boardId: "m5stickc_plus2",
    sensors: [{ id: "sht21", instanceId: "s1" }],
  },
  exportDir,
  {
    wifiSsid: "TestWifi",
    apiKey: "sks_test_dummy_key",
    hmacKey: "0123456789abcdef0123456789abcdef",
    keyVersion: 3,
    mqttsHost: "mqtt.example.test",
  }
);
assert.strictEqual(fwGen.ok, true);
assert.strictEqual(fwGen.wroteSecrets, true);
assert.strictEqual(fwGen.fileCount, 9);
assert.ok(fs.existsSync(path.join(exportDir, "platformio.ini")));
assert.ok(fs.existsSync(path.join(exportDir, "src", "main.cpp")));
const cfgH = fs.readFileSync(path.join(exportDir, "include", "skysensor_config.h"), "utf8");
assert.ok(cfgH.includes("#define SKY_KEY_VERSION 3"));
assert.ok(cfgH.includes("{0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF}"));
assert.ok(!cfgH.includes("sks_test_dummy_key"), "skysensor_config.h must not embed API key");
assert.ok(!cfgH.includes("0123456789abcdef0123456789abcdef"), "skysensor_config.h must not embed HMAC key");
const secH = fs.readFileSync(path.join(exportDir, "include", "skysensor_credentials.h"), "utf8");
assert.ok(!fs.existsSync(path.join(exportDir, "include", "skysensor_secrets.local.h")), "skysensor_secrets.local.h must not be generated");
assert.ok(secH.includes('#define SKY_API_KEY "sks_test_dummy_key"'));
assert.ok(secH.includes('#define SKY_HMAC_KEY "0123456789abcdef0123456789abcdef"'));
assert.ok(secH.includes("#define SKY_KEY_VERSION 3"));
assert.ok(secH.includes('#define SKY_WIFI_SSID "TestWifi"'));
assert.ok(secH.includes('#define SKY_MQTTS_HOST "mqtt.example.test"'));
console.log(`  Real engines & IPC OK: ${channels.size} unique channels (boards=${fwCat.boards}, sensors=${fwCat.sensors}, transports=${fwCat.transports}, exportFiles=${fwGen.fileCount})`);

console.log("=== 5b. Hidden Wi-Fi (M5Stamp) & Power Source (Battery vs. Mains) ===");
const stampBase = {
  nodeId: "stamp-hidden-1",
  intervalSeconds: 120,
  transports: ["cloudflare_https"],
  boardId: "m5stack_stamp_pico",
  sensors: [{ id: "sht30", instanceId: "s1" }],
};

// Invalid powerSource / wifi channel / wifi BSSID rejected
const badPower = await channels.get("firmware:validate")({}, { ...stampBase, powerSource: "solar" });
assert.strictEqual(badPower.valid, false);
assert.ok(badPower.errors.some((e) => e.code === "INVALID_POWER_SOURCE"));

const badWifi = await channels.get("firmware:validate")({}, { ...stampBase, wifi: { hidden: true, channel: 15, bssid: "bad-mac" } });
assert.strictEqual(badWifi.valid, false);
assert.ok(badWifi.errors.some((e) => e.code === "INVALID_WIFI_CHANNEL"));
assert.ok(badWifi.errors.some((e) => e.code === "INVALID_WIFI_BSSID"));

// Hidden Wi-Fi without hint warns & generates directed probe scan fallback
const hiddenNoHint = await channels.get("firmware:generate")({}, { ...stampBase, powerSource: "mains", wifi: { hidden: true } });
assert.strictEqual(hiddenNoHint.ok, true);
assert.strictEqual(hiddenNoHint.validation.powerSource, "mains");
assert.strictEqual(hiddenNoHint.validation.powerProfile, "balanced");
assert.ok(hiddenNoHint.validation.warnings.some((w) => w.code === "WIFI_HIDDEN_NO_HINT"));
assert.ok(hiddenNoHint.fileContents["src/main.cpp"].includes("skyFindHiddenAp"));
assert.ok(hiddenNoHint.fileContents["src/main.cpp"].includes("esp_wifi_scan_start"));
assert.ok(hiddenNoHint.fileContents["src/main.cpp"].includes("WL_NO_SSID_AVAIL"));
assert.ok(!hiddenNoHint.fileContents["src/main.cpp"].includes("esp_deep_sleep_start()"));
assert.ok(hiddenNoHint.fileContents["include/skysensor_config.h"].includes('#define SKY_POWER_SOURCE "mains"'));
assert.ok(hiddenNoHint.fileContents["include/skysensor_config.h"].includes("#define SKY_WIFI_HIDDEN 1"));

// M5Stamp C3 & S3 with I2C sensor + gateway_ap hidden SSID must pass validation and generate sendGatewayAp
for (const stampBoardId of ["m5stack_stamp_c3", "m5stack_stamp_s3"]) {
  const res = await channels.get("firmware:generate")({}, {
    nodeId: `${stampBoardId}-gw`,
    intervalSeconds: 60,
    powerSource: "mains",
    boardId: stampBoardId,
    transports: ["gateway_ap"],
    sensors: [{ id: "sht30", instanceId: "s1" }],
    wifi: { ssid: "SkySensor-Gateway", hidden: true, channel: 1 },
  });
  assert.strictEqual(res.ok, true, `${stampBoardId} with SHT30 + gateway_ap must succeed`);
  assert.ok(res.fileContents["include/skysensor_config.h"].includes('#define SKY_GATEWAY_AP_URL "http://192.168.4.1/data"'));
  assert.ok(res.fileContents["src/main.cpp"].includes("sendGatewayAp("));
  assert.ok(res.fileContents["src/main.cpp"].includes("skyFindHiddenAp("));
}

// Hidden Wi-Fi with channel/BSSID + battery power exports credentials & deep sleep
const stampExportDir = path.join(tmpDir, "fw-stamp-hidden");
const hiddenBatt = await channels.get("firmware:generate")(
  {},
  {
    ...stampBase,
    powerSource: "battery",
    wifi: { hidden: true, channel: 6, bssid: "DE:AD:BE:EF:01:02" },
  },
  stampExportDir,
  {
    wifiSsid: "HiddenGW",
    wifiHidden: true,
    wifiChannel: 6,
    wifiBssid: "DE:AD:BE:EF:01:02",
  }
);
assert.strictEqual(hiddenBatt.ok, true);
assert.strictEqual(hiddenBatt.validation.powerSource, "battery");
assert.strictEqual(hiddenBatt.validation.powerProfile, "low_power");
assert.strictEqual(hiddenBatt.validation.effectiveSleep, "deep_sleep");
assert.strictEqual(hiddenBatt.wroteSecrets, true);
const stampCfgH = fs.readFileSync(path.join(stampExportDir, "include", "skysensor_config.h"), "utf8");
const stampSecH = fs.readFileSync(path.join(stampExportDir, "include", "skysensor_credentials.h"), "utf8");
const stampMainCpp = fs.readFileSync(path.join(stampExportDir, "src", "main.cpp"), "utf8");
assert.ok(stampCfgH.includes('#define SKY_POWER_SOURCE "battery"'));
assert.ok(stampCfgH.includes("#define SKY_WIFI_HIDDEN 1"));
assert.ok(stampCfgH.includes("#define SKY_WIFI_CHANNEL 6"));
assert.ok(stampCfgH.includes("#define SKY_WIFI_HAS_BSSID 1"));
assert.ok(stampCfgH.includes("#define SKY_WIFI_BSSID {0xDE, 0xAD, 0xBE, 0xEF, 0x01, 0x02}"));
assert.ok(stampSecH.includes("#define SKY_WIFI_HIDDEN 1"));
assert.ok(stampSecH.includes("#define SKY_WIFI_CHANNEL 6"));
assert.ok(stampSecH.includes("#define SKY_WIFI_HAS_BSSID 1"));
assert.ok(stampSecH.includes("#define SKY_WIFI_BSSID {0xDE, 0xAD, 0xBE, 0xEF, 0x01, 0x02}"));
assert.ok(stampMainCpp.includes("esp_deep_sleep_start()"));
assert.ok(stampMainCpp.includes("WiFi.begin(SKY_WIFI_SSID, wifiPass, SKY_WIFI_CHANNEL, skyWifiBssid, true)"));
console.log("  Hidden Wi-Fi (M5Stamp) & power source OK (battery->low_power/deep_sleep, mains->balanced, BSSID/channel export)");

console.log("=== 5c. Dashboard Manifest Import (Secret-Safe) ===");
assert.ok(channels.has("firmware:manifest:import"));
const importedManifest = await channels.get("firmware:manifest:import")({}, JSON.stringify({
  manifest: {
    schema_version: 1,
    node_id: "stamp-c3-import",
    display_name: "Stamp C3 Import",
    board_id: "m5stack_stamp_c3",
    transport: "gateway_ap",
    transports: ["gateway_ap"],
    interval_seconds: 90,
    wifi: { ssid: "SkyGW-Hidden", hidden: true, channel: 6, bssid: "aa-bb-cc-dd-ee-ff", password: "SHOULD_BE_STRIPPED" },
    endpoints: { gatewayApUrl: "http://192.168.4.1/data" },
    api_key: "SHOULD_BE_STRIPPED",
    hmac_key_hex: "SHOULD_BE_STRIPPED",
  },
}));
assert.strictEqual(importedManifest.ok, true);
assert.strictEqual(importedManifest.config.nodeId, "stamp-c3-import");
assert.strictEqual(importedManifest.config.boardId, "m5stack_stamp_c3");
assert.strictEqual(importedManifest.config.wifi.hidden, true);
assert.strictEqual(importedManifest.config.wifi.channel, 6);
assert.strictEqual(importedManifest.config.wifi.bssid, "AA:BB:CC:DD:EE:FF");
assert.ok(importedManifest.strippedSecrets.includes("password"));
assert.ok(importedManifest.strippedSecrets.includes("api_key"));
assert.ok(importedManifest.strippedSecrets.includes("hmac_key_hex"));
assert.ok(!JSON.stringify(importedManifest.config).includes("SHOULD_BE_STRIPPED"));

const importExportDir = path.join(tmpDir, "fw-manifest-export");
const importGen = await channels.get("firmware:generate")(
  {},
  { ...importedManifest.config, sensors: [{ id: "sht30", instanceId: "s1" }] },
  importExportDir,
  {
    wifiSsid: importedManifest.config.wifi.ssid,
    wifiPass: "RealPrivateWifiPass99",
    wifiHidden: importedManifest.config.wifi.hidden,
    wifiChannel: importedManifest.config.wifi.channel,
    wifiBssid: importedManifest.config.wifi.bssid,
    hmacKey: "0123456789abcdef0123456789abcdef",
    gatewayApUrl: importedManifest.config.endpoints.gatewayApUrl,
  }
);
assert.strictEqual(importGen.ok, true);
const impCfgH = fs.readFileSync(path.join(importExportDir, "include", "skysensor_config.h"), "utf8");
const impSecH = fs.readFileSync(path.join(importExportDir, "include", "skysensor_credentials.h"), "utf8");
assert.ok(!impCfgH.includes("RealPrivateWifiPass99"), "skysensor_config.h must not leak Wi-Fi password");
assert.ok(!impCfgH.includes("0123456789abcdef0123456789abcdef"), "skysensor_config.h must not leak HMAC key");
assert.ok(impSecH.includes('#define SKY_WIFI_SSID "SkyGW-Hidden"'));
assert.ok(impSecH.includes('#define SKY_WIFI_PASS "RealPrivateWifiPass99"'));
assert.ok(impSecH.includes('#define SKY_HMAC_KEY "0123456789abcdef0123456789abcdef"'));
assert.ok(impSecH.includes('#define SKY_GATEWAY_AP_URL "http://192.168.4.1/data"'));
console.log("  Manifest import OK (secrets stripped, credentials written only to skysensor_credentials.h)");

console.log("=== 5d. Windows Diagnostics (14 Checks, No False RPi Errors) ===");
const diagEngine = require("../src/features/companion/core/diagnostics_engine");
const byId = (rep) => Object.fromEntries(rep.checks.map((c) => [c.id, c]));

// Case 1: Clean Windows host, no token / no Raspberry Pi configured
const localWin = await diagEngine.collectLocalWindowsFacts({ baseUrl: "https://skysensor.me", checkDns: false });
const dUnconf = diagEngine.evaluateDiagnostics({ ok: false, authenticated: false, hasToken: false, baseUrl: "https://skysensor.me", local: localWin });
assert.strictEqual(dUnconf.checks.length, 14);
const m1 = byId(dUnconf);
assert.strictEqual(m1.open_api.status, "not_configured");
assert.strictEqual(m1.databases.status, "not_configured");
assert.strictEqual(m1.gateway.status, "not_configured");
assert.strictEqual(m1.external_sensors.status, "not_configured");
assert.strictEqual(m1.mqtt_mqtts.status, "not_configured");
assert.strictEqual(m1.ble_espnow.status, "not_configured");
assert.strictEqual(m1.hardware_temp.status, "not_supported");
assert.strictEqual(m1.component_integrity.status, "ok");
assert.strictEqual(m1.system_services.status, "ok");
assert.strictEqual(dUnconf.summary.error, 0, "Clean Windows install without token must NOT report false ERRORs");

// Case 2: Token configured, server unreachable
const dOffline = diagEngine.evaluateDiagnostics({ ok: false, authenticated: false, hasToken: true, httpStatus: 0, networkError: "ETIMEDOUT", baseUrl: "https://skysensor.me", local: localWin });
const m2 = byId(dOffline);
assert.strictEqual(m2.reachability.status, "not_connected");
assert.strictEqual(m2.open_api.status, "not_connected");
assert.strictEqual(m2.databases.status, "not_connected");
assert.strictEqual(m2.gateway.status, "not_connected");

// Case 3: Token rejected (HTTP 401)
const dAuthErr = diagEngine.evaluateDiagnostics({ ok: false, authenticated: false, hasToken: true, httpStatus: 401, baseUrl: "https://skysensor.me", local: localWin });
const m3 = byId(dAuthErr);
assert.strictEqual(m3.reachability.status, "ok");
assert.strictEqual(m3.open_api.status, "error");
assert.strictEqual(m3.databases.status, "error");

// Case 4: Connected server with active Gateway module and healthy DB
const dOk = diagEngine.evaluateDiagnostics({
  ok: true,
  authenticated: true,
  hasToken: true,
  httpStatus: 200,
  baseUrl: "https://skysensor.me",
  local: localWin,
  diagnosticsSnapshot: { api_version: "1.2.0", components: { database: { status: "ok" }, hardware: { cpu_temp_c: 48 } } },
  modulesSnapshot: [{ node_id: "stamp-1", connection_state: "online", last_transport: "gateway_ap" }],
});
const m4 = byId(dOk);
assert.strictEqual(m4.reachability.status, "ok");
assert.strictEqual(m4.open_api.status, "ok");
assert.strictEqual(m4.databases.status, "ok");
assert.strictEqual(m4.gateway.status, "ok");
assert.strictEqual(m4.hardware_temp.status, "ok");
console.log("  Windows diagnostics OK (14/14 checks verified across unconfigured, offline, HTTP 401, and connected states)");

console.log("=== 6. Unified scripts/verify_asar.mjs ===");
const verifyOut = execFileSync(process.execPath, [path.resolve(__dirname, "..", "scripts", "verify_asar.mjs")], {
  encoding: "utf8",
}).trim();
console.log(`  ${verifyOut}`);

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log("\nALL SKYSENSOR DESKTOP TESTS PASSED!");
