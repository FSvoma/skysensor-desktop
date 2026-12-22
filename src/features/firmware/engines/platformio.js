const { spawn, execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

function getStandardPythonDirs() {
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const dirs = [];
  for (const root of [path.join(localApp, "Programs", "Python"), path.join(appData, "Python")]) {
    try {
      if (fs.existsSync(root)) {
        for (const entry of fs.readdirSync(root).sort().reverse()) {
          if (/^Python3\d+$/i.test(entry)) {
            dirs.push(path.join(root, entry));
          }
        }
      }
    } catch {}
  }
  return dirs;
}

function findPlatformIO() {
  const candidates = [
    path.join(os.homedir(), ".platformio", "penv", "Scripts", "pio.exe"),
    path.join(os.homedir(), ".platformio", "penv", "Scripts", "platformio.exe"),
  ];
  for (const d of getStandardPythonDirs()) {
    candidates.push(path.join(d, "Scripts", "pio.exe"));
    candidates.push(path.join(d, "Scripts", "platformio.exe"));
  }
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return "pio";
}

function findPython() {
  const candidates = [
    path.join(os.homedir(), ".platformio", "penv", "Scripts", "python.exe"),
  ];
  for (const d of getStandardPythonDirs()) {
    candidates.push(path.join(d, "python.exe"));
  }
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return process.platform === "win32" ? "python" : "python3";
}

function findWinget() {
  if (process.platform !== "win32") return null;
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const p = path.join(localApp, "Microsoft", "WindowsApps", "winget.exe");
  if (fs.existsSync(p)) return p;
  return null;
}

function findPioPython() {
  return findPython();
}

function findEsptool() {
  const p = path.join(os.homedir(), ".platformio", "packages", "tool-esptoolpy", "esptool.py");
  return fs.existsSync(p) ? p : null;
}

function probeVersion(cmd, args, timeout = 6000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout }, (err, stdout, stderr) => {
      if (err) return resolve(null);
      const out = String(stdout || stderr || "").trim().split(/\r?\n/)[0] || "";
      resolve(out || null);
    });
  });
}

async function detectToolchains() {
  const pio = findPlatformIO();
  const py = findPython();
  const wingetPath = findWinget();
  const esptoolPath = findEsptool();

  const [pioVersion, pyVersion, arduinoCliVersion] = await Promise.all([
    probeVersion(pio, ["--version"], 8000),
    probeVersion(py, ["--version"], 5000),
    probeVersion("arduino-cli", ["version"], 4000),
  ]);

  return {
    ready: Boolean(pioVersion),
    platformio: { available: Boolean(pioVersion), path: pio, version: pioVersion },
    python: { available: Boolean(pyVersion), path: py, version: pyVersion },
    winget: { available: Boolean(wingetPath), path: wingetPath },
    arduinoCli: { available: Boolean(arduinoCliVersion), version: arduinoCliVersion },
    esptool: { available: Boolean(esptoolPath), path: esptoolPath },
  };
}

function runProcess(cmd, args, cwd, onLog) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, windowsHide: true });
    let combined = "";
    const handle = (chunk, stream) => {
      const text = chunk.toString("utf8");
      combined += text;
      if (onLog) onLog({ stream, text });
    };
    child.stdout.on("data", (c) => handle(c, "stdout"));
    child.stderr.on("data", (c) => handle(c, "stderr"));
    child.on("error", (err) => {
      if (onLog) onLog({ stream: "stderr", text: `\n[Engine Error] ${err.message}\n` });
      resolve({ ok: false, exitCode: -1, output: combined + err.message });
    });
    child.on("close", (code) => {
      resolve({ ok: code === 0, exitCode: code, output: combined });
    });
  });
}

async function compileProject(projectDir, onLog) {
  const pio = findPlatformIO();
  const res = await runProcess(pio, ["run"], projectDir, onLog);
  const ramMatch = res.output.match(/RAM:\s+\[.*?\]\s+([\d.]+%.*)/);
  const flashMatch = res.output.match(/Flash:\s+\[.*?\]\s+([\d.]+%.*)/);
  const binPath = path.join(projectDir, ".pio", "build", "skysensor_node", "firmware.bin");
  return {
    ok: res.ok,
    exitCode: res.exitCode,
    ramText: ramMatch ? ramMatch[1].trim() : null,
    flashText: flashMatch ? flashMatch[1].trim() : null,
    firmwarePath: fs.existsSync(binPath) ? binPath : null,
  };
}

