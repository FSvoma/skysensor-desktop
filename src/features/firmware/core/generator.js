const fs = require("fs");
const path = require("path");
const { boardsById, sensorsById, transportsById } = require("./catalog");
const { validateConfig } = require("./validator");
const { GTS_ROOT_R4_PEM, ISRG_ROOT_CA_PEM } = require("./ca_bundle");
const { generateDriversHeader } = require("./drivers");
const { evaluatePowerCompatibility, normalizePowerSource, resolvePowerProfile } = require("./power_profiles");

function parseMacBytes(macStr) {
  const clean = String(macStr || "").trim();
  if (!/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(clean)) return null;
  return `{${clean.split(/[:-]/).map((h) => `0x${h.toUpperCase()}`).join(", ")}}`;
}

function cEscape(str) {
  return String(str ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, " ");
}

function resolveBoard(cfg) {
  return boardsById[cfg.boardId] || cfg.customBoard || null;
}

function buildPlatformioIni(board, sensorList, transportList) {
  const libs = new Set();
  for (const s of sensorList) {
    const meta = sensorsById[s.id] || s.customMeta;
    for (const dep of meta?.libDeps || []) libs.add(dep);
  }
  for (const tid of transportList) {
    for (const dep of transportsById[tid]?.libDeps || []) libs.add(dep);
  }

  const lines = [
    `; SkySensor Firmware Builder — Generated PlatformIO Configuration`,
    `; Board: ${board.name} (${board.mcu})`,
    `; Generated without embedded secrets — supply credentials in include/skysensor_credentials.h`,
    ``,
    `[env:skysensor_node]`,
    `platform = ${board.pioPlatform}`,
    `board = ${board.pioBoard}`,
    `framework = arduino`,
  ];
  if (board.pioExtra) lines.push(board.pioExtra);
  if (board.partitions) lines.push(`board_build.partitions = ${board.partitions}`);
  lines.push(`monitor_speed = ${board.monitorSpeed || 115200}`);
  if (board.uploadSpeed) lines.push(`upload_speed = ${board.uploadSpeed}`);
  if (libs.size > 0) {
    lines.push(`lib_deps =`);
    for (const dep of libs) lines.push(`    ${dep}`);
  }
  lines.push(`build_flags =`);
  lines.push(`    -Iinclude`);
  return lines.join("\n") + "\n";
}

function buildConfigHeader(cfg, board) {
  const nodeId = cEscape(cfg.nodeId);
  const displayName = cEscape(cfg.displayName || cfg.nodeId);
  const intervalMs = Math.max(5, Number(cfg.intervalSeconds) || 60) * 1000;
  const diagIntervalMs = Math.max(30, Number(cfg.diagIntervalSeconds) || 300) * 1000;
  const httpsBurstMs = Math.max(30, Number(cfg.httpsBurstSeconds) || 60) * 1000;
  const fwRev = Math.min(15, Math.max(1, Number(cfg.fwRev) || 1));
  const keyVersion = Math.max(1, Number(cfg.keyVersion) || 1);
  const i2cSda = cfg.i2cPins?.sda ?? board.defaultI2c?.sda ?? 21;
  const i2cScl = cfg.i2cPins?.scl ?? board.defaultI2c?.scl ?? 22;
  const uartBaud = Math.max(9600, Math.min(2000000, Number(cfg.uartBaud) || Number(board.monitorSpeed) || 115200));
  const loraSs = cfg.loraPins?.ss ?? 5;
  const loraRst = cfg.loraPins?.rst ?? 14;
  const loraDio0 = cfg.loraPins?.dio0 ?? 2;
  const apiUrl = cEscape(cfg.endpoints?.apiUrl || "https://skysensor.me/api/telemetrie");
  const lanApiUrl = cEscape(cfg.endpoints?.lanApiUrl || "https://rpi-01.lan.skysensor.me:8445/api/telemetrie");
  const gatewayApUrl = cEscape(cfg.endpoints?.gatewayApUrl || "http://192.168.4.1/data");
  const mqttsHost = cEscape(cfg.endpoints?.mqttsHost || "rpi-01.lan.skysensor.me");
  const mqttsPort = Math.max(1, Math.min(65535, Number(cfg.endpoints?.mqttsPort) || 8883));
  const gatewayMacExpr = parseMacBytes(cfg.endpoints?.gatewayMac) || `{0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF}`;
  const powerSource = normalizePowerSource(cfg.powerSource);
  const wifiHidden = cfg.wifi?.hidden ? 1 : 0;
  const wifiChannelRaw = Number(cfg.wifi?.channel);
  const wifiChannel = Number.isInteger(wifiChannelRaw) && wifiChannelRaw >= 1 && wifiChannelRaw <= 14 ? wifiChannelRaw : 0;
  const wifiBssidParsed = parseMacBytes(cfg.wifi?.bssid);
  const wifiHasBssid = wifiBssidParsed ? 1 : 0;
  const wifiBssidExpr = wifiBssidParsed || `{0x00, 0x00, 0x00, 0x00, 0x00, 0x00}`;

  return `#pragma once
// SkySensor Node Configuration — Safe template (NO production secrets)
// Place real Wi-Fi / API / HMAC / MQTTS credentials in include/skysensor_credentials.h
// (ignored by .gitignore).

#if defined(__has_include)
  #if __has_include("skysensor_credentials.h")
    #include "skysensor_credentials.h"
  #endif
#endif

#ifndef SKY_NODE_ID
  #define SKY_NODE_ID "${nodeId}"
#endif

#ifndef SKY_NODE_NAME
  #define SKY_NODE_NAME "${displayName}"
#endif

#ifndef SKY_INTERVAL_MS
  #define SKY_INTERVAL_MS ${intervalMs}UL
#endif

#ifndef SKY_DIAG_INTERVAL_MS
  #define SKY_DIAG_INTERVAL_MS ${diagIntervalMs}UL
#endif

#ifndef SKY_HTTPS_BURST_MS
  #define SKY_HTTPS_BURST_MS ${httpsBurstMs}UL
#endif

#ifndef SKY_FW_REV
  #define SKY_FW_REV ${fwRev}
#endif

#ifndef SKY_KEY_VERSION
  #define SKY_KEY_VERSION ${keyVersion}
#endif

#ifndef SKY_I2C_SDA
  #define SKY_I2C_SDA ${i2cSda}
#endif

#ifndef SKY_I2C_SCL
  #define SKY_I2C_SCL ${i2cScl}
#endif

#ifndef SKY_UART_BAUD
  #define SKY_UART_BAUD ${uartBaud}
#endif

#ifndef SKY_LORA_SS
  #define SKY_LORA_SS ${loraSs}
#endif

#ifndef SKY_LORA_RST
  #define SKY_LORA_RST ${loraRst}
#endif

#ifndef SKY_LORA_DIO0
  #define SKY_LORA_DIO0 ${loraDio0}
#endif

#ifndef SKY_WIFI_SSID
  #define SKY_WIFI_SSID "YOUR_WIFI_SSID"
#endif

#ifndef SKY_WIFI_PASS
  #define SKY_WIFI_PASS "YOUR_WIFI_PASSWORD"
#endif

#ifndef SKY_WIFI_HIDDEN
  #define SKY_WIFI_HIDDEN ${wifiHidden}
#endif

#ifndef SKY_WIFI_CHANNEL
  #define SKY_WIFI_CHANNEL ${wifiChannel}
#endif

#ifndef SKY_WIFI_HAS_BSSID
  #define SKY_WIFI_HAS_BSSID ${wifiHasBssid}
#endif

#ifndef SKY_WIFI_BSSID
  #define SKY_WIFI_BSSID ${wifiBssidExpr}
#endif

#ifndef SKY_POWER_SOURCE
  #define SKY_POWER_SOURCE "${powerSource}"
#endif

#ifndef SKY_API_URL
  #define SKY_API_URL "${apiUrl}"
#endif

#ifndef SKY_LAN_API_URL
  #define SKY_LAN_API_URL "${lanApiUrl}"
#endif

#ifndef SKY_GATEWAY_AP_URL
  #define SKY_GATEWAY_AP_URL "${gatewayApUrl}"
#endif

#ifndef SKY_API_KEY
  #define SKY_API_KEY "YOUR_PER_DEVICE_API_KEY"
#endif

#ifndef SKY_HMAC_KEY
  #define SKY_HMAC_KEY "YOUR_PER_DEVICE_HMAC_HEX_KEY"
#endif

#ifndef SKY_MQTTS_HOST
  #define SKY_MQTTS_HOST "${mqttsHost}"
#endif

#ifndef SKY_MQTTS_PORT
  #define SKY_MQTTS_PORT ${mqttsPort}
#endif

#ifndef SKY_MQTTS_USER
  #define SKY_MQTTS_USER "YOUR_MQTTS_USERNAME"
#endif

#ifndef SKY_MQTTS_PASS
  #define SKY_MQTTS_PASS "YOUR_MQTTS_PASSWORD"
#endif

#ifndef SKY_GATEWAY_MAC
  #define SKY_GATEWAY_MAC ${gatewayMacExpr}
#endif
`;
}

function buildCaCertsHeader() {
  return `#pragma once
// Public WebPKI Root CA Certificates (non-secret)
#include <Arduino.h>

static const char SKY_GTS_ROOT_R4_PEM[] PROGMEM = R"PEM(
${GTS_ROOT_R4_PEM}
)PEM";

static const char SKY_ISRG_ROOT_CA_PEM[] PROGMEM = R"PEM(
${ISRG_ROOT_CA_PEM}
)PEM";
`;
}

