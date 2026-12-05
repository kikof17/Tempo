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
  const charts = [];
  const document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, { value: id === "monthSelect" ? "all" : "", innerHTML: "", textContent: "", style: {}, addEventListener() {} });
    return elements.get(id);
  } };
  const ipcRenderer = { invoke: async () => ({}), on() {} };
  const context = vm.createContext({
    document, console: { error() {} }, Intl, Date, JSON, Number, Map, Set, structuredClone,
    localStorage: storage,
    Chart: class { constructor(_element, config) { charts.push(config); } destroy() {} },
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
  return { context, elements, charts };
}

function makeStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
}

test("monthly chart sorts months chronologically across years", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const rows = [new Date(2026, 11, 1), new Date(2026, 0, 1), new Date(2025, 11, 1), new Date(2026, 7, 1)]
    .map((date) => renderer.context.enrichRow({ date }));
  renderer.context.renderMonthlyChart(rows);
  assert.deepEqual(Array.from(renderer.charts.at(-1).data.labels), ["Decembre 2025", "Janvier 2026", "Aout 2026", "Decembre 2026"]);
});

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

test("daily table compacts colors while preserving missing values and totals", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n08/11/2026;;10;100;5;200;2;10;3;20;0;0;0;0\n09/11/2026;;0;100;0;200;0;10;0;20;1;1;NC;0";
  await renderer.context.handleCsvImport([{ text: async () => csv }]);
  const table = renderer.elements.get("dailyTableBody").innerHTML;
  assert.equal((table.match(/<tr>/g) || []).length, 2);
  const row = table.match(/<tr>[^]*?<\/tr>/g).find((entry) => entry.includes("08/11/2026"));
  const cells = [...row.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((match) => match[1]);
  assert.equal(cells.length, 15);
  assert.match(cells[0], /Bleu.*Blanc/);
  assert.deepEqual([cells[1], cells[2], cells[5], cells[6]], ["10", "2", "5", "3"]);
  assert.match(cells[3], /1,36\s*€/);
  assert.match(cells[8], /0,58\s*€/);
  assert.equal(cells[9], "15");
  assert.equal(cells[10], "5");
  assert.equal(cells[13], "20");
  assert.match(cells[14], /3,07\s*€/);
  renderer.context.renderTable([renderer.context.enrichRow({ date: new Date(2026, 10, 10), hcBlueKwh: 0, hpBlueKwh: 0, hcWhiteKwh: 0, hpWhiteKwh: 0, hcRedKwh: 1, hpRedKwh: null })]);
  const partial = [...renderer.elements.get("dailyTableBody").innerHTML.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((match) => match[1]);
  assert.deepEqual([partial[3], partial[4], partial[5], partial[6], partial[7], partial[8]], ["-", "-", "-", "-", "-", "-"]);
  renderer.context.renderTable([renderer.context.enrichRow({ date: new Date(2026, 10, 11), hcBlueKwh: 0, hpBlueKwh: 0, hcWhiteKwh: 0, hpWhiteKwh: 0, hcRedKwh: 0, hpRedKwh: 0 })]);
  assert.match(renderer.elements.get("dailyTableBody").innerHTML, /class="daily-total">0<\/td>/);
  renderer.context.renderTable([renderer.context.enrichRow({ date: new Date(2026, 10, 12), hcBlueKwh: 1, hpBlueKwh: 0, hcWhiteKwh: 1, hpWhiteKwh: 0, hcRedKwh: 1, hpRedKwh: 0 })]);
  const threeColors = renderer.elements.get("dailyTableBody").innerHTML;
  assert.equal((threeColors.match(/<td\b/g) || []).length, 21);
  assert.match(threeColors, /Bleu.*Blanc.*Rouge/);
  assert.equal(renderer.elements.get("dailyGroupHcKwh").colSpan, 3);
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

test("daily colors place the previous day before the color used in peak hours", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const row = renderer.context.enrichRow({ date: new Date(2026, 11, 1), hcBlueKwh: 0, hpBlueKwh: 0, hcWhiteKwh: 3, hpWhiteKwh: 17, hcRedKwh: 39, hpRedKwh: 0 });
  renderer.context.renderTable([row]);
  const table = renderer.elements.get("dailyTableBody").innerHTML;
  assert.match(table, /Rouge.*Blanc/);
  assert.doesNotMatch(table, /Ordre incertain/);
  const cells = [...table.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((match) => match[1]);
  assert.deepEqual([cells[1], cells[2]], ["39", "3"]);
  assert.deepEqual([cells[5], cells[6]], ["0", "17"]);
  renderer.context.renderTable([renderer.context.enrichRow({ ...row, hpWhiteKwh: 0 })]);
  assert.match(renderer.elements.get("dailyTableBody").innerHTML, /Ordre incertain/);
  renderer.context.renderTable([renderer.context.enrichRow({ ...row, hpRedKwh: null })]);
  assert.match(renderer.elements.get("dailyTableBody").innerHTML, /Ordre incertain/);
});

test("color summary explains exactly which dates and periods are missing", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n01/12/2026;;NC;NC;0;0;0;0;0;0;0;0;0;0\n02/12/2026;;0;NC;NC;NC;0;0;0;0;0;0;0;0";
  await renderer.context.handleCsvImport([{ text: async () => csv }]);
  renderer.elements.get("yearSelect").value = "2026";
  renderer.elements.get("monthSelect").value = "11";
  renderer.context.render();
  const summary = renderer.elements.get("colorSummary").innerHTML;
  const blue = summary.match(/<article class="color-summary-item color-summary-blue">[^]*?<\/article>/)[0];
  const white = summary.match(/<article class="color-summary-item color-summary-white">[^]*?<\/article>/)[0];
  assert.match(blue, /Données incomplètes : 2 jours/);
  assert.match(blue, /01\/12\/2026 : HC/);
  assert.match(blue, /02\/12\/2026 : HP/);
  assert.match(blue, /totaux sont partiels/);
  assert.doesNotMatch(white, /Données incomplètes/);
});

test("index repair uses the following calendar day", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n30/11/2026;;1;100;0;0;0;0;0;0;0;0;0;0\n01/12/2026;;NC;102;0;0;0;0;0;0;0;0;0;0\n02/12/2026;;1;104;0;0;0;0;0;0;0;0;0;0\n04/12/2026;;NC;108;0;0;0;0;0;0;0;0;0;0";
  await renderer.context.handleCsvImport([{ text: async () => csv }]);
  renderer.elements.get("yearSelect").value = "2026";
  renderer.elements.get("monthSelect").value = "11";
  renderer.context.render();
  const blue = renderer.elements.get("colorSummary").innerHTML.match(/<article class="color-summary-item color-summary-blue">[^]*?<\/article>/)[0];
  assert.match(blue, /Données incomplètes : 1 jour/);
  assert.match(blue, /04\/12\/2026 : HC/);
  assert.doesNotMatch(blue, /01\/12\/2026 : HC/);
  assert.match(blue, /3 kWh/);
});

test("desktop daily table displays every day of a selected month", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const rows = Array.from({ length: 31 }, (_, index) => renderer.context.enrichRow({
    date: new Date(2026, 0, index + 1), hcBlueKwh: 1, hpBlueKwh: 1,
    hcWhiteKwh: 0, hpWhiteKwh: 0, hcRedKwh: 0, hpRedKwh: 0,
  }));
  renderer.context.renderTable(rows);
  const table = renderer.elements.get("dailyTableBody").innerHTML;
  assert.equal((table.match(/<tr>/g) || []).length, 31);
  assert.match(table, /01\/01\/2026/);
  assert.match(table, /31\/01\/2026/);
  assert.equal(renderer.elements.get("dailyGroupHcKwh").colSpan, 1);
  assert.equal((table.match(/<td\b/g) || []).length, 31 * 9);
});

