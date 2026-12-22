const fs = require("fs");
const path = require("path");

function loadJson(filename, fallback = []) {
  const full = path.join(__dirname, filename);
  if (!fs.existsSync(full)) return fallback;
  return JSON.parse(fs.readFileSync(full, "utf8"));
}

const boards = loadJson("boards.json", []);
const sensors = loadJson("sensors.json", []);
const transports = loadJson("transports.json", []);

const boardsById = Object.fromEntries(boards.map((b) => [b.id, b]));
const sensorsById = Object.fromEntries(sensors.map((s) => [s.id, s]));
const transportsById = Object.fromEntries(transports.map((t) => [t.id, t]));

const SENSOR_CATEGORIES = [
  { id: "all", cs: "Všechny kategorie", en: "All categories" },
  { id: "temp_hum", cs: "Teplota a vlhkost", en: "Temperature & Humidity" },
  { id: "pressure", cs: "Atmosférický tlak", en: "Barometric Pressure" },
  { id: "air_quality", cs: "Kvalita ovzduší", en: "Air Quality" },
  { id: "light_uv", cs: "Světlo a UV", en: "Light & UV" },
  { id: "weather", cs: "Meteorologické", en: "Weather" },
  { id: "soil_water", cs: "Půda a voda", en: "Soil & Water" },
  { id: "motion_dist", cs: "Pohyb a vzdálenost", en: "Motion & Distance" },
  { id: "electrical", cs: "Elektrické veličiny", en: "Electrical" },
  { id: "interfaces", cs: "Další rozhraní", en: "Other Interfaces" },
];

function loadCompatibilityMatrix() {
  return loadJson("compatibility_matrix.json", { generatedAt: null, results: [] });
}

/**
 * 5-level verification classification:
 * 1. hardware_verified — Physically verified on real SkySensor hardware
 * 2. compile_verified  — Successfully compiled via automated PlatformIO matrix (NEVER presented as physical!)
 * 3. theoretical       — Theoretically compatible per manufacturer docs
 * 4. unverified        — Custom user-defined board/sensor or unindexed combination
 * 5. unsupported       — Hardware/validation incompatibility
 */
function classifyCombination(board, sensorEntries, transportIds) {
  if (!board) return { tier: "unsupported", reason: "unknown_board" };
  if (board.isCustom || sensorEntries.some((s) => s.customMeta || s.id === "custom_sensor")) {
    return { tier: "unverified", reason: "custom_hardware_definition" };
  }

  const sensorIds = sensorEntries.map((s) => s.id);
  for (const tid of transportIds) {
    const t = transportsById[tid];
    if (!t || !board.capabilities.includes(t.requiredCapability)) {
      return { tier: "unsupported", reason: `transport_not_supported:${tid}` };
    }
  }
  for (const sid of sensorIds) {
    const s = sensorsById[sid];
    if (!s || !board.capabilities.includes(s.bus)) {
      return { tier: "unsupported", reason: `sensor_bus_not_supported:${sid}` };
    }
  }

  const allSensorsHw =
    sensorIds.length > 0 && sensorIds.every((sid) => (board.verifiedSensors || []).includes(sid));
  const allTransportsHw =
    transportIds.length > 0 && transportIds.every((tid) => (board.verifiedTransports || []).includes(tid));

  if (allSensorsHw && allTransportsHw) {
    return { tier: "hardware_verified", reason: "physically_verified_on_hardware" };
  }

  // Check automated PlatformIO compile matrix
  const matrix = loadCompatibilityMatrix();
  const sKey = [...sensorIds].sort().join("+");
  const tKey = [...transportIds].sort().join("+");
  const exactCompile = (matrix.results || []).find(
    (r) =>
      r.ok === true &&
      r.boardId === board.id &&
      [...(r.sensors || [])].sort().join("+") === sKey &&
      [...(r.transports || [])].sort().join("+") === tKey
  );
  if (exactCompile) {
    return { tier: "compile_verified", reason: "verified_by_platformio_build_matrix", buildInfo: exactCompile };
  }

  // Also check if board + all individual sensors/transports passed compile matrix
  const boardCompiled = (matrix.results || []).some((r) => r.ok && r.boardId === board.id);
  const allSensorsCompiled =
    sensorIds.length > 0 &&
    sensorIds.every((sid) => (matrix.results || []).some((r) => r.ok && r.family === board.family && (r.sensors || []).includes(sid)));
  const allTransportsCompiled =
    transportIds.length > 0 &&
    transportIds.every((tid) => (matrix.results || []).some((r) => r.ok && r.family === board.family && (r.transports || []).includes(tid)));

  if (boardCompiled && allSensorsCompiled && allTransportsCompiled) {
    return { tier: "compile_verified", reason: "components_verified_in_compile_matrix" };
  }

  return { tier: "theoretical", reason: "compatible_per_manufacturer_docs" };
}

module.exports = {
  boards,
  sensors,
  transports,
  boardsById,
  sensorsById,
  transportsById,
  SENSOR_CATEGORIES,
  loadCompatibilityMatrix,
  classifyCombination,
};
