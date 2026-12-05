const TARIFFS = {
  hcBlue: 0.1356,
  hpBlue: 0.1654,
  hcWhite: 0.1536,
  hpWhite: 0.1921,
  hcRed: 0.1615,
  hpRed: 0.7295,
};

let annualSubscriptionTtc = 345.48;
const IMPORT_STORAGE_KEY = "tempo-tracker-imported-rows-v1";
const SETTINGS_STORAGE_KEY = "tempo-tracker-contract-settings-v1";
const SETTINGS_BACKUP_KEY = "tempo-tracker-contract-settings-backup-v1";
const SETTINGS_DRAFT_KEY = "tempo-tracker-contract-settings-import-draft-v1";
const DEFAULT_CONTRACT_SETTINGS = {
  supplier: "",
  subscribedPowerKva: null,
  tempoStartDate: "2026-06-16",
  annualSubscriptionTtc: 345.48,
  tariffs: { ...TARIFFS },
  previousHcTtc: null,
  previousHpTtc: null,
  previousSubscriptionTtc: null,
};
let contractSettings = normalizeContractSettings(structuredClone(DEFAULT_CONTRACT_SETTINGS));
let settingsLoadWarning = "";

const MONTH_NAMES = [
  "Janvier",
  "Fevrier",
  "Mars",
  "Avril",
  "Mai",
  "Juin",
  "Juillet",
  "Aout",
  "Septembre",
  "Octobre",
  "Novembre",
  "Decembre",
];

const money = new Intl.NumberFormat("fr-FR", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 2,
});

const numberFr = new Intl.NumberFormat("fr-FR", {
  maximumFractionDigits: 1,
});

const els = {
  status: document.getElementById("status"),
  cards: document.getElementById("cards"),
  yearSelect: document.getElementById("yearSelect"),
  monthSelect: document.getElementById("monthSelect"),
  csvInput: document.getElementById("csvInput"),
  importBtn: document.getElementById("importBtn"),
  uploadSelected: document.getElementById("uploadSelected"),
  tableBody: document.getElementById("dailyTableBody"),
  comparison: document.getElementById("desktopComparison"),
  comparisonBody: document.getElementById("comparisonBody"),
  desktopUpdates: document.getElementById("desktopUpdates"),
  checkUpdatesBtn: document.getElementById("checkUpdatesBtn"),
  openReleaseBtn: document.getElementById("openReleaseBtn"),
  updateStatus: document.getElementById("updateStatus"),
  standardDailyHeader: document.getElementById("standardDailyHeader"),
  desktopDailyHeader: document.getElementById("desktopDailyHeader"),
  desktopDailyNote: document.getElementById("desktopDailyNote"),
  desktopColors: document.getElementById("desktopColors"),
  colorSummary: document.getElementById("colorSummary"),
  colorSummaryTitle: document.getElementById("colorSummaryTitle"),
  settingsToggle: document.getElementById("settingsToggle"),
  settingsPanel: document.getElementById("settingsPanel"),
  settingsForm: document.getElementById("settingsForm"),
  settingsMessage: document.getElementById("settingsMessage"),
  tariffNote: document.getElementById("tariffNote"),
  subscriptionNote: document.getElementById("subscriptionNote"),
  monthlyChartNote: document.getElementById("monthlyChartNote"),
};

let dailyChart;
let monthlyChart;
let allRows = [];
let sourceRows = [];
let selectorsBound = false;
let pendingFiles = [];

function applyStatusTheme(theme = "info") {
  if (!els.status) {
    return;
  }

  if (theme === "error") {
    els.status.style.background = "#ffe9e3";
    els.status.style.borderColor = "#ffc7b8";
    els.status.style.color = "#82240b";
    return;
  }

  els.status.style.background = "#d9f4eb";
  els.status.style.borderColor = "#b5e8d5";
  els.status.style.color = "#15604a";
}

function isFileProtocol() {
  return window.location.protocol === "file:";
}

function isDesktopApp() {
  return Boolean(window.process?.versions?.electron);
}

function applyContractSettings(settings) {
  contractSettings = settings;
}

function normalizeContractSettings(settings) {
  const result = { ...DEFAULT_CONTRACT_SETTINGS, ...settings };
  if (!("tempoPeriods" in settings)) {
    result.tempoPeriods = [{ startDate: result.tempoStartDate, tariffs: result.tariffs, annualSubscriptionTtc: result.annualSubscriptionTtc }];
  }
  if (!("previousPeriods" in settings)) {
    result.previousPeriods = [{ startDate: "0001-01-01", hcTtc: result.previousHcTtc, hpTtc: result.previousHpTtc, annualSubscriptionTtc: result.previousSubscriptionTtc }];
  }
  for (const key of ["tempoPeriods", "previousPeriods"]) {
    if (!Array.isArray(result[key])) continue;
    const sorted = [...result[key]].sort((first, second) => first.startDate.localeCompare(second.startDate));
    result[key] = sorted.map((period, index) => {
      if ("endDate" in period) return period;
      const next = sorted[index + 1];
      if (!next) return { ...period, endDate: null };
      const date = new Date(`${next.startDate}T00:00:00`);
      date.setDate(date.getDate() - 1);
      return { ...period, endDate: toIsoDate(date) };
    });
  }
  return result;
}

function periodForDate(periods, date) {
  return periods.find((period) => period.startDate <= date && (!period.endDate || date <= period.endDate)) ?? null;
}

function energyCost(kwh, rate) {
  if (!isFiniteNumber(kwh)) return null;
  if (kwh === 0) return 0;
  return isFiniteNumber(rate) ? kwh * rate : null;
}

function convertEnergyPrice(value, tax, vat, targetBasis) {
  if (![value, tax, vat].every((amount) => isFiniteNumber(amount) && amount >= 0)) return null;
  const factor = 1 + vat / 100;
  const result = targetBasis === "ttc" ? (value + tax) * factor : value / factor - tax;
  return result < -1e-10 ? null : Math.round(Math.max(0, result) * 1e10) / 1e10;
}

function convertSubscriptionPrice(value, subscriptionVat, annualCta, ctaVat, targetBasis) {
  if (![value, subscriptionVat, annualCta].every((amount) => isFiniteNumber(amount) && amount >= 0)) return null;
  if (annualCta !== 0 && (!isFiniteNumber(ctaVat) || ctaVat < 0)) return null;
  const factor = 1 + subscriptionVat / 100;
  const ctaTtc = annualCta * (1 + (ctaVat ?? 0) / 100);
  const result = targetBasis === "ttc" ? value * factor + ctaTtc : (value - ctaTtc) / factor;
  return result < -1e-10 ? null : Math.round(Math.max(0, result) * 1e10) / 1e10;
}

function pricePerKwh(period, key, beforeTempo) {
  if (!period) return null;
  const price = beforeTempo ? period[key === "hc" ? "hcTtc" : "hpTtc"] : period.tariffs?.[key];
  if (period.priceBasis !== "ht") return price;
  const ht = beforeTempo ? period[key === "hc" ? "hcHt" : "hpHt"] : period.tariffsHt?.[key];
  if (!isFiniteNumber(ht) || !isFiniteNumber(period.energyTaxHtPerKwh) || !isFiniteNumber(period.energyVatPercent)) return null;
  return (ht + period.energyTaxHtPerKwh) * (1 + period.energyVatPercent / 100);
}

function annualSubscription(period) {
  if (!period) return null;
  if (period.priceBasis !== "ht") return period.annualSubscriptionTtc;
  if (!isFiniteNumber(period.annualSubscriptionHt) || !isFiniteNumber(period.subscriptionVatPercent) || !isFiniteNumber(period.annualCtaHt)) return null;
  if (period.annualCtaHt !== 0 && !isFiniteNumber(period.ctaVatPercent)) return null;
  return period.annualSubscriptionHt * (1 + period.subscriptionVatPercent / 100) + period.annualCtaHt * (1 + (period.ctaVatPercent ?? 0) / 100);
}