test("desktop contract settings persist and recalculate energy and subscription", async () => {
  const storage = makeStorage();
  const renderer = makeRenderer(storage);
  await renderer.context.boot();
  await renderer.context.handleCsvImport([{ text: async () => "a\nb\n01/12/2026;;10;100;5;200;0;0;0;0;0;0;0;0" }]);
  renderer.context.saveContractSettings({ supplier: "Fournisseur", tempoStartDate: "2026-06-16", annualSubscriptionTtc: 365, tariffs: { hcBlue: 0.2, hpBlue: 0.3, hcWhite: 0.1, hpWhite: 0.2, hcRed: 0.3, hpRed: 0.7 }, previousHcTtc: null, previousHpTtc: null, previousSubscriptionTtc: null });
  assert.match(renderer.elements.get("cards").innerHTML, /3,50\s*€/);
  assert.match(renderer.elements.get("cards").innerHTML, /4,50\s*€/);
  assert.match(renderer.elements.get("tariffNote").textContent, /Bleu HC 0,2000/);
  const restarted = makeRenderer(storage);
  await restarted.context.boot();
  assert.match(restarted.elements.get("cards").innerHTML, /3,50\s*€/);
  assert.equal(restarted.elements.get("setting-supplier").value, "Fournisseur");
});

test("pre-Tempo consumption does not use Tempo prices or require color indexes", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n15/06/2026;;8;100;23;200;NC;NC;NC;NC;NC;NC;NC;NC\n16/06/2026;;6;106;25;225;0;0;0;0;0;0;0;0";
  const rows = renderer.context.mergeAndRepairRows(renderer.context.parseCsv(csv));
  assert.equal(rows[0].beforeTempo, true);
  assert.equal(rows[0].dailyKwh, 31);
  assert.equal(rows[0].dailyCost, null);
  assert.equal(rows[0].dailySubscriptionTtc, null);
  assert.equal(rows[1].beforeTempo, false);
  assert.ok(rows[1].dailyCost > 0);
});

