const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const appSource = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const mainSource = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

function makeRenderer(storage) {
  const elements = new Map();
  const document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, { value: id === "monthSelect" ? "all" : "", innerHTML: "", textContent: "", style: {}, addEventListener() {} });
    return elements.get(id);
  } };
  const ipcRenderer = { invoke: async () => ({}) };
  const context = vm.createContext({
    document, console: { error() {} }, Intl, Date, JSON, Number, Map, Set,
    localStorage: storage,
    Chart: class { destroy() {} },
    window: {
      location: { protocol: "file:", href: pathToFileURL(path.join(__dirname, "..", "index.html")).href },
      process: { versions: { electron: "37" } },
      require(name) {
        if (name === "electron") return { ipcRenderer };
        if (name === "fs") return { promises: { readFile: async () => '{"files":[]}' } };
        return require(name);
      },
    },
  });
  vm.runInContext(appSource, context);
  return { context, elements };
}

function makeStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

test("imports survive restart, retain dates and respect HC/HP filters", async () => {
  const storage = makeStorage();
  const first = makeRenderer(storage);
  await first.context.boot();
  const csv = "entete\nentete\n08/11/2026;;10;100;5;200;0;0;0;0;0;0;0;0\n01/12/2026;;2;102;1;201;0;0;0;0;0;0;0;0";
  await first.context.handleCsvImport([{ text: async () => csv }]);
  assert.match(first.elements.get("status").textContent, /Import termine/);
  const restarted = makeRenderer(storage);
  await restarted.context.boot();
  assert.match(restarted.elements.get("status").textContent, /2 jours/);
  assert.match(restarted.elements.get("dailyTableBody").innerHTML, /08\/11\/2026/);
  restarted.elements.get("yearSelect").value = "2026";
  restarted.elements.get("monthSelect").value = "10";
  restarted.context.render();
  const comparison = restarted.elements.get("comparisonBody").innerHTML;
  assert.match(comparison, /10 kWh/);
  assert.match(comparison, /5 kWh/);
  assert.match(comparison, /0,1356/);
  assert.match(comparison, /0,1654/);
});

test("a failed save does not report a successful import", async () => {
  const storage = makeStorage();
  storage.setItem = () => { throw new Error("quota exceeded"); };
  const renderer = makeRenderer(storage);
  await renderer.context.boot();
  await renderer.context.handleCsvImport([{ text: async () => "a\nb\n08/11/2026;;1;1;1;1;0;0;0;0;0;0;0;0" }]);
  assert.match(renderer.elements.get("status").textContent, /Import impossible/);
});

test("GitHub version check handles newer, current, absent and unavailable releases", async () => {
  const handlers = {};
  let response;
  const electron = {
    app: { getVersion: () => "1.0.2", whenReady: () => new Promise(() => {}), on() {} },
    BrowserWindow: class {},
    ipcMain: { handle: (name, callback) => { handlers[name] = callback; } },
    net: { fetch: async () => response },
    shell: { openExternal: async () => {} },
  };
  vm.runInNewContext(mainSource, { require: (name) => name === "electron" ? electron : require(name), AbortSignal, __dirname });
  response = { ok: true, json: async () => ({ tag_name: "v1.0.3" }) };
  assert.equal((await handlers["check-for-updates"]()).available, true);
  response = { ok: true, json: async () => ({ tag_name: "v1.0.2" }) };
  assert.match((await handlers["check-for-updates"]()).message, /jour/);
  response = { ok: false, status: 404 };
  assert.match((await handlers["check-for-updates"]()).message, /Aucune version/);
  response = { ok: false, status: 403 };
  assert.match((await handlers["check-for-updates"]()).message, /Impossible/);
});

test("daily table separates colors, HC and HP costs, and missing values", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n08/11/2026;;10;100;5;200;2;10;3;20;0;0;0;0\n09/11/2026;;0;100;0;200;0;10;0;20;1;1;NC;0";
  await renderer.context.handleCsvImport([{ text: async () => csv }]);
  const table = renderer.elements.get("dailyTableBody").innerHTML;
  assert.match(table, /day-color-blue">Bleu/);
  assert.match(table, /day-color-white">Blanc/);
  assert.match(table, /day-color-red">Rouge/);
  assert.match(table, /<td>10<\/td>\s*<td>1,36\s*€<\/td>\s*<td>5<\/td>\s*<td>0,83\s*€<\/td>\s*<td>15<\/td>\s*<td>2,18\s*€<\/td>/);
  assert.match(table, /day-color-red">Rouge<\/span><\/td>\s*<td>1<\/td>\s*<td>0,16\s*€<\/td>\s*<td>0<\/td>/);
  renderer.context.renderTable([renderer.context.enrichRow({ date: new Date(2026, 10, 10), hcRedKwh: 1, hpRedKwh: null })]);
  assert.match(renderer.elements.get("dailyTableBody").innerHTML, /<td>-<\/td>\s*<td>-<\/td>\s*<td>-<\/td>\s*<td>-<\/td>/);
  renderer.context.renderTable([renderer.context.enrichRow({ date: new Date(2026, 10, 11), hcBlueKwh: 0, hpBlueKwh: 0, hcWhiteKwh: 0, hpWhiteKwh: 0, hcRedKwh: 0, hpRedKwh: 0 })]);
  assert.match(renderer.elements.get("dailyTableBody").innerHTML, /Indéterminée.*<td>0<\/td>/s);
});