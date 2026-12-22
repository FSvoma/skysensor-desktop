const {
  boardsById,
  sensorsById,
  transportsById,
  classifyCombination,
} = require("./catalog");
const { evaluatePowerCompatibility, normalizePowerSource, resolvePowerProfile } = require("./power_profiles");

const NODE_ID_RE = /^[a-z0-9][a-z0-9_-]{2,47}$/;
const BSSID_RE = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;

function validateConfig(cfg) {
  const errors = [];
  const warnings = [];
  const infos = [];

  const board = boardsById[cfg.boardId] || cfg.customBoard || null;
  if (!board) {
    return {
      valid: false,
      tier: "unsupported",
      errors: [{ code: "UNKNOWN_BOARD", cs: "Neznámá vývojová deska.", en: "Unknown development board." }],
      warnings: [],
      infos: [],
      resources: { ramKb: 0, ramPct: 0, flashKb: 0, flashPct: 0 },
    };
  }

  const nodeId = String(cfg.nodeId || "").trim();
  if (!NODE_ID_RE.test(nodeId)) {
    errors.push({
      code: "INVALID_NODE_ID",
      cs: "ID modulu musí mít 3–48 znaků (malá písmena, číslice, '_' nebo '-').",
      en: "Module ID must be 3-48 characters (lowercase letters, digits, '_' or '-').",
    });
  }

  const intervalSec = Number(cfg.intervalSeconds);
  if (!Number.isFinite(intervalSec) || intervalSec < 5 || intervalSec > 86400) {
    errors.push({
      code: "INVALID_INTERVAL",
      cs: "Interval měření musí být mezi 5 s a 86 400 s (24 h).",
      en: "Measurement interval must be between 5s and 86,400s (24h).",
    });
  }

  const selectedSensors = Array.isArray(cfg.sensors) ? cfg.sensors : [];
  const selectedTransports = Array.isArray(cfg.transports) ? cfg.transports : [];

  if (selectedSensors.length === 0) {
    errors.push({ code: "NO_SENSORS", cs: "Vyberte alespoň jeden senzor.", en: "Select at least one sensor." });
  }
  if (selectedTransports.length === 0) {
    errors.push({
      code: "NO_TRANSPORTS",
      cs: "Vyberte alespoň jeden komunikační transport.",
      en: "Select at least one communication transport.",
    });
  }

  const pinMap = Object.fromEntries((board.pins || []).map((p) => [p.gpio, p]));
  const usedPins = new Map();

  function claimPin(gpio, owner, requiredRole) {
    if (board.isCustom) return;
    const num = Number(gpio);
    const pinInfo = pinMap[num];
    if (!pinInfo) {
      errors.push({
        code: "INVALID_PIN",
        cs: `Pin GPIO${gpio} není na desce ${board.name} k dispozici (${owner}). Vyberte platný pin z nabídky desky.`,
        en: `Pin GPIO${gpio} is not available on ${board.name} (${owner}). Select a valid pin.`,
      });
      return;
    }
    if (pinInfo.reserved) {
      errors.push({
        code: "RESERVED_PIN",
        cs: `Pin GPIO${num} (${pinInfo.label}) je rezervován deskou (${pinInfo.note_cs || "systém"}) a nelze jej použít pro ${owner}. Zvolte jiný volný pin.`,
        en: `Pin GPIO${num} (${pinInfo.label}) is reserved (${pinInfo.note_en || "system"}) and cannot be used for ${owner}. Pick another pin.`,
      });
      return;
    }
    if (requiredRole && !pinInfo.roles.includes(requiredRole)) {
      errors.push({
        code: "INCOMPATIBLE_PIN_ROLE",
        cs: `Pin GPIO${num} (${pinInfo.label}) nepodporuje funkci '${requiredRole}' pro ${owner}.`,
        en: `Pin GPIO${num} (${pinInfo.label}) does not support '${requiredRole}' for ${owner}.`,
      });
    }
    if (pinInfo.strapping) {
      warnings.push({
        code: "STRAPPING_PIN",
        cs: `Pin GPIO${num} (${pinInfo.label}) je bootovací/strapping pin (${owner}) — nesmí při startu měnit bootovací úroveň.`,
        en: `Pin GPIO${num} (${pinInfo.label}) is a boot/strapping pin (${owner}) — avoid pulling wrong boot level.`,
      });
    }
    if (!usedPins.has(num)) usedPins.set(num, [owner]);
    else usedPins.get(num).push(owner);
  }

  // I2C bus pins
  const i2cSensors = selectedSensors.filter((s) => (sensorsById[s.id] || s.customMeta)?.bus === "i2c");
  if (i2cSensors.length > 0) {
    const sda = cfg.i2cPins?.sda ?? board.defaultI2c?.sda;
    const scl = cfg.i2cPins?.scl ?? board.defaultI2c?.scl;
    if (sda === scl) {
      errors.push({
        code: "I2C_SAME_PIN",
        cs: `I²C SDA a SCL nemohou sdílet stejný pin (GPIO${sda}).`,
        en: `I2C SDA and SCL cannot share the same pin (GPIO${sda}).`,
      });
    } else {
      claimPin(sda, "I2C SDA", "i2c_sda");
      claimPin(scl, "I2C SCL", "i2c_scl");
    }
  }

  // Sensors validation
  const i2cAddressOwners = new Map();
  let uartSensorCount = 0;
  let analogSensorCount = 0;
  const baseRam =
    board.family === "avr" ? 0.6
    : board.family === "stm32" || board.family === "samd" || board.family === "renesas" ? 4
    : board.family === "rp2040" || board.family === "nrf52" ? 12
    : board.family === "esp8266" ? 18
    : 34;
  const baseFlash =
    board.family === "avr" ? 6
    : board.family === "stm32" || board.family === "samd" || board.family === "renesas" ? 28
    : board.family === "rp2040" || board.family === "nrf52" ? 48
    : board.family === "esp8266" ? 280
    : 620;
  let ramCost = baseRam;
  let flashCost = baseFlash;
  let hasApiExtSensor = false;

  for (let i = 0; i < selectedSensors.length; i++) {
    const sEntry = selectedSensors[i];
    const s = sensorsById[sEntry.id] || sEntry.customMeta;
    if (!s) {
      errors.push({ code: "UNKNOWN_SENSOR", cs: `Neznámý senzor: ${sEntry.id}`, en: `Unknown sensor: ${sEntry.id}` });
      continue;
    }
    const label = `${s.name} #${i + 1}`;

    if (!board.capabilities.includes(s.bus)) {
      const hintCs = s.bus === "analog"
        ? " Řešení: přidejte externí I²C ADC modul ADS1115 nebo vyberte desku s ADC."
        : "";
      const hintEn = s.bus === "analog"
        ? " Fix: add an external ADS1115 I2C ADC or select a board with ADC."
        : "";
      errors.push({
        code: "SENSOR_BUS_UNSUPPORTED",
        cs: `Deska ${board.name} nepodporuje rozhraní '${s.bus}' pro ${label}.${hintCs}`,
        en: `Board ${board.name} does not support '${s.bus}' bus for ${label}.${hintEn}`,
      });
    }

    // Voltage & level shifter checks
    const [minV, maxV] = s.voltageRange || [3.0, 5.5];
    if (board.logicVoltage > maxV + 0.1) {
      warnings.push({
        code: "LEVEL_SHIFTER_REQUIRED",
        cs: `Napěťový rozdíl: ${board.name} má ${board.logicVoltage} V logiku, ale ${label} má max. ${maxV} V. Řešení: použijte obousměrný 5V↔3.3V logic level shifter.`,
        en: `Voltage mismatch: ${board.name} uses ${board.logicVoltage}V logic, while ${label} max is ${maxV}V. Fix: use a bidirectional 5V<->3.3V level shifter.`,
      });
    }
    if (s.supplyVoltage && s.supplyVoltage[0] >= 4.5 && board.logicVoltage <= 3.3) {
      warnings.push({
        code: "EXTERNAL_5V_SUPPLY",
        cs: `${label} vyžaduje 5 V napájení (např. z VBUS/VIN); u 3.3V desky hlídejte logickou úroveň výstupu (napěťový dělič / level shifter).`,
        en: `${label} requires 5V power (e.g. VBUS/VIN); ensure output pin stays <=3.3V (divider/level shifter).`,
      });
    }

    if (s.bus === "i2c") {
      const addr = String(sEntry.address || s.defaultAddress || "").toLowerCase();
      if (i2cAddressOwners.has(addr)) {
        const altHint = (s.altAddresses || []).length > 1
          ? ` Změňte adresu na jinou volbu (${s.altAddresses.join(" / ")}) nebo použijte I²C multiplexer TCA9548A.`
          : ` Oba senzory mají pevnou adresu — použijte I²C multiplexer TCA9548A nebo druhou I²C sběrnici.`;
        errors.push({
          code: "I2C_ADDRESS_COLLISION",
          cs: `Kolize I²C adresy ${addr} mezi ${i2cAddressOwners.get(addr)} a ${label}.${altHint}`,
          en: `I2C address collision at ${addr} between ${i2cAddressOwners.get(addr)} and ${label}. Change address or use a TCA9548A multiplexer.`,
        });
      } else {
        i2cAddressOwners.set(addr, label);
      }
    } else if (s.bus === "uart") {
      uartSensorCount++;
      if (sEntry.rxPin !== undefined) claimPin(sEntry.rxPin, `${label} RX`, "uart_rx");
      if (sEntry.txPin !== undefined) claimPin(sEntry.txPin, `${label} TX`, "uart_tx");
      if (s.pinsNeeded?.includes("dePin") && sEntry.dePin !== undefined) {
        claimPin(sEntry.dePin, `${label} RS485 DE`, "digital");
      }
    } else {
      if (s.bus === "analog") analogSensorCount++;
      if (sEntry.pin === undefined || sEntry.pin === null || sEntry.pin === "") {
        errors.push({
          code: "MISSING_SENSOR_PIN",
          cs: `Senzor ${label} vyžaduje přiřazení GPIO pinu.`,
          en: `Sensor ${label} requires a GPIO pin assignment.`,
        });
      } else {
        claimPin(sEntry.pin, label, s.bus);
      }
      if (s.pinsNeeded?.includes("echoPin")) {
        claimPin(sEntry.echoPin ?? 5, `${label} ECHO`, "digital");
      }
    }

    if (s.apiStatus && s.apiStatus !== "full") hasApiExtSensor = true;
    const ramScale = board.family === "avr" ? 0.25 : 1.0;
    ramCost += (s.ramCostKb || 1) * ramScale;
    flashCost += s.flashCostKb || 6;
  }

  // UART / ADC peripheral count checks
  if (uartSensorCount > 0 && (board.uartCount || 1) <= 1 && selectedTransports.includes("usb_uart")) {
    warnings.push({
      code: "UART_SHARED_WITH_USB",
      cs: `Deska ${board.name} má pouze 1 hardwarový UART sdílený s USB — pro UART senzor použijte desku s více UART (ESP32, Mega 2560, Pico) nebo SoftwareSerial.`,
      en: `${board.name} has only 1 hardware UART shared with USB — consider a multi-UART board (ESP32, Mega 2560, Pico) or SoftwareSerial.`,
    });
  }
  if (analogSensorCount > (board.adcChannels ?? 1)) {
    errors.push({
      code: "ADC_CHANNELS_EXCEEDED",
      cs: `Vybráno ${analogSensorCount} analogových senzorů, ale ${board.name} má pouze ${board.adcChannels ?? 0} ADC kanálů. Řešení: přidejte I²C ADC ADS1115.`,
      en: `${analogSensorCount} analog sensors selected, but ${board.name} only has ${board.adcChannels ?? 0} ADC channels. Fix: add an ADS1115 I2C ADC.`,
    });
  }

  // Pin conflicts
  for (const [gpio, owners] of usedPins.entries()) {
    if (owners.length > 1) {
      errors.push({
        code: "PIN_CONFLICT",
        cs: `Konflikt pinu GPIO${gpio}: sdílí jej ${owners.join(" a ")}. Přiřaďte jednomu z nich jiný volný GPIO pin.`,
        en: `Pin conflict on GPIO${gpio}: shared by ${owners.join(" and ")}. Assign a different GPIO pin.`,
      });
    }
  }

  // Transports & radio conflicts
  for (const tid of selectedTransports) {
    const t = transportsById[tid];
    if (!t) {
      errors.push({ code: "UNKNOWN_TRANSPORT", cs: `Neznámý transport: ${tid}`, en: `Unknown transport: ${tid}` });
      continue;
    }
    if (!board.capabilities.includes(t.requiredCapability)) {
      let hintCs = "";
      let hintEn = "";
      if (t.requiredCapability === "wifi_24g") {
        hintCs = " Řešení: vyberte USB-UART nebo desku s vestavěným Wi-Fi (ESP32, ESP8266, RPi Pico W, Uno R4 WiFi).";
        hintEn = " Fix: select USB-UART or a Wi-Fi board (ESP32, ESP8266, RPi Pico W, Uno R4 WiFi).";
      } else if (t.requiredCapability === "lora_radio") {
        hintCs = " Řešení: vyberte LoRa desku (Heltec WiFi LoRa 32 V3, LilyGO T-Beam, Feather M0 RFM95) nebo připojte externí SPI modul RFM95.";
        hintEn = " Fix: select a LoRa board (Heltec V3, LilyGO T-Beam, Feather M0 RFM95) or wire an external RFM95 SPI module.";
      } else if (t.requiredCapability === "ble") {
        hintCs = " Řešení: BLE vyžaduje ESP32 (ne ESP8266 ani ESP32-S2).";
        hintEn = " Fix: BLE requires ESP32 (not ESP8266 or ESP32-S2).";
      }
      errors.push({
        code: "TRANSPORT_UNSUPPORTED",
        cs: `Deska ${board.name} hardwarově nepodporuje transport ${t.name_cs}.${hintCs}`,
        en: `Board ${board.name} does not support ${t.name_en}.${hintEn}`,
      });
    }
    ramCost += t.ramCostKb || 4;
    flashCost += t.flashCostKb || 20;
  }

  // Radio coexistence warnings
  if (selectedTransports.includes("ble") && selectedTransports.some((t) => transportsById[t]?.requiresWifi)) {
    warnings.push({
      code: "BLE_WIFI_COEX",
      cs: "Souběh BLE + Wi-Fi: automaticky nastaveno huge_app.csv a sdílené (boot, seq) pro deduplikaci v SkySensor Bridge.",
      en: "BLE + Wi-Fi coexistence: huge_app.csv and shared (boot, seq) deduplication enabled automatically.",
    });
  }
  if (selectedTransports.includes("esp_now") && selectedTransports.some((t) => transportsById[t]?.requiresWifi)) {
    warnings.push({
      code: "ESPNOW_WIFI_CHANNEL",
      cs: "Souběh ESP-NOW + Wi-Fi STA vyžaduje, aby Wi-Fi router a SkySensor Gateway pracovaly na stejném Wi-Fi kanálu.",
      en: "ESP-NOW + Wi-Fi STA requires your Wi-Fi router and SkySensor Gateway to share the same Wi-Fi channel.",
    });
  }
  if (hasApiExtSensor) {
    infos.push({
      code: "API_EXTENSION_NOTICE",
      cs: "Některé vybrané senzory měří rozšířené veličiny (např. CO₂, PM2.5, vzdálenost, proud), které zatím nejsou v produkčním SkySensor FIELD_MAP. Veličiny se posílají v JSON a zobrazují v sériovém monitoru; návrh rozšíření API je v docs/API_EXTENSION_PROPOSAL.md.",
      en: "Some selected sensors measure extended metrics (e.g. CO2, PM2.5, distance, current) not yet in SkySensor FIELD_MAP. They are included in JSON and Serial Monitor; see docs/API_EXTENSION_PROPOSAL.md.",
    });
  }

  // Memory estimation
  const usableFlashKb =
    board.family === "esp32" ? Math.min(3072, board.flashKb * 0.75)
    : board.family === "esp8266" ? Math.min(1020, board.flashKb * 0.85)
    : board.flashKb * 0.9;
  const ramPct = Math.round((ramCost / board.ramKb) * 100);
  const flashPct = Math.round((flashCost / usableFlashKb) * 100);

  if (ramPct > 95) {
    errors.push({
      code: "RAM_OVERFLOW",
      cs: `Odhadovaná spotřeba RAM (${ramPct} % z ${board.ramKb} KB) překračuje bezpečný limit desky ${board.name}. Řešení: snižte počet knihoven/transportů nebo zvolte desku s větší RAM.`,
      en: `Estimated RAM (${ramPct}% of ${board.ramKb} KB) exceeds safe limit on ${board.name}. Fix: reduce libraries/transports or choose a board with more RAM.`,
    });
  } else if (ramPct > 75) {
    warnings.push({
      code: "RAM_HIGH",
      cs: `Vysoká odhadovaná spotřeba RAM (${ramPct} %).`,
      en: `High estimated RAM usage (${ramPct}%).`,
    });
  }
  if (flashPct > 95) {
    errors.push({
      code: "FLASH_OVERFLOW",
      cs: `Odhadovaná velikost firmwaru (${flashPct} %) překračuje aplikační Flash oddíl desky ${board.name}.`,
      en: `Estimated firmware size (${flashPct}%) exceeds application Flash on ${board.name}.`,
    });
  }

  // Power source & profile compatibility (battery -> low_power, mains -> balanced by default)
  const rawPowerSource = cfg.powerSource !== undefined && cfg.powerSource !== null && String(cfg.powerSource).trim() !== ""
    ? String(cfg.powerSource).trim().toLowerCase()
    : null;
  if (rawPowerSource && rawPowerSource !== "battery" && rawPowerSource !== "mains") {
    errors.push({
      code: "INVALID_POWER_SOURCE",
      cs: "Neplatný zdroj napájení — zvolte 'battery' (baterie) nebo 'mains' (síť/USB).",
      en: "Invalid power source — choose 'battery' or 'mains'.",
    });
  }
  const powerSource = normalizePowerSource(rawPowerSource);
  const resolvedPowerProfile = resolvePowerProfile(powerSource, cfg.powerProfile);
  const powerEval = evaluatePowerCompatibility(resolvedPowerProfile, board, selectedTransports, intervalSec);
  for (const pw of powerEval.warnings) warnings.push(pw);

  // Hidden Wi-Fi optional hints validation (especially for M5Stamp / ESP32 nodes)
  const usesWifi = selectedTransports.some((t) => transportsById[t]?.requiresWifi);
  const wifiCfg = cfg.wifi && typeof cfg.wifi === "object" ? cfg.wifi : {};
  const wifiSsidRaw = String(wifiCfg.ssid || "").trim();
  const wifiHidden = Boolean(wifiCfg.hidden);
  const wifiChannelRaw = wifiCfg.channel !== undefined && wifiCfg.channel !== null && String(wifiCfg.channel).trim() !== ""
    ? Number(wifiCfg.channel)
    : null;
  const wifiBssidRaw = String(wifiCfg.bssid || "").trim();
  if (usesWifi && wifiSsidRaw.length > 32) {
    errors.push({
      code: "INVALID_WIFI_SSID",
      cs: "Wi-Fi SSID smí mít maximálně 32 znaků.",
      en: "Wi-Fi SSID must be at most 32 characters.",
    });
  }
  if (usesWifi && wifiChannelRaw !== null) {
    if (!Number.isInteger(wifiChannelRaw) || wifiChannelRaw < 1 || wifiChannelRaw > 14) {
      errors.push({
        code: "INVALID_WIFI_CHANNEL",
        cs: "Wi-Fi kanál musí být celé číslo mezi 1 a 14.",
        en: "Wi-Fi channel must be an integer between 1 and 14.",
      });
    }
  }
  if (usesWifi && wifiBssidRaw !== "" && !BSSID_RE.test(wifiBssidRaw)) {
    errors.push({
      code: "INVALID_WIFI_BSSID",
      cs: "Wi-Fi BSSID musí mít formát AA:BB:CC:DD:EE:FF.",
      en: "Wi-Fi BSSID must be in AA:BB:CC:DD:EE:FF format.",
    });
  }
  if (usesWifi && wifiHidden && wifiChannelRaw === null && wifiBssidRaw === "") {
    warnings.push({
      code: "WIFI_HIDDEN_NO_HINT",
      cs: "Skrytá Wi-Fi bez zadaného kanálu/BSSID: firmware provede směrovaný probe scan skrytých sítí (doporučeno vyplnit kanál nebo BSSID pro rychlejší připojení, zvláště u M5Stamp/ESP32).",
      en: "Hidden Wi-Fi without channel/BSSID hint: firmware will run a directed probe scan for the hidden SSID (setting channel or BSSID speeds up connection, especially on M5Stamp/ESP32).",
    });
  }

  const classification = classifyCombination(board, selectedSensors, selectedTransports);
  const effectiveTier = errors.length > 0 ? "unsupported" : classification.tier;

  return {
    valid: errors.length === 0,
    tier: effectiveTier,
    tierReason: classification.reason,
    powerSource,
    powerProfile: powerEval.profile.id,
    effectiveSleep: powerEval.effectiveSleep,
    boardPowerDoc: powerEval.boardPower?.docRef || null,
    errors,
    warnings,
    infos,
    resources: { ramKb: Math.round(ramCost * 10) / 10, ramPct, flashKb: Math.round(flashCost), flashPct },
  };
}

module.exports = { validateConfig };