function buildCryptoHeader(family) {
  if (family === "esp32") {
    return `#pragma once
#include <Arduino.h>
#include <mbedtls/md.h>

namespace ss_crypto {
inline uint8_t hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return 0;
}
inline size_t decodeHexKey(const char *keyStr, uint8_t *out, size_t maxLen) {
  size_t slen = strlen(keyStr);
  if (slen >= 2 && (slen % 2) == 0 && (slen / 2) <= maxLen) {
    bool allHex = true;
    for (size_t i = 0; i < slen; i++) {
      char c = keyStr[i];
      if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) { allHex = false; break; }
    }
    if (allHex) {
      for (size_t i = 0; i < slen / 2; i++) {
        out[i] = (hexVal(keyStr[2 * i]) << 4) | hexVal(keyStr[2 * i + 1]);
      }
      return slen / 2;
    }
  }
  size_t n = slen < maxLen ? slen : maxLen;
  memcpy(out, keyStr, n);
  return n;
}
inline String hmacSha256Hex(const char *keyStr, const String &msg, size_t hexChars = 32) {
  uint8_t keyBuf[64];
  size_t keyLen = decodeHexKey(keyStr, keyBuf, sizeof(keyBuf));
  uint8_t digest[32];
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1);
  mbedtls_md_hmac_starts(&ctx, keyBuf, keyLen);
  mbedtls_md_hmac_update(&ctx, (const uint8_t *)msg.c_str(), msg.length());
  mbedtls_md_hmac_finish(&ctx, digest);
  mbedtls_md_free(&ctx);
  static const char HEXC[] = "0123456789abcdef";
  String out; out.reserve(hexChars);
  for (size_t i = 0; i < 32 && out.length() < hexChars; i++) {
    out += HEXC[(digest[i] >> 4) & 0x0F];
    if (out.length() < hexChars) out += HEXC[digest[i] & 0x0F];
  }
  return out;
}
} // namespace ss_crypto
`;
  }
  if (family === "esp8266") {
    return `#pragma once
#include <Arduino.h>
#include <bearssl/bearssl_hmac.h>

namespace ss_crypto {
inline uint8_t hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return 0;
}
inline size_t decodeHexKey(const char *keyStr, uint8_t *out, size_t maxLen) {
  size_t slen = strlen(keyStr);
  if (slen >= 2 && (slen % 2) == 0 && (slen / 2) <= maxLen) {
    bool allHex = true;
    for (size_t i = 0; i < slen; i++) {
      char c = keyStr[i];
      if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) { allHex = false; break; }
    }
    if (allHex) {
      for (size_t i = 0; i < slen / 2; i++) {
        out[i] = (hexVal(keyStr[2 * i]) << 4) | hexVal(keyStr[2 * i + 1]);
      }
      return slen / 2;
    }
  }
  size_t n = slen < maxLen ? slen : maxLen;
  memcpy(out, keyStr, n);
  return n;
}
inline String hmacSha256Hex(const char *keyStr, const String &msg, size_t hexChars = 32) {
  uint8_t keyBuf[64];
  size_t keyLen = decodeHexKey(keyStr, keyBuf, sizeof(keyBuf));
  uint8_t digest[32];
  br_hmac_key_context kc;
  br_hmac_context ctx;
  br_hmac_key_init(&kc, &br_sha256_vtable, keyBuf, keyLen);
  br_hmac_init(&ctx, &kc, 0);
  br_hmac_update(&ctx, msg.c_str(), msg.length());
  br_hmac_out(&ctx, digest);
  static const char HEXC[] = "0123456789abcdef";
  String out; out.reserve(hexChars);
  for (size_t i = 0; i < 32 && out.length() < hexChars; i++) {
    out += HEXC[(digest[i] >> 4) & 0x0F];
    if (out.length() < hexChars) out += HEXC[digest[i] & 0x0F];
  }
  return out;
}
} // namespace ss_crypto
`;
  }
  // Portable minimal SHA-256 + HMAC-SHA256 for AVR / STM32 / RP2040 / SAMD / Renesas
  return `#pragma once
#include <Arduino.h>

namespace ss_crypto {
inline uint8_t hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return 0;
}
inline uint32_t rotr32(uint32_t x, uint8_t n) { return (x >> n) | (x << (32 - n)); }
inline void sha256(const uint8_t *data, size_t len, uint8_t out[32]) {
  static const uint32_t K[64] = {
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  };
  uint32_t H[8] = {0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19};
  size_t total = ((len + 9 + 63) / 64) * 64;
  uint8_t blk[64];
  for (size_t off = 0; off < total; off += 64) {
    memset(blk, 0, 64);
    for (size_t i = 0; i < 64; i++) {
      size_t idx = off + i;
      if (idx < len) blk[i] = data[idx];
      else if (idx == len) blk[i] = 0x80;
    }
    if (off + 64 == total) {
      uint64_t bits = (uint64_t)len * 8ULL;
      for (int i = 0; i < 8; i++) blk[63 - i] = (uint8_t)(bits >> (8 * i));
    }
    uint32_t w[64];
    for (int i = 0; i < 16; i++) w[i] = ((uint32_t)blk[4*i]<<24)|((uint32_t)blk[4*i+1]<<16)|((uint32_t)blk[4*i+2]<<8)|blk[4*i+3];
    for (int i = 16; i < 64; i++) {
      uint32_t s0 = rotr32(w[i-15],7)^rotr32(w[i-15],18)^(w[i-15]>>3);
      uint32_t s1 = rotr32(w[i-2],17)^rotr32(w[i-2],19)^(w[i-2]>>10);
      w[i] = w[i-16] + s0 + w[i-7] + s1;
    }
    uint32_t a=H[0],b=H[1],c=H[2],d=H[3],e=H[4],f=H[5],g=H[6],h=H[7];
    for (int i = 0; i < 64; i++) {
      uint32_t S1=rotr32(e,6)^rotr32(e,11)^rotr32(e,25);
      uint32_t ch=(e&f)^((~e)&g);
      uint32_t t1=h+S1+ch+K[i]+w[i];
      uint32_t S0=rotr32(a,2)^rotr32(a,13)^rotr32(a,22);
      uint32_t maj=(a&b)^(a&c)^(b&c);
      uint32_t t2=S0+maj;
      h=g; g=f; f=e; e=d+t1; d=c; c=b; b=a; a=t1+t2;
    }
    H[0]+=a; H[1]+=b; H[2]+=c; H[3]+=d; H[4]+=e; H[5]+=f; H[6]+=g; H[7]+=h;
  }
  for (int i = 0; i < 8; i++) {
    out[4*i]=(H[i]>>24)&0xFF; out[4*i+1]=(H[i]>>16)&0xFF; out[4*i+2]=(H[i]>>8)&0xFF; out[4*i+3]=H[i]&0xFF;
  }
}
inline String hmacSha256Hex(const char *keyStr, const String &msg, size_t hexChars = 32) {
  uint8_t kpad[64]; memset(kpad, 0, 64);
  size_t klen = strlen(keyStr);
  if (klen > 64) sha256((const uint8_t *)keyStr, klen, kpad);
  else memcpy(kpad, keyStr, klen);
  size_t mlen = msg.length();
  uint8_t *ibuf = (uint8_t *)malloc(64 + mlen);
  for (int i = 0; i < 64; i++) ibuf[i] = kpad[i] ^ 0x36;
  memcpy(ibuf + 64, msg.c_str(), mlen);
  uint8_t ihash[32]; sha256(ibuf, 64 + mlen, ihash); free(ibuf);
  uint8_t obuf[96];
  for (int i = 0; i < 64; i++) obuf[i] = kpad[i] ^ 0x5c;
  memcpy(obuf + 64, ihash, 32);
  uint8_t digest[32]; sha256(obuf, 96, digest);
  static const char HEXC[] = "0123456789abcdef";
  String out;
  for (size_t i = 0; i < 32 && out.length() < hexChars; i++) {
    out += HEXC[(digest[i] >> 4) & 0x0F];
    if (out.length() < hexChars) out += HEXC[digest[i] & 0x0F];
  }
  return out;
}
} // namespace ss_crypto
`;
}

