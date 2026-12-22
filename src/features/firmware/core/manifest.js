"use strict";

const BSSID_RE = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;
const FORBIDDEN_SECRET_KEYS = new Set([
  "password",
  "wifiPass",
  "wifi_pass",
  "api_key",
  "apiKey",
  "hmac_key",
  "hmacKey",
  "hmac_key_hex",
  "mqtts_pass",
  "mqttsPass",
  "private_key",
  "token",
]);

function stripForbiddenSecrets(obj, found = []) {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map((x) => stripForbiddenSecrets(x, found));
  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_SECRET_KEYS.has(k)) {
      found.push(k);
      continue;
    }
    clean[k] = stripForbiddenSecrets(v, found);
  }
  return clean;
}

/**
 * Parse and validate a secret-free SkySensor Dashboard firmware manifest
 * into Firmware Builder config fields.
 */
function parseFirmwareManifest(input) {
  let raw = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch {
      return { ok: false, error: "Invalid JSON manifest" };
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Manifest must be a JSON object" };
  }
  if (raw.manifest && typeof raw.manifest === "object") {
    raw = raw.manifest;
  }

  const strippedSecrets = [];
  const safe = stripForbiddenSecrets(raw, strippedSecrets);

  const nodeId = String(safe.node_id || safe.nodeId || "").trim();
  if (!/^[a-z0-9][a-z0-9_-]{2,47}$/i.test(nodeId)) {
    return { ok: false, error: "Invalid or missing node_id in manifest" };
  }

  const transports = Array.isArray(safe.transports) && safe.transports.length > 0
    ? safe.transports.map((t) => String(t).trim()).filter(Boolean)
    : safe.transport
      ? [String(safe.transport).trim()]
      : [];
  if (transports.length === 0) {
    return { ok: false, error: "Manifest must specify at least one transport" };
  }

  const intervalSeconds = Math.max(5, Math.min(86400, Number(safe.interval_seconds || safe.intervalSeconds) || 60));
  const rawWifi = safe.wifi && typeof safe.wifi === "object" ? safe.wifi : {};
  const wifi = { hidden: Boolean(rawWifi.hidden) };
  const ssid = String(rawWifi.ssid || "").trim();
  if (ssid) {
    if (ssid.length > 32) return { ok: false, error: "Manifest wifi.ssid exceeds 32 characters" };
    wifi.ssid = ssid;
  }
  if (rawWifi.channel !== undefined && rawWifi.channel !== null && String(rawWifi.channel).trim() !== "") {
    const ch = Number(rawWifi.channel);
    if (!Number.isInteger(ch) || ch < 1 || ch > 14) {
      return { ok: false, error: "Manifest wifi.channel must be an integer 1-14" };
    }
    wifi.channel = ch;
  }
  const bssid = String(rawWifi.bssid || "").trim().toUpperCase().replace(/-/g, ":");
  if (bssid) {
    if (!BSSID_RE.test(bssid)) {
      return { ok: false, error: "Manifest wifi.bssid must be AA:BB:CC:DD:EE:FF" };
    }
    wifi.bssid = bssid;
  }

  const rawEp = safe.endpoints && typeof safe.endpoints === "object" ? safe.endpoints : {};
  const endpoints = {};
  if (rawEp.gatewayApUrl) endpoints.gatewayApUrl = String(rawEp.gatewayApUrl).trim();
  if (rawEp.apiUrl) endpoints.apiUrl = String(rawEp.apiUrl).trim();
  if (rawEp.lanApiUrl) endpoints.lanApiUrl = String(rawEp.lanApiUrl).trim();
  if (rawEp.mqttsHost) endpoints.mqttsHost = String(rawEp.mqttsHost).trim();
  if (rawEp.mqttsPort && Number.isFinite(Number(rawEp.mqttsPort))) endpoints.mqttsPort = Number(rawEp.mqttsPort);

  return {
    ok: true,
    strippedSecrets,
    config: {
      nodeId: nodeId.toLowerCase(),
      displayName: String(safe.display_name || safe.displayName || nodeId).trim(),
      boardId: String(safe.board_id || safe.boardId || "").trim(),
      intervalSeconds,
      transports,
      wifi,
      endpoints,
    },
  };
}

module.exports = { parseFirmwareManifest, FORBIDDEN_SECRET_KEYS };
