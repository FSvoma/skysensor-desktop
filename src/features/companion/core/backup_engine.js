const crypto = require("crypto");

/**
 * SkySensor Companion Modular Backup & Restore Engine (Section 2.3)
 *
 * Features:
 *  - 10 selective categories (profiles, dashboard, themes, automations, external_modules,
 *    calibrations, user_settings, network_settings, history, full_user_backup)
 *  - Versioned format (schemaVersion: 1) + forward migration hook
 *  - Per-category & manifest SHA-256 integrity checks
 *  - Optional AES-256-GCM encryption (PBKDF2-SHA256, 210k iterations) for sensitive data
 *  - HARD DENY-LIST: NEVER exports or imports device licenses, hardware identity keys,
 *    Protected Core internals, API token hashes, or HMAC device secrets
 *  - Rich Pre-Import Preview: version compatibility, category diff, and conflict detection
 */

const BACKUP_SCHEMA_VERSION = 1;

const BACKUP_CATEGORIES = [
  { id: "profiles", cs: "Uživatelské profily", en: "User Profiles", sensitive: false },
  { id: "dashboard", cs: "Dashboard a rozložení widgetů", en: "Dashboard & Widget Layouts", sensitive: false },
  { id: "themes", cs: "Barevné motivy a vzhled", en: "Themes & Appearance", sensitive: false },
  { id: "automations", cs: "Automatizace a pravidla", en: "Automations & Rules", sensitive: false },
  { id: "external_modules", cs: "Nastavení externích modulů", en: "External Module Configs", sensitive: false },
  { id: "calibrations", cs: "Kalibrace senzorů", en: "Sensor Calibrations", sensitive: false },
  { id: "user_settings", cs: "Uživatelská nastavení", en: "User Settings", sensitive: false },
  { id: "network_settings", cs: "Síťová nastavení", en: "Network Settings", sensitive: true },
  { id: "history", cs: "Historická měření", en: "Historical Measurements", sensitive: false },
];

// Hard non-transferable security boundary: NEVER allowed in user backups!
const FORBIDDEN_CATEGORY_IDS = new Set([
  "license",
  "licenses",
  "hardware_identity",
  "protected_core",
  "secure_element",
  "gateway_device_keys",
  "api_tokens",
]);

const FORBIDDEN_KEY_PATTERN = /(license_sig|device_pem|private_key|hmac_key|token_hash|protected_core|secure_element|root_key|signing_key)/i;

function sha256Hex(str) {
  return crypto.createHash("sha256").update(String(str), "utf8").digest("hex");
}

function sanitizeRecursive(val, stripped = [], pathPrefix = "") {
  if (val === null || val === undefined || typeof val !== "object") return val;
  if (Array.isArray(val)) {
    return val.map((item, idx) => sanitizeRecursive(item, stripped, `${pathPrefix}[${idx}]`));
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    const fullKey = pathPrefix ? `${pathPrefix}.${k}` : k;
    if (FORBIDDEN_KEY_PATTERN.test(k)) {
      stripped.push(fullKey);
      continue;
    }
    out[k] = sanitizeRecursive(v, stripped, fullKey);
  }
  return out;
}

function encryptPayload(plainJsonStr, passphrase) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(String(passphrase), salt, 210000, 32, "sha256");
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plainJsonStr, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    iterations: 210000,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: enc.toString("base64"),
  };
}

function decryptPayload(encObj, passphrase) {
  const salt = Buffer.from(encObj.salt, "base64");
  const iv = Buffer.from(encObj.iv, "base64");
  const tag = Buffer.from(encObj.tag, "base64");
  const ciphertext = Buffer.from(encObj.ciphertext, "base64");
  const key = crypto.pbkdf2Sync(String(passphrase), salt, encObj.iterations || 210000, 32, "sha256");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  return JSON.parse(plain);
}

/**
 * Create a versioned, integrity-verified (and optionally AES-256-GCM encrypted) user backup.
 */