function buildMainCpp(cfg, board) {
  const isEsp32 = board.family === "esp32";
  const isEsp8266 = board.family === "esp8266";
  const tSet = new Set(cfg.transports);
  const useWifi = cfg.transports.some((t) => transportsById[t]?.requiresWifi);
  const useBle = tSet.has("ble") && isEsp32;
  const useCloudHttps = tSet.has("cloudflare_https");
  const useLanHttps = tSet.has("lan_https");
  const useGatewayAp = tSet.has("gateway_ap");
  const useHttps = useCloudHttps || useLanHttps;
  const useMqtts = tSet.has("mqtts");
  const useEspNow = tSet.has("esp_now") && (isEsp32 || isEsp8266);
  const useUsb = tSet.has("usb_uart");
  const useLora = tSet.has("lora");

  const powerSource = normalizePowerSource(cfg.powerSource);
  const resolvedPowerProfile = resolvePowerProfile(powerSource, cfg.powerProfile);
  const powerEval = evaluatePowerCompatibility(resolvedPowerProfile, board, cfg.transports, cfg.intervalSeconds);
  const powerProfile = powerEval.profile;
  const effectiveSleep = powerEval.effectiveSleep;
  const boardPower = powerEval.boardPower;

  const hasAxp192 = boardPower?.pmic === "AXP192";
  const includes = [
    `#include <Arduino.h>`,
    isEsp32 ? `#include <esp_task_wdt.h>` : ``,
    useBle ? `#include <BLEDevice.h>\n#include <BLEAdvertising.h>` : ``,
    isEsp32 && (effectiveSleep === "light_sleep" || effectiveSleep === "deep_sleep") ? `#include <esp_sleep.h>` : ``,
    `#include "skysensor_config.h"`,
    `#include "skysensor_sensors.h"`,
    (useBle || useEspNow || useUsb || useLora || useGatewayAp) ? `#include "skysensor_crypto.h"` : ``,
    (useHttps || useMqtts) ? `#include "skysensor_ca_certs.h"` : ``,
    useWifi && isEsp32 ? `#include <WiFi.h>\n#include <esp_wifi.h>\n#include <ESPmDNS.h>\n#include <WiFiClientSecure.h>\n#include <time.h>` : ``,
    useWifi && isEsp8266 ? `#include <ESP8266WiFi.h>\n#include <WiFiClientSecureBearSSL.h>\n#include <time.h>` : ``,
    useWifi && !isEsp32 && !isEsp8266 ? `#include <WiFi.h>\n#include <WiFiClientSecure.h>` : ``,
    (useHttps || useGatewayAp) && isEsp32 ? `#include <HTTPClient.h>` : ``,
    (useHttps || useGatewayAp) && isEsp8266 ? `#include <ESP8266HTTPClient.h>` : ``,
    useMqtts ? `#include <PubSubClient.h>` : ``,
    isEsp32 ? `#include <Preferences.h>` : ``,
    useEspNow && isEsp32 ? `#include <esp_now.h>\n#include <esp_wifi.h>\n#include <WiFi.h>` : ``,
    useEspNow && isEsp8266 ? `#include <ESP8266WiFi.h>\nextern "C" {\n  #include <espnow.h>\n}` : ``,
    useLora ? `#include <SPI.h>\n#include <LoRa.h>` : ``,
    boardPower ? `#include <Wire.h>` : ``,
  ].filter(Boolean);

  let body = `${includes.join("\n")}

// Shared per-sample identity (boot epoch + sequence) for cross-transport deduplication
static uint32_t g_bootEpoch = 1;
static uint16_t g_sampleSeq = 0;
static uint16_t g_diagSeq = 0;
static uint32_t g_lastSampleMs = 0;
static uint32_t g_lastDiagMs = 0;
static uint32_t g_lastHttpsMs = 0;
static uint32_t g_lastHealthMs = 0;
${useBle ? `static BLEAdvertising *g_pAdv = nullptr;` : ``}

static inline void skyWdtFeed() {
${isEsp32 ? `  esp_task_wdt_reset();` : isEsp8266 ? `  ESP.wdtFeed();\n  yield();` : `  yield();`}
}

static void skyDelayWdt(uint32_t ms) {
  uint32_t t0 = millis();
  while (millis() - t0 < ms) {
    skyWdtFeed();
    delay(25);
  }
}
`;

  if (hasAxp192) {
    body += `
// AXP192 PMIC diagnostic telemetry (I2C addr 0x34 on internal Wire bus)
struct SkyDiagInfo {
  uint16_t v_mv;
  uint8_t batt_pct;
  uint8_t flags; // bit0=usb_vbus, bit1=charging, bit2=pmic_valid, bit3=low_batt, bits4..7=fw_rev
  uint16_t uptime_min;
};

static uint8_t skyAxpRead8(uint8_t reg, bool *ok = nullptr) {
  Wire.beginTransmission(0x34);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) { if (ok) *ok = false; return 0; }
  if (Wire.requestFrom(0x34, 1) != 1) { if (ok) *ok = false; return 0; }
  if (ok) *ok = true;
  return Wire.read();
}

static uint16_t skyAxpRead12(uint8_t regH, bool *ok = nullptr) {
  Wire.beginTransmission(0x34);
  Wire.write(regH);
  if (Wire.endTransmission(false) != 0) { if (ok) *ok = false; return 0; }
  if (Wire.requestFrom(0x34, 2) != 2) { if (ok) *ok = false; return 0; }
  uint8_t h = Wire.read();
  uint8_t l = Wire.read();
  if (ok) *ok = true;
  return ((uint16_t)h << 4) | (l & 0x0F);
}

static void skyEnableAxpAdc() {
  Wire.beginTransmission(0x34);
  Wire.write(0x82);
  Wire.write(0xFF);
  Wire.endTransmission();
}

static SkyDiagInfo skyCollectDiag() {
  SkyDiagInfo d = { 0xFFFF, 255, (uint8_t)((SKY_FW_REV & 0x0F) << 4), (uint16_t)((millis() / 60000UL) & 0xFFFF) };
  bool ok0 = false, ok1 = false, okV = false;
  uint8_t pwrSt = skyAxpRead8(0x00, &ok0);
  uint8_t chgSt = skyAxpRead8(0x01, &ok1);
  uint16_t rawV = skyAxpRead12(0x78, &okV);
  if (ok0 && ok1 && okV) {
    uint16_t mv = (uint16_t)roundf(rawV * 1.1f);
    if (mv >= 2000 && mv <= 6000) {
      d.v_mv = mv;
      // LiPo 1S calibrated percentage approximation (3300 mV = 0%, 4200 mV = 100%)
      int pct = (int)roundf(((float)mv - 3300.0f) * 100.0f / 900.0f);
      if (pct < 0) pct = 0;
      if (pct > 100) pct = 100;
      d.batt_pct = (uint8_t)pct;
      if (pct < 20) d.flags |= 0x08;
    }
    if (pwrSt & 0x20) d.flags |= 0x01; // VBUS present (USB power)
    if (chgSt & 0x40) d.flags |= 0x02; // Battery charging
    d.flags |= 0x04;                   // PMIC valid
  }
  return d;
}
`;
  } else if (useBle) {
    body += `
struct SkyDiagInfo {
  uint16_t v_mv;
  uint8_t batt_pct;
  uint8_t flags;
  uint16_t uptime_min;
};

static SkyDiagInfo skyCollectDiag() {
  SkyDiagInfo d = { 0xFFFF, 255, (uint8_t)(((SKY_FW_REV & 0x0F) << 4) | 0x01), (uint16_t)((millis() / 60000UL) & 0xFFFF) };
  return d;
}
`;
  }

  body += `
static bool initBootEpoch() {
${isEsp32 ? `  Preferences prefs;
  if (!prefs.begin("ssble", false)) { g_bootEpoch = (uint32_t)esp_random(); return true; }
  uint32_t prev = prefs.getUInt("epoch", 0);
  if (prev == UINT32_MAX) { prefs.end(); return false; }
  g_bootEpoch = prev + 1;
  size_t w = prefs.putUInt("epoch", g_bootEpoch);
  prefs.end();
  return w == sizeof(g_bootEpoch);` : isEsp8266 ? `  g_bootEpoch = (uint32_t)(ESP.random() | 1UL);
  return true;` : `  g_bootEpoch = (uint32_t)(millis() ^ 0x5353UL);
  return true;`}
}

static String buildJsonPayload(const SkySample &s, uint32_t bootEpoch, uint16_t seq, int rssi) {
  String js = "{\\"id\\":\\"" SKY_NODE_ID "\\",\\"typ\\":\\"DATA\\",\\"name\\":\\"" SKY_NODE_NAME "\\"";
  js += ",\\"boot\\":" + String((unsigned long)bootEpoch);
  js += ",\\"seq\\":" + String((unsigned)seq);
  if (s.hasT) js += ",\\"t\\":" + String(s.t, 2);
  if (s.hasH) js += ",\\"h\\":" + String(s.h, 2);
  if (s.hasP) js += ",\\"p\\":" + String(s.p, 2);
  if (s.hasW) js += ",\\"w\\":" + String(s.w, 2);
  if (s.hasWd) js += ",\\"wd\\":" + String(s.wd, 1);
  if (s.hasR) js += ",\\"r\\":" + String(s.r, 2);
  if (s.hasUv) js += ",\\"uv\\":" + String(s.uv, 2);
  if (s.hasSol) js += ",\\"sol\\":" + String(s.sol, 1);
  if (s.hasLux) js += ",\\"lux\\":" + String(s.lux, 1);
  if (s.hasSm) js += ",\\"sm\\":" + String(s.sm, 1);
  if (s.hasV) js += ",\\"v\\":" + String(s.v, 2);
  if (s.hasCo2) js += ",\\"co2\\":" + String(s.co2, 0);
  if (s.hasTvoc) js += ",\\"tvoc\\":" + String(s.tvoc, 0);
  if (s.hasIaq) js += ",\\"iaq\\":" + String(s.iaq, 1);
  if (s.hasPm1) js += ",\\"pm1\\":" + String(s.pm1, 1);
  if (s.hasPm25) js += ",\\"pm25\\":" + String(s.pm25, 1);
  if (s.hasPm10) js += ",\\"pm10\\":" + String(s.pm10, 1);
  if (s.hasDist) js += ",\\"dist_cm\\":" + String(s.dist_cm, 1);
  if (s.hasMotion) js += ",\\"motion\\":" + String(s.motion);
  if (s.hasAccel) js += ",\\"accel_g\\":" + String(s.accel_g, 2);
  if (s.hasCurrent) js += ",\\"current_a\\":" + String(s.current_a, 3);
  if (s.hasPower) js += ",\\"power_w\\":" + String(s.power_w, 2);
  if (s.hasEnergy) js += ",\\"energy_kwh\\":" + String(s.energy_kwh, 3);
  if (s.hasPh) js += ",\\"ph\\":" + String(s.ph, 2);
  if (s.hasEc) js += ",\\"ec_us\\":" + String(s.ec_us, 1);
  if (s.hasFlow) js += ",\\"flow_lpm\\":" + String(s.flow_lpm, 2);
  if (s.hasWaterLvl) js += ",\\"water_lvl\\":" + String(s.water_lvl, 1);
  if (s.hasGps) { js += ",\\"lat\\":" + String(s.lat, 6); js += ",\\"lon\\":" + String(s.lon, 6); }
  if (s.hasPulses) js += ",\\"pulses\\":" + String((unsigned long)s.pulses);
  if (s.hasState) js += ",\\"state\\":" + String(s.state);
  if (s.hasCustom) js += ",\\"custom_val\\":" + String(s.custom_val, 2);
  if (rssi != 0) js += ",\\"rssi\\":" + String(rssi);
  js += "}";
  return js;
}
`;

  if (useWifi) {
    const hasLocalFallback = Boolean(useEspNow || useBle || useUsb || useLora);
    const wifiConnectTimeoutMs = 12000;
    body += `
static bool g_mdnsOk = false;
${useEspNow && isEsp32 ? `static bool g_espNowReady = false;\n` : ``}static uint32_t g_wifiRetryAfterMs = 0;
static uint32_t g_wifiBackoffMs = 15000UL;
static bool g_wifiHadConnection = false;

static const char *skyWifiStatusLabel(wl_status_t st) {
  switch (st) {
    case WL_CONNECTED: return "CONNECTED";
    case WL_NO_SSID_AVAIL: return "SSID_NOT_FOUND";
    case WL_CONNECT_FAILED: return "AUTH_OR_CONNECT_FAILED";
    case WL_CONNECTION_LOST: return "CONNECTION_LOST";
    case WL_DISCONNECTED: return "DISCONNECTED";
    default: return "UNKNOWN";
  }
}

static bool skyWaitWifiConnected(uint32_t timeoutMs) {
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && (millis() - t0) < timeoutMs) {
    skyWdtFeed();
    delay(150);
  }
  return WiFi.status() == WL_CONNECTED;
}

${isEsp32 ? `// Directed probe-request scan for hidden SSIDs (works on ESP32, ESP32-C3, ESP32-S3).
// Unlike undirected WiFi.scanNetworks(false, true), this sends a probe with the exact SSID.
static bool skyFindHiddenAp(int32_t &outChannel, uint8_t outBssid[6]) {
  wifi_scan_config_t scanCfg = {};
  scanCfg.ssid = (uint8_t *)SKY_WIFI_SSID;
  scanCfg.bssid = nullptr;
  scanCfg.channel = 0;
  scanCfg.show_hidden = true;
  scanCfg.scan_type = WIFI_SCAN_TYPE_ACTIVE;
  scanCfg.scan_time.active.min = 80;
  scanCfg.scan_time.active.max = 200;
  if (esp_wifi_scan_start(&scanCfg, true) != ESP_OK) return false;
  uint16_t apCount = 0;
  if (esp_wifi_scan_get_ap_num(&apCount) != ESP_OK || apCount == 0) {
    esp_wifi_clear_ap_list();
    return false;
  }
  wifi_ap_record_t best = {};
  uint16_t toRead = apCount > 8 ? 8 : apCount;
  wifi_ap_record_t recs[8];
  bool found = false;
  if (esp_wifi_scan_get_ap_records(&toRead, recs) == ESP_OK) {
    for (uint16_t i = 0; i < toRead; i++) {
      if (strcmp((const char *)recs[i].ssid, SKY_WIFI_SSID) == 0) {
        if (!found || recs[i].rssi > best.rssi) {
          best = recs[i];
          found = true;
        }
      }
    }
  }
  esp_wifi_clear_ap_list();
  if (found) {
    outChannel = best.primary;
    memcpy(outBssid, best.bssid, 6);
  }
  return found;
}
` : ``}
static bool ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) {
    g_wifiBackoffMs = 15000UL;
    g_wifiRetryAfterMs = 0;
    g_wifiHadConnection = true;
    return true;
  }
  uint32_t now = millis();
  if (g_wifiRetryAfterMs != 0 && (int32_t)(now - g_wifiRetryAfterMs) < 0) {
    // Non-blocking cooldown: do not stall BLE/ESP-NOW/USB measurement cadence during Wi-Fi outage
    return false;
  }
  if (g_wifiHadConnection) {
    Serial.println("[WiFi] Connection lost — reconnecting...");
  }
${isEsp32 ? `  ${useEspNow ? `if (g_espNowReady) { esp_now_deinit(); g_espNowReady = false; }\n  ` : ``}WiFi.mode(WIFI_STA);
  WiFi.disconnect(false);
  skyDelayWdt(100);
  WiFi.setAutoReconnect(false);
  WiFi.setSleep(false);
  WiFi.setScanMethod(WIFI_ALL_CHANNEL_SCAN);
  WiFi.setSortMethod(WIFI_CONNECT_AP_BY_SIGNAL);
` : isEsp8266 ? `  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.setSleepMode(WIFI_NONE_SLEEP);
` : ``}  const char *wifiPass = (SKY_WIFI_PASS[0] != '\\0') ? SKY_WIFI_PASS : nullptr;
  bool connected = false;
#if SKY_WIFI_HAS_BSSID
  {
    const uint8_t skyWifiBssid[6] = SKY_WIFI_BSSID;
    WiFi.begin(SKY_WIFI_SSID, wifiPass, SKY_WIFI_CHANNEL, skyWifiBssid, true);
    connected = skyWaitWifiConnected(${wifiConnectTimeoutMs});
  }
#elif SKY_WIFI_CHANNEL > 0
  WiFi.begin(SKY_WIFI_SSID, wifiPass, SKY_WIFI_CHANNEL${isEsp32 || isEsp8266 ? `, nullptr, true` : ``});
  connected = skyWaitWifiConnected(${wifiConnectTimeoutMs});
#else
  WiFi.begin(SKY_WIFI_SSID, wifiPass${isEsp32 || isEsp8266 ? `, 0, nullptr, true` : ``});
  connected = skyWaitWifiConnected(${wifiConnectTimeoutMs});
#endif
#if SKY_WIFI_HIDDEN
${isEsp32 ? `  // If hinted channel/BSSID or initial join failed, run directed hidden-SSID probe scan & fallback
  if (!connected) {
    Serial.println("[WiFi] Hidden AP not reached on initial attempt — running directed probe scan...");
    WiFi.disconnect(false);
    skyDelayWdt(120);
    int32_t foundCh = 0;
    uint8_t foundBssid[6] = {0};
    if (skyFindHiddenAp(foundCh, foundBssid)) {
      Serial.printf("[WiFi] Found hidden AP ch=%ld bssid=%02X:%02X:%02X:%02X:%02X:%02X\\n",
                    (long)foundCh, foundBssid[0], foundBssid[1], foundBssid[2],
                    foundBssid[3], foundBssid[4], foundBssid[5]);
      WiFi.begin(SKY_WIFI_SSID, wifiPass, foundCh, foundBssid, true);
      connected = skyWaitWifiConnected(${wifiConnectTimeoutMs});
    } else {
      Serial.println("[WiFi] Hidden SSID probe returned no match — trying full-channel STA join");
      WiFi.begin(SKY_WIFI_SSID, wifiPass, 0, nullptr, true);
      connected = skyWaitWifiConnected(8000);
    }
  }` : isEsp8266 ? `  if (!connected) {
    WiFi.disconnect();
    WiFi.begin(SKY_WIFI_SSID, wifiPass, 0, nullptr, true);
    connected = skyWaitWifiConnected(${wifiConnectTimeoutMs});
  }` : ``}
#endif
  if (connected && WiFi.status() == WL_CONNECTED) {
${isEsp32 && powerProfile.wifiSleep ? `    WiFi.setSleep(true);\n    esp_wifi_set_ps(WIFI_PS_MAX_MODEM);\n` : ``}    g_wifiBackoffMs = 15000UL;
    g_wifiRetryAfterMs = 0;
    g_wifiHadConnection = true;
    skyDelayWdt(250);
    Serial.printf("[WiFi] Connected IP=%s ch=%d rssi=%d\\n", WiFi.localIP().toString().c_str(), (int)WiFi.channel(), (int)WiFi.RSSI());
${isEsp32 ? `    if (!g_mdnsOk) g_mdnsOk = MDNS.begin(SKY_NODE_ID);` : ``}
    return true;
  }
  wl_status_t st = WiFi.status();
${isEsp32 && hasLocalFallback ? `  // Stop background STA channel scanning immediately so ESP-NOW stays locked on Channel 1
  WiFi.disconnect(false);
  esp_wifi_disconnect();
` : isEsp32 ? `  WiFi.disconnect(false);
` : ``}  g_wifiRetryAfterMs = millis() + g_wifiBackoffMs;
  Serial.printf("[WiFi] Connect failed status=%s (%d), next retry in %lus\\n",
                skyWifiStatusLabel(st), (int)st, (unsigned long)(g_wifiBackoffMs / 1000UL));
  if (g_wifiBackoffMs < 120000UL) g_wifiBackoffMs *= 2UL;
  return false;
}

static bool ensureTlsClock() {
${isEsp32 || isEsp8266 ? `  if (time(nullptr) >= 1700000000) return true;
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  uint32_t t0 = millis();
  while (time(nullptr) < 1700000000 && millis() - t0 < 8000) { skyWdtFeed(); delay(200); }
  return time(nullptr) >= 1700000000;` : `  return true;`}
}
`;
  }

  if (useGatewayAp) {
    body += `
static void sendGatewayAp(const SkySample &s, uint32_t bootEpoch, uint16_t seq) {
  if (!ensureWifi()) return;
  String canon = String(SKY_NODE_ID) + "|" + String((unsigned long)bootEpoch) + "|" + String((unsigned)seq);
  if (s.hasH) canon += "|h=" + String(s.h, 2);
  if (s.hasP) canon += "|p=" + String(s.p, 2);
  if (s.hasT) canon += "|t=" + String(s.t, 2);
  String sig = ss_crypto::hmacSha256Hex(SKY_HMAC_KEY, canon, 32);
  String frame = "{\\"id\\":\\"" SKY_NODE_ID "\\",\\"typ\\":\\"DATA\\",\\"boot\\":\\"" + String((unsigned long)bootEpoch) +
                 "\\",\\"seq\\":" + String((unsigned)seq);
  if (s.hasT) frame += ",\\"t\\":" + String(s.t, 2);
  if (s.hasH) frame += ",\\"h\\":" + String(s.h, 2);
  if (s.hasP) frame += ",\\"p\\":" + String(s.p, 2);
  frame += ",\\"sig\\":\\"" + sig + "\\"}";
${isEsp32 || isEsp8266 ? `  HTTPClient http;
  http.setTimeout(5000);
  if (http.begin(SKY_GATEWAY_AP_URL)) {
    http.addHeader("Content-Type", "application/json");
    skyWdtFeed();
    int code = http.POST(frame);
    Serial.printf("[Gateway AP] HTTP %d\\n", code);
    http.end();
    if (code <= 0) {
      WiFi.disconnect(false);
    }
  } else {
    Serial.println("[Gateway AP] HTTP begin failed");
  }` : ``}
}
`;
  }

  if (useHttps) {
    if (isEsp32) {
      body += `
static void sendHttpsToUrl(const char *url, const char *caPem, const char *tag, const String &json) {
  WiFiClientSecure client;
  client.setCACert(caPem);
  client.setTimeout(8000);
  HTTPClient http;
  http.setTimeout(8000);
  if (http.begin(client, url)) {
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-Api-Key", SKY_API_KEY);
    skyWdtFeed();
    int code = http.POST(json);
    Serial.printf("[%s] HTTP %d\\n", tag, code);
    http.end();
  }
}

static void sendHttps(const String &json) {
${useBle ? `  // Pause BLE advertising before Wi-Fi radio init/deinit to avoid ESP32 coexistence un-init deadlock
  if (g_pAdv) { g_pAdv->stop(); skyDelayWdt(60); }
` : ``}  if (ensureWifi() && ensureTlsClock()) {
${useCloudHttps ? `    sendHttpsToUrl(SKY_API_URL, SKY_GTS_ROOT_R4_PEM, "CF HTTPS", json);\n` : ``}${useLanHttps ? `    sendHttpsToUrl(SKY_LAN_API_URL, SKY_ISRG_ROOT_CA_PEM, "LAN HTTPS", json);\n` : ``}  }
${useBle ? `  // Shut down Wi-Fi between HTTPS bursts to minimize self-heating, then cleanly resume BLE
  WiFi.disconnect(false);
  skyDelayWdt(40);
  WiFi.mode(WIFI_OFF);
  skyDelayWdt(60);
  if (g_pAdv) g_pAdv->start();
` : ``}}
`;
    } else if (isEsp8266) {
      body += `
static BearSSL::X509List g_gtsAnchors(SKY_GTS_ROOT_R4_PEM);

static void sendHttps(const String &json) {
  if (!ensureWifi() || !ensureTlsClock()) return;
  BearSSL::WiFiClientSecure client;
  client.setTrustAnchors(&g_gtsAnchors);
  client.setX509Time(time(nullptr));
  client.setBufferSizes(4096, 1024);
  HTTPClient http;
  if (!http.begin(client, SKY_API_URL)) return;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Api-Key", SKY_API_KEY);
  int code = http.POST(json);
  Serial.printf("[HTTPS] HTTP %d\\n", code);
  http.end();
}
`;
    } else {
      body += `
static void sendHttps(const String &json) {
  if (!ensureWifi()) return;
  WiFiClientSecure client;
  if (!client.connect("skysensor.me", 443)) return;
  client.println("POST /api/telemetrie HTTP/1.1");
  client.println("Host: skysensor.me");
  client.println("Content-Type: application/json");
  client.print("X-Api-Key: "); client.println(SKY_API_KEY);
  client.print("Content-Length: "); client.println(json.length());
  client.println("Connection: close");
  client.println();
  client.print(json);
  client.stop();
}
`;
    }
  }

  if (useMqtts) {
    if (isEsp32) {
      body += `
class SkyEsp32MqttsClient : public WiFiClientSecure {
public:
  int connect(const char *host, uint16_t port) override {
    IPAddress ip(0, 0, 0, 0);
    if (g_mdnsOk) ip = MDNS.queryHost("skysensor", 3000);
    if (ip[0] == 0) WiFi.hostByName(host, ip);
    if (ip[0] == 0) return 0;
    return WiFiClientSecure::connect(ip, port, host, SKY_ISRG_ROOT_CA_PEM, nullptr, nullptr);
  }
};
static SkyEsp32MqttsClient g_mqttsTls;
static PubSubClient g_mqtts(g_mqttsTls);
`;
    } else if (isEsp8266) {
      body += `
static BearSSL::X509List g_isrgAnchors(SKY_ISRG_ROOT_CA_PEM);
class SkyBearMqttsClient : public BearSSL::WiFiClientSecureCtx {
public:
  int connect(const char *name, uint16_t port) override {
    IPAddress ip;
    if (!WiFi.hostByName(name, ip) || ip[0] == 0) return 0;
    setX509Time(time(nullptr));
    if (!WiFiClient::connect(ip, port)) return 0;
    return _connectSSL(name) ? 1 : 0;
  }
};
static SkyBearMqttsClient g_mqttsTls;
static PubSubClient g_mqtts(g_mqttsTls);
`;
    } else {
      body += `
static WiFiClientSecure g_mqttsTls;
static PubSubClient g_mqtts(g_mqttsTls);
`;
    }

    body += `
static bool ensureMqtts() {
  if (g_mqtts.connected()) return true;
  if (!ensureWifi() || !ensureTlsClock()) return false;
  char cid[48];
  snprintf(cid, sizeof(cid), "ss_%s_%04x", SKY_NODE_ID, (unsigned)(millis() & 0xFFFF));
  if (g_mqtts.connect(cid, SKY_MQTTS_USER, SKY_MQTTS_PASS)) {
    g_mqtts.subscribe("skysensor/ext/" SKY_NODE_ID "/cmd", 1);
    Serial.println("[MQTTS] Connected (TLS 1.2+ verified)");
    return true;
  }
  Serial.print("[MQTTS] Connect failed rc="); Serial.println(g_mqtts.state());
  return false;
}

static void sendMqtts(const String &json) {
  if (!ensureMqtts()) return;
  bool ok = g_mqtts.publish("skysensor/ext/" SKY_NODE_ID "/data", json.c_str(), false);
  Serial.print("[MQTTS] Publish ok="); Serial.println(ok ? 1 : 0);
}
`;
  }

  if (useBle) {
    body += `
static BLEAdvertisementData g_lastDataAdv;
static BLEAdvertisementData g_lastScanResp;
static bool g_hasLastDataAdv = false;

static void sendBleV2(const SkySample &s, uint32_t bootEpoch, uint16_t seq) {
  if (!g_pAdv) return;
  int16_t t100 = (int16_t)roundf((s.hasT ? s.t : 0.0f) * 100.0f);
  uint16_t h100 = (uint16_t)roundf((s.hasH ? s.h : 0.0f) * 100.0f);
  uint16_t p10 = (uint16_t)roundf((s.hasP ? s.p : 0.0f) * 10.0f);
  char canon[140];
  snprintf(canon, sizeof(canon), "%s|%lu|%u|h=%.2f|p=%.2f|t=%.2f",
           SKY_NODE_ID, (unsigned long)bootEpoch, (unsigned)seq,
           h100 / 100.0f, p10 / 10.0f, t100 / 100.0f);
  String sigHex = ss_crypto::hmacSha256Hex(SKY_HMAC_KEY, String(canon), 24);
  uint8_t mfg[26];
  // BLE Company ID 0x5353 in little-endian (LSB first)
  mfg[0] = 0x53; mfg[1] = 0x53;
  for (int i = 0; i < 4; i++) mfg[2 + i] = (bootEpoch >> (24 - 8 * i)) & 0xFF;
  mfg[6] = (seq >> 8) & 0xFF; mfg[7] = seq & 0xFF;
  mfg[8] = (t100 >> 8) & 0xFF; mfg[9] = t100 & 0xFF;
  mfg[10] = (h100 >> 8) & 0xFF; mfg[11] = h100 & 0xFF;
  mfg[12] = (p10 >> 8) & 0xFF; mfg[13] = p10 & 0xFF;
  for (int i = 0; i < 12; i++) {
    mfg[14 + i] = (ss_crypto::hexVal(sigHex[2 * i]) << 4) | ss_crypto::hexVal(sigHex[2 * i + 1]);
  }
  BLEAdvertisementData adv;
  adv.setFlags(0x06);
  adv.setManufacturerData(std::string((char *)mfg, sizeof(mfg)));
  BLEAdvertisementData resp;
  resp.setName("SS-" SKY_NODE_ID);
  g_lastDataAdv = adv;
  g_lastScanResp = resp;
  g_hasLastDataAdv = true;
  g_pAdv->stop();
  g_pAdv->setAdvertisementData(adv);
  g_pAdv->setScanResponseData(resp);
  g_pAdv->start();
  Serial.printf("[BLE v2] Epoch=%lu seq=%u T=%.2f H=%.2f P=%.1f\\n",
                (unsigned long)bootEpoch, (unsigned)seq, t100 / 100.0f, h100 / 100.0f, p10 / 10.0f);
}

static void sendBleDiagV2(uint32_t bootEpoch, uint16_t diagSeq) {
  if (!g_pAdv) return;
  SkyDiagInfo d = skyCollectDiag();
  char canon[140];
  snprintf(canon, sizeof(canon), "DIAG|%s|%lu|%u|v=%u|batt=%u|flags=%u|up=%u",
           SKY_NODE_ID, (unsigned long)bootEpoch, (unsigned)diagSeq,
           (unsigned)d.v_mv, (unsigned)d.batt_pct, (unsigned)d.flags, (unsigned)d.uptime_min);
  String sigHex = ss_crypto::hmacSha256Hex(SKY_HMAC_KEY, String(canon), 24);
  uint8_t mfg[26];
  // BLE Company ID 0x5354 in little-endian (LSB=0x54, MSB=0x53 -> BlueZ parses 0x5354)
  mfg[0] = 0x54; mfg[1] = 0x53;
  for (int i = 0; i < 4; i++) mfg[2 + i] = (bootEpoch >> (24 - 8 * i)) & 0xFF;
  mfg[6] = (diagSeq >> 8) & 0xFF; mfg[7] = diagSeq & 0xFF;
  mfg[8] = (d.v_mv >> 8) & 0xFF; mfg[9] = d.v_mv & 0xFF;
  mfg[10] = d.batt_pct;
  mfg[11] = d.flags;
  mfg[12] = (d.uptime_min >> 8) & 0xFF; mfg[13] = d.uptime_min & 0xFF;
  for (int i = 0; i < 12; i++) {
    mfg[14 + i] = (ss_crypto::hexVal(sigHex[2 * i]) << 4) | ss_crypto::hexVal(sigHex[2 * i + 1]);
  }
  BLEAdvertisementData adv;
  adv.setFlags(0x06);
  adv.setManufacturerData(std::string((char *)mfg, sizeof(mfg)));
  BLEAdvertisementData resp;
  resp.setName("SS-" SKY_NODE_ID);
  g_pAdv->stop();
  g_pAdv->setAdvertisementData(adv);
  g_pAdv->setScanResponseData(resp);
  g_pAdv->start();
  Serial.printf("[BLE DIAG 0x5354] Epoch=%lu dseq=%u V=%umV batt=%u%% usb=%u chg=%u up=%um\\n",
                (unsigned long)bootEpoch, (unsigned)diagSeq, (unsigned)d.v_mv, (unsigned)d.batt_pct,
                (unsigned)(d.flags & 0x01), (unsigned)((d.flags >> 1) & 0x01), (unsigned)d.uptime_min);
  // Hold diagnostic advertisement briefly so passive BlueZ scanner catches it, then restore measurement adv
  skyDelayWdt(3500);
  if (g_hasLastDataAdv) {
    g_pAdv->stop();
    g_pAdv->setAdvertisementData(g_lastDataAdv);
    g_pAdv->setScanResponseData(g_lastScanResp);
    g_pAdv->start();
  }
}
`;
  }

  if (useEspNow) {
    body += `
static uint8_t g_gwMac[6] = SKY_GATEWAY_MAC;
${useWifi && isEsp32 ? `` : `static bool g_espNowReady = false;\n`}static volatile uint8_t g_espNowLastStatus = 0;
static volatile uint16_t g_espNowConsecutiveFails = 0;

${isEsp32 ? `static void onEspNowSent(const uint8_t *mac_addr, esp_now_send_status_t status) {
  (void)mac_addr;
  if (status == ESP_NOW_SEND_SUCCESS) {
    g_espNowLastStatus = 1;
    g_espNowConsecutiveFails = 0;
  } else {
    g_espNowLastStatus = 2;
    if (g_espNowConsecutiveFails < 1000) g_espNowConsecutiveFails++;
  }
}` : ``}

static void initEspNowRadio() {
${isEsp32 ? `  if (g_espNowReady) {
    esp_now_deinit();
    g_espNowReady = false;
  }
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(false);
  WiFi.setSleep(false);
  esp_wifi_set_ps(WIFI_PS_NONE);
  WiFi.setTxPower(WIFI_POWER_19_5dBm);
  WiFi.disconnect(false);
  esp_wifi_disconnect();
  skyDelayWdt(100);
  esp_wifi_set_promiscuous(true);
  esp_wifi_set_channel(1, WIFI_SECOND_CHAN_NONE);
  esp_wifi_set_promiscuous(false);
  if (esp_now_init() == ESP_OK) {
    esp_now_register_send_cb(onEspNowSent);
    esp_now_peer_info_t peer = {};
    memcpy(peer.peer_addr, g_gwMac, 6);
    peer.channel = 1;
    peer.encrypt = false;
    esp_now_add_peer(&peer);
    g_espNowReady = true;
    g_espNowConsecutiveFails = 0;
    const char *reg = "{\\"id\\":\\"" SKY_NODE_ID "\\",\\"typ\\":\\"REG\\"}";
    esp_now_send(g_gwMac, (const uint8_t *)reg, strlen(reg));
    skyDelayWdt(250);
    Serial.println("[ESP-NOW] Radio initialized on Ch1 + REG sent");
  } else {
    g_espNowReady = false;
    Serial.println("[ESP-NOW] Radio init failed — will retry");
  }` : isEsp8266 ? `  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  skyDelayWdt(100);
  wifi_set_channel(1);
  if (esp_now_init() == 0) {
    esp_now_set_self_role(ESP_NOW_ROLE_CONTROLLER);
    esp_now_add_peer(g_gwMac, ESP_NOW_ROLE_SLAVE, 1, NULL, 0);
    g_espNowReady = true;
    const char *reg = "{\\"id\\":\\"" SKY_NODE_ID "\\",\\"typ\\":\\"REG\\"}";
    esp_now_send(g_gwMac, (uint8_t *)reg, strlen(reg));
    skyDelayWdt(250);
    Serial.println("[ESP-NOW] ESP8266 radio ready Ch1 + REG sent");
  }` : ``}
}

static void sendEspNow(const SkySample &s, uint32_t bootEpoch, uint16_t seq) {
${useWifi ? `  // Only re-init & re-lock Channel 1 if ESP-NOW was torn down (e.g. by Wi-Fi STA burst)
  if (!g_espNowReady || WiFi.status() == WL_CONNECTED) {
    initEspNowRadio();
  }
` : `  if (!g_espNowReady || g_espNowConsecutiveFails >= 3) {
    if (g_espNowConsecutiveFails >= 3) {
      Serial.printf("[ESP-NOW] Auto-recovery after %u consecutive delivery failures\\n", (unsigned)g_espNowConsecutiveFails);
    }
    initEspNowRadio();
  }
`}  if (!g_espNowReady) return;
  String canon = String(SKY_NODE_ID) + "|" + String((unsigned long)bootEpoch) + "|" + String((unsigned)seq);
  if (s.hasH) canon += "|h=" + String(s.h, 2);
  if (s.hasP) canon += "|p=" + String(s.p, 2);
  if (s.hasT) canon += "|t=" + String(s.t, 2);
  String sig = ss_crypto::hmacSha256Hex(SKY_HMAC_KEY, canon, 32);
  String frame = "{\\"id\\":\\"" SKY_NODE_ID "\\",\\"typ\\":\\"DATA\\",\\"boot\\":\\"" + String((unsigned long)bootEpoch) +
                 "\\",\\"seq\\":" + String((unsigned)seq);
  if (s.hasT) frame += ",\\"t\\":" + String(s.t, 2);
  if (s.hasH) frame += ",\\"h\\":" + String(s.h, 2);
  if (s.hasP) frame += ",\\"p\\":" + String(s.p, 2);
  frame += ",\\"sig\\":\\"" + sig + "\\"}";
${isEsp32 ? `  g_espNowLastStatus = 0;
  esp_err_t rc = esp_now_send(g_gwMac, (const uint8_t *)frame.c_str(), frame.length());
  if (rc != ESP_OK && g_espNowConsecutiveFails < 1000) g_espNowConsecutiveFails++;
  skyDelayWdt(80);
  Serial.printf("[ESP-NOW] Send rc=%d delivery=%s seq=%u fails=%u\\n",
                (int)rc, g_espNowLastStatus == 1 ? "DELIVERED" : (g_espNowLastStatus == 2 ? "FAILED" : "PENDING"),
                (unsigned)seq, (unsigned)g_espNowConsecutiveFails);` : isEsp8266 ? `  int rc = esp_now_send(g_gwMac, (uint8_t *)frame.c_str(), frame.length());
  Serial.printf("[ESP-NOW] Send rc=%d seq=%u\\n", rc, (unsigned)seq);` : ``}
}
`;
  }

  if (useUsb) {
    body += `
static void sendUsbUart(const String &json, uint32_t bootEpoch, uint16_t seq) {
  String sig = ss_crypto::hmacSha256Hex(SKY_HMAC_KEY, json, 32);
  String out = json.substring(0, json.length() - 1) + ",\\"sig\\":\\"" + sig + "\\"}";
  Serial.println(out);
}
`;
  }

  if (useLora) {
    body += `
static void sendLora(const String &json) {
  String sig = ss_crypto::hmacSha256Hex(SKY_HMAC_KEY, json, 32);
  String pkt = json.substring(0, json.length() - 1) + ",\\"sig\\":\\"" + sig + "\\"}";
  LoRa.beginPacket();
  LoRa.print(pkt);
  LoRa.endPacket();
  Serial.println("[LoRa] Packet sent");
}
`;
  }

  const boardPowerSnippet = boardPower
    ? (powerProfile.disableUnusedPeripherals ? boardPower.reducedCode : boardPower.performanceCode) + "\n"
    : "";
  const cpuClockSnippet = isEsp32 ? `  setCpuFrequencyMhz(${powerProfile.esp32CpuMhz});\n` : "";
  const bleAdvIntervalSnippet = (useBle && powerProfile.id !== "performance")
    ? `  g_pAdv->setMinInterval(1600);\n  g_pAdv->setMaxInterval(1920);\n`
    : "";
  const sleepSnippet =
    effectiveSleep === "deep_sleep" && isEsp32
      ? `    Serial.flush();\n    esp_sleep_enable_timer_wakeup((uint64_t)SKY_INTERVAL_MS * 1000ULL);\n    esp_deep_sleep_start();\n`
      : effectiveSleep === "light_sleep" && isEsp32
      ? `    delay(3000);\n    Serial.flush();\n    uint32_t sleepMs = (SKY_INTERVAL_MS > 5000UL) ? (SKY_INTERVAL_MS - 3000UL) : 2000UL;\n    esp_sleep_enable_timer_wakeup((uint64_t)sleepMs * 1000ULL);\n    esp_light_sleep_start();\n`
      : effectiveSleep === "deep_sleep" && isEsp8266
      ? `    Serial.flush();\n    ESP.deepSleep((uint64_t)SKY_INTERVAL_MS * 1000ULL);\n`
      : "";

  body += `
void setup() {
${cpuClockSnippet}  Serial.begin(${useUsb ? "SKY_UART_BAUD" : (board.monitorSpeed || 115200)});
  delay(500);
  Serial.println("\\n=== SkySensor Node: " SKY_NODE_NAME " (" SKY_NODE_ID ") [power=${powerProfile.id}, source=${powerSource}, fw=2." + String(SKY_FW_REV) + "] ===");
${isEsp32 ? `  // Hardware Task Watchdog (30s) for automatic recovery from unexpected radio/bus stalls
  esp_task_wdt_init(30, true);
  esp_task_wdt_add(NULL);
` : ``}${boardPowerSnippet}${hasAxp192 ? `  skyEnableAxpAdc();\n` : ``}  skyInitSensors();
  skyDelayWdt(1000);
  initBootEpoch();
${useMqtts && isEsp8266 ? `  g_mqttsTls.setTrustAnchors(&g_isrgAnchors);\n  g_mqttsTls.setBufferSizes(4096, 1024);\n` : ``}${useMqtts ? `  g_mqttsTls.setTimeout(10000);\n  g_mqtts.setServer(SKY_MQTTS_HOST, SKY_MQTTS_PORT);\n  g_mqtts.setBufferSize(512);\n  g_mqtts.setKeepAlive(30);\n` : ``}${useBle ? `  BLEDevice::init("SS-" SKY_NODE_ID);\n  g_pAdv = BLEDevice::getAdvertising();\n  g_pAdv->setScanResponse(true);\n${bleAdvIntervalSnippet}` : ``}${useEspNow ? `  initEspNowRadio();\n` : ``}${useLora ? `  LoRa.setPins(SKY_LORA_SS, SKY_LORA_RST, SKY_LORA_DIO0);\n  LoRa.begin(868E6);\n` : ``}}

void loop() {
  skyWdtFeed();
${useMqtts ? `  if (g_mqtts.connected()) g_mqtts.loop();\n` : ``}  uint32_t now = millis();
  if (g_lastSampleMs == 0 || now - g_lastSampleMs >= SKY_INTERVAL_MS) {
    g_lastSampleMs = now;
    SkySample sample;
    if (skyReadAllSensors(sample)) {
      g_sampleSeq++;
      int rssi = ${useWifi && !useBle ? "(WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0)" : "0"};
      String json = buildJsonPayload(sample, g_bootEpoch, g_sampleSeq, rssi);
${useBle ? `      sendBleV2(sample, g_bootEpoch, g_sampleSeq);\n` : ``}${useEspNow ? `      sendEspNow(sample, g_bootEpoch, g_sampleSeq);\n` : ``}${useUsb ? `      sendUsbUart(json, g_bootEpoch, g_sampleSeq);\n` : ``}${useLora ? `      sendLora(json);\n` : ``}${useGatewayAp ? `      sendGatewayAp(sample, g_bootEpoch, g_sampleSeq);\n` : ``}${useHttps && useBle ? `      if (g_lastHttpsMs == 0 || now - g_lastHttpsMs >= SKY_HTTPS_BURST_MS) { g_lastHttpsMs = now; sendHttps(json); }\n` : useHttps ? `      sendHttps(json);\n` : ``}${useMqtts ? `      sendMqtts(json);\n` : ``}    } else {
      Serial.println("[Sensors] Read failed");
    }
${sleepSnippet}  }
${useBle ? `  if (g_lastDiagMs == 0 || now - g_lastDiagMs >= SKY_DIAG_INTERVAL_MS) {
    g_lastDiagMs = now;
    g_diagSeq++;
    sendBleDiagV2(g_bootEpoch, g_diagSeq);
  }
` : ``}${isEsp32 ? `  if (g_lastHealthMs == 0 || now - g_lastHealthMs >= 60000UL) {
    g_lastHealthMs = now;
    Serial.printf("[Health] uptime=%lus heap=%uB min_heap=%uB\\n",
                  (unsigned long)(now / 1000UL), (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getMinFreeHeap());
  }
` : ``}  delay(100);
}
`;

  return body;
}

function buildIntegrationHeader(cfg, board) {
  const isEsp32 = board.family === "esp32";
  const isEsp8266 = board.family === "esp8266";
  return `#pragma once
// SkySensor Integration Header — Drop into your existing ${board.name} project.
// Contains NO production secrets. Supply your credentials via SkySensorConfig at runtime.

#include <Arduino.h>
${isEsp32 ? `#include <WiFiClientSecure.h>\n#include <HTTPClient.h>\n#include <time.h>` : isEsp8266 ? `#include <WiFiClientSecureBearSSL.h>\n#include <ESP8266HTTPClient.h>\n#include <time.h>` : ``}

static const char SKY_GTS_ROOT_R4_PEM[] PROGMEM = R"PEM(
${GTS_ROOT_R4_PEM}
)PEM";

struct SkySensorConfig {
  const char *nodeId;
  const char *nodeName;
  const char *apiUrl;
  const char *apiKey;
};

class SkySensorClient {
public:
  explicit SkySensorClient(const SkySensorConfig &cfg) : _cfg(cfg) {}

  bool begin(uint32_t bootEpoch = 1) {
    _bootEpoch = bootEpoch;
    _seq = 0;
    return true;
  }

  String buildPayload(float tempC, float humPct = NAN, float pressHpa = NAN, float lux = NAN) {
    _seq++;
    String body = "{\\"id\\":\\"" + String(_cfg.nodeId) + "\\",\\"typ\\":\\"DATA\\",\\"name\\":\\"" + String(_cfg.nodeName) +
                  "\\",\\"boot\\":" + String((unsigned long)_bootEpoch) + ",\\"seq\\":" + String((unsigned)_seq);
    if (!isnan(tempC)) body += ",\\"t\\":" + String(tempC, 2);
    if (!isnan(humPct)) body += ",\\"h\\":" + String(humPct, 2);
    if (!isnan(pressHpa)) body += ",\\"p\\":" + String(pressHpa, 2);
    if (!isnan(lux)) body += ",\\"lux\\":" + String(lux, 1);
    body += "}";
    return body;
  }

  int sendSample(float tempC, float humPct = NAN, float pressHpa = NAN, float lux = NAN) {
    String body = buildPayload(tempC, humPct, pressHpa, lux);
${isEsp32 ? `    if (time(nullptr) < 1700000000) return -10;
    WiFiClientSecure client;
    client.setCACert(SKY_GTS_ROOT_R4_PEM);
    client.setTimeout(8000);
    HTTPClient http;
    if (!http.begin(client, _cfg.apiUrl)) return -1;
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-Api-Key", _cfg.apiKey);
    int code = http.POST(body);
    http.end();
    return code;` : isEsp8266 ? `    if (time(nullptr) < 1700000000) return -10;
    BearSSL::X509List anchors(SKY_GTS_ROOT_R4_PEM);
    BearSSL::WiFiClientSecure client;
    client.setTrustAnchors(&anchors);
    client.setX509Time(time(nullptr));
    client.setBufferSizes(4096, 1024);
    HTTPClient http;
    if (!http.begin(client, _cfg.apiUrl)) return -1;
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-Api-Key", _cfg.apiKey);
    int code = http.POST(body);
    http.end();
    return code;` : `    Serial.println(body);
    return 200;`}
  }

private:
  SkySensorConfig _cfg;
  uint32_t _bootEpoch = 1;
  uint16_t _seq = 0;
};
`;
}

function buildIntegrationExample(cfg) {
  return `// Example: Integrating SkySensorClient into an existing Arduino/PlatformIO sketch
#include <Arduino.h>
#include "skysensor_integration.h"

SkySensorConfig skyCfg = {
  "${cEscape(cfg.nodeId)}",
  "${cEscape(cfg.displayName || cfg.nodeId)}",
  "https://skysensor.me/api/telemetrie",
  "YOUR_PER_DEVICE_API_KEY"
};
SkySensorClient sky(skyCfg);

void setup() {
  Serial.begin(115200);
  sky.begin(1);
}

void loop() {
  int code = sky.sendSample(23.4f, 48.2f, 1013.2f);
  Serial.print("[SkySensor] Result: "); Serial.println(code);
  delay(${Math.max(5, Number(cfg.intervalSeconds) || 60) * 1000});
}
`;
}

function buildReadme(cfg, board, validation) {
  const sensorLines = cfg.sensors.map((s) => {
    const info = sensorsById[s.id] || s.customMeta;
    const wiring = info?.bus === "i2c"
      ? `I2C (${s.address || info.defaultAddress}, SDA=GPIO${cfg.i2cPins?.sda ?? board.defaultI2c?.sda}, SCL=GPIO${cfg.i2cPins?.scl ?? board.defaultI2c?.scl})`
      : info?.bus === "uart"
      ? `UART (RX=GPIO${s.rxPin ?? 16}, TX=GPIO${s.txPin ?? 17})`
      : `${info?.bus} on GPIO${s.pin}`;
    return `- **${info?.name || s.id}**: ${wiring} (API: ${info?.apiStatus || "custom"})`;
  });
  const transportLines = cfg.transports.map((tid) => `- **${transportsById[tid]?.name_en || tid}** (${transportsById[tid]?.securityModel})`);
  return `# SkySensor Firmware — ${cfg.displayName || cfg.nodeId}

- **Node ID:** \`${cfg.nodeId}\`
- **Board:** ${board.name} (\`${board.mcu}\`)
- **Verification Level:** \`${validation.tier}\`
- **Measurement Interval:** ${cfg.intervalSeconds}s
- **Power Source:** \`${validation.powerSource || normalizePowerSource(cfg.powerSource)}\` (\`${validation.powerProfile || resolvePowerProfile(cfg.powerSource, cfg.powerProfile)}\`)
- **Hidden Wi-Fi:** ${cfg.wifi?.hidden ? "Yes" : "No"}${cfg.wifi?.channel ? ` (channel ${cfg.wifi.channel})` : ""}

## Sensors & Wiring
${sensorLines.join("\n")}

## Transports
${transportLines.join("\n")}

## Credentials (Security)
This generated project contains **zero production secrets**.
Before flashing, create \`include/skysensor_credentials.h\` (listed in \`.gitignore\`) with your own credentials or export directly from **SkySensor Desktop**.
`;
}