function loadContractSettings() {
  if (!isDesktopApp()) return;
  try {
    const saved = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (saved) {
      const settings = normalizeContractSettings(JSON.parse(saved));
      validateContractSettings(settings);
      applyContractSettings(settings);
    }
  } catch (error) {
    settingsLoadWarning = "Paramètres enregistrés illisibles : vérifiez-les avant de les enregistrer à nouveau.";
    try {
      const backup = localStorage.getItem(SETTINGS_BACKUP_KEY);
      if (backup) {
        const settings = normalizeContractSettings(JSON.parse(backup));
        validateContractSettings(settings);
        applyContractSettings(settings);
        settingsLoadWarning = "Paramètres illisibles : la dernière sauvegarde valide a été chargée. Vérifiez puis enregistrez.";
      }
    } catch (backupError) {
      console.error(backupError);
    }
  }
}

function validateContractSettings(settings) {
  const validNumber = (value) => value === null || (isFiniteNumber(value) && value >= 0);
  const validDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00`)) && toIsoDate(new Date(`${value}T00:00:00`)) === value;
  const validPeriods = (periods, tempo) => Array.isArray(periods) && periods.every((period, index) => {
    const datesValid = validDate(period.startDate) && (period.endDate === null || (validDate(period.endDate) && period.endDate >= period.startDate)) && (!index || (periods[index - 1].endDate !== null && periods[index - 1].endDate < period.startDate));
    if (!datesValid || ![undefined, "ttc", "ht"].includes(period.priceBasis)) return false;
    if (period.priceBasis === "ht") {
      const taxFields = [period.energyTaxHtPerKwh, period.energyVatPercent, period.annualSubscriptionHt, period.subscriptionVatPercent, period.annualCtaHt, period.ctaVatPercent];
      return taxFields.every(validNumber) && (tempo
        ? period.tariffsHt && Object.keys(TARIFFS).every((key) => validNumber(period.tariffsHt[key]))
        : validNumber(period.hcHt) && validNumber(period.hpHt));
    }
    return validNumber(period.annualSubscriptionTtc) && (tempo
      ? period.tariffs && Object.keys(TARIFFS).every((key) => validNumber(period.tariffs[key]))
      : validNumber(period.hcTtc) && validNumber(period.hpTtc));
  });
  if (!validDate(settings.tempoStartDate) || !validNumber(settings.subscribedPowerKva) || typeof settings.supplier !== "string" || !validPeriods(settings.tempoPeriods, true) || !validPeriods(settings.previousPeriods, false)) {
    throw new Error("Paramètres invalides.");
  }
}

function saveContractSettings(settings) {
  settings = normalizeContractSettings(settings);
  validateContractSettings(settings);
  const previous = localStorage.getItem(SETTINGS_STORAGE_KEY);
  if (previous && previous !== JSON.stringify(settings)) {
    try {
      validateContractSettings(normalizeContractSettings(JSON.parse(previous)));
      localStorage.setItem(SETTINGS_BACKUP_KEY, previous);
    } catch (error) {
      if (!(error instanceof SyntaxError) && error.message !== "Paramètres invalides.") throw error;
    }
  }
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  applyContractSettings(settings);
  allRows = mergeAndRepairRows(sourceRows).sort((first, second) => first.date - second.date);
  initSelectors(allRows);
  render();
  refreshStatus();
}

function mergeImportedPeriods(current, imported, replacePrevious) {
  if (!imported || typeof imported !== "object" || Array.isArray(imported)) throw new Error("Fichier de périodes invalide.");
  const tempoPeriods = imported.tempoPeriods ?? [];
  const previousPeriods = imported.previousPeriods ?? [];
  if (!Array.isArray(tempoPeriods) || !Array.isArray(previousPeriods)) throw new Error("Fichier de périodes invalide.");
  if (replacePrevious && (!previousPeriods.length || tempoPeriods.length)) throw new Error("Le remplacement exige uniquement des périodes avant Tempo.");
  const combined = normalizeContractSettings({
    ...current,
    tempoPeriods: [...current.tempoPeriods, ...tempoPeriods],
    previousPeriods: replacePrevious ? previousPeriods : [...current.previousPeriods, ...previousPeriods],
  });
  validateContractSettings(combined);
  return combined;
}

function settingsInput(name) {
  return document.getElementById(`setting-${name}`);
}

function populateSettingsForm(settings = contractSettings) {
  for (const name of ["supplier", "subscribedPowerKva", "tempoStartDate"]) {
    settingsInput(name).value = settings[name] ?? "";
  }
  document.getElementById("tempoPeriods").innerHTML = settings.tempoPeriods.map((period) => periodMarkup(period, true)).join("");
  document.getElementById("previousPeriods").innerHTML = settings.previousPeriods.map((period) => periodMarkup(period, false)).join("");
}

function periodMarkup(period, tempo) {
  const field = (name, label, value, unit) => `<label>${label} (${unit}) <input data-field="${name}" type="number" min="0" step="any" value="${value ?? ""}" /></label>`;
  const colorNames = [["hcBlue", "Bleu HC"], ["hpBlue", "Bleu HP"], ["hcWhite", "Blanc HC"], ["hpWhite", "Blanc HP"], ["hcRed", "Rouge HC"], ["hpRed", "Rouge HP"]];
  const ttcPrices = tempo ? colorNames.map(([key, label]) => field(key, label, period.tariffs?.[key], "€/kWh TTC")).join("")
    : field("hcTtc", "Heures creuses", period.hcTtc, "€/kWh TTC") + field("hpTtc", "Heures pleines", period.hpTtc, "€/kWh TTC");
  const htPrices = tempo ? colorNames.map(([key, label]) => field(`${key}Ht`, label, period.tariffsHt?.[key], "€/kWh HT")).join("")
    : field("hcHt", "Heures creuses", period.hcHt, "€/kWh HT") + field("hpHt", "Heures pleines", period.hpHt, "€/kWh HT");
  const ht = period.priceBasis === "ht";
  return `<div class="tariff-period" data-period data-current-basis="${ht ? "ht" : "ttc"}" data-conversion-source="${ht ? "ht" : "ttc"}"><div class="period-heading"><label>À partir du <input data-field="startDate" type="date" value="${period.startDate ?? ""}" required /></label><label>Jusqu'au <input data-field="endDate" type="date" value="${period.endDate ?? ""}" /></label><label>Prix saisis <select data-field="priceBasis"><option value="ttc"${ht ? "" : " selected"}>TTC</option><option value="ht"${ht ? " selected" : ""}>HT</option></select></label><button class="period-remove" type="button" title="Supprimer cette période" aria-label="Supprimer cette période">×</button></div><div class="settings-grid" data-basis="ttc"${ht ? " hidden" : ""}>${ttcPrices}${field("annualSubscriptionTtc", "Abonnement", period.annualSubscriptionTtc, "€/an TTC")}</div><div class="settings-grid" data-basis="ht"${ht ? "" : " hidden"}>${htPrices}${field("annualSubscriptionHt", "Abonnement", period.annualSubscriptionHt, "€/an HT")}</div><div class="settings-grid period-taxes">${field("energyTaxHtPerKwh", "CSPE / taxe énergie", period.energyTaxHtPerKwh, "€/kWh HT")}${field("energyVatPercent", "TVA énergie", period.energyVatPercent, "%")}${field("subscriptionVatPercent", "TVA abonnement", period.subscriptionVatPercent, "%")}${field("annualCtaHt", "CTA annualisée", period.annualCtaHt, "€/an HT")}${field("ctaVatPercent", "TVA CTA", period.ctaVatPercent, "%")}</div><p class="comparison-note">La CTA doit être un montant annuel HT, et non le montant partiel d'une facture.</p><p class="period-conversion-status" data-conversion-status role="status" aria-live="polite"></p><button class="period-recalculate" type="button" hidden>Remplacer par les valeurs recalculées</button><button class="period-use-visible" type="button" hidden>Conserver les prix affichés</button></div>`;
}

function syncPeriodConversion(row, tempo, sourceBasis, overwrite = false) {
  const field = (name) => row.querySelector(`[data-field="${name}"]`);
  const number = (name) => {
    const value = field(name).value;
    return value === "" ? null : Number(value);
  };
  const targetBasis = sourceBasis === "ht" ? "ttc" : "ht";
  const pairs = tempo
    ? Object.keys(TARIFFS).map((key) => ({ ht: `${key}Ht`, ttc: key }))
    : [{ ht: "hcHt", ttc: "hcTtc" }, { ht: "hpHt", ttc: "hpTtc" }];
  let converted = 0;
  let unavailable = false;
  let preserved = 0;
  const assign = (source, target, result) => {
    const destination = field(target);
    if (number(source) === null) {
      if (destination.dataset.autoConverted === "true") destination.value = "";
      else if (destination.value !== "") unavailable = true;
      return;
    }
    if (result === null) {
      if (destination.dataset.autoConverted === "true") destination.value = "";
      unavailable = true;
      return;
    }
    if (!overwrite && destination.value !== "" && destination.dataset.autoConverted !== "true") {
      if (Math.abs(Number(destination.value) - result) > 1e-10) preserved += 1;
      return;
    }
    destination.value = String(result);
    destination.dataset.autoConverted = "true";
    converted += 1;
  };
  for (const pair of pairs) {
    assign(pair[sourceBasis], pair[targetBasis], convertEnergyPrice(number(pair[sourceBasis]), number("energyTaxHtPerKwh"), number("energyVatPercent"), targetBasis));
  }
  const subscription = { ht: "annualSubscriptionHt", ttc: "annualSubscriptionTtc" };
  assign(subscription[sourceBasis], subscription[targetBasis], convertSubscriptionPrice(number(subscription[sourceBasis]), number("subscriptionVatPercent"), number("annualCtaHt"), number("ctaVatPercent"), targetBasis));
  const status = row.querySelector("[data-conversion-status]");
  row.dataset.conversionIncomplete = String(unavailable);
  row.dataset.conversionConflict = String(preserved > 0);
  status.textContent = unavailable
    ? "Conversion incomplète : vérifiez les prix, les taxes et la CTA ; les valeurs précédentes non recalculables sont conservées."
    : (preserved ? "Des valeurs déjà renseignées ont été conservées ; vérifiez les écarts entre HT et TTC." : (converted ? "Conversion calculée avec les taxes indiquées ; des arrondis sont possibles." : ""));
  return { converted, unavailable, preserved };
}

function updateConversionActions(row) {
  const conflict = row.dataset.conversionConflict === "true";
  const incomplete = row.dataset.conversionIncomplete === "true";
  row.querySelector(".period-recalculate").hidden = !conflict;
  row.querySelector(".period-use-visible").hidden = row.dataset.currentBasis === row.dataset.conversionSource || (!conflict && !incomplete);
}

function readPeriod(row, tempo) {
  const number = (name) => {
    const value = row.querySelector(`[data-field="${name}"]`).value;
    return value === "" ? null : Number(value);
  };
  const result = {
    startDate: row.querySelector('[data-field="startDate"]').value,
    endDate: row.querySelector('[data-field="endDate"]').value || null,
    priceBasis: row.querySelector('[data-field="priceBasis"]').value,
    annualSubscriptionTtc: number("annualSubscriptionTtc"),
    energyTaxHtPerKwh: number("energyTaxHtPerKwh"), energyVatPercent: number("energyVatPercent"),
    annualSubscriptionHt: number("annualSubscriptionHt"), subscriptionVatPercent: number("subscriptionVatPercent"),
    annualCtaHt: number("annualCtaHt"), ctaVatPercent: number("ctaVatPercent"),
  };
  if (tempo) {
    result.tariffs = Object.fromEntries(Object.keys(TARIFFS).map((key) => [key, number(key)]));
    result.tariffsHt = Object.fromEntries(Object.keys(TARIFFS).map((key) => [key, number(`${key}Ht`)]));
  } else Object.assign(result, { hcTtc: number("hcTtc"), hpTtc: number("hpTtc"), hcHt: number("hcHt"), hpHt: number("hpHt") });
  return result;
}

function bindPeriodEditor(containerId, buttonId, tempo) {
  const container = document.getElementById(containerId);
  document.getElementById(buttonId).addEventListener("click", () => {
    const rows = [...container.querySelectorAll("[data-period]")];
    const period = rows.length ? readPeriod(rows[rows.length - 1], tempo) : (tempo ? { tariffs: {} } : {});
    period.startDate = "";
    period.endDate = null;
    container.insertAdjacentHTML("beforeend", periodMarkup(period, tempo));
    container.querySelectorAll('[data-field="startDate"]')[rows.length].focus();
  });
  container.addEventListener("click", (event) => {
    const recalculate = event.target.closest(".period-recalculate");
    if (recalculate && container.contains(recalculate)) {
      const row = recalculate.closest("[data-period]");
      syncPeriodConversion(row, tempo, row.dataset.conversionSource, true);
      updateConversionActions(row);
      return;
    }
    const useVisible = event.target.closest(".period-use-visible");
    if (useVisible && container.contains(useVisible)) {
      const row = useVisible.closest("[data-period]");
      row.dataset.conversionSource = row.dataset.currentBasis;
      syncPeriodConversion(row, tempo, row.dataset.conversionSource);
      updateConversionActions(row);
      return;
    }
    const button = event.target.closest(".period-remove");
    if (button && container.contains(button)) button.closest("[data-period]").remove();
  });
  container.addEventListener("change", (event) => {
    if (event.target.dataset.field !== "priceBasis") return;
    const row = event.target.closest("[data-period]");
    syncPeriodConversion(row, tempo, row.dataset.conversionSource);
    const ht = event.target.value === "ht";
    row.querySelector('[data-basis="ttc"]').hidden = ht;
    row.querySelector('[data-basis="ht"]').hidden = !ht;
    row.dataset.currentBasis = event.target.value;
    updateConversionActions(row);
  });
  container.addEventListener("input", (event) => {
    if (event.target.type !== "number") return;
    const row = event.target.closest("[data-period]");
    if (!row) return;
    delete event.target.dataset.autoConverted;
    const basis = event.target.closest("[data-basis]");
    if (basis) row.dataset.conversionSource = basis.dataset.basis;
    syncPeriodConversion(row, tempo, row.dataset.conversionSource);
    updateConversionActions(row);
  });
}

function bindSettings() {
  populateSettingsForm();
  els.settingsMessage.textContent = settingsLoadWarning;
  const restoreButton = document.getElementById("settingsRestore");
  const updateRestoreButton = () => { restoreButton.hidden = !localStorage.getItem(SETTINGS_BACKUP_KEY); };
  updateRestoreButton();
  let importDraftActive = false;
  try {
    const savedDraft = localStorage.getItem(SETTINGS_DRAFT_KEY);
    if (savedDraft) {
      const draft = normalizeContractSettings(JSON.parse(savedDraft));
      validateContractSettings(draft);
      populateSettingsForm(draft);
      importDraftActive = true;
      els.settingsPanel.hidden = false;
      els.settingsToggle.setAttribute("aria-expanded", "true");
      els.settingsMessage.textContent = "Brouillon d'import retrouvé : vérifiez puis cliquez sur Enregistrer.";
    }
  } catch (error) {
    els.settingsMessage.textContent = "Brouillon d'import illisible. Les paramètres enregistrés restent inchangés.";
  }
  bindPeriodEditor("tempoPeriods", "addTempoPeriod", true);
  bindPeriodEditor("previousPeriods", "addPreviousPeriod", false);
  const readSettingsForm = () => {
    const optionalNumber = (name) => settingsInput(name).value === "" ? null : Number(settingsInput(name).value);
    return {
      supplier: settingsInput("supplier").value.trim(),
      subscribedPowerKva: optionalNumber("subscribedPowerKva"),
      tempoStartDate: settingsInput("tempoStartDate").value,
      tempoPeriods: [...document.getElementById("tempoPeriods").querySelectorAll("[data-period]")].map((row) => readPeriod(row, true)),
      previousPeriods: [...document.getElementById("previousPeriods").querySelectorAll("[data-period]")].map((row) => readPeriod(row, false)),
    };
  };
  const unresolvedConversion = () => [...els.settingsForm.querySelectorAll("[data-period]")].some((row) => (row.dataset.conversionIncomplete === "true" || row.dataset.conversionConflict === "true") && row.dataset.currentBasis !== row.dataset.conversionSource);
  const updateDraft = () => {
    if (!importDraftActive) return;
    try {
      if (unresolvedConversion()) throw new Error("Conversion incomplète.");
      const draft = normalizeContractSettings(readSettingsForm());
      validateContractSettings(draft);
      localStorage.setItem(SETTINGS_DRAFT_KEY, JSON.stringify(draft));
      els.settingsMessage.textContent = "Brouillon conservé sur cet appareil. Cliquez sur Enregistrer pour appliquer les tarifs.";
    } catch (error) {
      els.settingsMessage.textContent = "Modifications non enregistrées : le dernier brouillon valide est conservé.";
    }
  };
  els.settingsForm.addEventListener("input", updateDraft);
  els.settingsForm.addEventListener("change", updateDraft);
  els.settingsForm.addEventListener("click", (event) => {
    if (event.target.closest(".period-remove, .period-add, .period-recalculate, .period-use-visible")) updateDraft();
  });
  document.getElementById("periodImport").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const imported = JSON.parse(await file.text());
      if (unresolvedConversion()) throw new Error("Conversion incomplète.");
      const draft = mergeImportedPeriods(readSettingsForm(), imported, document.getElementById("periodImportMode").value === "replacePrevious");
      localStorage.setItem(SETTINGS_DRAFT_KEY, JSON.stringify(draft));
      populateSettingsForm(draft);
      importDraftActive = true;
      els.settingsMessage.textContent = "Brouillon importé et conservé sur cet appareil. Cliquez sur Enregistrer pour appliquer les tarifs.";
    } catch (error) {
      els.settingsMessage.textContent = "Import impossible : vérifiez le fichier, les périodes qui se chevauchent ou le mode de remplacement. Aucun réglage enregistré n'a été modifié.";
    } finally {
      event.target.value = "";
    }
  });
  els.settingsToggle.addEventListener("click", () => {
    els.settingsPanel.hidden = !els.settingsPanel.hidden;
    els.settingsToggle.setAttribute("aria-expanded", String(!els.settingsPanel.hidden));
  });
  restoreButton.addEventListener("click", () => {
    if (!window.confirm("Restaurer la configuration précédente ? Les modifications non enregistrées du formulaire seront remplacées.")) return;
    try {
      const backup = localStorage.getItem(SETTINGS_BACKUP_KEY);
      if (!backup) throw new Error("Sauvegarde introuvable.");
      const settings = normalizeContractSettings(JSON.parse(backup));
      validateContractSettings(settings);
      saveContractSettings(settings);
      localStorage.removeItem(SETTINGS_DRAFT_KEY);
      importDraftActive = false;
      populateSettingsForm();
      updateRestoreButton();
      els.settingsMessage.textContent = "Sauvegarde précédente restaurée et enregistrée sur cet appareil.";
    } catch (error) {
      els.settingsMessage.textContent = "Restauration impossible. Vérifiez la sauvegarde et le stockage local.";
    }
  });
  els.settingsForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (unresolvedConversion()) {
      els.settingsMessage.textContent = "Conversion à vérifier : renseignez les taxes, recalculez ou choisissez de conserver les prix affichés avant d'enregistrer.";
      return;
    }
    try {
      saveContractSettings(readSettingsForm());
      if (importDraftActive) {
        localStorage.removeItem(SETTINGS_DRAFT_KEY);
        importDraftActive = false;
      }
      updateRestoreButton();
      els.settingsMessage.textContent = "Paramètres enregistrés sur cet appareil.";
    } catch (error) {
      els.settingsMessage.textContent = "Enregistrement impossible : vérifiez les dates, les périodes qui se chevauchent, les prix et le stockage local.";
    }
  });
}

function loadImportedRows() {
  if (!isDesktopApp()) return [];
  const saved = localStorage.getItem(IMPORT_STORAGE_KEY);
  if (!saved) return [];
  const rows = JSON.parse(saved);
  if (!Array.isArray(rows)) throw new Error("Historique sauvegarde invalide.");
  return rows.map((row) => {
    if (typeof row.isoDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.isoDate)) {
      throw new Error("Date invalide dans l'historique sauvegarde.");
    }
    const [year, month, day] = row.isoDate.split("-").map(Number);
    return { ...row, date: new Date(year, month - 1, day) };
  });
}

async function readTextFile(pathname) {
  if (!isFileProtocol()) {
    const res = await fetch(pathname);
    if (!res.ok) {
      throw new Error(`Impossible de charger ${pathname}`);
    }
    return res.text();
  }

  if (typeof window.require !== "function") {
    throw new Error("Mode fichier detecte, mais Node.js n'est pas accessible.");
  }

  const fs = window.require("fs");
  const path = window.require("path");
  const nodeUrl = window.require("url");
  const currentFilePath = nodeUrl.fileURLToPath(window.location.href);
  const basePath = path.dirname(currentFilePath);
  const fullPath = path.join(basePath, pathname);
  return fs.promises.readFile(fullPath, "utf-8");
}

async function loadData() {
  const manifestText = await readTextFile("data/manifest.json");
  const manifest = JSON.parse(manifestText);
  const files = manifest.files || [];

  const rawRows = [];
  for (const file of files) {
    const text = await readTextFile(`data/raw/${file}`);
    rawRows.push(...parseCsv(text));
  }

  sourceRows = rawRows.concat(loadImportedRows());
  const merged = mergeAndRepairRows(sourceRows);
  return merged.sort((a, b) => a.date - b.date);
}

function parseCsv(text) {
  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length < 3) {
    return [];
  }

  const headers = lines[0].split(";").map((header) => header.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim());
  const findColumn = (pattern) => headers.findIndex((header) => pattern.test(header));
  const fields = {
    hcBlue: findColumn(/tempo\s+hc\s+bleu/),
    hpBlue: findColumn(/tempo\s+hp\s+bleu/),
    hcWhite: findColumn(/tempo\s+hc\s+blanc/),
    hpWhite: findColumn(/tempo\s+hp\s+blanc/),
    hcRed: findColumn(/tempo\s+hc\s+rouge/),
    hpRed: findColumn(/tempo\s+hp\s+rouge/),
    previousHc: findColumn(/heures?\s+creuses?/),
    previousHp: findColumn(/heures?\s+pleines?/),
  };
  const identified = Object.values(fields).some((column) => column >= 0);
  if (!identified) {
    Object.assign(fields, { hcBlue: 2, hpBlue: 4, hcWhite: 6, hpWhite: 8, hcRed: 10, hpRed: 12 });
  }
  const records = [];
  for (let i = 2; i < lines.length; i += 1) {
    const cols = lines[i].split(";");
    if (cols.length < (identified ? 3 : 14)) {
      continue;
    }

    const date = parseFrenchDate(cols[0]);
    if (!date) {
      continue;
    }

    const record = { date, isoDate: toIsoDate(date) };
    for (const [field, column] of Object.entries(fields)) {
      if (column < 0 && field.startsWith("previous")) continue;
      record[`${field}Kwh`] = column < 0 ? null : parseMaybeNumber(cols[column]);
      record[`${field}Index`] = column < 0 ? null : parseMaybeNumber(cols[column + 1]);
    }
    records.push(record);
  }

  return records;
}

function mergeAndRepairRows(rows) {
  const map = new Map();
  const slots = [
    ["hcBlueKwh", "hcBlueIndex"],
    ["hpBlueKwh", "hpBlueIndex"],
    ["hcWhiteKwh", "hcWhiteIndex"],
    ["hpWhiteKwh", "hpWhiteIndex"],
    ["hcRedKwh", "hcRedIndex"],
    ["hpRedKwh", "hpRedIndex"],
    ["previousHcKwh", "previousHcIndex"],
    ["previousHpKwh", "previousHpIndex"],
  ];

  for (const row of rows) {
    if (!map.has(row.isoDate)) {
      map.set(row.isoDate, { ...row });
      continue;
    }

    const existing = map.get(row.isoDate);
    const protectedConsumption = new Set();
    for (const [kwhKey, indexKey] of slots) {
      if (existing[kwhKey] === 0 && existing[indexKey] === 0 && !isFiniteNumber(row[kwhKey]) && row[indexKey] > 0) {
        existing[kwhKey] = null;
      }
      if (!isFiniteNumber(existing[kwhKey]) && existing[indexKey] > 0 && row[kwhKey] === 0 && row[indexKey] === 0) {
        protectedConsumption.add(kwhKey);
      }
    }
    for (const key of Object.keys(row)) {
      if (key === "date" || key === "isoDate" || protectedConsumption.has(key)) {
        continue;
      }

      const nextVal = row[key];
      const oldVal = existing[key];

      if (isFiniteNumber(oldVal) && isFiniteNumber(nextVal)) {
        // Sur une meme date, on garde la conso max si doublon.
        existing[key] = Math.max(oldVal, nextVal);
      } else if (!isFiniteNumber(oldVal) && isFiniteNumber(nextVal)) {
        existing[key] = nextVal;
      }
    }
  }

  const ordered = [...map.values()].sort((a, b) => a.date - b.date);
  for (let i = 0; i < ordered.length; i += 1) {
    for (const [kwhKey, indexKey] of slots) {
      const row = ordered[i];
      const currentKwh = row[kwhKey];
      if (isFiniteNumber(currentKwh)) {
        continue;
      }

      const next = ordered[i + 1];
      const nextDate = new Date(row.date.getFullYear(), row.date.getMonth(), row.date.getDate() + 1);
      if (!next || next.isoDate !== toIsoDate(nextDate)) {
        continue;
      }
      if (isDesktopApp() && (next.isoDate < contractSettings.tempoStartDate) !== (row.isoDate < contractSettings.tempoStartDate)) {
        continue;
      }

      const currIndex = row[indexKey];
      const nextIndex = next[indexKey];
      if (!isFiniteNumber(currIndex) || !isFiniteNumber(nextIndex)) {
        continue;
      }

      const delta = nextIndex - currIndex;
      if (delta >= 0) {
        row[kwhKey] = delta;
      }
    }
  }

  return ordered.map((row) => enrichRow(row));
}

function enrichRow(row) {
  const date = toIsoDate(row.date);
  const beforeTempo = isDesktopApp() && date < contractSettings.tempoStartDate;
  const tariffPeriod = isDesktopApp()
    ? periodForDate(beforeTempo ? (contractSettings.previousPeriods ?? []) : (contractSettings.tempoPeriods ?? []), date)
    : { tariffs: TARIFFS, annualSubscriptionTtc };
  const previousHcKwh = beforeTempo
    ? (isFiniteNumber(row.previousHcKwh) ? row.previousHcKwh : (isFiniteNumber(row.hcBlueKwh) ? row.hcBlueKwh + (row.hcWhiteKwh || 0) + (row.hcRedKwh || 0) : null)) : null;
  const previousHpKwh = beforeTempo
    ? (isFiniteNumber(row.previousHpKwh) ? row.previousHpKwh : (isFiniteNumber(row.hpBlueKwh) ? row.hpBlueKwh + (row.hpWhiteKwh || 0) + (row.hpRedKwh || 0) : null)) : null;
  const tempoKwh =
    (row.hcBlueKwh || 0) +
    (row.hpBlueKwh || 0) +
    (row.hcWhiteKwh || 0) +
    (row.hpWhiteKwh || 0) +
    (row.hcRedKwh || 0) +
    (row.hpRedKwh || 0);
  const dailyKwh = beforeTempo ? (previousHcKwh || 0) + (previousHpKwh || 0) : tempoKwh;
  const dailyKwhComplete = beforeTempo
    ? isFiniteNumber(previousHcKwh) && isFiniteNumber(previousHpKwh)
    : ["hcBlueKwh", "hpBlueKwh", "hcWhiteKwh", "hpWhiteKwh", "hcRedKwh", "hpRedKwh"].every((key) => isFiniteNumber(row[key]));

  const slotCosts = Object.fromEntries(Object.keys(TARIFFS).map((key) => [key, energyCost(row[`${key}Kwh`], pricePerKwh(tariffPeriod, key, false))]));
  const tempoCost = Object.values(slotCosts).every(isFiniteNumber) ? Object.values(slotCosts).reduce((total, cost) => total + cost, 0) : null;
  const previousHcCost = energyCost(previousHcKwh, pricePerKwh(tariffPeriod, "hc", true));
  const previousHpCost = energyCost(previousHpKwh, pricePerKwh(tariffPeriod, "hp", true));
  const dailyCost = beforeTempo
    ? (previousHcCost === null || previousHpCost === null ? null : previousHcCost + previousHpCost)
    : (dailyKwhComplete ? tempoCost : null);
  const daysInYear = isLeapYear(row.date.getFullYear()) ? 366 : 365;
  const subscription = annualSubscription(tariffPeriod);
  const dailySubscriptionTtc = isFiniteNumber(subscription) ? subscription / daysInYear : null;
  const dailyTotalTtc = dailyCost === null || dailySubscriptionTtc === null ? null : dailyCost + dailySubscriptionTtc;

  return {
    ...row,
    beforeTempo,
    previousHcKwh,
    previousHpKwh,
    previousHcCost,
    previousHpCost,
    slotCosts,
    dailyKwh,
    dailyKwhComplete,
    dailyCost,
    dailySubscriptionTtc,
    dailyTotalTtc,
    year: row.date.getFullYear(),
    month: row.date.getMonth(),
  };
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function parseMaybeNumber(value) {
  if (!value) {
    return null;
  }

  const clean = value.trim().replace(",", ".");
  if (!clean || clean.toUpperCase() === "NC") {
    return null;
  }

  const number = Number(clean);
  return Number.isFinite(number) ? number : null;
}

function parseFrenchDate(raw) {
  const normalized = raw.trim();
  const parts = normalized.includes("/") ? normalized.split("/") : normalized.split("-");
  if (parts.length !== 3) {
    return null;
  }

  const [dd, mm, yyyy] = parts.map((p) => Number(p));
  if (![dd, mm, yyyy].every(Number.isFinite)) {
    return null;
  }

  return new Date(yyyy, mm - 1, dd);
}

function toIsoDate(date) {
  const yyyy = String(date.getFullYear()).padStart(4, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function initSelectors(rows) {
  const previousYear = Number(els.yearSelect.value);
  const previousMonth = els.monthSelect.value || "all";
  const years = [...new Set(rows.map((r) => r.year))].sort((a, b) => a - b);

  if (!years.length) {
    els.yearSelect.innerHTML = "";
    els.monthSelect.innerHTML = '<option value="all">Tous</option>';
    return;
  }

  els.yearSelect.innerHTML = years
    .map((year) => `<option value="${year}">${year}</option>`)
    .join("");

  els.monthSelect.innerHTML = [
    '<option value="all">Tous</option>',
    ...MONTH_NAMES.map((name, month) => `<option value="${month}">${name}</option>`),
  ].join("");

  const nextYear = years.includes(previousYear) ? previousYear : years[years.length - 1];
  els.yearSelect.value = String(nextYear);
  els.monthSelect.value = previousMonth;

  if (!MONTH_NAMES.map((_, month) => String(month)).includes(els.monthSelect.value) && els.monthSelect.value !== "all") {
    els.monthSelect.value = "all";
  }

  if (!selectorsBound) {
    els.yearSelect.addEventListener("change", render);
    els.monthSelect.addEventListener("change", render);
    selectorsBound = true;
  }
}

function getFilteredRows() {
  const year = Number(els.yearSelect.value);
  const monthRaw = els.monthSelect.value;

  return allRows.filter((row) => {
    if (row.year !== year) {
      return false;
    }

    if (monthRaw === "all") {
      return true;
    }

    return row.month === Number(monthRaw);
  });
}

function renderCards(rows) {
  const totalKwh = sumBy(rows, "dailyKwh");
  const dayCount = rows.length;
  const avgKwh = dayCount ? totalKwh / dayCount : 0;

  const cards = [
    ["Jours", `${dayCount}`],
    ["Conso totale", `${numberFr.format(totalKwh)} kWh${rows.some((row) => !row.dailyKwhComplete) ? " (partiel)" : ""}`],
    ["Cout conso", formatMoneyTotal(rows, "dailyCost")],
    ["Abonnement (prorata)", formatMoneyTotal(rows, "dailySubscriptionTtc")],
    ["Cout total TTC", formatMoneyTotal(rows, "dailyTotalTtc")],
    ["Conso moyenne/jour", rows.some((row) => !row.dailyKwhComplete) ? "-" : `${numberFr.format(avgKwh)} kWh`],
    ["Cout conso moyen/jour", formatMoneyAverage(rows, "dailyCost")],
    ["Cout TTC moyen/jour", formatMoneyAverage(rows, "dailyTotalTtc")],
  ];

  els.cards.innerHTML = cards
    .map(
      ([title, value]) =>
        `<article class="card"><h3>${title}</h3><p>${value}</p></article>`,
    )
    .join("");
}

function renderComparison(rows) {
  const slots = [
    ["Heures creuses", "hc", ["hcBlue", "hcWhite", "hcRed"]],
    ["Heures pleines", "hp", ["hpBlue", "hpWhite", "hpRed"]],
  ];
  const totalKwh = sumBy(rows, "dailyKwh");
  const priceFormat = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  els.comparisonBody.innerHTML = slots.map(([label, period, keys]) => {
    const amounts = rows.flatMap((row) => row.beforeTempo
      ? [{ kwh: row[period === "hc" ? "previousHcKwh" : "previousHpKwh"], cost: row[period === "hc" ? "previousHcCost" : "previousHpCost"] }]
      : keys.map((key) => ({ kwh: row[`${key}Kwh`], cost: row.slotCosts[key] })));
    const kwh = sumBy(amounts, "kwh");
    const complete = amounts.every((amount) => isFiniteNumber(amount.kwh) && isFiniteNumber(amount.cost));
    const cost = sumBy(amounts, "cost");
    const share = totalKwh && rows.every((row) => row.dailyKwhComplete) ? numberFr.format(kwh / totalKwh * 100) + " %" : "-";
    return `<tr><td>${label}</td><td>${numberFr.format(kwh)} kWh${amounts.some((amount) => !isFiniteNumber(amount.kwh)) ? " (partiel)" : ""}</td><td>${share}</td><td>${formatMoneyTotal(amounts, "cost")}</td><td>${kwh && complete ? priceFormat.format(cost / kwh) + " €/kWh" : "-"}</td></tr>`;
  }).join("");
}

function renderColorSummary(rows) {
  const month = els.monthSelect.value;
  const year = els.yearSelect.value;
  els.colorSummaryTitle.textContent = month === "all" ? `Bilan par couleur - ${year}` : `Bilan par couleur - ${MONTH_NAMES[Number(month)]} ${year}`;
  rows = rows.filter((row) => !row.beforeTempo);
  if (!rows.length) {
    els.colorSummary.innerHTML = "<p>Aucune donnée Tempo pour cette période.</p>";
    return;
  }
  const today = toIsoDate(new Date());
  const colors = [["Bleu", "blue", "hcBlue", "hpBlue"], ["Blanc", "white", "hcWhite", "hpWhite"], ["Rouge", "red", "hcRed", "hpRed"]];
  els.colorSummary.innerHTML = colors.map(([label, color, hc, hp]) => {
    const hcKwh = sumBy(rows, `${hc}Kwh`);
    const hpKwh = sumBy(rows, `${hp}Kwh`);
    const colorCosts = rows.flatMap((row) => [hc, hp]
      .filter((key) => toIsoDate(row.date) !== today || isFiniteNumber(row[`${key}Kwh`]))
      .map((key) => ({ cost: row.slotCosts[key] })));
    const pending = rows.some((row) => toIsoDate(row.date) === today && (!isFiniteNumber(row[`${hc}Kwh`]) || !isFiniteNumber(row[`${hp}Kwh`])));
    const missing = rows.filter((row) => toIsoDate(row.date) !== today).map((row) => {
      const periods = [];
      if (!isFiniteNumber(row[`${hc}Kwh`])) periods.push("HC");
      if (!isFiniteNumber(row[`${hp}Kwh`])) periods.push("HP");
      return { date: row.date, periods };
    }).filter((entry) => entry.periods.length);
    const details = missing.length ? `<details class="color-summary-warning"><summary>Données incomplètes : ${missing.length} jour${missing.length > 1 ? "s" : ""}</summary><p>Valeurs absentes ou NC non recalculées ; les totaux sont partiels.</p><ul>${missing.map((entry) => `<li>${formatDate(entry.date)} : ${entry.periods.join(" et ")}</li>`).join("")}</ul></details>` : "";
    const unpriced = rows.map((row) => {
      const periods = [];
      if (row[`${hc}Kwh`] > 0 && !isFiniteNumber(row.slotCosts[hc])) periods.push("HC");
      if (row[`${hp}Kwh`] > 0 && !isFiniteNumber(row.slotCosts[hp])) periods.push("HP");
      return { date: row.date, periods };
    }).filter((entry) => entry.periods.length);
    const priceDetails = unpriced.length ? `<details class="color-summary-warning"><summary>Tarif manquant : ${unpriced.length} jour${unpriced.length > 1 ? "s" : ""}</summary><ul>${unpriced.map((entry) => `<li>${formatDate(entry.date)} : ${entry.periods.join(" et ")}</li>`).join("")}</ul></details>` : "";
    const hasHcReading = rows.some((row) => isFiniteNumber(row[`${hc}Kwh`]));
    const hasHpReading = rows.some((row) => isFiniteNumber(row[`${hp}Kwh`]));
    const total = hasHcReading || hasHpReading ? `${numberFr.format(hcKwh + hpKwh)} kWh` : "-";
    const cost = colorCosts.length ? formatMoneyTotal(colorCosts, "cost") : "-";
    return `<article class="color-summary-item color-summary-${color}"><h3>${label}</h3><p class="color-summary-total">${total} <span>${cost}</span></p><p>HC ${hasHcReading ? numberFr.format(hcKwh) + " kWh" : "-"} &nbsp;|&nbsp; HP ${hasHpReading ? numberFr.format(hpKwh) + " kWh" : "-"}</p>${pending ? '<p class="color-summary-pending">Relevé du jour en attente</p>' : ""}${details}${priceDetails}</article>`;
  }).join("");
}

function renderDailyChart(rows) {
  const labels = rows.map((row) => formatDate(row.date));
  const kwh = rows.map((row) => round2(row.dailyKwh));
  const costs = rows.map((row) => isFiniteNumber(row.dailyCost) ? round2(row.dailyCost) : null);

  if (dailyChart) {
    dailyChart.destroy();
  }

  dailyChart = new Chart(document.getElementById("dailyChart"), {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "kWh",
          data: kwh,
          borderColor: "#1f9d77",
          backgroundColor: "rgba(31, 157, 119, 0.16)",
          yAxisID: "y",
          tension: 0.2,
          fill: true,
        },
        {
          label: "Cout €",
          data: costs,
          borderColor: "#d84315",
          backgroundColor: "rgba(216, 67, 21, 0.2)",
          yAxisID: "y1",
          tension: 0.2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: {
          title: { display: true, text: "kWh" },
        },
        y1: {
          position: "right",
          title: { display: true, text: "EUR" },
          grid: { drawOnChartArea: false },
        },
      },
    },
  });
}

function renderMonthlyChart(rows) {
  const byMonth = groupByMonth(rows);
  const keys = Object.keys(byMonth).sort();
  const labels = keys.map((key) => byMonth[key].label);
  const data = keys.map((key) => byMonth[key].cost);
  if (isDesktopApp()) {
    const missing = rows.filter((row) => !isFiniteNumber(row.dailyCost)).length;
    els.monthlyChartNote.hidden = !missing;
    els.monthlyChartNote.textContent = missing ? `${missing} jour${missing > 1 ? "s" : ""} sans coût complet exclu${missing > 1 ? "s" : ""} du graphique.` : "";
  }

  if (monthlyChart) {
    monthlyChart.destroy();
  }

  monthlyChart = new Chart(document.getElementById("monthlyChart"), {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label: "Cout mensuel (EUR)",
          data,
          backgroundColor: "#1976d2",
          borderRadius: 8,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: {
          beginAtZero: true,
        },
      },
    },
  });
}

function renderTable(rows) {
  const displayRows = [...rows].sort((a, b) => b.date - a.date);
  if (!isDesktopApp()) displayRows.splice(20);

  if (isDesktopApp()) {
    const colors = [
      ["blue", "Bleu", "hcBlue", "hpBlue"],
      ["white", "Blanc", "hcWhite", "hpWhite"],
      ["red", "Rouge", "hcRed", "hpRed"],
    ];
    const tableRows = displayRows.map((row) => {
      const values = row.beforeTempo ? [{
        color: "previous", label: "Avant Tempo", hcKwh: row.previousHcKwh, hpKwh: row.previousHpKwh,
        hcCost: row.previousHcCost, hpCost: row.previousHpCost,
        subtotalKwh: isFiniteNumber(row.previousHcKwh) && isFiniteNumber(row.previousHpKwh) ? row.previousHcKwh + row.previousHpKwh : null,
        subtotalCost: isFiniteNumber(row.previousHcCost) && isFiniteNumber(row.previousHpCost) ? row.previousHcCost + row.previousHpCost : null,
      }] : colors.map(([color, label, hc, hp]) => {
        const hcKwh = row[`${hc}Kwh`];
        const hpKwh = row[`${hp}Kwh`];
        const hcCost = row.slotCosts[hc];
        const hpCost = row.slotCosts[hp];
        const complete = isFiniteNumber(hcKwh) && isFiniteNumber(hpKwh);
        return { color, label, hcKwh, hpKwh, hcCost, hpCost, subtotalKwh: complete ? hcKwh + hpKwh : null, subtotalCost: isFiniteNumber(hcCost) && isFiniteNumber(hpCost) ? hcCost + hpCost : null };
      });
      const active = values.filter((value) => row.beforeTempo || !isFiniteNumber(value.hcKwh) || !isFiniteNumber(value.hpKwh) || value.hcKwh !== 0 || value.hpKwh !== 0);
      const currentColors = active.filter((value) => isFiniteNumber(value.hpKwh) && value.hpKwh > 0);
      const knownOrder = active.length <= 1 || (active.length === 2 && active.every((value) => isFiniteNumber(value.hpKwh)) && currentColors.length === 1);
      if (active.length === 2 && knownOrder) {
        active.sort((first, second) => Number(first === currentColors[0]) - Number(second === currentColors[0]));
      }
      return { row, values, active, knownOrder };
    });
    const slots = Math.max(1, ...tableRows.map(({ active }) => active.length));
    ["HcKwh", "HcCost", "HpKwh", "HpCost", "SubtotalKwh", "SubtotalCost"].forEach((group) => {
      document.getElementById(`dailyGroup${group}`).colSpan = slots;
    });
    if (!tableRows.length) {
      els.tableBody.innerHTML = `<tr><td colspan="${slots * 6 + 3}">Aucune donnée pour cette période.</td></tr>`;
      return;
    }
    els.tableBody.innerHTML = tableRows.map(({ row, values, active, knownOrder }) => {
      const fields = ["hcKwh", "hcCost", "hpKwh", "hpCost", "subtotalKwh", "subtotalCost"];
      const cells = fields.map((field) => Array.from({ length: slots }, (_, index) => {
        const value = active[index];
        if (!value) return '<td class="daily-empty"></td>';
        const amount = value[field];
        const formatted = isFiniteNumber(amount) ? (field.endsWith("Cost") ? money.format(amount) : numberFr.format(amount)) : "-";
        return `<td class="daily-${value.color}" title="${value.label}">${formatted}</td>`;
      }).join("")).join("");
      const complete = values.every((value) => isFiniteNumber(value.subtotalKwh));
      const totalKwh = complete ? numberFr.format(values.reduce((sum, value) => sum + value.subtotalKwh, 0)) : "-";
      const costComplete = values.every((value) => isFiniteNumber(value.subtotalCost));
      const totalCost = costComplete ? money.format(values.reduce((sum, value) => sum + value.subtotalCost, 0)) : "-";
      const colorLabels = active.map((value) => `<span class="daily-key daily-${value.color}">${value.label}</span>`).join("");
      const orderWarning = knownOrder ? "" : '<div class="daily-order-warning">Ordre incertain</div>';
      return `<tr><td class="daily-date">${formatDate(row.date)}<div class="daily-color-keys">${colorLabels}</div>${orderWarning}</td>${cells}<td class="daily-total">${totalKwh}</td><td class="daily-total">${totalCost}</td></tr>`;
    }).join("");
    return;
  }

  els.tableBody.innerHTML = displayRows
    .map((row) => {
      const split = describeSplit(row);
      return `
        <tr>
          <td>${formatDate(row.date)}</td>
          <td>${numberFr.format(row.dailyKwh)}</td>
          <td>${money.format(row.dailyCost)}</td>
          <td>${money.format(row.dailyTotalTtc)}</td>
          <td>${split}</td>
        </tr>
      `;
    })
    .join("");
}

function describeSplit(row) {
  const parts = [];

  const blue = (row.hcBlueKwh || 0) + (row.hpBlueKwh || 0);
  const white = (row.hcWhiteKwh || 0) + (row.hpWhiteKwh || 0);
  const red = (row.hcRedKwh || 0) + (row.hpRedKwh || 0);

  if (blue > 0) {
    parts.push(`Bleu ${numberFr.format(blue)} kWh`);
  }
  if (white > 0) {
    parts.push(`Blanc ${numberFr.format(white)} kWh`);
  }
  if (red > 0) {
    parts.push(`Rouge ${numberFr.format(red)} kWh`);
  }

  return parts.length ? parts.join(" | ") : "-";
}

function groupByMonth(rows) {
  const grouped = {};

  for (const row of rows) {
    const key = `${row.year}-${String(row.month + 1).padStart(2, "0")}`;
    if (!grouped[key]) {
      grouped[key] = { label: `${MONTH_NAMES[row.month]} ${row.year}`, cost: null };
    }
    if (isFiniteNumber(row.dailyCost)) grouped[key].cost = (grouped[key].cost ?? 0) + row.dailyCost;
  }

  return grouped;
}

function sumBy(rows, field) {
  return rows.reduce((acc, row) => acc + (row[field] || 0), 0);
}

function formatMoneyTotal(rows, field) {
  if (!rows.length) return money.format(0);
  const known = rows.filter((row) => isFiniteNumber(row[field]));
  if (!known.length) return "-";
  return `${money.format(sumBy(known, field))}${known.length < rows.length ? " (partiel)" : ""}`;
}

function formatMoneyAverage(rows, field) {
  if (!rows.length) return money.format(0);
  return rows.every((row) => isFiniteNumber(row[field])) ? money.format(sumBy(rows, field) / rows.length) : "-";
}

function formatDate(date) {
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const yyyy = date.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function render() {
  if (isDesktopApp()) {
    const tariffFormat = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 4, maximumFractionDigits: 10 });
    const latest = [...contractSettings.tempoPeriods].sort((first, second) => second.startDate.localeCompare(first.startDate))[0];
    const price = (key) => {
      const value = pricePerKwh(latest, key, false);
      return isFiniteNumber(value) ? `${tariffFormat.format(value)} €` : "-";
    };
    els.tariffNote.textContent = latest ? `Dernier barème Tempo, à partir du ${formatDate(new Date(`${latest.startDate}T00:00:00`))} : Bleu HC ${price("hcBlue")}, Bleu HP ${price("hpBlue")}, Blanc HC ${price("hcWhite")}, Blanc HP ${price("hpWhite")}, Rouge HC ${price("hcRed")}, Rouge HP ${price("hpRed")} par kWh TTC.` : "Aucun tarif Tempo configuré.";
    els.subscriptionNote.textContent = "Abonnement TTC calculé au prorata selon les périodes configurées.";
  }
  if (!allRows.length) {
    els.cards.innerHTML = `
      <article class="card">
        <h3>Etat</h3>
        <p>Aucune donnee chargee</p>
      </article>
    `;
    els.tableBody.innerHTML = `<tr><td colspan="${isDesktopApp() ? 9 : 5}">Importe un export CSV pour commencer.</td></tr>`;
    if (isDesktopApp()) {
      renderComparison([]);
      renderColorSummary([]);
    }
    return;
  }

  const rows = getFilteredRows();
  if (isDesktopApp()) refreshStatus();
  renderCards(rows);
  if (isDesktopApp()) {
    renderComparison(rows);
    renderColorSummary(rows);
  }
  renderDailyChart(rows);

  // Le graphe mensuel est pertinent quand on regarde l'annee complete.
  if (els.monthSelect.value === "all") {
    renderMonthlyChart(rows);
  } else {
    renderMonthlyChart(allRows.filter((r) => r.year === Number(els.yearSelect.value)));
  }

  renderTable(rows);
}

function refreshStatus(label = "Donnees chargees") {
  if (!allRows.length) {
    applyStatusTheme("info");
    els.status.textContent = "Aucune donnee dans l'application. Importe tes exports CSV pour commencer.";
    return;
  }

  const selectedYear = Number(els.yearSelect.value);
  const rows = isDesktopApp() ? allRows.filter((row) => row.year === selectedYear) : allRows;
  const totalKwh = sumBy(rows, "dailyKwh");
  applyStatusTheme("info");
  const title = isDesktopApp() ? `${label} - bilan ${selectedYear}` : label;
  const kwhLabel = `${numberFr.format(totalKwh)} kWh${rows.some((row) => !row.dailyKwhComplete) ? " (partiel)" : ""}`;
  els.status.textContent = `${title}: ${rows.length} jours | ${kwhLabel} | conso ${formatMoneyTotal(rows, "dailyCost")} + abo ${formatMoneyTotal(rows, "dailySubscriptionTtc")} = ${formatMoneyTotal(rows, "dailyTotalTtc")}`;
}

async function handleCsvImport(files) {
  if (!files.length) {
    els.status.textContent = "Selectionne au moins un fichier puis clique sur Importer.";
    return;
  }

  let importedRows = [];
  try {
    els.status.textContent = `Import de ${files.length} fichier(s) en cours...`;

    for (const file of files) {
      const text = await file.text();
      importedRows = importedRows.concat(parseCsv(text));
    }

    if (!importedRows.length) {
      els.status.textContent = "Aucune ligne exploitable trouvee dans les fichiers importes.";
      return;
    }

    if (isDesktopApp()) {
      const savedRows = loadImportedRows().concat(importedRows);
      localStorage.setItem(IMPORT_STORAGE_KEY, JSON.stringify(savedRows));
    }
    sourceRows = sourceRows.concat(importedRows);
    allRows = mergeAndRepairRows(sourceRows).sort((a, b) => a.date - b.date);
    initSelectors(allRows);
    render();
    refreshStatus(`Import termine (+${files.length} fichier(s))`);
    const importedDates = new Set(importedRows.map((row) => row.isoDate));
    const unresolved = allRows.filter((row) => importedDates.has(row.isoDate) && !row.dailyKwhComplete && ["hcBlue", "hpBlue", "hcWhite", "hpWhite", "hcRed", "hpRed", "previousHc", "previousHp"].some((field) => isFiniteNumber(row[`${field}Index`]) && !isFiniteNumber(row[`${field}Kwh`])));
    if (unresolved.length) {
      els.status.textContent += ` | ${unresolved.length} jour${unresolved.length > 1 ? "s" : ""} incomplet${unresolved.length > 1 ? "s" : ""} : index du lendemain absent ou incompatible.`;
    }
  } catch (error) {
    console.error(error);
    els.status.textContent = isDesktopApp()
      ? "Import impossible : verifiez les fichiers et l'espace de stockage local."
      : "Erreur pendant l'import des fichiers CSV.";
    applyStatusTheme("error");
  }
}

function handleCsvSelected(event) {
  pendingFiles = [...(event.target.files || [])];

  if (!pendingFiles.length) {
    els.uploadSelected.textContent = "Aucun fichier selectionne.";
    els.importBtn.disabled = true;
    return;
  }

  const suffix = pendingFiles.length > 1 ? "s" : "";
  els.uploadSelected.textContent = `${pendingFiles.length} fichier${suffix} pret${suffix} a importer.`;
  els.importBtn.disabled = false;
}

async function handleImportClick() {
  if (!pendingFiles.length) {
    els.status.textContent = "Selectionne un ou plusieurs fichiers avant l'import.";
    return;
  }

  const files = [...pendingFiles];
  els.importBtn.disabled = true;
  await handleCsvImport(files);
  pendingFiles = [];
  els.csvInput.value = "";
  els.uploadSelected.textContent = "Aucun fichier selectionne.";
}

function bindUploadInput() {
  if (els.csvInput) {
    els.csvInput.addEventListener("change", handleCsvSelected);
  }

  if (els.importBtn) {
    els.importBtn.addEventListener("click", handleImportClick);
  }
}

function bindDesktopFeatures() {
  if (!isDesktopApp()) return;
  bindSettings();
  els.standardDailyHeader.hidden = true;
  els.desktopDailyHeader.hidden = false;
  els.desktopDailyNote.hidden = false;
  els.comparison.hidden = false;
  els.desktopColors.hidden = false;
  els.desktopUpdates.hidden = false;
  const { ipcRenderer } = window.require("electron");
  let downloaded = false;
  ipcRenderer.on("update-progress", (_event, percent) => {
    els.updateStatus.textContent = `Téléchargement : ${percent} %`;
  });
  els.checkUpdatesBtn.addEventListener("click", async () => {
    els.checkUpdatesBtn.disabled = true;
    els.openReleaseBtn.hidden = true;
    els.updateStatus.textContent = "Recherche en cours...";
    try {
      const result = await ipcRenderer.invoke("check-for-updates");
      els.updateStatus.textContent = result.message;
      els.openReleaseBtn.hidden = !result.available;
      els.openReleaseBtn.textContent = downloaded ? "Installer la mise à jour" : "Télécharger la mise à jour";
    } catch (error) {
      els.updateStatus.textContent = "Impossible de contacter GitHub. Vérifiez votre connexion.";
    } finally {
      els.checkUpdatesBtn.disabled = false;
    }
  });
  els.openReleaseBtn.addEventListener("click", async () => {
    els.openReleaseBtn.disabled = true;
    els.checkUpdatesBtn.disabled = true;
    els.updateStatus.textContent = downloaded ? "Confirmation de l'installation..." : "Préparation du téléchargement...";
    try {
      const result = await ipcRenderer.invoke(downloaded ? "install-update" : "download-update");
      els.updateStatus.textContent = result.message;
      if (result.success && !downloaded) {
        downloaded = true;
        els.openReleaseBtn.textContent = "Installer la mise à jour";
      }
    } catch (error) {
      els.updateStatus.textContent = "La mise à jour a échoué. Réessayez plus tard.";
    } finally {
      els.openReleaseBtn.disabled = false;
      els.checkUpdatesBtn.disabled = downloaded;
    }
  });
}

async function boot() {
  try {
    loadContractSettings();
    bindDesktopFeatures();
    allRows = await loadData();
    initSelectors(allRows);
    render();
    bindUploadInput();
    refreshStatus();
  } catch (error) {
    console.error(error);
    els.status.textContent = "Erreur de chargement des donnees.";
    applyStatusTheme("error");
  }
}

boot();