test("pre-Tempo days show uncolored consumption and no invented cost or color warnings", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n15/06/2026;;8;100;23;200;NC;NC;NC;NC;NC;NC;NC;NC";
  await renderer.context.handleCsvImport([{ text: async () => csv }]);
  renderer.elements.get("yearSelect").value = "2026";
  renderer.elements.get("monthSelect").value = "5";
  renderer.context.render();
  const table = renderer.elements.get("dailyTableBody").innerHTML;
  assert.match(table, /Avant Tempo/);
  assert.doesNotMatch(table, /Ordre incertain/);
  assert.match(table, /31<\/td>/);
  assert.match(table, /class="daily-total">-<\/td>/);
  assert.match(renderer.elements.get("colorSummary").innerHTML, /Aucune donnée Tempo/);
  assert.doesNotMatch(renderer.elements.get("colorSummary").innerHTML, /Données incomplètes/);
  assert.match(renderer.elements.get("comparisonBody").innerHTML, /8 kWh/);
  assert.match(renderer.elements.get("comparisonBody").innerHTML, /23 kWh/);
  assert.match(renderer.elements.get("status").textContent, /conso - \+ abo - = -/);
});

test("pre-Tempo tariffs are applied only after being supplied", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n15/06/2026;;8;100;23;200;NC;NC;NC;NC;NC;NC;NC;NC\n16/06/2026;;6;106;25;225;0;0;0;0;0;0;0;0";
  await renderer.context.handleCsvImport([{ text: async () => csv }]);
  assert.match(renderer.elements.get("status").textContent, /partiel/);
  renderer.context.saveContractSettings({ supplier: "", subscribedPowerKva: 18, tempoStartDate: "2026-06-16", annualSubscriptionTtc: 345.48, tariffs: { hcBlue: 0.1356, hpBlue: 0.1654, hcWhite: 0.1536, hpWhite: 0.1921, hcRed: 0.1615, hpRed: 0.7295 }, previousHcTtc: 0.1, previousHpTtc: 0.2, previousSubscriptionTtc: 365 });
  const table = renderer.elements.get("dailyTableBody").innerHTML;
  const oldRow = table.match(/<tr>[^]*?<\/tr>/g).find((row) => row.includes("15/06/2026"));
  assert.match(oldRow, /Avant Tempo/);
  assert.match(oldRow, /5,40\s*€/);
  assert.doesNotMatch(renderer.elements.get("status").textContent, /partiel/);
  assert.equal(renderer.elements.get("setting-subscribedPowerKva").value, "");
});

test("invalid saved settings do not prevent imported data from loading", async () => {
  const storage = makeStorage();
  storage.setItem("tempo-tracker-contract-settings-v1", "{invalid");
  const renderer = makeRenderer(storage);
  await renderer.context.boot();
  assert.match(renderer.elements.get("settingsMessage").textContent, /illisibles/);
  assert.match(renderer.elements.get("status").textContent, /Aucune donnee/);
});

test("index repair does not cross the contract change", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n15/06/2026;;1;100;0;0;0;0;0;0;0;0;0;0\n16/06/2026;;NC;105;0;0;0;0;0;0;0;0;0;0\n17/06/2026;;NC;108;0;0;0;0;0;0;0;0;0;0";
  const rows = renderer.context.mergeAndRepairRows(renderer.context.parseCsv(csv));
  assert.equal(rows[1].hcBlueKwh, 3);
  assert.equal(rows[2].hcBlueKwh, null);
});

test("contract change event is repaired using the next day's opening indexes", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n16/06/2026;;NC;1000;NC;2000;NC;0;NC;0;NC;0;NC;0\n17/06/2026;;6;1007;25;2026;0;0;0;0;0;0;0;0\n18/06/2026;;5;1013;24;2051;0;0;0;0;0;0;0;0";
  const rows = renderer.context.mergeAndRepairRows(renderer.context.parseCsv(csv));
  assert.equal(rows[0].hcBlueKwh, 7);
  assert.equal(rows[0].hpBlueKwh, 26);
  assert.equal(rows[0].dailyKwh, 33);
  assert.equal(rows[1].dailyKwh, 31);
  assert.equal(rows[0].dailyKwhComplete, true);
});

test("missing Tempo consumption makes totals partial and excludes the unknown cost", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = "a\nb\n01/12/2026;;NC;NC;5;200;0;0;0;0;0;0;0;0";
  await renderer.context.handleCsvImport([{ text: async () => csv }]);
  assert.match(renderer.elements.get("cards").innerHTML, /5 kWh \(partiel\)/);
  assert.match(renderer.elements.get("status").textContent, /5 kWh \(partiel\)/);
  assert.match(renderer.elements.get("monthlyChartNote").textContent, /1 jour sans coût complet/);
  const monthly = renderer.charts.filter((chart) => chart.type === "bar").at(-1);
  assert.equal(monthly.data.datasets[0].data[0], null);
});