function autoAssignWiring(board, sensors) {
  if (!board) return { sensors: [], i2cPins: null, instructions: [] };
  const pins = (board.pins || []).filter((p) => !p.reserved);
  const used = new Set();
  const i2cPins = board.defaultI2c ? { sda: board.defaultI2c.sda, scl: board.defaultI2c.scl } : null;
  const hasI2c = (sensors || []).some((s) => (sensorsById[s.id] || s.customMeta)?.bus === "i2c");
  if (hasI2c && i2cPins) {
    used.add(i2cPins.sda);
    used.add(i2cPins.scl);
  }
  const usedI2cAddrs = new Set();
  const pickPin = (role) => {
    const found = pins.find((p) => !used.has(p.gpio) && !p.strapping && (p.roles || []).includes(role))
      || pins.find((p) => !used.has(p.gpio) && (p.roles || []).includes(role));
    if (found) { used.add(found.gpio); return found.gpio; }
    return null;
  };
  const pinLabel = (gpio) => {
    const p = (board.pins || []).find((x) => x.gpio === gpio);
    return p ? `${p.label} (GPIO${gpio})` : `GPIO${gpio}`;
  };

  const assigned = [];
  const instructions = [];
  for (const entry of (sensors || [])) {
    const meta = sensorsById[entry.id] || entry.customMeta;
    if (!meta) continue;
    const next = { ...entry };
    const [minV, maxV] = meta.voltageRange || [3.0, 5.5];
    const needsLevelShifter = board.logicVoltage > maxV + 0.1;
    const needs5vSupply = Boolean(meta.supplyVoltage && meta.supplyVoltage[0] >= 4.5);
    const vccPin = needs5vSupply ? "5V / VBUS" : `${Math.min(board.logicVoltage, maxV)}V (3V3)`;

    if (meta.bus === "i2c") {
      let addr = next.address || meta.defaultAddress || "0x44";
      if (usedI2cAddrs.has(addr.toLowerCase())) {
        const alt = (meta.altAddresses || []).find((a) => !usedI2cAddrs.has(a.toLowerCase()));
        if (alt) addr = alt;
      }
      usedI2cAddrs.add(addr.toLowerCase());
      next.address = addr;
      instructions.push({
        sensor: meta.name,
        bus: "I²C",
        address: addr,
        vcc: vccPin,
        gnd: "GND",
        wires: [
          { from: "VCC", to: vccPin },
          { from: "GND", to: "GND" },
          { from: "SDA", to: i2cPins ? pinLabel(i2cPins.sda) : "SDA" },
          { from: "SCL", to: i2cPins ? pinLabel(i2cPins.scl) : "SCL" },
        ],
        needsLevelShifter,
        needs5vSupply,
      });
    } else if (meta.bus === "uart") {
      const rx = next.rxPin !== undefined ? next.rxPin : pickPin("uart_rx");
      const tx = next.txPin !== undefined ? next.txPin : pickPin("uart_tx");
      next.rxPin = rx; next.txPin = tx;
      instructions.push({
        sensor: meta.name,
        bus: "UART",
        vcc: vccPin,
        gnd: "GND",
        wires: [
          { from: "VCC", to: vccPin },
          { from: "GND", to: "GND" },
          { from: "TX (sensor)", to: rx !== null ? `${pinLabel(rx)} [RX]` : "RX" },
          { from: "RX (sensor)", to: tx !== null ? `${pinLabel(tx)} [TX]` : "TX" },
        ],
        needsLevelShifter,
        needs5vSupply,
      });
    } else {
      const p = next.pin !== undefined && !used.has(Number(next.pin)) ? Number(next.pin) : pickPin(meta.bus);
      if (p !== null) { used.add(p); next.pin = p; }
      const wires = [
        { from: "VCC", to: vccPin },
        { from: "GND", to: "GND" },
        { from: meta.bus === "analog" ? "OUT / AO" : "DATA / SIG", to: p !== null ? pinLabel(p) : "GPIO" },
      ];
      if (meta.pinsNeeded?.includes("echoPin")) {
        const ep = next.echoPin !== undefined && !used.has(Number(next.echoPin)) ? Number(next.echoPin) : pickPin("digital");
        if (ep !== null) { used.add(ep); next.echoPin = ep; }
        wires.push({ from: "ECHO", to: ep !== null ? pinLabel(ep) : "GPIO" });
      }
      instructions.push({
        sensor: meta.name,
        bus: meta.bus.toUpperCase(),
        vcc: vccPin,
        gnd: "GND",
        wires,
        needsLevelShifter,
        needs5vSupply,
      });
    }
    assigned.push(next);
  }
  return { sensors: assigned, i2cPins, instructions };
}

