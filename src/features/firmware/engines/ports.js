const { execFile } = require("child_process");
const { findPioPython, findEsptool } = require("./platformio");

function classifyAdapter(deviceId, name) {
  const id = String(deviceId || "").toUpperCase();
  const nm = String(name || "");
  if (id.includes("BTHENUM")) return { kind: "bluetooth", chipHint: "Bluetooth Virtual COM" };
  if (id.includes("VID_0403") && id.includes("PID_6001")) return { kind: "usb", chipHint: "FTDI FT232 / M5Stack" };
  if (id.includes("VID_1A86") && id.includes("PID_7523")) return { kind: "usb", chipHint: "CH340 (ESP8266 / ESP32)" };
  if (id.includes("VID_10C4") && id.includes("PID_EA60")) return { kind: "usb", chipHint: "CP210x (ESP32 / NodeMCU)" };
  if (id.includes("VID_303A")) return { kind: "usb", chipHint: "Espressif Native USB (ESP32-S3/C3)" };
  if (nm.includes("USB")) return { kind: "usb", chipHint: "USB Serial" };
  return { kind: "other", chipHint: "Serial Port" };
}

function listComPorts(includeBluetooth = false) {
  return new Promise((resolve) => {
    const psCmd =
      "Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match 'COM\\d+' } | " +
      "Select-Object Name, DeviceID, Status | ConvertTo-Json -Compress";
    execFile("powershell.exe", ["-NoProfile", "-Command", psCmd], { windowsHide: true, timeout: 10000 }, (err, stdout) => {
      if (err || !stdout.trim()) return resolve([]);
      try {
        let items = JSON.parse(stdout);
        if (!Array.isArray(items)) items = [items];
        const parsed = items
          .map((item) => {
            const m = String(item.Name || "").match(/\((COM\d+)\)/i);
            if (!m) return null;
            const info = classifyAdapter(item.DeviceID, item.Name);
            const vidMatch = String(item.DeviceID || "").match(/VID_([0-9A-F]{4})/i);
            const pidMatch = String(item.DeviceID || "").match(/PID_([0-9A-F]{4})/i);
            return {
              port: m[1].toUpperCase(),
              name: item.Name,
              deviceId: item.DeviceID,
              vidPid: vidMatch && pidMatch ? `${vidMatch[1].toUpperCase()}:${pidMatch[1].toUpperCase()}` : null,
              kind: info.kind,
              chipHint: info.chipHint,
            };
          })
          .filter(Boolean)
          .filter((p) => includeBluetooth || p.kind !== "bluetooth")
          .sort((a, b) => Number(a.port.slice(3)) - Number(b.port.slice(3)));
        resolve(parsed);
      } catch {
        resolve([]);
      }
    });
  });
}

function probePortChip(comPort) {
  return new Promise((resolve) => {
    const esptool = findEsptool();
    if (!esptool) {
      return resolve({ ok: false, error: "esptool.py not found in PlatformIO packages" });
    }
    const py = findPioPython();
    execFile(
      py,
      [esptool, "--port", comPort, "--baud", "115200", "read_mac"],
      { windowsHide: true, timeout: 15000 },
      (err, stdout, stderr) => {
        const text = `${stdout}\n${stderr}`;
        const chipMatch = text.match(/Chip is ([^\r\n]+)/);
        const macMatch = text.match(/MAC:\s*([0-9a-f:]{17})/i);
        if (!chipMatch) {
          return resolve({ ok: false, error: err ? err.message : "Could not identify chip", raw: text.slice(0, 400) });
        }
        resolve({
          ok: true,
          port: comPort,
          chip: chipMatch[1].trim(),
          mac: macMatch ? macMatch[1].toLowerCase() : null,
        });
      }
    );
  });
}