function createBackupArchive({ sourceStation = {}, selectedCategories = [], rawDataByCategory = {}, passphrase = "" }) {
  const validIds = new Set(BACKUP_CATEGORIES.map((c) => c.id));
  const requested = selectedCategories.includes("full_user_backup")
    ? BACKUP_CATEGORIES.map((c) => c.id)
    : selectedCategories.filter((id) => validIds.has(id) && !FORBIDDEN_CATEGORY_IDS.has(id));

  if (requested.length === 0) {
    return { ok: false, error: "No valid user backup categories selected." };
  }

  const strippedSecrets = [];
  const sections = {};
  const categoryHashes = {};

  for (const catId of requested) {
    const clean = sanitizeRecursive(rawDataByCategory[catId] ?? {}, strippedSecrets, catId);
    sections[catId] = clean;
    categoryHashes[catId] = sha256Hex(JSON.stringify(clean));
  }

  const payloadObj = { sections };
  const payloadStr = JSON.stringify(payloadObj);
  const encrypted = Boolean(passphrase && String(passphrase).trim().length >= 8);

  const archive = {
    format: "skysensor-user-backup",
    schemaVersion: BACKUP_SCHEMA_VERSION,
    createdAt: new Date().toISOString(),
    source: {
      stationName: sourceStation.stationName || "SkySensor",
      apiVersion: sourceStation.apiVersion || "1.0.0",
      // Note: Hardware identity keys & licenses are explicitly EXCLUDED
      transferable: true,
    },
    categories: requested,
    categoryHashes,
    strippedForbiddenKeys: strippedSecrets,
    encrypted,
    payloadSha256: sha256Hex(payloadStr),
    payload: encrypted ? encryptPayload(payloadStr, passphrase) : payloadObj,
  };

  return { ok: true, archive };
}

function migrateBackup(archive) {
  if (!archive || archive.format !== "skysensor-user-backup") {
    return { ok: false, error: "Unsupported archive format." };
  }
  const v = Number(archive.schemaVersion || 0);
  if (v < 1 || v > BACKUP_SCHEMA_VERSION) {
    return { ok: false, error: `Incompatible backup schemaVersion=${v} (supported: 1..${BACKUP_SCHEMA_VERSION}).` };
  }
  return { ok: true, archive, migratedFrom: v === BACKUP_SCHEMA_VERSION ? null : v };
}

function openAndVerifyArchive(archive, passphrase = "") {
  const mig = migrateBackup(archive);
  if (!mig.ok) return mig;

  let payloadObj;
  try {
    if (archive.encrypted) {
      if (!passphrase) return { ok: false, needsPassphrase: true, error: "Passphrase required to decrypt backup." };
      payloadObj = decryptPayload(archive.payload, passphrase);
    } else {
      payloadObj = archive.payload;
    }
  } catch {
    return { ok: false, error: "Decryption failed (wrong passphrase or corrupted archive)." };
  }

  const actualPayloadHash = sha256Hex(JSON.stringify(payloadObj));
  if (actualPayloadHash !== archive.payloadSha256) {
    return { ok: false, error: "Integrity check FAILED: payload SHA-256 mismatch." };
  }

  const sections = payloadObj.sections || {};
  for (const catId of archive.categories || []) {
    if (FORBIDDEN_CATEGORY_IDS.has(catId)) {
      return { ok: false, error: `Blocked forbidden category in archive: ${catId}` };
    }
    const expected = archive.categoryHashes?.[catId];
    const actual = sha256Hex(JSON.stringify(sections[catId] ?? {}));
    if (expected && actual !== expected) {
      return { ok: false, error: `Integrity check FAILED for category '${catId}'.` };
    }
  }

  return { ok: true, sections, meta: archive };
}

/**
 * Preview backup contents, version compatibility, conflicts, and changes BEFORE applying import.
 */
function previewImport(archive, currentStationData = {}, passphrase = "") {
  const opened = openAndVerifyArchive(archive, passphrase);
  if (!opened.ok) return opened;

  const { sections } = opened;
  const items = [];
  let totalConflicts = 0;

  for (const catId of archive.categories || []) {
    const incoming = sections[catId];
    const current = currentStationData[catId];
    const inHash = sha256Hex(JSON.stringify(incoming ?? {}));
    const curHash = sha256Hex(JSON.stringify(current ?? {}));
    const hasCurrent = current !== undefined && JSON.stringify(current) !== "{}" && JSON.stringify(current) !== "[]";
    const identical = inHash === curHash;
    const conflict = hasCurrent && !identical;
    if (conflict) totalConflicts++;

    const meta = BACKUP_CATEGORIES.find((c) => c.id === catId);
    items.push({
      id: catId,
      label_cs: meta?.cs || catId,
      label_en: meta?.en || catId,
      status: identical ? "unchanged" : conflict ? "conflict" : "new",
      incomingSizeBytes: Buffer.byteLength(JSON.stringify(incoming ?? {})),
      integrityOk: true,
    });
  }

  return {
    ok: true,
    compatible: true,
    schemaVersion: archive.schemaVersion,
    createdAt: archive.createdAt,
    sourceStation: archive.source?.stationName || "Unknown",
    encrypted: Boolean(archive.encrypted),
    totalConflicts,
    items,
    sections,
  };
}

module.exports = {
  BACKUP_SCHEMA_VERSION,
  BACKUP_CATEGORIES,
  FORBIDDEN_CATEGORY_IDS,
  createBackupArchive,
  openAndVerifyArchive,
  previewImport,
};