function generateProject(cfg) {
  const validation = validateConfig(cfg);
  if (!validation.valid) {
    return { ok: false, validation, files: {} };
  }
  const board = resolveBoard(cfg);
  const mode = ["integration", "drivers_only", "snippets"].includes(cfg.mode) ? cfg.mode : "standalone";

  if (mode === "integration") {
    return {
      ok: true,
      mode,
      validation,
      files: {
        "skysensor_integration.h": buildIntegrationHeader(cfg, board),
        "skysensor_example_usage.cpp": buildIntegrationExample(cfg),
        "README_INTEGRATION.md": buildReadme(cfg, board, validation),
      },
    };
  }

  if (mode === "drivers_only") {
    return {
      ok: true,
      mode,
      validation,
      files: {
        "include/skysensor_sensors.h": generateDriversHeader(cfg, board, sensorsById),
        "README_DRIVERS.md": buildReadme(cfg, board, validation),
      },
    };
  }

  if (mode === "snippets") {
    return {
      ok: true,
      mode,
      validation,
      files: {
        "skysensor_integration.h": buildIntegrationHeader(cfg, board),
        "skysensor_sensors.h": generateDriversHeader(cfg, board, sensorsById),
        "skysensor_snippet_usage.cpp": buildIntegrationExample(cfg),
      },
    };
  }

  return {
    ok: true,
    mode,
    validation,
    files: {
      "platformio.ini": buildPlatformioIni(board, cfg.sensors, cfg.transports),
      "include/skysensor_config.h": buildConfigHeader(cfg, board),
      "include/skysensor_ca_certs.h": buildCaCertsHeader(),
      "include/skysensor_crypto.h": buildCryptoHeader(board.family),
      "include/skysensor_sensors.h": generateDriversHeader(cfg, board, sensorsById),
      "src/main.cpp": buildMainCpp(cfg, board),
      ".gitignore": `.pio/\ninclude/skysensor_credentials.h\n*.bin\n*.elf\n`,
      "README.md": buildReadme(cfg, board, validation),
    },
  };
}

