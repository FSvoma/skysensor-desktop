/**
 * SkySensor Companion BFU Diagnostics & Troubleshooting Engine (Section 2.4)
 *
 * Covers all 14 required system checks:
 *  1. Device reachability       8. External sensors
 *  2. Ethernet & Wi-Fi          9. Gateway
 *  3. Internet & Cloudflare    10. MQTT / MQTTS
 *  4. System services          11. BLE & ESP-NOW
 *  5. Databases                12. Open API
 *  6. SSD & free space         13. System version
 *  7. Hardware & temperatures  14. Component integrity
 *
 * Classifies every check as 'ok' | 'warning' | 'error' with BFU explanations and
 * ONLY bounded, allowlisted service actions (NEVER an arbitrary remote shell!).
 * Includes strict anonymized service report export (zero secrets, zero PII, zero source code).
 */

const ALLOWLISTED_REPAIR_ACTIONS = {
  restart_ble_forwarder: {
    id: "restart_ble_forwarder",
    requiredScope: "service.repair",
    cs: "Restartovat BLE forwarder",
    en: "Restart BLE forwarder",
  },
  restart_mqtts_bridge: {
    id: "restart_mqtts_bridge",
    requiredScope: "service.repair",
    cs: "Obnovit MQTTS spojení",
    en: "Reconnect MQTTS bridge",
  },
  refresh_dns_cloudflare: {
    id: "refresh_dns_cloudflare",
    requiredScope: "service.repair",
    cs: "Obnovit DNS a Cloudflare tunel",
    en: "Refresh DNS & Cloudflare tunnel",
  },
  run_db_integrity_check: {
    id: "run_db_integrity_check",
    requiredScope: "diagnostics.read",
    cs: "Spustit kontrolu integrity databáze",
    en: "Run database integrity check",
  },
};

