/**
 * Local E2E smoke test for SkySensor Desktop (zero real API tokens).
 * Exercises IPC handlers + DPAPI/safeStorage roundtrip + 200 OK / 401 / 403 / 503 transitions.
 */
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { CompanionCredentialStore } = require("../src/core/credentials");
const { SkyApiClient } = require("../src/core/api_client");
const { registerDesktopIpc } = require("../src/main/main");
const { registerCompanionIpc } = require("../src/features/companion");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skysensor-e2e-"));
const mockSafe = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s, "utf8").toString("base64"), "utf8"),
  decryptString: (b) => Buffer.from(b.toString("utf8"), "base64").toString("utf8"),
};

const store = new CompanionCredentialStore(tmpDir, mockSafe);
const channels = new Map();
const fakeIpc = { handle: (ch, fn) => channels.set(ch, fn) };

// Stubbed fetch simulating 200 / 401 / 403 / 503 without any real token or network calls
let nextStatus = 200;
let lastAuthHeader = null;
const origFetch = globalThis.fetch;
globalThis.fetch = async (_url, opts = {}) => {
  lastAuthHeader = opts?.headers?.Authorization || null;
  if (nextStatus === 200) {
    return new Response(JSON.stringify({ checks: [{ id: "api", status: "ok" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response(JSON.stringify({ error: `Simulated HTTP ${nextStatus}` }), {
    status: nextStatus,
    headers: { "Content-Type": "application/json" },
  });
};

try {
  const apiClient = new SkyApiClient({
    baseUrl: "https://skysensor.me",
    getToken: async () => store.load().apiToken || null,
  });
  registerDesktopIpc({ ipcMain: fakeIpc, store, apiClient });
  registerCompanionIpc({ ipcMain: fakeIpc, apiClient });

  // 1. Missing token state
  const emptyConn = await channels.get("desktop:connection:load")();
  assert.strictEqual(emptyConn.hasToken, false);
  nextStatus = 401;
  const noTokDiag = await channels.get("companion:diagnostics:run")();
  assert.strictEqual(noTokDiag.ok, false);
  assert.strictEqual(noTokDiag.status, 401);
  assert.strictEqual(lastAuthHeader, null);
  console.log("E2E_1_MISSING_TOKEN: PASS (hasToken=false, no Authorization header, status=401)");

  // 2. DPAPI / safeStorage roundtrip with dummy sks_ token
  const saveRes = await channels.get("desktop:connection:save")({}, {
    baseUrl: "https://skysensor.me",
    apiToken: "sks_dummy_e2e_only_not_real",
  });
  assert.strictEqual(saveRes.saved, true);
  assert.strictEqual(saveRes.encrypted, true);
  assert.strictEqual(saveRes.hasToken, true);
  const loaded = await channels.get("desktop:connection:load")();
  assert.strictEqual(loaded.hasToken, true);
  console.log("E2E_2_DPAPI_ROUNDTRIP: PASS (encrypted=true, hasToken=true)");

  // 3. 200 OK (Connected)
  nextStatus = 200;
  const okDiag = await channels.get("companion:diagnostics:run")();
  assert.strictEqual(okDiag.ok, true);
  assert.strictEqual(lastAuthHeader, "Bearer sks_dummy_e2e_only_not_real");
  console.log("E2E_3_HTTP_200_CONNECTED: PASS (Bearer header attached, ok=true)");

  // 4. 403 Forbidden (bad/insufficient token)
  nextStatus = 403;
  const forbDiag = await channels.get("companion:diagnostics:run")();
  assert.strictEqual(forbDiag.ok, false);
  assert.strictEqual(forbDiag.status, 403);
  console.log("E2E_4_HTTP_403_DENIED: PASS (ok=false, status=403)");

  // 5. 503 Service Unavailable (unreachable station/server)
  nextStatus = 503;
  const unavailDiag = await channels.get("companion:diagnostics:run")();
  assert.strictEqual(unavailDiag.ok, false);
  assert.strictEqual(unavailDiag.status, 503);
  console.log("E2E_5_HTTP_503_UNAVAILABLE: PASS (ok=false, status=503)");

  // 6. Clear token
  const clr = await channels.get("desktop:connection:clear")();
  assert.strictEqual(clr.cleared, true);
  assert.strictEqual((await channels.get("desktop:connection:load")()).hasToken, false);
  console.log("E2E_6_CLEAR_TOKEN: PASS");

  console.log("\nALL E2E SMOKE TESTS PASSED!");
} finally {
  globalThis.fetch = origFetch;
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