function materializeProject(files, targetDir, credentials = null) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(targetDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
  if (credentials && Object.keys(credentials).length > 0) {
    const secLines = ["// Private node credentials — ignored by git, never persisted by app"];
    if (credentials.wifiSsid) secLines.push(`#define SKY_WIFI_SSID "${cEscape(credentials.wifiSsid)}"`);
    if (credentials.wifiPass) secLines.push(`#define SKY_WIFI_PASS "${cEscape(credentials.wifiPass)}"`);
    if (credentials.wifiHidden !== undefined) {
      secLines.push(`#define SKY_WIFI_HIDDEN ${credentials.wifiHidden ? 1 : 0}`);
    }
    if (credentials.wifiChannel !== undefined && credentials.wifiChannel !== null && String(credentials.wifiChannel).trim() !== "") {
      const ch = Number(credentials.wifiChannel);
      if (Number.isInteger(ch) && ch >= 1 && ch <= 14) {
        secLines.push(`#define SKY_WIFI_CHANNEL ${ch}`);
      }
    }
    if (credentials.wifiBssid) {
      const bssidExpr = parseMacBytes(credentials.wifiBssid);
      if (bssidExpr) {
        secLines.push(`#define SKY_WIFI_HAS_BSSID 1`);
        secLines.push(`#define SKY_WIFI_BSSID ${bssidExpr}`);
      }
    }
    if (credentials.apiKey) secLines.push(`#define SKY_API_KEY "${cEscape(credentials.apiKey)}"`);
    if (credentials.hmacKey) secLines.push(`#define SKY_HMAC_KEY "${cEscape(credentials.hmacKey)}"`);
    if (credentials.keyVersion) secLines.push(`#define SKY_KEY_VERSION ${Math.max(1, Number(credentials.keyVersion) || 1)}`);
    if (credentials.apiUrl) secLines.push(`#define SKY_API_URL "${cEscape(credentials.apiUrl)}"`);
    if (credentials.lanApiUrl) secLines.push(`#define SKY_LAN_API_URL "${cEscape(credentials.lanApiUrl)}"`);
    if (credentials.gatewayApUrl) secLines.push(`#define SKY_GATEWAY_AP_URL "${cEscape(credentials.gatewayApUrl)}"`);
    if (credentials.mqttsHost) secLines.push(`#define SKY_MQTTS_HOST "${cEscape(credentials.mqttsHost)}"`);
    if (credentials.mqttsPort) secLines.push(`#define SKY_MQTTS_PORT ${Math.max(1, Math.min(65535, Number(credentials.mqttsPort) || 8883))}`);
    if (credentials.mqttsUser) secLines.push(`#define SKY_MQTTS_USER "${cEscape(credentials.mqttsUser)}"`);
    if (credentials.mqttsPass) secLines.push(`#define SKY_MQTTS_PASS "${cEscape(credentials.mqttsPass)}"`);
    if (secLines.length > 1) {
      const secPath = path.join(targetDir, "include", "skysensor_credentials.h");
      fs.mkdirSync(path.dirname(secPath), { recursive: true });
      fs.writeFileSync(secPath, secLines.join("\n") + "\n", "utf8");
    }
  }
  return targetDir;
}

module.exports = { generateProject, materializeProject, autoAssignWiring };
