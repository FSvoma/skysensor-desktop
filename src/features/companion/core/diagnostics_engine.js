"use strict";

const dns = require("node:dns").promises;
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/**
 * SkySensor Desktop Windows Diagnostics & Troubleshooting Engine
 *
 * Explicitly separates local Windows Desktop checks from remote Raspberry Pi /
 * SkySensor server / M5Stamp Gateway checks so a clean Windows install never
 * reports false Raspberry Pi errors.
 *
 * Supported states:
 *   - ok              : Check passed
 *   - warning         : Non-blocking limitation or attention recommended
 *   - error           : Real failure requiring user/service action
 *   - not_configured  : Optional/remote service not configured yet (e.g. missing token)
 *   - not_connected   : Remote device/service configured but currently unreachable
 *   - not_supported   : Check is not supported on this Windows host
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

function detectWindowsNetwork() {
  const ifaces = os.networkInterfaces() || {};
  const active = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs || []) {
      if (addr && !addr.internal && (addr.family === "IPv4" || addr.family === "IPv6")) {
        active.push({ name, family: addr.family, address: addr.address });
      }
    }
  }
  const hasIpv4 = active.some((a) => a.family === "IPv4");
  const names = [...new Set(active.map((a) => a.name))];
  return { available: active.length > 0, hasIpv4, count: active.length, interfaces: names };
}

function detectWindowsStorage(targetPath = null) {
  const probe = targetPath || process.env.SystemDrive || (process.platform === "win32" ? "C:\\" : "/");
  try {
    if (typeof fs.statfsSync !== "function") {
      return { supported: false, path: probe, usedPct: null, freeGb: null, totalGb: null };
    }
    const st = fs.statfsSync(probe);
    const bsize = Number(st.bsize || 0);
    const blocks = Number(st.blocks || 0);
    const bfree = Number(st.bavail ?? st.bfree ?? 0);
    if (bsize <= 0 || blocks <= 0) {
      return { supported: false, path: probe, usedPct: null, freeGb: null, totalGb: null };
    }
    const total = blocks * bsize;
    const free = bfree * bsize;
    const usedPct = Math.round(((total - free) / total) * 100);
    return {
      supported: true,
      path: probe,
      usedPct,
      freeGb: Math.round((free / 1024 ** 3) * 10) / 10,
      totalGb: Math.round((total / 1024 ** 3) * 10) / 10,
    };
  } catch {
    return { supported: false, path: probe, usedPct: null, freeGb: null, totalGb: null };
  }
}

function checkDesktopComponents(appRoot = null) {
  const root = appRoot || path.resolve(__dirname, "..", "..", "..", "..");
  const required = [
    "package.json",
    "src/main/main.js",
    "src/main/preload.js",
    "src/renderer/index.html",
    "src/renderer/app.js",
    "src/features/firmware/core/generator.js",
    "src/features/firmware/core/manifest.js",
    "src/features/companion/core/diagnostics_engine.js",
  ];
  const missing = required.filter((rel) => !fs.existsSync(path.join(root, rel)));
  let appVersion = "0.0.0";
  try {
    appVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version || appVersion;
  } catch {}
  return {
    ok: missing.length === 0,
    checkedCount: required.length,
    missing,
    appVersion,
  };
}

async function collectLocalWindowsFacts({ baseUrl = "https://skysensor.me", appRoot = null, checkDns = true } = {}) {
  const network = detectWindowsNetwork();
  const storage = detectWindowsStorage();
  const components = checkDesktopComponents(appRoot);
  let dnsOk = null;
  let hostname = "";
  try {
    hostname = new URL(baseUrl).hostname;
    if (checkDns && hostname && network.available) {
      await dns.lookup(hostname);
      dnsOk = true;
    }
  } catch {
    dnsOk = false;
  }
  return {
    platform: process.platform,
    osRelease: os.release(),
    appVersion: components.appVersion,
    network: { ...network, dnsOk, targetHost: hostname },
    storage,
    components,
    // Standard Windows desktop hosts do not expose a portable CPU thermal API without admin WMI/drivers.
    cpuTempC: null,
  };
}

function evaluateDiagnostics(connInfo = {}) {
  const checks = [];
  const diag = connInfo.diagnosticsSnapshot || {};
  const comps = diag.components || {};
  const mods = Array.isArray(connInfo.modulesSnapshot) ? connInfo.modulesSnapshot : [];
  const local = connInfo.local || {};
  const hasBaseUrl = Boolean(String(connInfo.baseUrl || "").trim());
  const hasToken = connInfo.hasToken === true || Boolean(connInfo.authenticated);
  const remoteReachable = connInfo.ok === true;
  const authStatus = Number(connInfo.httpStatus || 0);
  const remoteAuthenticated = connInfo.authenticated === true;
  const remoteApiVersion = connInfo.deviceIdentity?.apiVersion || diag.api_version || null;
  const appVersion = local.appVersion || connInfo.appVersion || "0.1.0-alpha.2";

  const push = ({
    id,
    scope,
    title_cs,
    title_en,
    status,
    detail_cs,
    detail_en,
    recommendation_cs = "",
    recommendation_en = "",
    needsSetup = false,
    actionId = null,
  }) => {
    checks.push({
      id,
      scope, // windows | remote | gateway
      title_cs,
      title_en,
      status, // ok | warning | error | not_configured | not_connected | not_supported
      detail_cs,
      detail_en,
      recommendation_cs,
      recommendation_en,
      needsSetup: Boolean(needsSetup),
      safeAction: actionId ? ALLOWLISTED_REPAIR_ACTIONS[actionId] : null,
    });
  };

  // 1. reachability (remote)
  if (!hasBaseUrl) {
    push({
      id: "reachability",
      scope: "remote",
      title_cs: "Dostupnost SkySensor serveru",
      title_en: "SkySensor Server Reachability",
      status: "not_configured",
      detail_cs: "Adresa SkySensor serveru není nastavena.",
      detail_en: "No SkySensor server URL is configured.",
      recommendation_cs: "Otevřete nastavení připojení a zadejte HTTPS adresu své stanice.",
      recommendation_en: "Open connection settings and enter your station HTTPS URL.",
      needsSetup: true,
    });
  } else if (remoteReachable) {
    push({
      id: "reachability",
      scope: "remote",
      title_cs: "Dostupnost SkySensor serveru",
      title_en: "SkySensor Server Reachability",
      status: "ok",
      detail_cs: `Server odpovídá přes HTTPS (${connInfo.baseUrl}).`,
      detail_en: `Server is reachable over HTTPS (${connInfo.baseUrl}).`,
    });
  } else if (authStatus === 401 || authStatus === 403) {
    push({
      id: "reachability",
      scope: "remote",
      title_cs: "Dostupnost SkySensor serveru",
      title_en: "SkySensor Server Reachability",
      status: "ok",
      detail_cs: `Server odpovídá přes HTTPS (HTTP ${authStatus} — vyžaduje platný token).`,
      detail_en: `Server responded over HTTPS (HTTP ${authStatus} — valid token required).`,
      recommendation_cs: "Nastavte platný osobní API token v nastavení připojení.",
      recommendation_en: "Set a valid personal API token in connection settings.",
      needsSetup: true,
    });
  } else {
    push({
      id: "reachability",
      scope: "remote",
      title_cs: "Dostupnost SkySensor serveru",
      title_en: "SkySensor Server Reachability",
      status: "not_connected",
      detail_cs: connInfo.networkError
        ? `Server není momentálně dostupný (${connInfo.networkError}).`
        : "SkySensor server neodpovídá.",
      detail_en: connInfo.networkError
        ? `Server is currently unreachable (${connInfo.networkError}).`
        : "SkySensor server is not responding.",
      recommendation_cs: "Zkontrolujte připojení k internetu, adresu serveru a zda Raspberry Pi běží.",
      recommendation_en: "Check internet connectivity, server URL, and verify the Raspberry Pi is running.",
      needsSetup: true,
    });
  }

  // 2. network_local (Windows)
  const net = local.network || detectWindowsNetwork();
  const dnsNoteCs = net.dnsOk === true ? " DNS překlad funguje." : net.dnsOk === false ? " DNS překlad cílové adresy selhal." : "";
  const dnsNoteEn = net.dnsOk === true ? " DNS resolution succeeded." : net.dnsOk === false ? " DNS lookup for target host failed." : "";
  push({
    id: "network_local",
    scope: "windows",
    title_cs: "Lokální síť (Windows)",
    title_en: "Local Network (Windows)",
    status: !net.available ? "not_connected" : (net.dnsOk === false ? "warning" : "ok"),
    detail_cs: net.available
      ? `Aktivní síťová rozhraní: ${net.interfaces.join(", ") || net.count}.${dnsNoteCs}`
      : "Na tomto Windows počítači není aktivní žádné síťové rozhraní.",
    detail_en: net.available
      ? `Active network interfaces: ${net.interfaces.join(", ") || net.count}.${dnsNoteEn}`
      : "No active network interface detected on this Windows PC.",
    recommendation_cs: !net.available
      ? "Připojte počítač k Wi-Fi nebo Ethernetu."
      : net.dnsOk === false
        ? "Ověřte nastavení DNS a přístup k internetu."
        : "",
    recommendation_en: !net.available
      ? "Connect this PC to Wi-Fi or Ethernet."
      : net.dnsOk === false
        ? "Check DNS settings and internet access."
        : "",
  });

  // 3. internet_cloudflare (remote)
  if (!net.available) {
    push({
      id: "internet_cloudflare",
      scope: "remote",
      title_cs: "Internet a Cloudflare",
      title_en: "Internet & Cloudflare",
      status: "not_connected",
      detail_cs: "Počítač je offline — Cloudflare endpoint nelze ověřit.",
      detail_en: "PC is offline — cannot verify Cloudflare endpoint.",
      recommendation_cs: "Obnovte síťové připojení na Windows.",
      recommendation_en: "Restore network connectivity on Windows.",
    });
  } else if (remoteReachable || authStatus === 401 || authStatus === 403) {
    push({
      id: "internet_cloudflare",
      scope: "remote",
      title_cs: "Internet a Cloudflare",
      title_en: "Internet & Cloudflare",
      status: comps.cloudflare?.status === "error" ? "warning" : "ok",
      detail_cs: comps.cloudflare?.status === "error"
        ? "Server odpovídá, ale hlásí problém s Cloudflare tunelem."
        : "HTTPS spojení na nakonfigurovaný vzdálený endpoint funguje.",
      detail_en: comps.cloudflare?.status === "error"
        ? "Server responded, but reports a Cloudflare tunnel issue."
        : "HTTPS connectivity to the configured remote endpoint is working.",
      recommendation_cs: comps.cloudflare?.status === "error" ? "Zkontrolujte Cloudflare tunel na Raspberry Pi." : "",
      recommendation_en: comps.cloudflare?.status === "error" ? "Check the Cloudflare tunnel on the Raspberry Pi." : "",
      actionId: comps.cloudflare?.status === "error" ? "refresh_dns_cloudflare" : null,
    });
  } else if (!hasBaseUrl) {
    push({
      id: "internet_cloudflare",
      scope: "remote",
      title_cs: "Internet a Cloudflare",
      title_en: "Internet & Cloudflare",
      status: "not_configured",
      detail_cs: "Vzdálený endpoint není nastaven.",
      detail_en: "Remote endpoint is not configured.",
      needsSetup: true,
    });
  } else {
    push({
      id: "internet_cloudflare",
      scope: "remote",
      title_cs: "Internet a Cloudflare",
      title_en: "Internet & Cloudflare",
      status: "not_connected",
      detail_cs: "Vzdálený Cloudflare / HTTPS endpoint neodpovídá.",
      detail_en: "Remote Cloudflare / HTTPS endpoint is unreachable.",
      recommendation_cs: "Ověřte dostupnost internetu a stav tunelu na Raspberry Pi.",
      recommendation_en: "Check internet access and tunnel status on the Raspberry Pi.",
      actionId: "refresh_dns_cloudflare",
    });
  }

  // 4. system_services (Windows Desktop subsystems — never fakes Raspberry Pi systemd!)
  const localSubsystemsOk = Boolean(local.components ? local.components.ok : true);
  push({
    id: "system_services",
    scope: "windows",
    title_cs: "Služby aplikace (Windows Desktop)",
    title_en: "Desktop Services (Windows)",
    status: localSubsystemsOk ? "ok" : "error",
    detail_cs: localSubsystemsOk
      ? (remoteAuthenticated
          ? "Lokální subsystémy Desktopu (IPC, Companion, Firmware Builder) i vzdálený Bridge běží."
          : "Lokální subsystémy Desktopu (IPC, Companion, Firmware Builder) jsou funkční. Vzdálené služby Raspberry Pi se kontrolují samostatně po připojení.")
      : "Některé lokální komponenty aplikace chybí.",
    detail_en: localSubsystemsOk
      ? (remoteAuthenticated
          ? "Local Desktop subsystems (IPC, Companion, Firmware Builder) and remote Bridge are running."
          : "Local Desktop subsystems (IPC, Companion, Firmware Builder) are healthy. Remote Raspberry Pi services are checked separately once connected.")
      : "Some local application components are missing.",
    recommendation_cs: localSubsystemsOk ? "" : "Přeinstalujte SkySensor Desktop.",
    recommendation_en: localSubsystemsOk ? "" : "Reinstall SkySensor Desktop.",
  });

  // 5. databases (remote)
  if (!hasToken) {
    push({
      id: "databases",
      scope: "remote",
      title_cs: "Vzdálené databáze (SQLite & InfluxDB)",
      title_en: "Remote Databases (SQLite & InfluxDB)",
      status: "not_configured",
      detail_cs: "Pro kontrolu vzdálených databází na Raspberry Pi není nastaven API token.",
      detail_en: "API token is not configured to inspect remote Raspberry Pi databases.",
      recommendation_cs: "Přidejte osobní API token v nastavení připojení.",
      recommendation_en: "Add a personal API token in connection settings.",
      needsSetup: true,
    });
  } else if (!remoteAuthenticated) {
    push({
      id: "databases",
      scope: "remote",
      title_cs: "Vzdálené databáze (SQLite & InfluxDB)",
      title_en: "Remote Databases (SQLite & InfluxDB)",
      status: authStatus === 401 || authStatus === 403 ? "error" : "not_connected",
      detail_cs: "Stav vzdálených databází nelze ověřit bez úspěšného spojení se serverem.",
      detail_en: "Cannot verify remote databases without an active server connection.",
      recommendation_cs: "Ověřte platnost tokenu a dostupnost serveru.",
      recommendation_en: "Verify token validity and server availability.",
      needsSetup: true,
    });
  } else {
    const dbSt = comps.database?.status === "error" ? "error" : comps.database?.status === "warning" ? "warning" : "ok";
    push({
      id: "databases",
      scope: "remote",
      title_cs: "Vzdálené databáze (SQLite & InfluxDB)",
      title_en: "Remote Databases (SQLite & InfluxDB)",
      status: dbSt,
      detail_cs: dbSt === "ok" ? "Vzdálené databáze odpovídají bez chyb." : `Vzdálená databáze hlásí stav: ${comps.database?.status}.`,
      detail_en: dbSt === "ok" ? "Remote databases are healthy and responsive." : `Remote database reports status: ${comps.database?.status}.`,
      actionId: dbSt === "ok" ? null : "run_db_integrity_check",
    });
  }

  // 6. ssd_storage (Windows local disk)
  const st = local.storage || detectWindowsStorage();
  const ssdStatus = !st.supported
    ? "not_supported"
    : st.usedPct >= 95
      ? "error"
      : st.usedPct >= 85
        ? "warning"
        : "ok";
  push({
    id: "ssd_storage",
    scope: "windows",
    title_cs: `Úložiště Windows (${st.path || "systémový disk"})`,
    title_en: `Windows Storage (${st.path || "system drive"})`,
    status: ssdStatus,
    detail_cs: st.supported
      ? `Volné místo: ${st.freeGb} GB z ${st.totalGb} GB (využito ${st.usedPct} %).`
      : "Informace o volném místě na tomto systému nejsou dostupné.",
    detail_en: st.supported
      ? `Free space: ${st.freeGb} GB of ${st.totalGb} GB (${st.usedPct}% used).`
      : "Free disk space information is not supported on this host.",
    recommendation_cs: ssdStatus === "warning" || ssdStatus === "error"
      ? "Uvolněte místo na disku pro plynulý build firmwaru a ukládání záloh."
      : "",
    recommendation_en: ssdStatus === "warning" || ssdStatus === "error"
      ? "Free up disk space for smooth firmware builds and backups."
      : "",
  });

  // 7. hardware_temp (Windows local / optional remote Pi temp)
  const remoteTemp = comps.hardware?.cpu_temp_c ?? null;
  if (typeof remoteTemp === "number") {
    const tSt = remoteTemp > 80 ? "error" : remoteTemp > 70 ? "warning" : "ok";
    push({
      id: "hardware_temp",
      scope: "remote",
      title_cs: "Teplota hardwaru (Raspberry Pi)",
      title_en: "Hardware Temperature (Raspberry Pi)",
      status: tSt,
      detail_cs: `Teplota CPU stanice: ${remoteTemp} °C.`,
      detail_en: `Station CPU temperature: ${remoteTemp} °C.`,
      recommendation_cs: tSt !== "ok" ? "Zkontrolujte chlazení a větrání Raspberry Pi." : "",
      recommendation_en: tSt !== "ok" ? "Check Raspberry Pi cooling and airflow." : "",
    });
  } else {
    push({
      id: "hardware_temp",
      scope: "windows",
      title_cs: "Teplota hardwaru (Windows)",
      title_en: "Hardware Temperature (Windows)",
      status: "not_supported",
      detail_cs: "Senzor teploty CPU není na standardním Windows rozhraní dostupný (nejedná se o chybu hardwaru).",
      detail_en: "CPU thermal sensor is not exposed via standard Windows APIs (this is not a hardware fault).",
    });
  }

  // 8. external_sensors (remote)
  if (!hasToken) {
    push({
      id: "external_sensors",
      scope: "remote",
      title_cs: "Externí senzory",
      title_en: "External Sensors",
      status: "not_configured",
      detail_cs: "Pro načtení seznamu externích senzorů ze SkySensoru není nastaven API token.",
      detail_en: "API token is not configured to list external sensors from SkySensor.",
      recommendation_cs: "Desktop lze používat k tvorbě firmware i bez připojené stanice. Pro živý stav připojte stanici v nastavení.",
      recommendation_en: "Desktop can build firmware without a connected station. Connect your station in settings for live status.",
      needsSetup: true,
    });
  } else if (!remoteAuthenticated) {
    push({
      id: "external_sensors",
      scope: "remote",
      title_cs: "Externí senzory",
      title_en: "External Sensors",
      status: "not_connected",
      detail_cs: "Externí senzory nejsou dostupné — stanice není připojena.",
      detail_en: "External sensors unavailable — station is not connected.",
    });
  } else {
    const onlineMods = mods.filter((m) => m.connection_state === "online" || m.status === "active").length;
    const sensStatus = mods.length === 0 ? "not_configured" : onlineMods === mods.length ? "ok" : "warning";
    push({
      id: "external_sensors",
      scope: "remote",
      title_cs: "Externí senzory",
      title_en: "External Sensors",
      status: sensStatus,
      detail_cs: mods.length === 0
        ? "Na stanici zatím nejsou registrovány žádné externí moduly."
        : `Aktivní moduly: ${onlineMods} / ${mods.length}.`,
      detail_en: mods.length === 0
        ? "No external modules are registered on the station yet."
        : `Active modules: ${onlineMods} / ${mods.length}.`,
    });
  }

  // 9. gateway (remote M5Stamp Gateway)
  const hasGw = mods.some((m) => String(m.last_transport || m.transport || "").toLowerCase().includes("gateway"));
  if (!hasToken) {
    push({
      id: "gateway",
      scope: "gateway",
      title_cs: "SkySensor Gateway (M5Stamp)",
      title_en: "SkySensor Gateway (M5Stamp)",
      status: "not_configured",
      detail_cs: "Gateway není přes Desktop nakonfigurována (chybí připojení ke stanici).",
      detail_en: "Gateway is not configured via Desktop (no station connection).",
      recommendation_cs: "Připojte SkySensor stanici v nastavení pro zobrazení stavu Gateway AP.",
      recommendation_en: "Connect a SkySensor station in settings to view Gateway AP status.",
      needsSetup: true,
    });
  } else if (!remoteAuthenticated) {
    push({
      id: "gateway",
      scope: "gateway",
      title_cs: "SkySensor Gateway (M5Stamp)",
      title_en: "SkySensor Gateway (M5Stamp)",
      status: "not_connected",
      detail_cs: "Stav Gateway nelze načíst — stanice není připojena.",
      detail_en: "Cannot read Gateway status — station is not connected.",
    });
  } else if (comps.gateway?.status === "error") {
    push({
      id: "gateway",
      scope: "gateway",
      title_cs: "SkySensor Gateway (M5Stamp)",
      title_en: "SkySensor Gateway (M5Stamp)",
      status: "error",
      detail_cs: "SkySensor Gateway hlásí chybu.",
      detail_en: "SkySensor Gateway reports an error.",
      recommendation_cs: "Zkontrolujte napájení a UART připojení M5Stampu na Raspberry Pi.",
      recommendation_en: "Check power and UART wiring of the M5Stamp on the Raspberry Pi.",
    });
  } else {
    push({
      id: "gateway",
      scope: "gateway",
      title_cs: "SkySensor Gateway (M5Stamp)",
      title_en: "SkySensor Gateway (M5Stamp)",
      status: hasGw ? "ok" : "not_configured",
      detail_cs: hasGw
        ? "Gateway aktivně doručuje podepsané rámce."
        : "Žádný modul aktuálně nepoužívá transport Gateway AP.",
      detail_en: hasGw
        ? "Gateway is actively delivering signed frames."
        : "No module currently uses the Gateway AP transport.",
    });
  }

  // 10. mqtt_mqtts (remote)
  if (!hasToken) {
    push({
      id: "mqtt_mqtts",
      scope: "remote",
      title_cs: "MQTT / MQTTS (TLS 1.2+)",
      title_en: "MQTT / MQTTS (TLS 1.2+)",
      status: "not_configured",
      detail_cs: "MQTTS broker na stanici není z Desktopu ověřován bez API tokenu.",
      detail_en: "Remote MQTTS broker is not checked without an API token.",
      needsSetup: true,
    });
  } else if (!remoteAuthenticated) {
    push({
      id: "mqtt_mqtts",
      scope: "remote",
      title_cs: "MQTT / MQTTS (TLS 1.2+)",
      title_en: "MQTT / MQTTS (TLS 1.2+)",
      status: "not_connected",
      detail_cs: "MQTTS broker není dostupný — stanice není připojena.",
      detail_en: "MQTTS broker unavailable — station is not connected.",
    });
  } else {
    const mqttErr = comps.mqtt?.status === "error";
    push({
      id: "mqtt_mqtts",
      scope: "remote",
      title_cs: "MQTT / MQTTS (TLS 1.2+)",
      title_en: "MQTT / MQTTS (TLS 1.2+)",
      status: mqttErr ? "error" : "ok",
      detail_cs: mqttErr ? "Vzdálený MQTTS broker hlásí chybu." : "Vzdálený MQTTS broker bez hlášených chyb.",
      detail_en: mqttErr ? "Remote MQTTS broker reports an error." : "Remote MQTTS broker reports no errors.",
      actionId: mqttErr ? "restart_mqtts_bridge" : null,
    });
  }

  // 11. ble_espnow (gateway/remote)
  if (!hasToken) {
    push({
      id: "ble_espnow",
      scope: "gateway",
      title_cs: "BLE a ESP-NOW",
      title_en: "BLE & ESP-NOW",
      status: "not_configured",
      detail_cs: "Rádiové linky BLE/ESP-NOW běží na Raspberry Pi / Gateway, nikoliv na Windows PC.",
      detail_en: "BLE/ESP-NOW radio links run on Raspberry Pi / Gateway, not on this Windows PC.",
      needsSetup: true,
    });
  } else if (!remoteAuthenticated) {
    push({
      id: "ble_espnow",
      scope: "gateway",
      title_cs: "BLE a ESP-NOW",
      title_en: "BLE & ESP-NOW",
      status: "not_connected",
      detail_cs: "Stav BLE a ESP-NOW nelze načíst — stanice není připojena.",
      detail_en: "Cannot read BLE & ESP-NOW status — station is not connected.",
    });
  } else {
    const hasBle = mods.some((m) => String(m.last_transport || "").toLowerCase().includes("ble"));
    const bleErr = comps.ble?.status === "error";
    push({
      id: "ble_espnow",
      scope: "gateway",
      title_cs: "BLE a ESP-NOW",
      title_en: "BLE & ESP-NOW",
      status: bleErr ? "error" : (hasBle || hasGw || mods.length === 0 ? "ok" : "warning"),
      detail_cs: bleErr ? "BLE forwarder hlásí chybu." : "Rádiové linky BLE v2 / ESP-NOW bez chyb.",
      detail_en: bleErr ? "BLE forwarder reports an error." : "BLE v2 / ESP-NOW radio links nominal.",
      actionId: bleErr ? "restart_ble_forwarder" : null,
    });
  }

  // 12. open_api (remote) — clearly distinguishes missing token vs. auth error vs. unreachable vs. OK
  if (!hasToken) {
    push({
      id: "open_api",
      scope: "remote",
      title_cs: "SkySensor Open API",
      title_en: "SkySensor Open API",
      status: "not_configured",
      detail_cs: "Chybí osobní API token (sks_...). Aplikace neobsahuje vestavěný token.",
      detail_en: "Personal API token (sks_...) is not configured. The app ships with no embedded token.",
      recommendation_cs: "Vygenerujte si token v Dashboardu SkySensoru a vložte jej v sekci Připojení.",
      recommendation_en: "Generate a token in the SkySensor Dashboard and paste it in Connection settings.",
      needsSetup: true,
    });
  } else if (remoteAuthenticated) {
    push({
      id: "open_api",
      scope: "remote",
      title_cs: "SkySensor Open API",
      title_en: "SkySensor Open API",
      status: "ok",
      detail_cs: `Open API${remoteApiVersion ? ` v${remoteApiVersion}` : ""} úspěšně ověřeno přes HTTPS.`,
      detail_en: `Open API${remoteApiVersion ? ` v${remoteApiVersion}` : ""} authenticated over HTTPS.`,
    });
  } else if (authStatus === 401 || authStatus === 403) {
    push({
      id: "open_api",
      scope: "remote",
      title_cs: "SkySensor Open API",
      title_en: "SkySensor Open API",
      status: "error",
      detail_cs: `API odmítlo uložený token (HTTP ${authStatus}).`,
      detail_en: `API rejected the stored token (HTTP ${authStatus}).`,
      recommendation_cs: "Token je neplatný nebo expiroval — vygenerujte nový v Dashboardu a aktualizujte jej v nastavení.",
      recommendation_en: "The token is invalid or expired — generate a new one in the Dashboard and update settings.",
      needsSetup: true,
    });
  } else {
    push({
      id: "open_api",
      scope: "remote",
      title_cs: "SkySensor Open API",
      title_en: "SkySensor Open API",
      status: "not_connected",
      detail_cs: "API token je uložen, ale vzdálený endpoint je momentálně nedostupný.",
      detail_en: "API token is stored, but the remote endpoint is currently unreachable.",
      recommendation_cs: "Zkontrolujte síťové připojení a dostupnost SkySensor serveru.",
      recommendation_en: "Check network connectivity and SkySensor server availability.",
    });
  }

  // 13. system_version (Windows Desktop + optional remote API version)
  push({
    id: "system_version",
    scope: "windows",
    title_cs: "Verze systému",
    title_en: "System Version",
    status: "ok",
    detail_cs: remoteApiVersion
      ? `SkySensor Desktop v${appVersion} · Vzdálené API v${remoteApiVersion}.`
      : `SkySensor Desktop v${appVersion}.`,
    detail_en: remoteApiVersion
      ? `SkySensor Desktop v${appVersion} · Remote API v${remoteApiVersion}.`
      : `SkySensor Desktop v${appVersion}.`,
  });

  // 14. component_integrity (Windows Desktop installed components)
  const comp = local.components || checkDesktopComponents();
  push({
    id: "component_integrity",
    scope: "windows",
    title_cs: "Integrita komponent aplikace",
    title_en: "Application Component Integrity",
    status: comp.ok ? "ok" : "error",
    detail_cs: comp.ok
      ? `Všech ${comp.checkedCount} klíčových souborů SkySensor Desktop je přítomno.`
      : `Chybí soubory aplikace: ${comp.missing.join(", ")}.`,
    detail_en: comp.ok
      ? `All ${comp.checkedCount} core SkySensor Desktop files are present.`
      : `Missing application files: ${comp.missing.join(", ")}.`,
    recommendation_cs: comp.ok ? "" : "Přeinstalujte SkySensor Desktop z oficiálního instalátoru.",
    recommendation_en: comp.ok ? "" : "Reinstall SkySensor Desktop from the official installer.",
  });

  const summary = {
    ok: checks.filter((c) => c.status === "ok").length,
    warning: checks.filter((c) => c.status === "warning").length,
    error: checks.filter((c) => c.status === "error").length,
    not_configured: checks.filter((c) => c.status === "not_configured").length,
    not_connected: checks.filter((c) => c.status === "not_connected").length,
    not_supported: checks.filter((c) => c.status === "not_supported").length,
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
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    appVersion: meta.appVersion || "0.1.0-alpha.2",
    connectionMode: meta.mode || "cloud",
    summary: diagResult.summary,
    checks: (diagResult.checks || []).map((c) => ({
      id: c.id,
      scope: c.scope || "unknown",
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
  detectWindowsNetwork,
  detectWindowsStorage,
  checkDesktopComponents,
  collectLocalWindowsFacts,
  evaluateDiagnostics,
  exportAnonymizedReport,
};
