const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

/**
 * Multi-Project Manager with Protected User Code Separation & Conflict Diffing.
 *
 * Directory layout per project (stored under userData/projects/<projectId>/):
 *   skysensor.project.json   - Project metadata, hardware config, calibration, generated file hashes
 *   platformio.ini           - Generated PlatformIO config (tracked)
 *   include/
 *     skysensor_config.h     - Generated (tracked)
 *     skysensor_sensors.h    - Generated (tracked)
 *     skysensor_crypto.h     - Generated (tracked)
 *     skysensor_ca_certs.h   - Generated (tracked)
 *     user_hooks.h           - USER-OWNED (NEVER overwritten on regenerate)
 *   src/
 *     main.cpp               - Generated (tracked; conflict-checked if manually edited)
 *     user_code.cpp          - USER-OWNED (NEVER overwritten on regenerate)
 *   .pio/                    - Build artifacts (excluded from clean exports)
 *
 * Credentials are NEVER stored inside any project directory (isolated in DPAPI store).
 */

const USER_OWNED_DEFAULTS = {
  "include/user_hooks.h": `#pragma once
// User-owned header — NEVER overwritten when regenerating SkySensor configuration.
// Add your custom helper declarations, structs, or sensor calibration hooks here.

inline void skyUserSetup() {
  // Called once during setup() after SkySensor initialization.
}

inline void skyUserLoop() {
  // Called periodically in loop().
}
`,
  "src/user_code.cpp": `// User-owned source file — NEVER overwritten when regenerating SkySensor configuration.
#include <Arduino.h>
#include "user_hooks.h"

// Place your custom application logic here.
`,
};

function sha256(text) {
  return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

function sanitizeId(raw) {
  return String(raw || "project")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48) || "project";
}

/**
 * Compute a simple unified line diff between current disk content and new generated content.
 */
function computeSimpleDiff(oldText, newText) {
  const a = String(oldText || "").split(/\r?\n/);
  const b = String(newText || "").split(/\r?\n/);
  const lines = [];
  const maxLen = Math.max(a.length, b.length);
  let changes = 0;
  for (let i = 0; i < maxLen; i++) {
    const la = a[i];
    const lb = b[i];
    if (la === lb) {
      if (lines.length < 120) lines.push(`  ${la ?? ""}`);
    } else {
      changes++;
      if (la !== undefined && lines.length < 120) lines.push(`- ${la}`);
      if (lb !== undefined && lines.length < 120) lines.push(`+ ${lb}`);
    }
  }
  return { changes, preview: lines.join("\n") };
}

class ProjectManager {
  constructor(projectsRoot) {
    this.root = projectsRoot;
    fs.mkdirSync(this.root, { recursive: true });
  }

