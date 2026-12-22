/**
 * Real C++ driver code generator for all 84 sensors across 9 categories.
 * Supports multiple sensors AND multiple instances of the same sensor type
 * (each instance gets a unique index suffix and its own address/pins).
 */

function generateDriversHeader(cfg, board, sensorsById) {
  const entries = cfg.sensors.map((entry, idx) => ({
    idx,
    entry,
    meta: sensorsById[entry.id] || entry.customMeta,
  })).filter((x) => Boolean(x.meta));

  const families = new Set(entries.map((e) => e.meta.driverFamily));
  const needsI2c = entries.some((e) => e.meta.bus === "i2c");
  const isEsp32 = board.family === "esp32";
  const isEsp8266 = board.family === "esp8266";
  const isAvr = board.family === "avr";
  const adcMax = isEsp32 ? "4095.0f" : "1023.0f";
  const vRef = isAvr ? "5.0f" : "3.3f";

  const includes = new Set(["#include <Arduino.h>"]);
  if (needsI2c || board.powerInit === "axp192_m5stickc") includes.add("#include <Wire.h>");

  // Library includes
  const libIncMap = {
    lib_dht22: "#include <DHT.h>",
    lib_ds18b20: "#include <OneWire.h>\n#include <DallasTemperature.h>",
    lib_bme280: "#include <Adafruit_BME280.h>",
    lib_bme680: "#include <Adafruit_BME680.h>",
    lib_bmp180: "#include <Adafruit_BMP085.h>",
    lib_bmp3xx: "#include <Adafruit_BMP3XX.h>",
    lib_dps310: "#include <Adafruit_DPS310.h>",
    lib_lps22: "#include <Adafruit_LPS2X.h>",
    lib_ms5611: "#include <MS5611.h>",
    lib_sgp30: "#include <Adafruit_SGP30.h>",
    lib_sgp40: "#include <Adafruit_SGP40.h>",
    lib_sgp41: "#include <SensirionI2CSgp41.h>",
    lib_ccs811: "#include <Adafruit_CCS811.h>",
    lib_ens160: "#include <SparkFun_ENS160.h>",
    lib_scd30: "#include <Adafruit_SCD30.h>",
    lib_scd4x: "#include <SensirionI2CScd4x.h>",
    lib_sps30: "#include <SensirionI2cSps30.h>",
    lib_bh1750: "#include <BH1750.h>",
    lib_veml7700: "#include <Adafruit_VEML7700.h>",
    lib_tsl2561: "#include <Adafruit_TSL2561_U.h>",
    lib_tsl2591: "#include <Adafruit_TSL2591.h>",
    lib_veml6075: "#include <Adafruit_VEML6075.h>",
    lib_ltr390: "#include <Adafruit_LTR390.h>",
    lib_vl53l0x: "#include <Adafruit_VL53L0X.h>",
    lib_vl53l1x: "#include <VL53L1X.h>",
    lib_ld2410: "#include <ld2410.h>",
    lib_mpu6050: "#include <Adafruit_MPU6050.h>",
    lib_mpu9250: "#include <MPU9250.h>",
    lib_lis3dh: "#include <Adafruit_LIS3DH.h>",
    lib_ina219: "#include <Adafruit_INA219.h>",
    lib_ina226: "#include <INA226.h>",
    lib_ina3221: "#include <Adafruit_INA3221.h>",
    lib_pzem004t: "#include <PZEM004Tv30.h>",
    lib_ads1115: "#include <Adafruit_ADS1X15.h>",
    lib_tinygps: "#include <TinyGPSPlus.h>",
    lib_modbus: "#include <ModbusMaster.h>",
  };
  for (const f of families) {
    if (libIncMap[f]) includes.add(libIncMap[f]);
  }

  const lines = [
    "#pragma once",
    ...Array.from(includes),
    "",
    "struct SkySample {",
    "  // Native SkySensor API metrics (FIELD_MAP)",
    "  bool hasT = false; float t = NAN;",
    "  bool hasH = false; float h = NAN;",
    "  bool hasP = false; float p = NAN;",
    "  bool hasW = false; float w = NAN;",
    "  bool hasWd = false; float wd = NAN;",
    "  bool hasR = false; float r = NAN;",
    "  bool hasUv = false; float uv = NAN;",
    "  bool hasSol = false; float sol = NAN;",
    "  bool hasLux = false; float lux = NAN;",
    "  bool hasSm = false; float sm = NAN;",
    "  bool hasV = false; float v = NAN;",
    "  // Extended metrics (documented in docs/API_EXTENSION_PROPOSAL.md)",
    "  bool hasCo2 = false; float co2 = NAN;",
    "  bool hasTvoc = false; float tvoc = NAN;",
    "  bool hasIaq = false; float iaq = NAN;",
    "  bool hasPm1 = false; float pm1 = NAN;",
    "  bool hasPm25 = false; float pm25 = NAN;",
    "  bool hasPm10 = false; float pm10 = NAN;",
    "  bool hasDist = false; float dist_cm = NAN;",
    "  bool hasMotion = false; int motion = 0;",
    "  bool hasAccel = false; float accel_g = NAN;",
    "  bool hasCurrent = false; float current_a = NAN;",
    "  bool hasPower = false; float power_w = NAN;",
    "  bool hasEnergy = false; float energy_kwh = NAN;",
    "  bool hasPh = false; float ph = NAN;",
    "  bool hasEc = false; float ec_us = NAN;",
    "  bool hasFlow = false; float flow_lpm = NAN;",
    "  bool hasWaterLvl = false; float water_lvl = NAN;",
    "  bool hasGps = false; double lat = 0.0; double lon = 0.0;",
    "  bool hasPulses = false; uint32_t pulses = 0;",
    "  bool hasState = false; int state = 0;",
    "  bool hasCustom = false; float custom_val = NAN;",
    "};",
    "",
  ];

  // I2C bus instance
  const useHatWire = board.defaultI2c?.bus === "HatWire";
  if (needsI2c) {
    lines.push(useHatWire && isEsp32 ? "static TwoWire SkyWire = TwoWire(1);" : "#define SkyWire Wire");
  }

  // Shared zero-dependency helper drivers (parameterized by address/pin so multi-instance works cleanly!)
  if (families.has("builtin_sht3x")) {
    lines.push(`
static bool ssReadSHT3x(TwoWire &bus, uint8_t addr, float &tempC, float &humPct) {
  bus.beginTransmission(addr);
  bus.write(0x2C); bus.write(0x06);
  if (bus.endTransmission() != 0) return false;
  delay(20);
  if (bus.requestFrom(addr, (uint8_t)6) != 6) return false;
  uint16_t rawT = ((uint16_t)bus.read() << 8) | bus.read(); bus.read();
  uint16_t rawH = ((uint16_t)bus.read() << 8) | bus.read(); bus.read();
  tempC = -45.0f + 175.0f * ((float)rawT / 65535.0f);
  humPct = 100.0f * ((float)rawH / 65535.0f);
  return (tempC > -40.0f && tempC < 85.0f && humPct >= 0.0f && humPct <= 100.0f);
}`);
  }

  if (families.has("builtin_sht4x")) {
    lines.push(`
static bool ssReadSHT4x(TwoWire &bus, uint8_t addr, float &tempC, float &humPct) {
  bus.beginTransmission(addr);
  bus.write(0xFD); // High precision single shot
  if (bus.endTransmission() != 0) return false;
  delay(12);
  if (bus.requestFrom(addr, (uint8_t)6) != 6) return false;
  uint16_t rawT = ((uint16_t)bus.read() << 8) | bus.read(); bus.read();
  uint16_t rawH = ((uint16_t)bus.read() << 8) | bus.read(); bus.read();
  tempC = -45.0f + 175.0f * ((float)rawT / 65535.0f);
  humPct = -6.0f + 125.0f * ((float)rawH / 65535.0f);
  if (humPct < 0.0f) humPct = 0.0f;
  if (humPct > 100.0f) humPct = 100.0f;
  return (tempC > -40.0f && tempC < 125.0f);
}`);
  }

  if (families.has("builtin_htu21_sht2x")) {
    lines.push(`
static bool ssReadHTU21(TwoWire &bus, uint8_t addr, float &tempC, float &humPct) {
  bus.beginTransmission(addr); bus.write(0xF3);
  if (bus.endTransmission() != 0) return false;
  delay(55);
  if (bus.requestFrom(addr, (uint8_t)3) != 3) return false;
  uint16_t rawT = (((uint16_t)bus.read() << 8) | bus.read()) & 0xFFFC; bus.read();
  tempC = -46.85f + 175.72f * ((float)rawT / 65536.0f);
  bus.beginTransmission(addr); bus.write(0xF5);
  if (bus.endTransmission() != 0) return false;
  delay(20);
  if (bus.requestFrom(addr, (uint8_t)3) != 3) return false;
  uint16_t rawH = (((uint16_t)bus.read() << 8) | bus.read()) & 0xFFFC; bus.read();
  humPct = -6.0f + 125.0f * ((float)rawH / 65536.0f);
  return (tempC > -40.0f && tempC < 125.0f && humPct >= 0.0f && humPct <= 100.0f);
}`);
  }

  if (families.has("builtin_ahtx0")) {
    lines.push(`
static bool ssReadAHTx0(TwoWire &bus, uint8_t addr, float &tempC, float &humPct) {
  bus.beginTransmission(addr); bus.write(0xAC); bus.write(0x33); bus.write(0x00);
  if (bus.endTransmission() != 0) return false;
  delay(85);
  if (bus.requestFrom(addr, (uint8_t)6) != 6) return false;
  uint8_t b[6]; for (int i = 0; i < 6; i++) b[i] = bus.read();
  if (b[0] & 0x80) return false;
  uint32_t rawH = ((uint32_t)b[1] << 12) | ((uint32_t)b[2] << 4) | (b[3] >> 4);
  uint32_t rawT = (((uint32_t)b[3] & 0x0F) << 16) | ((uint32_t)b[4] << 8) | b[5];
  humPct = ((float)rawH * 100.0f) / 1048576.0f;
  tempC = ((float)rawT * 200.0f) / 1048576.0f - 50.0f;
  return (tempC > -40.0f && tempC < 85.0f && humPct >= 0.0f && humPct <= 100.0f);
}`);
  }

  if (families.has("builtin_tmp117")) {
    lines.push(`
static bool ssReadTMP117(TwoWire &bus, uint8_t addr, float &tempC) {
  bus.beginTransmission(addr); bus.write(0x00);
  if (bus.endTransmission(false) != 0) return false;
  if (bus.requestFrom(addr, (uint8_t)2) != 2) return false;
  int16_t raw = (int16_t)(((uint16_t)bus.read() << 8) | bus.read());
  tempC = raw * 0.0078125f;
  return (tempC > -55.0f && tempC < 150.0f);
}`);
  }

  if (families.has("builtin_bmp280")) {
    lines.push(`
struct SkyBMP280Calib {
  uint8_t addr = 0x76;
  uint16_t T1; int16_t T2, T3;
  uint16_t P1; int16_t P2, P3, P4, P5, P6, P7, P8, P9;
  bool ok = false;
};
static uint16_t ssBmpRead16LE(TwoWire &bus, uint8_t addr, uint8_t reg) {
  bus.beginTransmission(addr); bus.write(reg); bus.endTransmission(false);
  bus.requestFrom(addr, (uint8_t)2);
  return (uint16_t)bus.read() | ((uint16_t)bus.read() << 8);
}
static bool ssInitBMP280(TwoWire &bus, uint8_t addr, SkyBMP280Calib &cal) {
  cal.addr = addr;
  bus.beginTransmission(addr); bus.write(0xD0);
  if (bus.endTransmission(false) != 0) return false;
  if (bus.requestFrom(addr, (uint8_t)1) != 1 || bus.read() != 0x58) return false;
  cal.T1 = ssBmpRead16LE(bus, addr, 0x88); cal.T2 = (int16_t)ssBmpRead16LE(bus, addr, 0x8A); cal.T3 = (int16_t)ssBmpRead16LE(bus, addr, 0x8C);
  cal.P1 = ssBmpRead16LE(bus, addr, 0x8E); cal.P2 = (int16_t)ssBmpRead16LE(bus, addr, 0x90); cal.P3 = (int16_t)ssBmpRead16LE(bus, addr, 0x92);
  cal.P4 = (int16_t)ssBmpRead16LE(bus, addr, 0x94); cal.P5 = (int16_t)ssBmpRead16LE(bus, addr, 0x96); cal.P6 = (int16_t)ssBmpRead16LE(bus, addr, 0x98);
  cal.P7 = (int16_t)ssBmpRead16LE(bus, addr, 0x9A); cal.P8 = (int16_t)ssBmpRead16LE(bus, addr, 0x9C); cal.P9 = (int16_t)ssBmpRead16LE(bus, addr, 0x9E);
  bus.beginTransmission(addr); bus.write(0xF4); bus.write(0x27); bus.endTransmission();
  cal.ok = true;
  return true;
}
static bool ssReadBMP280(TwoWire &bus, const SkyBMP280Calib &cal, float &tempC, float &pressHpa) {
  if (!cal.ok) return false;
  bus.beginTransmission(cal.addr); bus.write(0xF7);
  if (bus.endTransmission(false) != 0) return false;
  if (bus.requestFrom(cal.addr, (uint8_t)6) != 6) return false;
  int32_t adcP = ((int32_t)bus.read() << 12) | ((int32_t)bus.read() << 4) | (bus.read() >> 4);
  int32_t adcT = ((int32_t)bus.read() << 12) | ((int32_t)bus.read() << 4) | (bus.read() >> 4);
  double v1 = (((double)adcT) / 16384.0 - ((double)cal.T1) / 1024.0) * ((double)cal.T2);
  double v2 = ((((double)adcT) / 131072.0 - ((double)cal.T1) / 8192.0) * (((double)adcT) / 131072.0 - ((double)cal.T1) / 8192.0)) * ((double)cal.T3);
  double tFine = v1 + v2; tempC = (float)(tFine / 5120.0);
  double p1 = (tFine / 2.0) - 64000.0;
  double p2 = p1 * p1 * ((double)cal.P6) / 32768.0 + p1 * ((double)cal.P5) * 2.0;
  p2 = (p2 / 4.0) + (((double)cal.P4) * 65536.0);
  p1 = (((double)cal.P3) * p1 * p1 / 524288.0 + ((double)cal.P2) * p1) / 524288.0;
  p1 = (1.0 + p1 / 32768.0) * ((double)cal.P1);
  if (p1 == 0.0) return false;
  double pr = (1048576.0 - (double)adcP - (p2 / 4096.0)) * 6250.0 / p1;
  p1 = ((double)cal.P9) * pr * pr / 2147483648.0; p2 = pr * ((double)cal.P8) / 32768.0;
  pressHpa = (float)((pr + (p1 + p2 + ((double)cal.P7)) / 16.0) / 100.0);
  return (pressHpa > 300.0f && pressHpa < 1200.0f);
}`);
  }

  if (families.has("builtin_dht11")) {
    lines.push(`
static bool ssReadDHT11(uint8_t pin, float &tempC, float &humPct) {
  uint8_t data[5] = {0};
  pinMode(pin, OUTPUT); digitalWrite(pin, HIGH); delay(50);
  digitalWrite(pin, LOW); delay(20);
  digitalWrite(pin, HIGH); delayMicroseconds(30);
  pinMode(pin, INPUT_PULLUP);
  auto waitLvl = [&](int lvl, uint32_t us) -> uint32_t {
    uint32_t s = micros();
    while (digitalRead(pin) == lvl) { if (micros() - s > us) return 0; }
    return micros() - s;
  };
  noInterrupts();
  if (!waitLvl(HIGH, 100) || !waitLvl(LOW, 120) || !waitLvl(HIGH, 120)) { interrupts(); return false; }
  for (int i = 0; i < 40; i++) {
    if (!waitLvl(LOW, 100)) { interrupts(); return false; }
    uint32_t hi = waitLvl(HIGH, 120);
    if (!hi) { interrupts(); return false; }
    data[i / 8] <<= 1;
    if (hi > 40) data[i / 8] |= 1;
  }
  interrupts();
  if ((uint8_t)(data[0] + data[1] + data[2] + data[3]) != data[4] || (data[0] == 0 && data[2] == 0)) return false;
  humPct = (float)data[0] + (float)data[1] * 0.1f;
  tempC = (float)data[2] + (float)data[3] * 0.1f;
  return (tempC >= 0.0f && tempC <= 55.0f && humPct >= 10.0f && humPct <= 99.0f);
}`);
  }

  if (families.has("builtin_hcsr04")) {
    lines.push(`
static bool ssReadHCSR04(uint8_t trigPin, uint8_t echoPin, float &distCm) {
  digitalWrite(trigPin, LOW); delayMicroseconds(2);
  digitalWrite(trigPin, HIGH); delayMicroseconds(10);
  digitalWrite(trigPin, LOW);
  unsigned long us = pulseIn(echoPin, HIGH, 30000UL);
  if (us == 0) return false;
  distCm = (float)us * 0.0343f * 0.5f;
  return (distCm >= 2.0f && distCm <= 400.0f);
}`);
  }

  if (families.has("builtin_mhz19")) {
    lines.push(`
static bool ssReadMHZ19(Stream &ser, float &co2Ppm, float &tempC) {
  static const uint8_t cmd[9] = {0xFF,0x01,0x86,0x00,0x00,0x00,0x00,0x00,0x79};
  while (ser.available()) ser.read();
  ser.write(cmd, 9);
  uint8_t resp[9] = {0};
  if (ser.readBytes(resp, 9) != 9 || resp[0] != 0xFF || resp[1] != 0x86) return false;
  co2Ppm = (float)((uint16_t)resp[2] << 8 | resp[3]);
  tempC = (float)resp[4] - 40.0f;
  return (co2Ppm >= 350.0f && co2Ppm <= 10000.0f);
}`);
  }

  if (families.has("builtin_senseair_s8")) {
    lines.push(`
static bool ssReadSenseairS8(Stream &ser, float &co2Ppm) {
  static const uint8_t cmd[7] = {0xFE,0x44,0x00,0x08,0x02,0x9F,0x25};
  while (ser.available()) ser.read();
  ser.write(cmd, 7);
  uint8_t resp[7] = {0};
  if (ser.readBytes(resp, 7) != 7 || resp[0] != 0xFE || resp[1] != 0x44) return false;
  co2Ppm = (float)((uint16_t)resp[3] << 8 | resp[4]);
  return (co2Ppm >= 350.0f && co2Ppm <= 10000.0f);
}`);
  }

  if (families.has("builtin_pmsx003")) {
    lines.push(`
static bool ssReadPMSx003(Stream &ser, float &pm1, float &pm25, float &pm10) {
  uint8_t buf[32];
  unsigned long t0 = millis();
  while (millis() - t0 < 1500) {
    if (ser.available() >= 32) {
      if (ser.read() == 0x42 && ser.peek() == 0x4D) {
        buf[0] = 0x42; ser.readBytes(buf + 1, 31);
        pm1 = (float)((uint16_t)buf[10] << 8 | buf[11]);
        pm25 = (float)((uint16_t)buf[12] << 8 | buf[13]);
        pm10 = (float)((uint16_t)buf[14] << 8 | buf[15]);
        return true;
      }
    }
    delay(5);
  }
  return false;
}`);
  }

  if (families.has("builtin_sds011")) {
    lines.push(`
static bool ssReadSDS011(Stream &ser, float &pm25, float &pm10) {
  uint8_t buf[10];
  unsigned long t0 = millis();
  while (millis() - t0 < 1500) {
    if (ser.available() >= 10 && ser.read() == 0xAA && ser.peek() == 0xC0) {
      buf[0] = 0xAA; ser.readBytes(buf + 1, 9);
      pm25 = (float)((uint16_t)buf[3] << 8 | buf[2]) / 10.0f;
      pm10 = (float)((uint16_t)buf[5] << 8 | buf[4]) / 10.0f;
      return true;
    }
    delay(5);
  }
  return false;
}`);
  }

  if (families.has("builtin_imu_i2c")) {
    lines.push(`
static bool ssReadBMI160(TwoWire &bus, uint8_t addr, float &accelG) {
  bus.beginTransmission(addr); bus.write(0x12);
  if (bus.endTransmission(false) != 0) return false;
  if (bus.requestFrom(addr, (uint8_t)6) != 6) return false;
  int16_t ax = (int16_t)(bus.read() | (bus.read() << 8));
  int16_t ay = (int16_t)(bus.read() | (bus.read() << 8));
  int16_t az = (int16_t)(bus.read() | (bus.read() << 8));
  accelG = sqrtf((ax*ax + ay*ay + az*az)) / 16384.0f;
  return true;
}`);
  }

  // Per-instance global declarations, init statements, and read statements
  const decls = [];
  const inits = [];
  const reads = [];

  for (const { idx, entry, meta } of entries) {
    const f = meta.driverFamily;
    const addr = entry.address || meta.defaultAddress || "0x44";
    const pin = entry.pin ?? 4;
    const echoPin = entry.echoPin ?? 5;
    const rxPin = entry.rxPin ?? 16;
    const txPin = entry.txPin ?? 17;
    const dePin = entry.dePin ?? 4;
    const uartExpr = isEsp32 ? `Serial1` : `Serial`;

    switch (f) {
      case "builtin_sht3x":
        reads.push(`  { float t = NAN, h = NAN; if (ssReadSHT3x(SkyWire, ${addr}, t, h)) { out.t = t; out.hasT = true; out.h = h; out.hasH = true; any = true; } }`);
        break;
      case "builtin_sht4x":
        reads.push(`  { float t = NAN, h = NAN; if (ssReadSHT4x(SkyWire, ${addr}, t, h)) { out.t = t; out.hasT = true; out.h = h; out.hasH = true; any = true; } }`);
        break;
      case "builtin_htu21_sht2x":
        reads.push(`  { float t = NAN, h = NAN; if (ssReadHTU21(SkyWire, ${addr}, t, h)) { out.t = t; out.hasT = true; out.h = h; out.hasH = true; any = true; } }`);
        break;
      case "builtin_ahtx0":
        reads.push(`  { float t = NAN, h = NAN; if (ssReadAHTx0(SkyWire, ${addr}, t, h)) { out.t = t; out.hasT = true; out.h = h; out.hasH = true; any = true; } }`);
        break;
      case "builtin_tmp117":
        reads.push(`  { float t = NAN; if (ssReadTMP117(SkyWire, ${addr}, t)) { out.t = t; out.hasT = true; any = true; } }`);
        break;
      case "builtin_bmp280":
        decls.push(`static SkyBMP280Calib g_bmp280_${idx};`);
        inits.push(`  ssInitBMP280(SkyWire, ${addr}, g_bmp280_${idx});`);
        reads.push(`  { float tb = NAN, p = NAN; if (ssReadBMP280(SkyWire, g_bmp280_${idx}, tb, p)) { out.p = p; out.hasP = true; if (!out.hasT) { out.t = tb; out.hasT = true; } any = true; } }`);
        break;
      case "builtin_dht11":
        reads.push(`  { float t = NAN, h = NAN; for (int i = 0; i < 3; i++) { if (ssReadDHT11(${pin}, t, h)) { out.t = t; out.hasT = true; out.h = h; out.hasH = true; any = true; break; } delay(300); } }`);
        break;
      case "lib_dht22":
        decls.push(`static DHT g_dht22_${idx}(${pin}, DHT22);`);
        inits.push(`  g_dht22_${idx}.begin();`);
        reads.push(`  { float t = g_dht22_${idx}.readTemperature(), h = g_dht22_${idx}.readHumidity(); if (!isnan(t)) { out.t = t; out.hasT = true; any = true; } if (!isnan(h)) { out.h = h; out.hasH = true; } }`);
        break;
      case "lib_ds18b20":
        decls.push(`static OneWire g_ow_${idx}(${pin});\nstatic DallasTemperature g_ds_${idx}(&g_ow_${idx});`);
        inits.push(`  g_ds_${idx}.begin();`);
        reads.push(`  { g_ds_${idx}.requestTemperatures(); float t = g_ds_${idx}.getTempCByIndex(0); if (t > -55.0f && t < 125.0f) { out.t = t; out.hasT = true; any = true; } }`);
        break;
      case "builtin_tmp36":
        reads.push(`  { float mv = (analogRead(${pin}) / ${adcMax}) * ${vRef} * 1000.0f; out.t = (mv - 500.0f) / 10.0f; out.hasT = true; any = true; }`);
        break;
      case "builtin_lm35":
        reads.push(`  { float mv = (analogRead(${pin}) / ${adcMax}) * ${vRef} * 1000.0f; out.t = mv / 10.0f; out.hasT = true; any = true; }`);
        break;
      case "lib_bme280":
        decls.push(`static Adafruit_BME280 g_bme280_${idx};`);
        inits.push(`  g_bme280_${idx}.begin(${addr}, &SkyWire);`);
        reads.push(`  { float t = g_bme280_${idx}.readTemperature(), h = g_bme280_${idx}.readHumidity(), p = g_bme280_${idx}.readPressure() / 100.0f; if (!isnan(t)) { out.t = t; out.hasT = true; any = true; } if (!isnan(h)) { out.h = h; out.hasH = true; } if (!isnan(p) && p > 300.0f) { out.p = p; out.hasP = true; } }`);
        break;
      case "lib_bme680":
        decls.push(`static Adafruit_BME680 g_bme680_${idx}(&SkyWire);`);
        inits.push(`  g_bme680_${idx}.begin(${addr}); g_bme680_${idx}.setGasHeater(320, 150);`);
        reads.push(`  if (g_bme680_${idx}.performReading()) { out.t = g_bme680_${idx}.temperature; out.hasT = true; out.h = g_bme680_${idx}.humidity; out.hasH = true; out.p = g_bme680_${idx}.pressure / 100.0f; out.hasP = true; out.iaq = g_bme680_${idx}.gas_resistance / 1000.0f; out.hasIaq = true; any = true; }`);
        break;
      case "lib_bmp180":
        decls.push(`static Adafruit_BMP085 g_bmp180_${idx};`);
        inits.push(`  g_bmp180_${idx}.begin(BMP085_ULTRAHIGHRES, &SkyWire);`);
        reads.push(`  { float p = g_bmp180_${idx}.readPressure() / 100.0f; if (p > 300.0f) { out.p = p; out.hasP = true; any = true; } if (!out.hasT) { out.t = g_bmp180_${idx}.readTemperature(); out.hasT = true; } }`);
        break;
      case "lib_bmp3xx":
        decls.push(`static Adafruit_BMP3XX g_bmp3_${idx};`);
        inits.push(`  g_bmp3_${idx}.begin_I2C(${addr}, &SkyWire);`);
        reads.push(`  if (g_bmp3_${idx}.performReading()) { out.p = g_bmp3_${idx}.pressure / 100.0f; out.hasP = true; if (!out.hasT) { out.t = g_bmp3_${idx}.temperature; out.hasT = true; } any = true; }`);
        break;
      case "lib_dps310":
        decls.push(`static Adafruit_DPS310 g_dps310_${idx};`);
        inits.push(`  g_dps310_${idx}.begin_I2C(${addr}, &SkyWire);`);
        reads.push(`  { sensors_event_t te, pe; if (g_dps310_${idx}.getEvents(&te, &pe)) { out.p = pe.pressure; out.hasP = true; if (!out.hasT) { out.t = te.temperature; out.hasT = true; } any = true; } }`);
        break;
      case "lib_lps22":
        decls.push(`static Adafruit_LPS22 g_lps22_${idx};`);
        inits.push(`  g_lps22_${idx}.begin_I2C(${addr}, &SkyWire);`);
        reads.push(`  { sensors_event_t pe, te; if (g_lps22_${idx}.getEvent(&pe, &te)) { out.p = pe.pressure; out.hasP = true; if (!out.hasT) { out.t = te.temperature; out.hasT = true; } any = true; } }`);
        break;
      case "lib_ms5611":
        decls.push(`static MS5611 g_ms5611_${idx}(${addr});`);
        inits.push(`  g_ms5611_${idx}.begin();`);
        reads.push(`  if (g_ms5611_${idx}.read() == MS5611_READ_OK) { out.p = g_ms5611_${idx}.getPressure(); out.hasP = true; if (!out.hasT) { out.t = g_ms5611_${idx}.getTemperature(); out.hasT = true; } any = true; }`);
        break;
      case "lib_sgp30":
        decls.push(`static Adafruit_SGP30 g_sgp30_${idx};`);
        inits.push(`  g_sgp30_${idx}.begin(&SkyWire);`);
        reads.push(`  if (g_sgp30_${idx}.IAQmeasure()) { out.co2 = g_sgp30_${idx}.eCO2; out.hasCo2 = true; out.tvoc = g_sgp30_${idx}.TVOC; out.hasTvoc = true; any = true; }`);
        break;
      case "lib_sgp40":
        decls.push(`static Adafruit_SGP40 g_sgp40_${idx};`);
        inits.push(`  g_sgp40_${idx}.begin(&SkyWire);`);
        reads.push(`  { out.iaq = (float)g_sgp40_${idx}.measureVocIndex(out.hasT ? out.t : 25.0f, out.hasH ? out.h : 50.0f); out.hasIaq = true; any = true; }`);
        break;
      case "lib_sgp41":
        decls.push(`static SensirionI2CSgp41 g_sgp41_${idx};`);
        inits.push(`  g_sgp41_${idx}.begin(SkyWire);`);
        reads.push(`  { uint16_t srawVoc = 0, srawNox = 0; if (g_sgp41_${idx}.measureRawSignals(0x8000, 0x6666, srawVoc, srawNox) == 0) { out.iaq = (float)srawVoc; out.hasIaq = true; out.tvoc = (float)srawNox; out.hasTvoc = true; any = true; } }`);
        break;
      case "lib_ccs811":
        decls.push(`static Adafruit_CCS811 g_ccs811_${idx};`);
        inits.push(`  g_ccs811_${idx}.begin(${addr}, &SkyWire);`);
        reads.push(`  if (g_ccs811_${idx}.available() && !g_ccs811_${idx}.readData()) { out.co2 = g_ccs811_${idx}.geteCO2(); out.hasCo2 = true; out.tvoc = g_ccs811_${idx}.getTVOC(); out.hasTvoc = true; any = true; }`);
        break;
      case "lib_ens160":
        decls.push(`static SparkFun_ENS160 g_ens160_${idx};`);
        inits.push(`  if (g_ens160_${idx}.begin(SkyWire, ${addr})) g_ens160_${idx}.setOperatingMode(SFE_ENS160_STANDARD);`);
        reads.push(`  if (g_ens160_${idx}.checkDataStatus()) { out.iaq = g_ens160_${idx}.getAQI(); out.hasIaq = true; out.co2 = g_ens160_${idx}.getECO2(); out.hasCo2 = true; out.tvoc = g_ens160_${idx}.getTVOC(); out.hasTvoc = true; any = true; }`);
        break;
      case "lib_scd30":
        decls.push(`static Adafruit_SCD30 g_scd30_${idx};`);
        inits.push(`  g_scd30_${idx}.begin(${addr}, &SkyWire);`);
        reads.push(`  if (g_scd30_${idx}.dataReady() && g_scd30_${idx}.read()) { out.co2 = g_scd30_${idx}.CO2; out.hasCo2 = true; out.t = g_scd30_${idx}.temperature; out.hasT = true; out.h = g_scd30_${idx}.relative_humidity; out.hasH = true; any = true; }`);
        break;
      case "lib_scd4x":
        decls.push(`static SensirionI2CScd4x g_scd4x_${idx};`);
        inits.push(`  g_scd4x_${idx}.begin(SkyWire); g_scd4x_${idx}.stopPeriodicMeasurement(); g_scd4x_${idx}.startPeriodicMeasurement();`);
        reads.push(`  { uint16_t c = 0; float t = 0, h = 0; if (g_scd4x_${idx}.readMeasurement(c, t, h) == 0 && c > 0) { out.co2 = (float)c; out.hasCo2 = true; out.t = t; out.hasT = true; out.h = h; out.hasH = true; any = true; } }`);
        break;
      case "lib_sps30":
        decls.push(`static SensirionI2cSps30 g_sps30_${idx};`);
        inits.push(`  g_sps30_${idx}.begin(SkyWire, ${addr}); g_sps30_${idx}.startMeasurement(SPS30_OUTPUT_FORMAT_OUTPUT_FORMAT_FLOAT);`);
        reads.push(`  { float p1=0,p25=0,p4=0,p10=0,n05=0,n1=0,n25=0,n4=0,n10=0,typ=0; if (g_sps30_${idx}.readMeasurementValuesFloat(p1,p25,p4,p10,n05,n1,n25,n4,n10,typ)==0) { out.pm1=p1; out.hasPm1=true; out.pm25=p25; out.hasPm25=true; out.pm10=p10; out.hasPm10=true; any=true; } }`);
        break;
      case "builtin_mhz19":
        if (isEsp32) inits.push(`  Serial1.begin(9600, SERIAL_8N1, ${rxPin}, ${txPin});`);
        reads.push(`  { float c=0,t=0; if (ssReadMHZ19(${uartExpr}, c, t)) { out.co2 = c; out.hasCo2 = true; if (!out.hasT) { out.t = t; out.hasT = true; } any = true; } }`);
        break;
      case "builtin_senseair_s8":
        if (isEsp32) inits.push(`  Serial1.begin(9600, SERIAL_8N1, ${rxPin}, ${txPin});`);
        reads.push(`  { float c=0; if (ssReadSenseairS8(${uartExpr}, c)) { out.co2 = c; out.hasCo2 = true; any = true; } }`);
        break;
      case "builtin_pmsx003":
        if (isEsp32) inits.push(`  Serial1.begin(9600, SERIAL_8N1, ${rxPin}, ${txPin});`);
        reads.push(`  { float p1=0,p25=0,p10=0; if (ssReadPMSx003(${uartExpr}, p1, p25, p10)) { out.pm1=p1; out.hasPm1=true; out.pm25=p25; out.hasPm25=true; out.pm10=p10; out.hasPm10=true; any=true; } }`);
        break;
      case "builtin_sds011":
        if (isEsp32) inits.push(`  Serial1.begin(9600, SERIAL_8N1, ${rxPin}, ${txPin});`);
        reads.push(`  { float p25=0,p10=0; if (ssReadSDS011(${uartExpr}, p25, p10)) { out.pm25=p25; out.hasPm25=true; out.pm10=p10; out.hasPm10=true; any=true; } }`);
        break;
      case "lib_bh1750":
        decls.push(`static BH1750 g_bh1750_${idx}(${addr});`);
        inits.push(`  g_bh1750_${idx}.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, ${addr}, &SkyWire);`);
        reads.push(`  { float lx = g_bh1750_${idx}.readLightLevel(); if (lx >= 0.0f) { out.lux = lx; out.hasLux = true; any = true; } }`);
        break;
      case "lib_veml7700":
        decls.push(`static Adafruit_VEML7700 g_veml7700_${idx};`);
        inits.push(`  g_veml7700_${idx}.begin(&SkyWire);`);
        reads.push(`  { out.lux = g_veml7700_${idx}.readLux(); out.hasLux = true; any = true; }`);
        break;
      case "lib_tsl2561":
        decls.push(`static Adafruit_TSL2561_Unified g_tsl2561_${idx}(${addr}, ${100 + idx});`);
        inits.push(`  g_tsl2561_${idx}.begin(&SkyWire);`);
        reads.push(`  { sensors_event_t ev; g_tsl2561_${idx}.getEvent(&ev); if (ev.light >= 0) { out.lux = ev.light; out.hasLux = true; any = true; } }`);
        break;
      case "lib_tsl2591":
        decls.push(`static Adafruit_TSL2591 g_tsl2591_${idx}(${2591 + idx});`);
        inits.push(`  g_tsl2591_${idx}.begin(&SkyWire);`);
        reads.push(`  { uint32_t lum = g_tsl2591_${idx}.getFullLuminosity(); out.lux = g_tsl2591_${idx}.calculateLux(lum & 0xFFFF, lum >> 16); out.hasLux = true; any = true; }`);
        break;
      case "lib_veml6075":
        decls.push(`static Adafruit_VEML6075 g_veml6075_${idx};`);
        inits.push(`  g_veml6075_${idx}.begin(VEML6075_100MS, false, false, &SkyWire);`);
        reads.push(`  { out.uv = g_veml6075_${idx}.readUVI(); out.hasUv = true; any = true; }`);
        break;
      case "lib_ltr390":
        decls.push(`static Adafruit_LTR390 g_ltr390_${idx};`);
        inits.push(`  g_ltr390_${idx}.begin(&SkyWire); g_ltr390_${idx}.setMode(LTR390_MODE_UVS);`);
        reads.push(`  if (g_ltr390_${idx}.newDataAvailable()) { out.uv = (float)g_ltr390_${idx}.readUVS() / 2300.0f; out.hasUv = true; any = true; }`);
        break;
      case "builtin_ldr":
        reads.push(`  { float ratio = analogRead(${pin}) / ${adcMax}; out.lux = ratio * 1000.0f; out.hasLux = true; any = true; }`);
        break;
      case "builtin_anemometer":
        decls.push(`static volatile uint32_t g_windPulses_${idx} = 0;\nstatic uint32_t g_windLastMs_${idx} = 0;\nstatic void ${isEsp32 || isEsp8266 ? "IRAM_ATTR " : ""}onWindPulse_${idx}() { g_windPulses_${idx}++; }`);
        inits.push(`  pinMode(${pin}, INPUT_PULLUP); attachInterrupt(digitalPinToInterrupt(${pin}), onWindPulse_${idx}, FALLING); g_windLastMs_${idx} = millis();`);
        reads.push(`  { uint32_t dt = millis() - g_windLastMs_${idx}; uint32_t cnt = g_windPulses_${idx}; g_windPulses_${idx} = 0; g_windLastMs_${idx} = millis(); if (dt > 0) { out.w = ((float)cnt / (dt / 1000.0f)) * 0.667f; out.hasW = true; any = true; } }`);
        break;
      case "builtin_wind_vane":
        reads.push(`  { float deg = (analogRead(${pin}) / ${adcMax}) * 360.0f; out.wd = deg; out.hasWd = true; any = true; }`);
        break;
      case "builtin_rain_gauge":
        decls.push(`static volatile uint32_t g_rainTips_${idx} = 0;\nstatic void ${isEsp32 || isEsp8266 ? "IRAM_ATTR " : ""}onRainTip_${idx}() { g_rainTips_${idx}++; }`);
        inits.push(`  pinMode(${pin}, INPUT_PULLUP); attachInterrupt(digitalPinToInterrupt(${pin}), onRainTip_${idx}, FALLING);`);
        reads.push(`  { uint32_t tips = g_rainTips_${idx}; g_rainTips_${idx} = 0; out.r = tips * 0.2794f; out.hasR = true; any = true; }`);
        break;
      case "builtin_solar":
        reads.push(`  { out.sol = (analogRead(${pin}) / ${adcMax}) * 1500.0f; out.hasSol = true; any = true; }`);
        break;
      case "builtin_soil":
        reads.push(`  { float pct = 100.0f - (analogRead(${pin}) / ${adcMax}) * 100.0f; out.sm = constrain(pct, 0.0f, 100.0f); out.hasSm = true; any = true; }`);
        break;
      case "builtin_water_lvl":
        reads.push(`  { out.water_lvl = (analogRead(${pin}) / ${adcMax}) * 100.0f; out.hasWaterLvl = true; any = true; }`);
        break;
      case "builtin_flow":
        decls.push(`static volatile uint32_t g_flowPulses_${idx} = 0;\nstatic uint32_t g_flowLastMs_${idx} = 0;\nstatic void ${isEsp32 || isEsp8266 ? "IRAM_ATTR " : ""}onFlowPulse_${idx}() { g_flowPulses_${idx}++; }`);
        inits.push(`  pinMode(${pin}, INPUT_PULLUP); attachInterrupt(digitalPinToInterrupt(${pin}), onFlowPulse_${idx}, RISING); g_flowLastMs_${idx} = millis();`);
        reads.push(`  { uint32_t dt = millis() - g_flowLastMs_${idx}; uint32_t cnt = g_flowPulses_${idx}; g_flowPulses_${idx} = 0; g_flowLastMs_${idx} = millis(); if (dt > 0) { out.flow_lpm = ((float)cnt / (dt / 1000.0f)) / 7.5f; out.hasFlow = true; any = true; } }`);
        break;
      case "builtin_ph":
        reads.push(`  { float v = (analogRead(${pin}) / ${adcMax}) * ${vRef}; out.ph = 7.0f + ((2.5f - v) / 0.18f); out.hasPh = true; any = true; }`);
        break;
      case "builtin_ec_tds":
        reads.push(`  { float v = (analogRead(${pin}) / ${adcMax}) * ${vRef}; out.ec_us = (133.42f*v*v*v - 255.86f*v*v + 857.39f*v); out.hasEc = true; any = true; }`);
        break;
      case "builtin_hcsr04":
        inits.push(`  pinMode(${pin}, OUTPUT); pinMode(${echoPin}, INPUT);`);
        reads.push(`  { float d = NAN; if (ssReadHCSR04(${pin}, ${echoPin}, d)) { out.dist_cm = d; out.hasDist = true; any = true; } }`);
        break;
      case "lib_vl53l0x":
        decls.push(`static Adafruit_VL53L0X g_vl53l0x_${idx};`);
        inits.push(`  g_vl53l0x_${idx}.begin(${addr}, false, &SkyWire);`);
        reads.push(`  { VL53L0X_RangingMeasurementData_t m; g_vl53l0x_${idx}.rangingTest(&m, false); if (m.RangeStatus != 4) { out.dist_cm = m.RangeMilliMeter / 10.0f; out.hasDist = true; any = true; } }`);
        break;
      case "lib_vl53l1x":
        decls.push(`static VL53L1X g_vl53l1x_${idx};`);
        inits.push(`  g_vl53l1x_${idx}.setBus(&SkyWire); g_vl53l1x_${idx}.setTimeout(500); if (g_vl53l1x_${idx}.init()) { g_vl53l1x_${idx}.setDistanceMode(VL53L1X::Long); g_vl53l1x_${idx}.startContinuous(50); }`);
        reads.push(`  { uint16_t mm = g_vl53l1x_${idx}.read(); if (!g_vl53l1x_${idx}.timeoutOccurred()) { out.dist_cm = mm / 10.0f; out.hasDist = true; any = true; } }`);
        break;
      case "lib_ld2410":
        decls.push(`static ld2410 g_ld2410_${idx};`);
        if (isEsp32) inits.push(`  Serial1.begin(256000, SERIAL_8N1, ${rxPin}, ${txPin}); g_ld2410_${idx}.begin(Serial1);`);
        else inits.push(`  g_ld2410_${idx}.begin(Serial);`);
        reads.push(`  g_ld2410_${idx}.read(); if (g_ld2410_${idx}.isConnected()) { out.motion = g_ld2410_${idx}.presenceDetected() ? 1 : 0; out.hasMotion = true; out.dist_cm = (float)g_ld2410_${idx}.stationaryTargetDistance(); out.hasDist = true; any = true; }`);
        break;
      case "lib_mpu6050":
        decls.push(`static Adafruit_MPU6050 g_mpu6050_${idx};`);
        inits.push(`  g_mpu6050_${idx}.begin(${addr}, &SkyWire);`);
        reads.push(`  { sensors_event_t a, g, te; if (g_mpu6050_${idx}.getEvent(&a, &g, &te)) { out.accel_g = sqrtf(a.acceleration.x*a.acceleration.x + a.acceleration.y*a.acceleration.y + a.acceleration.z*a.acceleration.z) / 9.81f; out.hasAccel = true; any = true; } }`);
        break;
      case "lib_mpu9250":
        decls.push(`static MPU9250 g_mpu9250_${idx};`);
        inits.push(`  g_mpu9250_${idx}.setup(${addr}, MPU9250Setting(), SkyWire);`);
        reads.push(`  if (g_mpu9250_${idx}.update()) { out.accel_g = sqrtf(sq(g_mpu9250_${idx}.getAccX())+sq(g_mpu9250_${idx}.getAccY())+sq(g_mpu9250_${idx}.getAccZ())); out.hasAccel = true; any = true; }`);
        break;
      case "builtin_imu_i2c":
        reads.push(`  { float ag = 0; if (ssReadBMI160(SkyWire, ${addr}, ag)) { out.accel_g = ag; out.hasAccel = true; any = true; } }`);
        break;
      case "lib_lis3dh":
        decls.push(`static Adafruit_LIS3DH g_lis3dh_${idx}(&SkyWire);`);
        inits.push(`  g_lis3dh_${idx}.begin(${addr});`);
        reads.push(`  { sensors_event_t ev; if (g_lis3dh_${idx}.getEvent(&ev)) { out.accel_g = sqrtf(ev.acceleration.x*ev.acceleration.x+ev.acceleration.y*ev.acceleration.y+ev.acceleration.z*ev.acceleration.z)/9.81f; out.hasAccel = true; any = true; } }`);
        break;
      case "lib_ina219":
        decls.push(`static Adafruit_INA219 g_ina219_${idx}(${addr});`);
        inits.push(`  g_ina219_${idx}.begin(&SkyWire);`);
        reads.push(`  { out.v = g_ina219_${idx}.getBusVoltage_V(); out.hasV = true; out.current_a = g_ina219_${idx}.getCurrent_mA() / 1000.0f; out.hasCurrent = true; out.power_w = g_ina219_${idx}.getPower_mW() / 1000.0f; out.hasPower = true; any = true; }`);
        break;
      case "lib_ina226":
        decls.push(`static INA226 g_ina226_${idx}(${addr}, &SkyWire);`);
        inits.push(`  g_ina226_${idx}.begin();`);
        reads.push(`  { out.v = g_ina226_${idx}.getBusVoltage(); out.hasV = true; out.current_a = g_ina226_${idx}.getCurrent(); out.hasCurrent = true; out.power_w = g_ina226_${idx}.getPower(); out.hasPower = true; any = true; }`);
        break;
      case "lib_ina3221":
        decls.push(`static Adafruit_INA3221 g_ina3221_${idx};`);
        inits.push(`  g_ina3221_${idx}.begin(${addr}, &SkyWire);`);
        reads.push(`  { out.v = g_ina3221_${idx}.getBusVoltage(0); out.hasV = true; out.current_a = g_ina3221_${idx}.getCurrentAmps(0); out.hasCurrent = true; any = true; }`);
        break;
      case "builtin_acs712":
        reads.push(`  { float v = (analogRead(${pin}) / ${adcMax}) * ${vRef}; out.current_a = (v - 2.5f) / 0.100f; out.hasCurrent = true; any = true; }`);
        break;
      case "lib_pzem004t":
        decls.push(isEsp32 ? `static PZEM004Tv30 g_pzem_${idx}(Serial1, ${rxPin}, ${txPin});` : `static PZEM004Tv30 g_pzem_${idx}(Serial);`);
        reads.push(`  { float v = g_pzem_${idx}.voltage(); if (!isnan(v)) { out.v = v; out.hasV = true; out.current_a = g_pzem_${idx}.current(); out.hasCurrent = true; out.power_w = g_pzem_${idx}.power(); out.hasPower = true; out.energy_kwh = g_pzem_${idx}.energy(); out.hasEnergy = true; any = true; } }`);
        break;
      case "lib_ads1115":
        decls.push(`static Adafruit_ADS1115 g_ads_${idx};`);
        inits.push(`  g_ads_${idx}.begin(${addr}, &SkyWire);`);
        reads.push(`  { out.v = g_ads_${idx}.computeVolts(g_ads_${idx}.readADC_SingleEnded(0)); out.hasV = true; any = true; }`);
        break;
      case "lib_tinygps":
        decls.push(`static TinyGPSPlus g_gps_${idx};`);
        if (isEsp32) inits.push(`  Serial1.begin(9600, SERIAL_8N1, ${rxPin}, ${txPin});`);
        reads.push(`  { while (${uartExpr}.available()) g_gps_${idx}.encode(${uartExpr}.read()); if (g_gps_${idx}.location.isValid()) { out.lat = g_gps_${idx}.location.lat(); out.lon = g_gps_${idx}.location.lng(); out.hasGps = true; any = true; } }`);
        break;
      case "lib_modbus":
        decls.push(`static ModbusMaster g_modbus_${idx};`);
        if (isEsp32) inits.push(`  pinMode(${dePin}, OUTPUT); digitalWrite(${dePin}, LOW); Serial1.begin(9600, SERIAL_8N1, ${rxPin}, ${txPin}); g_modbus_${idx}.begin(1, Serial1);`);
        else inits.push(`  pinMode(${dePin}, OUTPUT); digitalWrite(${dePin}, LOW); g_modbus_${idx}.begin(1, Serial);`);
        reads.push(`  if (g_modbus_${idx}.readHoldingRegisters(0x0000, 1) == g_modbus_${idx}.ku8MBSuccess) { out.custom_val = (float)g_modbus_${idx}.getResponseBuffer(0) / 10.0f; out.hasCustom = true; any = true; }`);
        break;
      case "builtin_pulse":
        decls.push(`static volatile uint32_t g_pulses_${idx} = 0;\nstatic void ${isEsp32 || isEsp8266 ? "IRAM_ATTR " : ""}onPulse_${idx}() { g_pulses_${idx}++; }`);
        inits.push(`  pinMode(${pin}, INPUT_PULLUP); attachInterrupt(digitalPinToInterrupt(${pin}), onPulse_${idx}, FALLING);`);
        reads.push(`  { out.pulses = g_pulses_${idx}; g_pulses_${idx} = 0; out.hasPulses = true; any = true; }`);
        break;
      case "builtin_analog_raw":
        reads.push(`  { out.custom_val = (float)analogRead(${pin}); out.hasCustom = true; any = true; }`);
        break;
      case "builtin_analog_v":
        reads.push(`  { out.v = (analogRead(${pin}) / ${adcMax}) * ${vRef}; out.hasV = true; any = true; }`);
        break;
      case "builtin_digital_in":
        inits.push(`  pinMode(${pin}, INPUT_PULLUP);`);
        reads.push(`  { int st = digitalRead(${pin}); out.state = st; out.hasState = true; out.motion = st; out.hasMotion = true; any = true; }`);
        break;
      case "builtin_custom":
      default:
        inits.push(`  pinMode(${pin}, INPUT);`);
        reads.push(`  { /* Custom user sensor on GPIO${pin} */ out.custom_val = (float)analogRead(${pin}); out.hasCustom = true; any = true; }`);
        break;
    }
  }

  lines.push(...decls, "");
  lines.push("static void skyInitSensors() {");
  if (board.powerInit === "axp192_m5stickc") {
    lines.push("  Wire.begin(21, 22, 100000);");
    lines.push("  Wire.beginTransmission(0x34); Wire.write(0x12); Wire.write(0x4D); Wire.endTransmission();");
    lines.push("  delay(100);");
  } else if (board.powerInit === "hold_pin_g4_plus2") {
    lines.push("  pinMode(4, OUTPUT); digitalWrite(4, HIGH); // M5StickC Plus2 power HOLD");
  }
  if (needsI2c) {
    if (isEsp32) {
      lines.push("  SkyWire.begin(SKY_I2C_SDA, SKY_I2C_SCL, 100000);");
    } else if (isEsp8266) {
      lines.push("  SkyWire.begin(SKY_I2C_SDA, SKY_I2C_SCL);");
    } else {
      lines.push("  SkyWire.begin();");
    }
  }
  lines.push(...inits);
  lines.push("}\n");

  lines.push("static bool skyReadAllSensors(SkySample &out) {");
  lines.push("  bool any = false;");
  lines.push(...reads);
  lines.push("  return any;");
  lines.push("}\n");

  return lines.join("\n");
}

module.exports = { generateDriversHeader };
