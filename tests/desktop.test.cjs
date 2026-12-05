const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { EventEmitter } = require("node:events");

const appSource = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const mainSource = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

function makeRenderer(storage) {
  const elements = new Map();
  const document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, { value: id === "monthSelect" ? "all" : "", innerHTML: "", textContent: "", style: {}, addEventListener() {} });
    return elements.get(id);
  } };
  const ipcRenderer = { invoke: async () => ({}), on() {} };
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
  const updater = { on() {}, removeListener() {} };
  vm.runInNewContext(mainSource, { require: (name) => name === "electron" ? electron : name === "electron-updater" ? { autoUpdater: updater } : require(name), AbortSignal, __dirname });
  response = { ok: true, json: async () => ({ tag_name: "v1.0.3" }) };
  assert.equal((await handlers["check-for-updates"]()).available, true);
  response = { ok: true, json: async () => ({ tag_name: "v1.0.2" }) };
  assert.match((await handlers["check-for-updates"]()).message, /jour/);
  response = { ok: false, status: 404 };
  assert.match((await handlers["check-for-updates"]()).message, /Aucune version/);
  response = { ok: false, status: 403 };
  assert.match((await handlers["check-for-updates"]()).message, /Impossible/);
});

test("daily table has one row per date with color columns and complete totals", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n08/11/2026;;10;100;5;200;2;10;3;20;0;0;0;0\n09/11/2026;;0;100;0;200;0;10;0;20;1;1;NC;0";
  await renderer.context.handleCsvImport([{ text: async () => csv }]);
  const table = renderer.elements.get("dailyTableBody").innerHTML;
  assert.equal((table.match(/<tr>/g) || []).length, 2);
  const row = table.match(/<tr>[^]*?<\/tr>/g).find((entry) => entry.includes("08/11/2026"));
  const cells = [...row.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((match) => match[1]);
  assert.equal(cells.length, 21);
  assert.deepEqual([cells[1], cells[2], cells[3], cells[7], cells[8], cells[9]], ["10", "2", "0", "5", "3", "0"]);
  assert.match(cells[4], /1,36\s*€/);
  assert.match(cells[11], /0,58\s*€/);
  assert.equal(cells[13], "15");
  assert.equal(cells[14], "5");
  assert.equal(cells[19], "20");
  assert.match(cells[20], /3,07\s*€/);
  renderer.context.renderTable([renderer.context.enrichRow({ date: new Date(2026, 10, 10), hcBlueKwh: 0, hpBlueKwh: 0, hcWhiteKwh: 0, hpWhiteKwh: 0, hcRedKwh: 1, hpRedKwh: null })]);
  const partial = [...renderer.elements.get("dailyTableBody").innerHTML.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((match) => match[1]);
  assert.deepEqual([partial[9], partial[12], partial[15], partial[18], partial[19], partial[20]], ["-", "-", "-", "-", "-", "-"]);
  renderer.context.renderTable([renderer.context.enrichRow({ date: new Date(2026, 10, 11), hcBlueKwh: 0, hpBlueKwh: 0, hcWhiteKwh: 0, hpWhiteKwh: 0, hcRedKwh: 0, hpRedKwh: 0 })]);
  assert.match(renderer.elements.get("dailyTableBody").innerHTML, /class="daily-total">0<\/td>/);
});

test("desktop updater downloads with progress and installs only after confirmation", async () => {
  const handlers = {};
  const progress = [];
  let confirmed = false;
  let installed = false;
  let downloadFails = true;
  const updater = new EventEmitter();
  updater.checkForUpdates = async () => ({ isUpdateAvailable: true });
  updater.downloadUpdate = async () => {
    updater.emit("download-progress", { percent: 42.6 });
    if (downloadFails) throw new Error("network error");
    return ["installer.exe"];
  };
  updater.quitAndInstall = () => { installed = true; };
  const electron = {
    app: { isPackaged: true, getVersion: () => "1.0.2", whenReady: () => new Promise(() => {}), on() {} },
    BrowserWindow: { fromWebContents: () => ({}) },
    dialog: { showMessageBox: async () => ({ response: confirmed ? 0 : 1 }) },
    ipcMain: { handle: (name, callback) => { handlers[name] = callback; } },
    net: { fetch: async () => ({ ok: true, json: async () => ({ tag_name: "v1.0.3" }) }) },
  };
  vm.runInNewContext(mainSource, {
    require: (name) => name === "electron" ? electron : name === "electron-updater" ? { autoUpdater: updater } : require(name),
    AbortSignal, __dirname, console: { error() {} },
  });
  const event = { sender: { isDestroyed: () => false, send: (_name, value) => progress.push(value) } };
  assert.equal((await handlers["download-update"](event)).success, false);
  await handlers["check-for-updates"]();
  assert.equal((await handlers["download-update"](event)).success, false);
  assert.equal((await handlers["install-update"](event)).success, false);
  downloadFails = false;
  assert.equal((await handlers["download-update"](event)).success, true);
  assert.deepEqual(progress, [43, 43]);
  assert.equal(updater.listenerCount("download-progress"), 0);
  assert.equal((await handlers["install-update"](event)).success, false);
  assert.equal(installed, false);
  confirmed = true;
  assert.equal((await handlers["install-update"](event)).success, true);
  assert.equal(installed, true);
});

test("annual status follows the selected year independently of the month", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n31/12/2025;;100;100;0;0;0;0;0;0;0;0;0;0\n01/01/2026;;10;110;0;0;0;0;0;0;0;0;0;0\n01/12/2026;;20;130;0;0;0;0;0;0;0;0;0;0";
  await renderer.context.handleCsvImport([{ text: async () => csv }]);
  renderer.elements.get("yearSelect").value = "2026";
  renderer.elements.get("monthSelect").value = "11";
  renderer.context.render();
  assert.match(renderer.elements.get("status").textContent, /bilan 2026: 2 jours \| 30 kWh/);
  assert.match(renderer.elements.get("cards").innerHTML, /20 kWh/);
  renderer.elements.get("yearSelect").value = "2025";
  renderer.context.render();
  assert.match(renderer.elements.get("status").textContent, /bilan 2025: 1 jours \| 100 kWh/);
});

test("color summary follows the selected month and excludes the subscription", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n01/11/2026;;100;100;0;0;0;0;0;0;0;0;0;0\n01/12/2026;;10;110;5;5;2;2;3;3;4;4;1;1";
  await renderer.context.handleCsvImport([{ text: async () => csv }]);
  renderer.elements.get("yearSelect").value = "2026";
  renderer.elements.get("monthSelect").value = "11";
  renderer.context.render();
  const summary = renderer.elements.get("colorSummary").innerHTML;
  assert.match(renderer.elements.get("colorSummaryTitle").textContent, /Decembre 2026/);
  assert.match(summary, /Bleu<\/h3>[^]*?15 kWh[^]*?2,18\s*€/);
  assert.match(summary, /Blanc<\/h3>[^]*?5 kWh[^]*?0,88\s*€/);
  assert.match(summary, /Rouge<\/h3>[^]*?5 kWh[^]*?1,38\s*€/);
  assert.doesNotMatch(summary, /115 kWh/);
  renderer.elements.get("monthSelect").value = "all";
  renderer.context.render();
  assert.match(renderer.elements.get("colorSummary").innerHTML, /115 kWh/);
});