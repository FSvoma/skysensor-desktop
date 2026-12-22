/**
 * Modular Power & Thermal Profiles for SkySensor Firmware Builder.
 *
 * Profiles:
 *  - performance (Výkon)    : Full CPU clock, Wi-Fi always-on, board peripherals enabled.
 *  - balanced    (Vyvážený) : Default for weather modules. 80 MHz CPU (ESP32), Wi-Fi modem sleep,
 *                             documented shutdown of unused board peripherals (e.g. M5StickC AXP192 LCD/BL/5V).
 *  - low_power   (Úsporný)  : Minimum clock + sleep between measurements, respecting transport compatibility.
 *
 * Hardware peripheral power control is STRICTLY limited to boards with verified, documented schematics.
 */

const POWER_PROFILES = {
  performance: {
    id: "performance",
    name_cs: "Výkon",
    name_en: "Performance",
    desc_cs: "Plný takt CPU, Wi-Fi bez spánku, všechny periferie desky zapnuté. Vyšší vlastní ohřev.",
    desc_en: "Full CPU clock, Wi-Fi always active, board peripherals ON. Higher self-heating.",
    esp32CpuMhz: 240,
    wifiSleep: false,
    disableUnusedPeripherals: false,
    sleepMode: "none",
  },
  balanced: {
    id: "balanced",
    name_cs: "Vyvážený (výchozí)",
    name_en: "Balanced (Default)",
    desc_cs: "Snížený takt CPU (80 MHz), Wi-Fi modem sleep, bezpečné vypnutí nepoužívaných periferií (např. LCD/boost u M5StickC). Plná kompatibilita se všemi transporty.",
    desc_en: "Reduced CPU clock (80 MHz), Wi-Fi modem sleep, documented shutdown of unused peripherals (e.g. M5StickC LCD/boost). Full transport compatibility.",
    esp32CpuMhz: 80,
    wifiSleep: true,
    disableUnusedPeripherals: true,
    sleepMode: "modem",
  },
  low_power: {
    id: "low_power",
    name_cs: "Úsporný",
    name_en: "Low Power",
    desc_cs: "Minimální spotřeba a vlastní ohřev: vypnutí periferií + spánkový režim mezi měřeními (s ohledem na kompatibilitu transportů).",
    desc_en: "Minimum power & self-heating: peripheral shutdown + sleep between readings (transport-aware).",
    esp32CpuMhz: 80,
    wifiSleep: true,
    disableUnusedPeripherals: true,
    sleepMode: "sleep",
  },
};

// Strictly documented hardware-specific PMIC / peripheral power controls.
// Never guess registers for boards not listed here.
const DOCUMENTED_BOARD_POWER = {
  m5stickc_env2: {
    pmic: "AXP192",
    i2cSda: 21,
    i2cScl: 22,
    docRef: "M5StickC schematic + X-Powers AXP192 datasheet: reg 0x12 bit0=DCDC1(3V3 ESP32+HAT), bit2=LDO2(LCD BL), bit3=LDO3(LCD), bit6=EXTEN(5V boost); reg 0x90=GPIO0/Mic LDOIO0.",
    performanceCode: `  // M5StickC AXP192 (Performance): enable DCDC1(3V3) + LDO2(BL) + LDO3(LCD) + EXTEN(5V)
  Wire.begin(21, 22, 100000);
  {
    Wire.beginTransmission(0x34); Wire.write(0x12); Wire.endTransmission(false);
    uint8_t cur = (Wire.requestFrom(0x34, 1) == 1) ? Wire.read() : 0x01;
    uint8_t next = cur | 0x4D;
    Wire.beginTransmission(0x34); Wire.write(0x12); Wire.write(next); Wire.endTransmission();
  }`,
    reducedCode: `  // M5StickC AXP192 (Balanced/LowPower): keep DCDC1 (bit 0 = 3V3 ESP32+HAT) ON,
  // safely clear LDO2 (LCD BL, bit 2), LDO3 (LCD VDD, bit 3), EXTEN (5V boost, bit 6) via RMW.
  // Keep onboard mic LDOIO0 (reg 0x90) off (0x07).
  Wire.begin(21, 22, 100000);
  {
    Wire.beginTransmission(0x34); Wire.write(0x12); Wire.endTransmission(false);
    uint8_t cur = (Wire.requestFrom(0x34, 1) == 1) ? Wire.read() : 0x01;
    uint8_t next = (cur & ~(0x40 | 0x08 | 0x04)) | 0x01;
    Wire.beginTransmission(0x34); Wire.write(0x12); Wire.write(next); Wire.endTransmission();
    Wire.beginTransmission(0x34); Wire.write(0x90); Wire.write(0x07); Wire.endTransmission();
  }`,
  },
  m5stickc_plus: {
    pmic: "AXP192",
    i2cSda: 21,
    i2cScl: 22,
    docRef: "M5StickC Plus schematic: identical AXP192 rail mapping as M5StickC (DCDC1=3V3, LDO2=LCD BL, LDO3=LCD, EXTEN=5V).",
    performanceCode: `  Wire.begin(21, 22, 100000);
  {
    Wire.beginTransmission(0x34); Wire.write(0x12); Wire.endTransmission(false);
    uint8_t cur = (Wire.requestFrom(0x34, 1) == 1) ? Wire.read() : 0x01;
    Wire.beginTransmission(0x34); Wire.write(0x12); Wire.write(cur | 0x4D); Wire.endTransmission();
  }`,
    reducedCode: `  Wire.begin(21, 22, 100000);
  {
    Wire.beginTransmission(0x34); Wire.write(0x12); Wire.endTransmission(false);
    uint8_t cur = (Wire.requestFrom(0x34, 1) == 1) ? Wire.read() : 0x01;
    uint8_t next = (cur & ~(0x40 | 0x08 | 0x04)) | 0x01;
    Wire.beginTransmission(0x34); Wire.write(0x12); Wire.write(next); Wire.endTransmission();
    Wire.beginTransmission(0x34); Wire.write(0x90); Wire.write(0x07); Wire.endTransmission();
  }`,
  },
  m5stack_core2: {
    pmic: "AXP192",
    i2cSda: 21,
    i2cScl: 22,
    docRef: "M5Stack Core2 schematic: AXP192 DCDC1=3V3 ESP32, DCDC3=LCD Backlight (bit 1), EXTEN=5V boost (bit 6).",
    performanceCode: `  // M5Stack Core2 AXP192 (Performance): leave default rails active`,
    reducedCode: `  // M5Stack Core2 AXP192 (Balanced/LowPower): disable LCD Backlight (DCDC3 bit 1) and 5V boost (EXTEN bit 6), keep DCDC1 (bit 0) ON.
  Wire.begin(21, 22, 100000);
  {
    Wire.beginTransmission(0x34); Wire.write(0x12); Wire.endTransmission(false);
    uint8_t cur = (Wire.requestFrom(0x34, 1) == 1) ? Wire.read() : 0x01;
    uint8_t next = (cur & ~(0x40 | 0x02)) | 0x01;
    Wire.beginTransmission(0x34); Wire.write(0x12); Wire.write(next); Wire.endTransmission();
  }`,
  },
};