test("invalid contract settings do not replace saved prices", async () => {
  const storage = makeStorage();
  const renderer = makeRenderer(storage);
  await renderer.context.boot();
  const settings = { supplier: "", subscribedPowerKva: null, tempoStartDate: "2026-06-16", annualSubscriptionTtc: 365, tariffs: { hcBlue: 0.2, hpBlue: 0.3, hcWhite: 0.1, hpWhite: 0.2, hcRed: 0.3, hpRed: 0.7 }, previousHcTtc: null, previousHpTtc: null, previousSubscriptionTtc: null };
  renderer.context.saveContractSettings(settings);
  assert.throws(() => renderer.context.saveContractSettings({ ...settings, tempoStartDate: "2026-02-31" }));
  assert.throws(() => renderer.context.saveContractSettings({ ...settings, tariffs: { ...settings.tariffs, hcBlue: -1 } }));
  const restarted = makeRenderer(storage);
  await restarted.context.boot();
  assert.equal(restarted.elements.get("setting-tempoStartDate").value, "2026-06-16");
  assert.match(restarted.elements.get("tempoPeriods").innerHTML, /data-field="hcBlue"[^>]*value="0.2"/);
});

test("dated tariffs calculate each day with the matching contract and subscription", async () => {
  const storage = makeStorage();
  const renderer = makeRenderer(storage);
  await renderer.context.boot();
  const tariffs = (hcBlue, hpBlue) => ({ hcBlue, hpBlue, hcWhite: 0.2, hpWhite: 0.3, hcRed: 0.4, hpRed: 0.8 });
  renderer.context.saveContractSettings({
    supplier: "", subscribedPowerKva: null, tempoStartDate: "2026-06-16",
    tempoPeriods: [
      { startDate: "2026-08-01", tariffs: tariffs(0.2, 0.4), annualSubscriptionTtc: 730 },
      { startDate: "2026-06-16", tariffs: tariffs(0.1, 0.2), annualSubscriptionTtc: 365 },
    ],
    previousPeriods: [
      { startDate: "2025-02-01", hcTtc: 0.2, hpTtc: 0.4, annualSubscriptionTtc: 730 },
      { startDate: "2025-01-01", hcTtc: 0.1, hpTtc: 0.2, annualSubscriptionTtc: 365 },
    ],
  });
  const csv = "a\nb\n30/01/2025;;1;1;1;1;NC;NC;NC;NC;NC;NC;NC;NC\n01/02/2025;;1;2;1;2;NC;NC;NC;NC;NC;NC;NC;NC\n31/07/2026;;1;1;1;1;0;0;0;0;0;0;0;0\n01/08/2026;;1;2;1;2;0;0;0;0;0;0;0;0";
  const rows = renderer.context.mergeAndRepairRows(renderer.context.parseCsv(csv));
  assert.ok(Math.abs(rows[0].dailyCost - 0.3) < 0.00001);
  assert.ok(Math.abs(rows[1].dailyCost - 0.6) < 0.00001);
  assert.ok(Math.abs(rows[2].dailyCost - 0.3) < 0.00001);
  assert.ok(Math.abs(rows[3].dailyCost - 0.6) < 0.00001);
  assert.deepEqual(Array.from(rows, (row) => row.dailySubscriptionTtc), [1, 2, 1, 2]);
  renderer.context.renderColorSummary(rows);
  assert.match(renderer.elements.get("colorSummary").innerHTML, /Bleu<\/h3>[^]*?4 kWh[^]*?0,90\s*€/);
  renderer.context.renderComparison(rows);
  assert.match(renderer.elements.get("comparisonBody").innerHTML, /0,1500\s*€\/kWh/);
  const noTariff = renderer.context.enrichRow({ date: new Date(2024, 0, 1), hcBlueKwh: 1, hpBlueKwh: 1 });
  assert.equal(noTariff.dailyCost, null);
  assert.equal(noTariff.dailySubscriptionTtc, null);
  const restarted = makeRenderer(storage);
  await restarted.context.boot();
  const afterRestart = restarted.context.enrichRow(renderer.context.parseCsv(csv)[3]);
  assert.ok(Math.abs(afterRestart.dailyCost - 0.6) < 0.00001);
});

test("dated tariffs reject duplicate start dates without overwriting existing settings", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const settings = { supplier: "", subscribedPowerKva: null, tempoStartDate: "2026-06-16", tempoPeriods: [], previousPeriods: [{ startDate: "2025-01-01", hcTtc: 0.1, hpTtc: 0.2, annualSubscriptionTtc: 365 }, { startDate: "2025-01-01", hcTtc: 0.2, hpTtc: 0.3, annualSubscriptionTtc: 365 }] };
  assert.throws(() => renderer.context.saveContractSettings(settings));
});

test("legacy saved settings migrate without changing previous prices", async () => {
  const storage = makeStorage();
  storage.setItem("tempo-tracker-contract-settings-v1", JSON.stringify({
    supplier: "Exemple", subscribedPowerKva: 18, tempoStartDate: "2026-06-16", annualSubscriptionTtc: 365,
    tariffs: { hcBlue: 0.1, hpBlue: 0.2, hcWhite: 0.3, hpWhite: 0.4, hcRed: 0.5, hpRed: 0.6 },
    previousHcTtc: 0.12, previousHpTtc: 0.24, previousSubscriptionTtc: 300,
  }));
  const renderer = makeRenderer(storage);
  await renderer.context.boot();
  assert.equal(renderer.elements.get("setting-supplier").value, "Exemple");
  assert.match(renderer.elements.get("tempoPeriods").innerHTML, /data-field="hcBlue"[^>]*value="0.1"/);
  assert.match(renderer.elements.get("previousPeriods").innerHTML, /data-field="hcTtc"[^>]*value="0.12"/);
  const old = renderer.context.enrichRow({ date: new Date(2025, 4, 1), hcBlueKwh: 1, hpBlueKwh: 1 });
  assert.ok(Math.abs(old.dailyCost - 0.36) < 0.00001);
});