  listProjects() {
    if (!fs.existsSync(this.root)) return [];
    const out = [];
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const metaPath = path.join(this.root, entry.name, "skysensor.project.json");
      if (!fs.existsSync(metaPath)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
        out.push({
          id: entry.name,
          name: meta.name || entry.name,
          boardId: meta.config?.boardId || "unknown",
          updatedAt: meta.updatedAt || null,
          imported: Boolean(meta.imported),
          dir: path.join(this.root, entry.name),
        });
      } catch {}
    }
    return out.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  }

  createOrSaveProject(projectId, name, config, generatedFiles, { conflictPolicy = "check" } = {}) {
    const id = sanitizeId(projectId || name || config?.nodeId);
    const dir = path.join(this.root, id);
    fs.mkdirSync(dir, { recursive: true });

    const metaPath = path.join(dir, "skysensor.project.json");
    let prevMeta = { generatedHashes: {}, userFiles: Object.keys(USER_OWNED_DEFAULTS) };
    if (fs.existsSync(metaPath)) {
      try { prevMeta = JSON.parse(fs.readFileSync(metaPath, "utf8")); } catch {}
    }

    // Ensure user-owned default files exist without EVER overwriting them
    for (const [rel, defaultContent] of Object.entries(USER_OWNED_DEFAULTS)) {
      const full = path.join(dir, rel);
      if (!fs.existsSync(full)) {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, defaultContent, "utf8");
      }
    }

    const prevHashes = prevMeta.generatedHashes || {};
    const conflicts = [];
    const nextHashes = { ...prevHashes };

    for (const [rel, newContent] of Object.entries(generatedFiles || {})) {
      // Never overwrite explicitly user-owned files
      if (rel === "include/user_hooks.h" || rel === "src/user_code.cpp" || (prevMeta.userFiles || []).includes(rel)) {
        continue;
      }
      const full = path.join(dir, rel);
      const exists = fs.existsSync(full);
      const currentText = exists ? fs.readFileSync(full, "utf8") : null;
      const currentHash = exists ? sha256(currentText) : null;
      const expectedHash = prevHashes[rel] || null;
      const userModified = exists && expectedHash && currentHash !== expectedHash && currentText !== newContent;

      if (userModified && conflictPolicy === "check") {
        conflicts.push({
          file: rel,
          currentContent: currentText,
          generatedContent: newContent,
          diff: computeSimpleDiff(currentText, newContent),
        });
        continue;
      }

      if (userModified && conflictPolicy === "keep_user") {
        continue;
      }

      if (userModified && conflictPolicy === "backup_and_apply") {
        fs.writeFileSync(`${full}.user.bak`, currentText, "utf8");
      }

      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, newContent, "utf8");
      nextHashes[rel] = sha256(newContent);
    }

    if (conflicts.length > 0) {
      return { ok: false, needsResolution: true, projectId: id, dir, conflicts };
    }

    const meta = {
      id,
      name: name || config?.displayName || id,
      updatedAt: new Date().toISOString(),
      imported: Boolean(prevMeta.imported),
      config,
      generatedHashes: nextHashes,
      userFiles: Array.from(new Set([...(prevMeta.userFiles || []), ...Object.keys(USER_OWNED_DEFAULTS)])),
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");
    return { ok: true, projectId: id, dir, meta, files: this.readProjectTree(id) };
  }

  readProjectTree(projectId) {
    const id = sanitizeId(projectId);
    const dir = path.join(this.root, id);
    if (!fs.existsSync(dir)) return { ok: false, error: "Project not found" };
    const metaPath = path.join(dir, "skysensor.project.json");
    const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, "utf8")) : { id, userFiles: [] };
    const files = {};
    const fileMeta = {};

    const walk = (cur, relPrefix) => {
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        if (entry.name === ".pio" || entry.name === ".git" || entry.name === "node_modules") continue;
        if (/skysensor_credentials\.h$|\.local\.h$|\.env|secrets_full/i.test(entry.name)) continue;
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) {
          walk(full, rel);
        } else if (entry.name !== "skysensor.project.json") {
          const content = fs.readFileSync(full, "utf8");
          files[rel] = content;
          const isUserOwned = (meta.userFiles || []).includes(rel) || !(meta.generatedHashes || {})[rel];
          const isModified = Boolean((meta.generatedHashes || {})[rel] && sha256(content) !== meta.generatedHashes[rel]);
          fileMeta[rel] = {
            role: isUserOwned ? "user" : "generated",
            modifiedByUser: isModified,
          };
        }
      }
    };
    walk(dir, "");
    return { ok: true, projectId: id, dir, meta, files, fileMeta };
  }

  saveUserFile(projectId, relPath, content) {
    const id = sanitizeId(projectId);
    const dir = path.join(this.root, id);
    const norm = path.normalize(relPath).replace(/\\/g, "/");
    if (norm.startsWith("..") || path.isAbsolute(norm)) {
      return { ok: false, error: "Invalid file path" };
    }
    const full = path.join(dir, norm);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, String(content ?? ""), "utf8");
    return { ok: true, file: norm };
  }

  importPlatformioProject(sourceDir, boardsList = []) {
    if (!fs.existsSync(sourceDir)) return { ok: false, error: "Source folder does not exist." };
    const iniPath = path.join(sourceDir, "platformio.ini");
    if (!fs.existsSync(iniPath)) return { ok: false, error: "Selected folder is not a PlatformIO project (missing platformio.ini)." };

    const iniText = fs.readFileSync(iniPath, "utf8");
    const boardMatch = iniText.match(/^\s*board\s*=\s*([^\s;#]+)/m);
    const platMatch = iniText.match(/^\s*platform\s*=\s*([^\s;#]+)/m);
    const pioBoard = boardMatch ? boardMatch[1].trim() : "esp32dev";
    const pioPlatform = platMatch ? platMatch[1].trim() : "espressif32";
    const matchedBoard = boardsList.find((b) => b.pioBoard === pioBoard) || null;

    const baseName = path.basename(sourceDir);
    const id = sanitizeId(`imported_${baseName}`);
    const targetDir = path.join(this.root, id);
    fs.mkdirSync(targetDir, { recursive: true });

    const importedUserFiles = [];
    const copyClean = (src, dst, relPrefix) => {
      for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        if ([".pio", ".git", "node_modules", ".vscode"].includes(entry.name)) continue;
        if (/skysensor_credentials\.h$|\.local\.h$|\.env|secrets_full/i.test(entry.name)) continue;
        const sFull = path.join(src, entry.name);
        const dFull = path.join(dst, entry.name);
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          fs.mkdirSync(dFull, { recursive: true });
          copyClean(sFull, dFull, rel);
        } else {
          fs.copyFileSync(sFull, dFull);
          importedUserFiles.push(rel);
        }
      }
    };
    copyClean(sourceDir, targetDir, "");

    const meta = {
      id,
      name: `${baseName} (Imported)`,
      updatedAt: new Date().toISOString(),
      imported: true,
      config: {
        boardId: matchedBoard ? matchedBoard.id : "esp32_devkit_v1",
        nodeId: sanitizeId(baseName),
        displayName: baseName,
        intervalSeconds: 30,
        powerProfile: "balanced",
        mode: "integration",
        sensors: [{ id: "sht30", address: "0x44" }],
        transports: ["cloudflare_https"],
        importedPioBoard: pioBoard,
        importedPioPlatform: pioPlatform,
      },
      generatedHashes: {},
      userFiles: importedUserFiles,
    };
    fs.writeFileSync(path.join(targetDir, "skysensor.project.json"), JSON.stringify(meta, null, 2) + "\n", "utf8");
    return { ok: true, projectId: id, dir: targetDir, meta, tree: this.readProjectTree(id) };
  }
}

module.exports = { ProjectManager, computeSimpleDiff, sha256 };