function normalizePowerSource(raw) {
  const val = String(raw || "").trim().toLowerCase();
  if (val === "battery") return "battery";
  if (val === "mains" || val === "usb") return "mains";
  return "mains";
}

function resolvePowerProfile(powerSource, explicitProfileId) {
  if (explicitProfileId && POWER_PROFILES[explicitProfileId]) {
    return explicitProfileId;
  }
  return normalizePowerSource(powerSource) === "battery" ? "low_power" : "balanced";
}

function getPowerProfile(profileId) {
  return POWER_PROFILES[profileId] || POWER_PROFILES.balanced;
}

/**
 * Evaluate transport + board compatibility for the chosen power profile.
 * Returns { warnings: [], effectiveSleep: "none"|"modem"|"light_sleep"|"deep_sleep" }
 */
function evaluatePowerCompatibility(profileId, board, transports, intervalSeconds) {
  const profile = getPowerProfile(profileId);
  const warnings = [];
  const tSet = new Set(transports || []);
  let effectiveSleep = profile.sleepMode;

  if (profile.id === "low_power") {
    if (tSet.has("ble")) {
      effectiveSleep = "light_sleep";
      warnings.push({
        code: "POWER_BLE_LIGHT_SLEEP",
        cs: "Úsporný profil s BLE: místo deep sleep se použije light sleep + krátké vysílací okno, aby BLE rámce zůstaly čitelné.",
        en: "Low Power with BLE: using light sleep + burst advertising instead of deep sleep so BLE frames remain discoverable.",
      });
    } else if (tSet.has("usb_uart")) {
      effectiveSleep = "modem";
      warnings.push({
        code: "POWER_USBUART_NO_DEEPSLEEP",
        cs: "Úsporný profil s USB-UART: deep sleep by odpojil sériovou linku USB, proto je omezen na úsporný běh bez odpojení USB.",
        en: "Low Power with USB-UART: deep sleep would disconnect USB serial, so sleep is downgraded to active low-power polling.",
      });
    } else if (board.family === "esp32") {
      effectiveSleep = "deep_sleep";
      if (tSet.has("mqtts") && Number(intervalSeconds) < 60) {
        warnings.push({
          code: "POWER_MQTTS_SHORT_INTERVAL",
          cs: "Úsporný profil s MQTTS a intervalem < 60 s vyžaduje při každém probuzení nový TLS handshake. Doporučeno ≥ 120 s nebo profil Vyvážený.",
          en: "Low Power with MQTTS and interval < 60s requires a full TLS handshake on each wake. Recommend >= 120s or Balanced profile.",
        });
      }
    } else if (board.family === "esp8266") {
      effectiveSleep = "deep_sleep";
      warnings.push({
        code: "POWER_ESP8266_D0_RST",
        cs: "ESP8266 deep sleep vyžaduje fyzické propojení pinu GPIO16 (D0) s RST pro probuzení.",
        en: "ESP8266 deep sleep requires a physical jumper from GPIO16 (D0) to RST for timer wake-up.",
      });
    } else {
      effectiveSleep = "modem";
    }
  }

  return { profile, effectiveSleep, warnings, boardPower: DOCUMENTED_BOARD_POWER[board.id] || null };
}

module.exports = {
  POWER_PROFILES,
  DOCUMENTED_BOARD_POWER,
  normalizePowerSource,
  resolvePowerProfile,
  getPowerProfile,
  evaluatePowerCompatibility,
};