test("missing dated prices are identified in the color summary", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  renderer.context.saveContractSettings({ supplier: "", subscribedPowerKva: null, tempoStartDate: "2026-06-16", tempoPeriods: [], previousPeriods: [] });
  const row = renderer.context.enrichRow({ date: new Date(2026, 11, 1), hcBlueKwh: 1, hpBlueKwh: 1, hcWhiteKwh: 0, hpWhiteKwh: 0, hcRedKwh: 0, hpRedKwh: 0 });
  renderer.context.renderColorSummary([row]);
  const summary = renderer.elements.get("colorSummary").innerHTML;
  assert.match(summary, /Tarif manquant : 1 jour/);
  assert.match(summary, /01\/12\/2026 : HC et HP/);
  assert.equal(row.dailyCost, null);
});

test("table uses one column for summer blue and expands for a color transition", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const blue = renderer.context.enrichRow({ date: new Date(2026, 6, 1), hcBlueKwh: 4, hpBlueKwh: 5, hcWhiteKwh: 0, hpWhiteKwh: 0, hcRedKwh: 0, hpRedKwh: 0 });
  const transition = renderer.context.enrichRow({ date: new Date(2026, 11, 1), hcBlueKwh: 0, hpBlueKwh: 0, hcWhiteKwh: 3, hpWhiteKwh: 17, hcRedKwh: 39, hpRedKwh: 0 });
  renderer.context.renderTable([blue]);
  assert.equal(renderer.elements.get("dailyGroupHcKwh").colSpan, 1);
  assert.equal((renderer.elements.get("dailyTableBody").innerHTML.match(/<td\b/g) || []).length, 9);
  renderer.context.renderTable([transition]);
  assert.equal(renderer.elements.get("dailyGroupHcKwh").colSpan, 2);
  assert.equal((renderer.elements.get("dailyTableBody").innerHTML.match(/<td\b/g) || []).length, 15);
});

test("zero consumption before Tempo remains identified as the previous contract", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const row = renderer.context.enrichRow({ date: new Date(2026, 3, 1), hcBlueKwh: 0, hpBlueKwh: 0 });
  renderer.context.renderTable([row]);
  const table = renderer.elements.get("dailyTableBody").innerHTML;
  assert.match(table, /Avant Tempo/);
  assert.equal((table.match(/<td\b/g) || []).length, 9);
});

test("mixed exports read prior and Tempo columns from their headers", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = ";;TRV HPHC Heures Creuses;TRV HPHC Heures Creuses;TRV HPHC Heures Pleines;TRV HPHC Heures Pleines;TEMPO HC Bleues;TEMPO HC Bleues;TEMPO HP Bleues;TEMPO HP Bleues;TEMPO HC Blanches;TEMPO HC Blanches;TEMPO HP Blanches;TEMPO HP Blanches;TEMPO HC Rouges;TEMPO HC Rouges;TEMPO HP Rouges;TEMPO HP Rouges\nDate;Nature;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index\n15/06/2026;evt;8;1000;23;2000;;;;;;;;;;;;\n17/06/2026;evt;;;;;6;1007;25;2026;0;0;0;0;0;0;0;0";
  const rows = renderer.context.mergeAndRepairRows(renderer.context.parseCsv(csv));
  assert.equal(rows[0].previousHcKwh, 8);
  assert.equal(rows[0].previousHpKwh, 23);
  assert.equal(rows[0].dailyKwh, 31);
  assert.equal(rows[1].hcBlueKwh, 6);
  assert.equal(rows[1].hpBlueKwh, 25);
  assert.equal(rows[1].dailyKwh, 31);
});

test("contract change indexes replace zero-index placeholders regardless of import order", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const mixed = ";;TRV HPHC Heures Creuses;TRV HPHC Heures Creuses;TRV HPHC Heures Pleines;TRV HPHC Heures Pleines;TEMPO HC Bleues;TEMPO HC Bleues;TEMPO HP Bleues;TEMPO HP Bleues;TEMPO HC Blanches;TEMPO HC Blanches;TEMPO HP Blanches;TEMPO HP Blanches;TEMPO HC Rouges;TEMPO HC Rouges;TEMPO HP Rouges;TEMPO HP Rouges\nDate;Nature;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index\n16/06/2026;evt;;;;;0;0;0;0;0;0;0;0;0;0;0;0";
  const event = ";;TEMPO HC Bleues;TEMPO HC Bleues;TEMPO HP Bleues;TEMPO HP Bleues;TEMPO HC Blanches;TEMPO HC Blanches;TEMPO HP Blanches;TEMPO HP Blanches;TEMPO HC Rouges;TEMPO HC Rouges;TEMPO HP Rouges;TEMPO HP Rouges\nDate;Nature;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index\n16/06/2026;evt;NC;1000;NC;2000;NC;0;NC;0;NC;0;NC;0\n17/06/2026;evt;6;1007;25;2026;0;0;0;0;0;0;0;0";
  const placeholderRows = renderer.context.parseCsv(mixed);
  const eventRows = renderer.context.parseCsv(event);
  for (const rows of [[...placeholderRows, ...eventRows], [...eventRows, ...placeholderRows]]) {
    const result = renderer.context.mergeAndRepairRows(rows);
    assert.equal(result[0].hcBlueKwh, 7);
    assert.equal(result[0].hpBlueKwh, 26);
    assert.equal(result[0].dailyKwh, 33);
    assert.equal(result[0].dailyKwhComplete, true);
  }
});

