const { spawn } = require("child_process");
const { findPioPython } = require("./platformio");

class SerialMonitorSession {
  constructor() {
    this.proc = null;
    this.port = null;
  }

  isRunning() {
    return Boolean(this.proc && !this.proc.killed);
  }

  start(comPort, baudRate = 115200, onLine, onStatus) {
    this.stop();
    const py = findPioPython();
    const script = [
      "import sys, serial",
      "s = serial.Serial()",
      `s.port = ${JSON.stringify(comPort)}`,
      `s.baudrate = ${Number(baudRate) || 115200}`,
      "s.timeout = 0.5",
      "s.dtr = False",
      "s.rts = False",
      "s.open()",
      "print('__SERIAL_OPEN__', flush=True)",
      "try:",
      "    while True:",
      "        raw = s.readline()",
      "        if raw:",
      "            print(raw.decode('utf-8', errors='replace').rstrip('\\r\\n'), flush=True)",
      "finally:",
      "    s.close()",
    ].join("\n");

    this.port = comPort;
    this.proc = spawn(py, ["-u", "-c", script], { windowsHide: true });

    let buf = "";
    this.proc.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const line of lines) {
        if (line === "__SERIAL_OPEN__") {
          if (onStatus) onStatus({ connected: true, port: comPort, baudRate });
        } else if (onLine) {
          onLine({
            ts: new Date().toISOString(),
            text: line,
            tag: classifyLine(line),
          });
        }
      }
    });

    this.proc.stderr.on("data", (chunk) => {
      if (onLine) {
        onLine({ ts: new Date().toISOString(), text: chunk.toString("utf8").trim(), tag: "error" });
      }
    });

    this.proc.on("close", (code) => {
      const closedPort = this.port;
      this.proc = null;
      this.port = null;
      if (onStatus) onStatus({ connected: false, port: closedPort, exitCode: code });
    });
  }

  stop() {
    if (this.proc && !this.proc.killed) {
      this.proc.kill();
    }
    this.proc = null;
    this.port = null;
  }
}

function classifyLine(line) {
  if (/fail|error|err=|rejected|unavailable/i.test(line)) return "error";
  if (/\[BLE|\[HTTPS|\[MQTTS|\[ESP-NOW|HTTP 200|Publish ok=1|DELIVERED/i.test(line)) return "telemetry";
  if (/\[WiFi|\[NTP|Connected/i.test(line)) return "network";
  return "info";
}

module.exports = { SerialMonitorSession, classifyLine };
