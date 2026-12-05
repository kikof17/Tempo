const path = require("node:path");

if (!process.versions.electron) {
  const test = require("node:test");
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const os = require("node:os");
  const { spawnSync } = require("node:child_process");
  const electronPath = require("electron");

  test("Electron keeps imported data and tariff drafts across real process restarts", () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tempo-persistence-test-"));
    try {
      const phases = ["import", "edit", "save", "verify", "restore", "verify-restore"];
      if (process.env.TEMPO_TEST_PERSONAL_JSON) phases.push("personal-import", "personal-verify");
      for (const phase of phases) {
        const env = { ...process.env, TEMPO_TEST_PROFILE: profile, TEMPO_TEST_PHASE: phase };
        delete env.ELECTRON_RUN_AS_NODE;
        const result = spawnSync(electronPath, [__filename], {
          env,
          encoding: "utf8",
          timeout: 45000,
          windowsHide: true,
        });
        assert.equal(result.status, 0, `${phase}: ${result.stderr || result.stdout || result.error}`);
      }
    } finally {
      fs.rmSync(profile, { recursive: true, force: true });
    }
  });
} else {
  const { app, BrowserWindow } = require("electron");
  const assert = require("node:assert/strict");
  const profile = process.env.TEMPO_TEST_PROFILE;
  const personalContent = process.env.TEMPO_TEST_PERSONAL_JSON ? require("node:fs").readFileSync(process.env.TEMPO_TEST_PERSONAL_JSON, "utf8") : null;
  if (!profile || !process.env.TEMPO_TEST_PHASE) throw new Error("Missing isolated test profile.");
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);

  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } });
    await win.loadFile(path.join(__dirname, "..", "index.html"));
    await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const status = document.getElementById('status');
      if (status.textContent !== 'Chargement des données...') return resolve();
      const observer = new MutationObserver(() => { observer.disconnect(); resolve(); });
      observer.observe(status, { childList: true, characterData: true, subtree: true });
      setTimeout(() => { observer.disconnect(); reject(new Error('Application did not start')); }, 15000);
    })`);
    await win.webContents.executeJavaScript("window.Chart = class { destroy() {} }; void 0;");
    const result = await win.webContents.executeJavaScript(`(async () => {
      const waitFor = (element, pattern) => new Promise((resolve, reject) => {
        if (pattern.test(element.textContent)) return resolve();
        const observer = new MutationObserver(() => { if (pattern.test(element.textContent)) { observer.disconnect(); resolve(); } });
        observer.observe(element, { childList: true, characterData: true, subtree: true });
        setTimeout(() => { observer.disconnect(); reject(new Error('Expected message not received')); }, 15000);
      });
      const selectFile = (element, name, content, type) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([content], name, { type }));
        element.files = transfer.files;
        element.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const message = document.getElementById('settingsMessage');
      const phase = ${JSON.stringify(process.env.TEMPO_TEST_PHASE)};
      if (phase === 'personal-import') {
        document.getElementById('settingsToggle').click();
        selectFile(document.getElementById('periodImport'), 'personal.json', ${JSON.stringify(personalContent)}, 'application/json');
        await waitFor(message, /Brouillon importé/);
        document.getElementById('settingsForm').requestSubmit();
        await waitFor(message, /enregistrés/);
        return JSON.parse(localStorage.getItem('tempo-tracker-contract-settings-v1'));
      }
      if (phase === 'personal-verify') {
        return JSON.parse(localStorage.getItem('tempo-tracker-contract-settings-v1'));
      }
      if (phase === 'import') {
        document.getElementById('settingsToggle').click();
        document.getElementById('setting-supplier').value = 'Fixture';
        document.getElementById('settingsForm').requestSubmit();
        await waitFor(message, /enregistrés/);
        const csv = 'a\\nb\\n01/03/2025;;4;10;5;20;0;0;0;0;0;0;0;0';
        selectFile(document.getElementById('csvInput'), 'fixture.csv', csv, 'text/csv');
        document.getElementById('importBtn').click();
        await waitFor(document.getElementById('status'), /Import termine/);
        const periods = { tempoPeriods: [
          { startDate: '2026-06-16', endDate: null, priceBasis: 'ttc', tariffs: { hcBlue: 0.21, hpBlue: 0.31, hcWhite: 0.2, hpWhite: 0.3, hcRed: 0.4, hpRed: 0.8 }, annualSubscriptionTtc: 365 },
        ], previousPeriods: [
          { startDate: '2023-01-01', endDate: '2024-12-31', priceBasis: 'ttc', hcTtc: 0.1, hpTtc: 0.2, annualSubscriptionTtc: 300 },
          { startDate: '2025-01-01', endDate: '2026-06-15', priceBasis: 'ttc', hcTtc: 0.15, hpTtc: 0.25, annualSubscriptionTtc: 400 },
        ] };
        selectFile(document.getElementById('periodImport'), 'periods.json', JSON.stringify(periods), 'application/json');
        await waitFor(message, /Brouillon importé/);
        return { savedPeriods: JSON.parse(localStorage.getItem('tempo-tracker-contract-settings-v1')).previousPeriods.length, draftPeriods: JSON.parse(localStorage.getItem('tempo-tracker-contract-settings-import-draft-v1')).previousPeriods.length, tempoHc: JSON.parse(localStorage.getItem('tempo-tracker-contract-settings-import-draft-v1')).tempoPeriods[0].tariffs.hcBlue };
      }
      if (phase === 'edit') {
        const found = message.textContent;
        const previous = document.querySelectorAll('#previousPeriods [data-period]');
        const hc = previous[1].querySelector('[data-field="hcTtc"]');
        hc.value = '0.17';
        hc.dispatchEvent(new Event('input', { bubbles: true }));
        return { found, supplier: document.getElementById('setting-supplier').value, count: previous.length, hc: JSON.parse(localStorage.getItem('tempo-tracker-contract-settings-import-draft-v1')).previousPeriods[1].hcTtc };
      }
      if (phase === 'save') {
        const found = message.textContent;
        const previous = document.querySelectorAll('#previousPeriods [data-period]');
        const hc = previous[1].querySelector('[data-field="hcTtc"]').value;
        document.getElementById('settingsForm').requestSubmit();
        await waitFor(message, /enregistrés/);
        return { found, supplier: document.getElementById('setting-supplier').value, count: previous.length, hc, draftRemoved: localStorage.getItem('tempo-tracker-contract-settings-import-draft-v1') === null };
      }
      if (phase === 'restore') {
        window.confirm = () => true;
        document.getElementById('settingsRestore').click();
        return { message: message.textContent, count: document.querySelectorAll('#previousPeriods [data-period]').length };
      }
      const previous = document.querySelectorAll('#previousPeriods [data-period]');
      return { supplier: document.getElementById('setting-supplier').value, count: previous.length, hc: previous[1]?.querySelector('[data-field="hcTtc"]').value, tempoHc: document.querySelector('#tempoPeriods [data-field="hcBlue"]').value, table: document.getElementById('dailyTableBody').textContent, draft: localStorage.getItem('tempo-tracker-contract-settings-import-draft-v1') };
    })()`);
    if (process.env.TEMPO_TEST_PHASE === "personal-import" || process.env.TEMPO_TEST_PHASE === "personal-verify") {
      const expected = JSON.parse(personalContent);
      assert.equal(result.tempoPeriods.length, expected.tempoPeriods.length);
      assert.equal(result.previousPeriods.length, expected.previousPeriods.length);
      assert.equal(result.tempoPeriods[0].tariffs.hcBlue, expected.tempoPeriods[0].tariffs.hcBlue);
      assert.equal(result.previousPeriods[0].annualSubscriptionHt, expected.previousPeriods[0].annualSubscriptionHt);
      assert.equal(result.previousPeriods.at(-1).hpTtc, expected.previousPeriods.at(-1).hpTtc);
    } else if (process.env.TEMPO_TEST_PHASE === "import") {
      assert.equal(result.savedPeriods, 1);
      assert.equal(result.draftPeriods, 2);
      assert.equal(result.tempoHc, 0.21);
    } else if (process.env.TEMPO_TEST_PHASE === "edit") {
      assert.match(result.found, /Brouillon d'import retrouvé/);
      assert.equal(result.supplier, "Fixture");
      assert.equal(result.count, 2);
      assert.equal(result.hc, 0.17);
    } else if (process.env.TEMPO_TEST_PHASE === "save") {
      assert.match(result.found, /Brouillon d'import retrouvé/);
      assert.equal(result.supplier, "Fixture");
      assert.equal(result.count, 2);
      assert.equal(result.hc, "0.17");
      assert.equal(result.draftRemoved, true);
    } else if (process.env.TEMPO_TEST_PHASE === "verify") {
      assert.equal(result.supplier, "Fixture");
      assert.equal(result.count, 2);
      assert.equal(result.hc, "0.17");
      assert.equal(result.tempoHc, "0.21");
      assert.match(result.table, /01\/03\/2025/);
      assert.equal(result.draft, null);
    } else if (process.env.TEMPO_TEST_PHASE === "restore") {
      assert.match(result.message, /sauvegarde précédente restaurée/i);
      assert.equal(result.count, 1);
    } else {
      assert.equal(result.supplier, "Fixture");
      assert.equal(result.count, 1);
      assert.match(result.table, /01\/03\/2025/);
    }
    win.destroy();
    app.quit();
  }).catch((error) => {
    console.error(error);
    app.exit(1);
  });
}