test("an index-only event stays incomplete until the next day is available", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const csv = ";;TEMPO HC Bleues;TEMPO HC Bleues;TEMPO HP Bleues;TEMPO HP Bleues;TEMPO HC Blanches;TEMPO HC Blanches;TEMPO HP Blanches;TEMPO HP Blanches;TEMPO HC Rouges;TEMPO HC Rouges;TEMPO HP Rouges;TEMPO HP Rouges\nDate;Nature;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index;Conso;Index\n16/06/2026;evt;NC;1000;NC;2000;NC;0;NC;0;NC;0;NC;0";
  const rows = renderer.context.mergeAndRepairRows(renderer.context.parseCsv(csv));
  assert.equal(rows[0].hcBlueKwh, null);
  assert.equal(rows[0].hpBlueKwh, null);
  assert.equal(rows[0].dailyKwhComplete, false);
  await renderer.context.handleCsvImport([{ text: async () => csv }]);
  assert.match(renderer.elements.get("status").textContent, /index du lendemain absent ou incompatible/);
});

test("color summary treats today's missing reading as pending but warns for earlier days", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const today = new Date();
  const previous = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const complete = renderer.context.enrichRow({ date: previous, hcBlueKwh: 1, hpBlueKwh: 1, hcWhiteKwh: 0, hpWhiteKwh: 0, hcRedKwh: 0, hpRedKwh: 0 });
  const pending = renderer.context.enrichRow({ date: today, hcBlueKwh: null, hpBlueKwh: null, hcWhiteKwh: null, hpWhiteKwh: null, hcRedKwh: null, hpRedKwh: null });
  renderer.context.renderColorSummary([complete, pending]);
  const summary = renderer.elements.get("colorSummary").innerHTML;
  assert.match(summary, /Relevé du jour en attente/);
  assert.doesNotMatch(summary, /Données incomplètes|\(partiel\)/);
  assert.match(summary, /Bleu<\/h3>[^]*?2 kWh[^]*?0,30\s*€/);
  const incomplete = renderer.context.enrichRow({ ...complete, hcBlueKwh: null });
  renderer.context.renderColorSummary([incomplete, pending]);
  assert.match(renderer.elements.get("colorSummary").innerHTML, /Données incomplètes : 1 jour/);
});

test("a missing price is still reported for consumption known today", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  renderer.context.saveContractSettings({ supplier: "", subscribedPowerKva: null, tempoStartDate: "2026-06-16", tempoPeriods: [], previousPeriods: [] });
  const today = renderer.context.enrichRow({ date: new Date(), hcBlueKwh: 1, hpBlueKwh: null, hcWhiteKwh: null, hpWhiteKwh: null, hcRedKwh: null, hpRedKwh: null });
  renderer.context.renderColorSummary([today]);
  assert.match(renderer.elements.get("colorSummary").innerHTML, /Tarif manquant : 1 jour/);
  assert.match(renderer.elements.get("colorSummary").innerHTML, /HC 1 kWh.*HP -/);
});

test("tariff end dates are inclusive, gaps stay unknown and overlaps are rejected", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const settings = { supplier: "", subscribedPowerKva: null, tempoStartDate: "2026-06-16", tempoPeriods: [], previousPeriods: [
    { startDate: "2025-01-01", endDate: "2025-01-31", hcTtc: 0.1, hpTtc: 0.2, annualSubscriptionTtc: 365 },
    { startDate: "2025-02-02", endDate: null, hcTtc: 0.2, hpTtc: 0.4, annualSubscriptionTtc: 730 },
  ] };
  renderer.context.saveContractSettings(settings);
  const day = (date) => renderer.context.enrichRow({ date: new Date(`${date}T00:00:00`), hcBlueKwh: 1, hpBlueKwh: 1 });
  assert.ok(Math.abs(day("2025-01-31").dailyCost - 0.3) < 0.00001);
  assert.equal(day("2025-02-01").dailyCost, null);
  assert.ok(Math.abs(day("2025-02-02").dailyCost - 0.6) < 0.00001);
  assert.throws(() => renderer.context.saveContractSettings({ ...settings, previousPeriods: [settings.previousPeriods[0], { ...settings.previousPeriods[1], startDate: "2025-01-31" }] }));
});