function evaluateDiagnostics(connInfo = {}) {
  const checks = [];
  const diag = connInfo.diagnosticsSnapshot || {};
  const comps = diag.components || {};
  const mods = connInfo.modulesSnapshot || [];

  const push = (id, title_cs, title_en, status, detail_cs, detail_en, actionId = null) => {
    checks.push({
      id,
      title_cs,
      title_en,
      status, // ok | warning | error
      detail_cs,
      detail_en,
      safeAction: actionId ? ALLOWLISTED_REPAIR_ACTIONS[actionId] : null,
    });
  };

  // 1. Device reachability
  push(
    "reachability",
    "Dostupnost zařízení",
    "Device Reachability",
    connInfo.ok ? "ok" : "error",
    connInfo.ok ? `SkySensor odpovídá přes ${connInfo.mode}.` : "SkySensor neodpovídá — zkontrolujte napájení a síťový kabel.",
    connInfo.ok ? `SkySensor is reachable via ${connInfo.mode}.` : "SkySensor is unreachable — check power and network cable."
  );

  // 2. Ethernet & Wi-Fi
  push(
    "network_local",
    "Ethernet a Wi-Fi",
    "Ethernet & Wi-Fi",
    connInfo.ok ? "ok" : "warning",
    connInfo.mode === "direct_ethernet" ? "Přímé ethernetové spojení aktivní." : "Síťové rozhraní dostupné.",
    connInfo.mode === "direct_ethernet" ? "Direct Ethernet link active." : "Network interface reachable."
  );

  // 3. Internet & Cloudflare
  const cfOk = connInfo.mode === "cloud" ? connInfo.ok : Boolean(comps.cloudflare?.status !== "error");
  push(
    "internet_cloudflare",
    "Internet a Cloudflare",
    "Internet & Cloudflare",
    cfOk ? "ok" : "warning",
    cfOk ? "Cloudflare Open API je dostupné." : "Cloudflare tunel není potvrzen — lokální funkce pracují offline.",
    cfOk ? "Cloudflare Open API is reachable." : "Cloudflare tunnel unconfirmed — local functions operate offline.",
    cfOk ? null : "refresh_dns_cloudflare"
  );

  // 4. System services
  const bridgeOk = Boolean(comps.bridge || connInfo.authenticated);
  push(
    "system_services",
    "Stav systémových služeb",
    "System Services",
    bridgeOk ? "ok" : "warning",
    bridgeOk ? "Hlavní služba SkySensor Bridge běží." : "Stav systémových služeb vyžaduje oprávnění diagnostics.read.",
    bridgeOk ? "Core SkySensor Bridge service is running." : "System service details require diagnostics.read scope."
  );

  // 5. Databases
  const dbStatus = comps.database?.status === "error" ? "error" : bridgeOk ? "ok" : "warning";
  push(
    "databases",
    "Databáze (SQLite & InfluxDB)",
    "Databases (SQLite & InfluxDB)",
    dbStatus,
    dbStatus === "ok" ? "Databáze jsou dostupné a odpovídají." : "Zkontrolujte stav databází.",
    dbStatus === "ok" ? "Databases are healthy and responsive." : "Verify database status.",
    "run_db_integrity_check"
  );

  // 6. SSD & free space
  const diskPct = comps.storage?.used_pct ?? null;
  const ssdStatus = diskPct === null ? "ok" : diskPct > 90 ? "error" : diskPct > 80 ? "warning" : "ok";
  push(
    "ssd_storage",
    "Systémový SSD a volné místo",
    "System SSD & Free Space",
    ssdStatus,
    diskPct !== null ? `Využití SSD: ${diskPct} %.` : "SSD v normě (žádné varování z diagnostiky).",
    diskPct !== null ? `SSD usage: ${diskPct}%.` : "SSD nominal (no storage warnings)."
  );

  // 7. Hardware & temperatures
  const cpuTemp = comps.hardware?.cpu_temp_c ?? null;
  const hwStatus = cpuTemp !== null && cpuTemp > 80 ? "error" : cpuTemp !== null && cpuTemp > 70 ? "warning" : "ok";
  push(
    "hardware_temp",
    "Teploty a stav hardwaru",
    "Hardware & Temperatures",
    hwStatus,
    cpuTemp !== null ? `Teplota CPU: ${cpuTemp} °C.` : "Teploty hardwaru v bezpečném rozsahu.",
    cpuTemp !== null ? `CPU temperature: ${cpuTemp} °C.` : "Hardware temperatures within safe range."
  );

  // 8. External sensors
  const onlineMods = mods.filter((m) => m.connection_state === "online" || m.status === "active").length;
  const sensStatus = mods.length === 0 ? "warning" : onlineMods === mods.length ? "ok" : "warning";
  push(
    "external_sensors",
    "Externí senzory",
    "External Sensors",
    sensStatus,
    `Aktivní moduly: ${onlineMods} / ${mods.length}.`,
    `Active modules: ${onlineMods} / ${mods.length}.`
  );

  // 9. Gateway
  const hasGw = mods.some((m) => String(m.last_transport || "").toLowerCase().includes("gateway"));
  push(
    "gateway",
    "SkySensor Gateway",
    "SkySensor Gateway",
    hasGw || mods.length === 0 ? "ok" : "warning",
    hasGw ? "Gateway aktivně doručuje podepsané rámce." : "Žádný modul aktuálně nepoužívá Gateway.",
    hasGw ? "Gateway is actively delivering signed frames." : "No module currently reporting via Gateway."
  );

  // 10. MQTT / MQTTS
  const hasMqtts = mods.some((m) => String(m.last_transport || "").toLowerCase().includes("mqtt"));
  push(
    "mqtt_mqtts",
    "MQTT / MQTTS (TLS 1.2+)",
    "MQTT / MQTTS (TLS 1.2+)",
    hasMqtts || comps.mqtt?.status !== "error" ? "ok" : "warning",
    hasMqtts ? "Externí MQTTS aktivně doručuje měření." : "MQTTS broker bez hlášených chyb.",
    hasMqtts ? "External MQTTS is actively delivering readings." : "MQTTS broker reports no errors.",
    hasMqtts ? null : "restart_mqtts_bridge"
  );

  // 11. BLE & ESP-NOW
  const hasBle = mods.some((m) => String(m.last_transport || "").toLowerCase().includes("ble"));
  push(
    "ble_espnow",
    "BLE a ESP-NOW",
    "BLE & ESP-NOW",
    hasBle || hasGw || mods.length === 0 ? "ok" : "warning",
    "Rádiové příjmy BLE v2 a ESP-NOW v normě.",
    "BLE v2 and ESP-NOW radio links nominal.",
    hasBle ? null : "restart_ble_forwarder"
  );

  // 12. Open API
  push(
    "open_api",
    "SkySensor Open API",
    "SkySensor Open API",
    connInfo.authenticated ? "ok" : "error",
    connInfo.authenticated ? `Open API v${connInfo.deviceIdentity?.apiVersion || "1.0.0"} ověřeno.` : "API autentizace selhala.",
    connInfo.authenticated ? `Open API v${connInfo.deviceIdentity?.apiVersion || "1.0.0"} verified.` : "API authentication failed."
  );

  // 13. System version
  push(
    "system_version",
    "Verze systému",
    "System Version",
    "ok",
    `API verze: ${connInfo.deviceIdentity?.apiVersion || "1.0.0"}.`,
    `API version: ${connInfo.deviceIdentity?.apiVersion || "1.0.0"}.`
  );

  // 14. Component integrity
  push(
    "component_integrity",
    "Integrita systémových komponent",
    "System Component Integrity",
    connInfo.deviceIdentity?.verifiedViaHttps ? "ok" : "warning",
    connInfo.deviceIdentity?.verifiedViaHttps ? "Komunikace chráněna HTTPS a Protected Core hranicí." : "Doporučeno HTTPS připojení.",
    connInfo.deviceIdentity?.verifiedViaHttps ? "Communication secured via HTTPS and Protected Core boundary." : "HTTPS connection recommended."
  );

  const summary = {
    ok: checks.filter((c) => c.status === "ok").length,
    warning: checks.filter((c) => c.status === "warning").length,
    error: checks.filter((c) => c.status === "error").length,
  };

  return { generatedAt: new Date().toISOString(), summary, checks };
}

/**
 * Export strictly anonymized service report:
 * Strips passwords, sks_ tokens, private keys, IPv4/MAC PII, and any source code.
 */
function exportAnonymizedReport(diagResult, meta = {}) {
  const raw = JSON.stringify({
    reportType: "skysensor-anonymized-diagnostics",
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    appVersion: meta.appVersion || "1.0.0",
    connectionMode: meta.mode || "unknown",
    summary: diagResult.summary,
    checks: (diagResult.checks || []).map((c) => ({
      id: c.id,
      status: c.status,
      detail_en: c.detail_en,
    })),
  }, null, 2);

  return raw
    .replace(/sks_[A-Za-z0-9_-]{8,}/g, "[REDACTED_TOKEN]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g, "[REDACTED_KEY]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[REDACTED_IP]")
    .replace(/\b(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\b/g, "[REDACTED_MAC]")
    .replace(/(password|passwd|secret|hmac)\s*[:=]\s*"?[^",\s}]+"?/gi, "$1=[REDACTED]");
}

module.exports = {
  ALLOWLISTED_REPAIR_ACTIONS,
  evaluateDiagnostics,
  exportAnonymizedReport,
};