async function flashProject(projectDir, comPort, onLog) {
  const pio = findPlatformIO();
  const res = await runProcess(
    pio,
    ["run", "-t", "upload", "--upload-port", comPort],
    projectDir,
    onLog
  );
  return { ok: res.ok, exitCode: res.exitCode };
}

async function installPlatformIO(onLog) {
  const log = (text, stream = "stdout") => onLog && onLog({ stream, text });

  // 1. Check if PlatformIO is already installed (no PATH configuration required)
  const existingPio = await probeVersion(findPlatformIO(), ["--version"], 6000);
  if (existingPio) {
    log(`[Setup] PlatformIO je již nainstalováno: ${existingPio}\n`);
    return { ok: true, alreadyInstalled: true, version: existingPio };
  }

  // 2. Locate Python 3 (checks standard Windows user install folders even without PATH)
  let pyCmd = findPython();
  let pyVer = await probeVersion(pyCmd, ["--version"], 5000);

  // 3. If Python 3 is missing, automatically install official Python 3.12 via Windows winget (user scope, no manual PATH edit)
  if (!pyVer) {
    const winget = findWinget();
    if (!winget) {
      return {
        ok: false,
        needsManualPython: true,
        downloadUrl: "https://www.python.org/downloads/",
        error: "Python 3 ani Windows winget nebyl nalezen. Nainstalujte Python 3.12 z https://www.python.org/downloads/ nebo spusťte instalaci na Windows 10/11 s winget.",
      };
    }
    log("[Setup] Python 3 nebyl nalezen — instaluji oficiální Python 3.12 přes Windows winget (uživatelský rozsah, bez nutnosti upravovat PATH)…\n");
    const wgRes = await runProcess(
      winget,
      [
        "install",
        "-e",
        "--id", "Python.Python.3.12",
        "--scope", "user",
        "--accept-package-agreements",
        "--accept-source-agreements",
        "--silent",
      ],
      os.homedir(),
      onLog
    );
    pyCmd = findPython();
    pyVer = await probeVersion(pyCmd, ["--version"], 6000);
    if (!pyVer) {
      return {
        ok: false,
        needsManualPython: true,
        downloadUrl: "https://www.python.org/downloads/",
        error: `Automatická instalace Pythonu přes winget selhala (kód ${wgRes.exitCode}). Nainstalujte Python 3.12 z https://www.python.org/downloads/.`,
      };
    }
    log(`[Setup] Python připraven: ${pyVer} (${pyCmd})\n`);
  }

  // 4. Create isolated PlatformIO virtual environment in ~/.platformio/penv (no global PATH changes needed)
  const penvDir = path.join(os.homedir(), ".platformio", "penv");
  const penvPy = path.join(penvDir, "Scripts", "python.exe");
  if (!fs.existsSync(penvPy)) {
    log(`[Setup] Vytvářím izolované prostředí PlatformIO v ${penvDir}…\n`);
    fs.mkdirSync(path.dirname(penvDir), { recursive: true });
    const venvRes = await runProcess(pyCmd, ["-m", "venv", penvDir], os.homedir(), onLog);
    if (!venvRes.ok || !fs.existsSync(penvPy)) {
      log("[Setup] Izolované venv se nezdařilo, zkouším uživatelskou instalaci pip --user…\n");
      const pipUser = await runProcess(pyCmd, ["-m", "pip", "install", "--user", "--upgrade", "platformio"], os.homedir(), onLog);
      const ver = await probeVersion(findPlatformIO(), ["--version"], 8000);
      return { ok: Boolean(pipUser.ok && ver), version: ver, exitCode: pipUser.exitCode, output: pipUser.output };
    }
  }

  log("[Setup] Instaluji PlatformIO Core do izolovaného prostředí…\n");
  const res = await runProcess(penvPy, ["-m", "pip", "install", "--upgrade", "pip", "platformio"], os.homedir(), onLog);
  const finalVer = await probeVersion(findPlatformIO(), ["--version"], 8000);
  if (res.ok && finalVer) {
    log(`[Setup] Hotovo! ${finalVer}\n`);
    return { ok: true, version: finalVer, path: findPlatformIO() };
  }
  return {
    ok: false,
    exitCode: res.exitCode,
    error: `Instalace PlatformIO se nezdařila (kód ${res.exitCode}). Zkontrolujte připojení k internetu a zkuste to znovu.`,
  };
}

module.exports = {
  findPlatformIO,
  findPython,
  findWinget,
  findPioPython,
  findEsptool,
  detectToolchains,
  compileProject,
  flashProject,
  installPlatformIO,
};
