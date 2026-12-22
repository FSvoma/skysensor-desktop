#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const root = path.resolve(__dirname, "..");
const scanDirs = [
  "src/main",
  "src/core",
  "src/features/companion",
  "src/features/firmware",
];

function walkJs(dir) {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) return [];
  const out = [];
  for (const ent of fs.readdirSync(full, { withFileTypes: true })) {
    const p = path.join(full, ent.name);
    if (ent.isDirectory()) {
      for (const sub of walkJs(path.relative(root, p))) out.push(sub);
    } else if (ent.isFile() && ent.name.endsWith(".js")) {
      out.push(p);
    }
  }
  return out;
}

function resolveLocal(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.js`, path.join(base, "index.js")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const files = scanDirs.flatMap(walkJs);
const missing = [];
const checked = [];
const reqRe = /require\(\s*["'](\.[^"']+)["']\s*\)/g;

for (const file of files) {
  const src = fs.readFileSync(file, "utf8");
  let m;
  while ((m = reqRe.exec(src)) !== null) {
    const target = resolveLocal(file, m[1]);
    checked.push(`${path.relative(root, file)} -> ${m[1]}`);
    if (!target) {
      missing.push({ from: path.relative(root, file), spec: m[1] });
    }
  }
}

const requiredAssets = [
  "src/features/firmware/core/signing-public-key.pem",
  "src/features/firmware/core/catalog/boards.json",
  "src/features/firmware/core/catalog/compatibility_matrix.json",
  "src/features/firmware/core/catalog/sensors.json",
  "src/features/firmware/core/catalog/transports.json",
  "src/renderer/index.html",
  "src/renderer/styles.css",
];

const missingAssets = requiredAssets.filter((rel) => !fs.existsSync(path.join(root, rel)));
if (missingAssets.length) {
  console.error("VERIFY_ASAR_FAILED — Missing required non-JS assets:");
  for (const a of missingAssets) console.error(`  - ${a}`);
  process.exit(1);
}

if (missing.length) {
  console.error("VERIFY_ASAR_FAILED — Missing local require() targets:");
  for (const item of missing) console.error(`  - ${item.from}: ${item.spec}`);
  process.exit(1);
}

console.log(`VERIFY_ASAR_OK: scanned ${files.length} files, verified ${checked.length} local require() links, verified ${requiredAssets.length} non-JS assets.`);