function probeSerialBanner(comPort, durationMs = 2500) {
  return new Promise((resolve) => {
    const py = findPioPython();
    const secs = Math.max(1, Math.min(8, Number(durationMs) / 1000));
    const script = [
      "import serial, time, json, sys",
      `s = serial.Serial()`,
      `s.port = ${JSON.stringify(comPort)}`,
      `s.baudrate = 115200`,
      `s.dtr = False`,
      `s.rts = False`,
      `s.timeout = 0.25`,
      `s.open()`,
      `lines = []`,
      `t0 = time.time()`,
      `while time.time() - t0 < ${secs}:`,
      `    raw = s.readline()`,
      `    if raw:`,
      `        txt = raw.decode('utf-8', 'replace').strip()`,
      `        if txt: lines.append(txt)`,
      `        if len(lines) >= 12: break`,
      `s.close()`,
      `print(json.dumps({"ok": True, "lines": lines}))`,
    ].join("\n");
    execFile(py, ["-c", script], { windowsHide: true, timeout: Math.round(secs * 1000) + 5000 }, (err, stdout, stderr) => {
      if (err) {
        return resolve({ ok: false, port: comPort, error: (stderr || err.message || "Serial read failed").slice(0, 220), lines: [] });
      }
      try {
        const parsed = JSON.parse(stdout.trim().split(/\r?\n/).pop() || "{}");
        const lines = Array.isArray(parsed.lines) ? parsed.lines : [];
        const joined = lines.join("\n");
        let detectedNodeId = null;
        let detectedBoardHint = null;
        let detectedTransport = null;
        const mNode = joined.match(/SkySensor Node:\s*[^(]+\(([a-zA-Z0-9_.-]+)\)/) || joined.match(/"id"\s*:\s*"([a-zA-Z0-9_.-]+)"/);
        if (mNode) detectedNodeId = mNode[1];
        if (/M5StickC/i.test(joined) || /AXP192/i.test(joined) || /DIAG:epoch=/i.test(joined) || /\[BLE v2\]|\[BLE DIAG/i.test(joined)) {
          detectedBoardHint = "m5stickc_env2";
          if (!detectedNodeId) detectedNodeId = "m5stick_env2";
        } else if (/M5Atom/i.test(joined) || /ESP-NOW/i.test(joined)) {
          detectedBoardHint = "m5atom_matrix";
          if (!detectedNodeId) detectedNodeId = "m5atom_env2";
        } else if (/ESP8266/i.test(joined) || /DHT11/i.test(joined) || /\[MQTTS\]/i.test(joined)) {
          detectedBoardHint = "esp8266_d1_mini";
          if (!detectedNodeId) detectedNodeId = "esp8266_dht11";
        }
        if (/MQTTS/i.test(joined)) detectedTransport = "mqtts";
        else if (/BLE/i.test(joined) || /DIAG:epoch=/i.test(joined)) detectedTransport = "ble";
        else if (/ESP-NOW/i.test(joined)) detectedTransport = "esp_now";
        else if (/HTTPS/i.test(joined)) detectedTransport = "cloudflare_https";
        resolve({
          ok: true,
          port: comPort,
          lines,
          identified: Boolean(detectedNodeId || detectedBoardHint),
          detectedNodeId,
          detectedBoardHint,
          detectedTransport,
        });
      } catch (e) {
        resolve({ ok: false, port: comPort, error: e.message, lines: [] });
      }
    });
  });
}

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function detectFlashSizeBytes(py, esptool, comPort, baudRate = 115200) {
  return new Promise((resolve) => {
    execFile(
      py,
      [esptool, "--port", comPort, "--baud", String(baudRate), "flash_id"],
      { windowsHide: true, timeout: 30000 },
      (err, stdout, stderr) => {
        const out = `${stdout || ""}\n${stderr || ""}`;
        const m = out.match(/Detected flash size:\s*(\d+)\s*(KB|MB)/i);
        if (!err && m) {
          const val = parseInt(m[1], 10);
          const mult = m[2].toUpperCase() === "MB" ? 1024 * 1024 : 1024;
          if (Number.isFinite(val) && val > 0) return resolve(val * mult);
        }
        resolve(null);
      }
    );
  });
}

async function backupFlash(comPort, outputPath, sizeBytes = null, baudRate = 115200) {
  const esptool = findEsptool();
  if (!esptool) {
    return { ok: false, error: "esptool.py not found in PlatformIO packages" };
  }
  const py = findPioPython();
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const expectedBytes = Number.isFinite(sizeBytes) && sizeBytes > 0
    ? sizeBytes
    : await detectFlashSizeBytes(py, esptool, comPort, baudRate);
  const sizeArg = expectedBytes ? String(expectedBytes) : "ALL";
  return new Promise((resolve) => {
    execFile(
      py,
      [esptool, "--port", comPort, "--baud", String(baudRate), "read_flash", "0x00000", sizeArg, outputPath],
      { windowsHide: true, timeout: 480000 },
      (err, stdout, stderr) => {
        if (err || !fs.existsSync(outputPath)) {
          return resolve({ ok: false, error: (stderr || err?.message || "read_flash failed").slice(0, 300) });
        }
        const stat = fs.statSync(outputPath);
        if (expectedBytes && stat.size !== expectedBytes) {
          return resolve({ ok: false, error: `Backup size mismatch: got ${stat.size}, expected ${expectedBytes}` });
        }
        if (stat.size <= 0) {
          return resolve({ ok: false, error: "Backup file is empty" });
        }
        const hash = crypto.createHash("sha256").update(fs.readFileSync(outputPath)).digest("hex");
        resolve({ ok: true, port: comPort, path: outputPath, sizeBytes: stat.size, detectedSizeBytes: expectedBytes, sha256: hash });
      }
    );
  });
}

module.exports = { listComPorts, probePortChip, probeSerialBanner, backupFlash };