test("existing start-only periods migrate to inclusive end dates", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const migrated = renderer.context.normalizeContractSettings({ tempoStartDate: "2026-06-16", tempoPeriods: [{ startDate: "2026-08-01", tariffs: {}, annualSubscriptionTtc: null }, { startDate: "2026-06-16", tariffs: {}, annualSubscriptionTtc: null }], previousPeriods: [] });
  assert.equal(migrated.tempoPeriods[0].endDate, "2026-07-31");
  assert.equal(migrated.tempoPeriods[1].endDate, null);
});

test("HT periods include energy tax, separate VAT rates and annual CTA", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const period = { startDate: "2025-01-01", endDate: "2025-12-31", priceBasis: "ht", hcHt: 0.1, hpHt: 0.2, energyTaxHtPerKwh: 0.03, energyVatPercent: 20, annualSubscriptionHt: 365, subscriptionVatPercent: 5.5, annualCtaHt: 40, ctaVatPercent: 20 };
  renderer.context.saveContractSettings({ supplier: "", subscribedPowerKva: null, tempoStartDate: "2026-06-16", tempoPeriods: [], previousPeriods: [period] });
  const row = renderer.context.enrichRow({ date: new Date(2025, 0, 1), hcBlueKwh: 1, hpBlueKwh: 1 });
  assert.ok(Math.abs(row.dailyCost - 0.432) < 0.000001);
  assert.ok(Math.abs(row.dailySubscriptionTtc - (365 * 1.055 + 40 * 1.2) / 365) < 0.000001);
  const unknown = { ...period, energyTaxHtPerKwh: null };
  renderer.context.saveContractSettings({ supplier: "", subscribedPowerKva: null, tempoStartDate: "2026-06-16", tempoPeriods: [], previousPeriods: [unknown] });
  assert.equal(renderer.context.enrichRow({ date: new Date(2025, 0, 1), hcBlueKwh: 1, hpBlueKwh: 1 }).dailyCost, null);
});

test("Tempo HT periods calculate converted prices and display the effective tariff", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const period = { startDate: "2026-06-16", endDate: null, priceBasis: "ht", tariffsHt: { hcBlue: 0.1, hpBlue: 0.2, hcWhite: 0.3, hpWhite: 0.4, hcRed: 0.5, hpRed: 0.6 }, energyTaxHtPerKwh: 0.03, energyVatPercent: 20, annualSubscriptionHt: 365, subscriptionVatPercent: 5.5, annualCtaHt: 0, ctaVatPercent: null };
  renderer.context.saveContractSettings({ supplier: "", subscribedPowerKva: null, tempoStartDate: "2026-06-16", tempoPeriods: [period], previousPeriods: [] });
  const row = renderer.context.enrichRow({ date: new Date(2026, 11, 1), hcBlueKwh: 1, hpBlueKwh: 1, hcWhiteKwh: 0, hpWhiteKwh: 0, hcRedKwh: 0, hpRedKwh: 0 });
  assert.ok(Math.abs(row.dailyCost - 0.432) < 0.000001);
  assert.match(renderer.elements.get("tariffNote").textContent, /Bleu HC 0,1560/);
});

test("HT and TTC conversion accounts for energy tax, separate VAT and CTA", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const { convertEnergyPrice, convertSubscriptionPrice } = renderer.context;
  assert.equal(convertEnergyPrice(0.1, 0.03, 20, "ttc"), 0.156);
  assert.equal(convertEnergyPrice(0.156, 0.03, 20, "ht"), 0.1);
  assert.equal(convertEnergyPrice(0.1, null, 20, "ttc"), null);
  assert.equal(convertEnergyPrice(0.01, 0.1, 20, "ht"), null);
  assert.equal(convertSubscriptionPrice(300, 20, 40, 5.5, "ttc"), 402.2);
  assert.equal(convertSubscriptionPrice(402.2, 20, 40, 5.5, "ht"), 300);
  assert.equal(convertSubscriptionPrice(300, 20, null, 20, "ttc"), null);
  assert.equal(convertSubscriptionPrice(300, 20, 0, null, "ttc"), 360);
});

