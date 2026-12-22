const fs = require("fs");
const path = require("path");

function normalizeStationKey(urlOrId) {
  const raw = String(urlOrId || "https://skysensor.me").trim().toLowerCase().replace(/\/+$/, "");
  if (!raw) return "https://skysensor.me";
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}`;
  } catch {
    return raw.replace(/[^a-z0-9._:-]/g, "");
  }
}

/**
 * Isolated Windows DPAPI credential store for SkySensor Companion.
 * Strictly partitioned by station identity so multiple SkySensor stations never overwrite each other.
 */
class CompanionCredentialStore {
  constructor(userDataDir, safeStorageImpl = null) {
    this.filePath = path.join(userDataDir, "companion-credentials.dpapi.json");
    this.safeStorage = safeStorageImpl;
  }

  _readRaw() {
    if (!fs.existsSync(this.filePath)) return {};
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (raw.encrypted && this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
        return JSON.parse(this.safeStorage.decryptString(Buffer.from(raw.payload, "base64")));
      }
      if (!raw.encrypted && raw.payload) return raw.payload;
      return {};
    } catch {
      return {};
    }
  }

  _migrateIfNeeded(raw) {
    const base = raw && typeof raw === "object" ? raw : {};
    const byStation = Object.assign({}, base.byStation || {});
    if (!Object.keys(byStation).length && (base.baseUrl || base.apiToken)) {
      const stKey = normalizeStationKey(base.baseUrl || "https://skysensor.me");
      byStation[stKey] = {
        baseUrl: base.baseUrl || "https://skysensor.me",
        apiToken: base.apiToken || "",
        mode: base.mode || "cloud",
      };
    }
    return {
      schemaVersion: 2,
      activeStation: normalizeStationKey(base.activeStation || base.baseUrl || "https://skysensor.me"),
      byStation,
    };
  }

  load(stationUrl = null) {
    const store = this._migrateIfNeeded(this._readRaw());
    const stKey = normalizeStationKey(stationUrl || store.activeStation);
    const st = store.byStation[stKey] || {};
    return {
      stationKey: stKey,
      baseUrl: st.baseUrl || (stationUrl ? stKey : "https://skysensor.me"),
      apiToken: st.apiToken || "",
      mode: st.mode || "cloud",
    };
  }

  save(data) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const store = this._migrateIfNeeded(this._readRaw());
    const baseUrl = String(data.baseUrl || store.activeStation || "https://skysensor.me").trim();
    const stKey = normalizeStationKey(baseUrl);
    store.activeStation = stKey;
    store.byStation[stKey] = {
      baseUrl,
      apiToken: String(data.apiToken || "").trim(),
      mode: String(data.mode || "cloud").trim(),
    };
    if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
      const enc = this.safeStorage.encryptString(JSON.stringify(store)).toString("base64");
      fs.writeFileSync(this.filePath, JSON.stringify({ encrypted: true, payload: enc }), { mode: 0o600 });
      return { saved: true, encrypted: true, stationKey: stKey };
    }
    fs.writeFileSync(this.filePath, JSON.stringify({ encrypted: false, payload: store }), { mode: 0o600 });
    return { saved: true, encrypted: false, stationKey: stKey };
  }

  listStations() {
    const store = this._migrateIfNeeded(this._readRaw());
    return Object.keys(store.byStation);
  }

  clear() {
    if (fs.existsSync(this.filePath)) fs.unlinkSync(this.filePath);
    return { cleared: true };
  }
}

module.exports = { CompanionCredentialStore, normalizeStationKey };