test("period conversion preserves values when taxes are missing and updates them when supplied", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const values = { hcTtc: "0.156", hpTtc: "0.276", annualSubscriptionTtc: "402.2", hcHt: "0.11", hpHt: "0.22", annualSubscriptionHt: "300", energyTaxHtPerKwh: "", energyVatPercent: "20", subscriptionVatPercent: "20", annualCtaHt: "40", ctaVatPercent: "5.5" };
  const inputs = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { value, dataset: {} }]));
  const status = { textContent: "" };
  const row = { dataset: {}, querySelector(selector) { return selector === "[data-conversion-status]" ? status : inputs[selector.match(/data-field="([^"]+)"/)[1]]; } };
  const first = renderer.context.syncPeriodConversion(row, false, "ttc");
  assert.equal(first.unavailable, true);
  assert.equal(row.dataset.conversionIncomplete, "true");
  assert.equal(inputs.hcHt.value, "0.11");
  assert.match(status.textContent, /incomplète/);
  inputs.energyTaxHtPerKwh.value = "0.03";
  const second = renderer.context.syncPeriodConversion(row, false, "ttc");
  assert.equal(second.unavailable, false);
  assert.equal(row.dataset.conversionIncomplete, "false");
  assert.equal(second.preserved, 2);
  assert.equal(inputs.hcHt.value, "0.11");
  assert.equal(inputs.hpHt.value, "0.22");
  assert.match(status.textContent, /conservées/);
  renderer.context.syncPeriodConversion(row, false, "ttc", true);
  assert.equal(inputs.hcHt.value, "0.1");
  assert.equal(inputs.hpHt.value, "0.2");
  assert.equal(inputs.annualSubscriptionHt.value, "300");
  assert.match(status.textContent, /calculée/);
  inputs.energyTaxHtPerKwh.value = "";
  renderer.context.syncPeriodConversion(row, false, "ttc");
  assert.equal(inputs.hcHt.value, "");
  assert.equal(inputs.hpHt.value, "");
  assert.equal(inputs.annualSubscriptionHt.value, "300");
  inputs.hcTtc.value = "";
  inputs.hcHt.value = "0.15";
  delete inputs.hcHt.dataset.autoConverted;
  const missingSource = renderer.context.syncPeriodConversion(row, false, "ttc");
  assert.equal(missingSource.unavailable, true);
  assert.equal(inputs.hcHt.value, "0.15");
});

test("the last valid contract configuration is saved and recovered if current data is damaged", async () => {
  const storage = makeStorage();
  const renderer = makeRenderer(storage);
  await renderer.context.boot();
  const settings = { supplier: "Exemple", subscribedPowerKva: null, tempoStartDate: "2026-06-16", tempoPeriods: [], previousPeriods: [{ startDate: "2025-01-01", endDate: null, hcTtc: 0.1, hpTtc: 0.2, annualSubscriptionTtc: 365 }] };
  renderer.context.saveContractSettings(settings);
  renderer.context.saveContractSettings({ ...settings, supplier: "Nouveau" });
  assert.equal(JSON.parse(storage.getItem("tempo-tracker-contract-settings-backup-v1")).supplier, "Exemple");
  storage.setItem("tempo-tracker-contract-settings-v1", "{invalid");
  const restarted = makeRenderer(storage);
  await restarted.context.boot();
  assert.equal(restarted.elements.get("setting-supplier").value, "Exemple");
  assert.match(restarted.elements.get("settingsMessage").textContent, /sauvegarde valide/);
});

test("import replaces supplied periods and keeps absent period types and supplier", async () => {
  const renderer = makeRenderer(makeStorage());
  await renderer.context.boot();
  const current = renderer.context.normalizeContractSettings({ supplier: "Exemple", subscribedPowerKva: null, tempoStartDate: "2026-06-16", tempoPeriods: [{ startDate: "2026-06-16", endDate: null, tariffs: { hcBlue: 0.1, hpBlue: 0.2, hcWhite: 0.3, hpWhite: 0.4, hcRed: 0.5, hpRed: 0.6 }, annualSubscriptionTtc: 365 }], previousPeriods: [{ startDate: "0001-01-01", endDate: null, hcTtc: 0.1, hpTtc: 0.2, annualSubscriptionTtc: 300 }] });
  const imported = { tempoPeriods: [], previousPeriods: [{ startDate: "2023-01-01", endDate: "2026-06-15", hcTtc: 0.15, hpTtc: 0.25, annualSubscriptionTtc: 400 }] };
  const result = renderer.context.mergeImportedPeriods(current, imported);
  assert.equal(result.supplier, "Exemple");
  assert.equal(result.tempoPeriods[0].tariffs.hcBlue, 0.1);
  assert.equal(result.previousPeriods[0].hcTtc, 0.15);
  assert.equal(current.previousPeriods[0].hcTtc, 0.1);
  assert.throws(() => renderer.context.mergeImportedPeriods(current, { tempoPeriods: [], previousPeriods: [] }));
  const tempo = { ...current.tempoPeriods[0], tariffs: { ...current.tempoPeriods[0].tariffs, hcBlue: 0.9 } };
  const complete = renderer.context.mergeImportedPeriods(current, { tempoPeriods: [tempo], previousPeriods: imported.previousPeriods });
  assert.equal(complete.tempoPeriods[0].tariffs.hcBlue, 0.9);
  assert.equal(complete.previousPeriods[0].hcTtc, 0.15);
});

test("a failed backup does not overwrite the current contract configuration", async () => {
  const storage = makeStorage();
  const renderer = makeRenderer(storage);
  await renderer.context.boot();
  const settings = { supplier: "Exemple", subscribedPowerKva: null, tempoStartDate: "2026-06-16", tempoPeriods: [], previousPeriods: [] };
  renderer.context.saveContractSettings(settings);
  const original = storage.getItem("tempo-tracker-contract-settings-v1");
  const setItem = storage.setItem;
  storage.setItem = (key, value) => {
    if (key === "tempo-tracker-contract-settings-backup-v1") throw new Error("Stockage insuffisant");
    setItem(key, value);
  };
  assert.throws(() => renderer.context.saveContractSettings({ ...settings, supplier: "Nouveau" }));
  assert.equal(storage.getItem("tempo-tracker-contract-settings-v1"), original);
});