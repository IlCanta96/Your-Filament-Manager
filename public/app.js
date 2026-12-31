/**
 * Elegoo Centauri Carbon 2 — Cloud Canvas & Filament Tracker
 */

const COLOR_NAMES_IT = {
  "#FFFFFF": "Bianco",
  "#F5F7FA": "Bianco",
  "#898989": "Grigio",
  "#808080": "Grigio",
  "#7C8594": "Grigio",
  "#F72221": "Rosso",
  "#FF3B30": "Rosso",
  "#FF0000": "Rosso",
  "#000000": "Nero",
  "#1E1E24": "Nero",
  "#22252E": "Nero",
  "#00D2FF": "Ciano",
  "#36A8E1": "Azzurro",
  "#007AFF": "Blu",
  "#34C759": "Verde",
  "#00FF00": "Verde",
  "#FFCC00": "Giallo",
  "#FFFF00": "Giallo",
  "#FF9500": "Arancione",
  "#AF52DE": "Viola"
};

const DEFAULT_IGNORED_OLD_TASK_IDS = [];

const FIXED_MANUAL_LOAD_PURGE_GRAMS = 0.3;
const FIXED_EXTRA_START_PURGE_GRAMS = 0.3;

function computeSlicerStartPurgeRefundGrams(lValue) {
  const l = Math.max(0, Math.min(2000, Math.round(Number(lValue) || 0)));
  if (l <= 67) return 0;
  return round2((l - 67) * 0.003);
}

const DEFAULT_PURGE_SETTINGS = {
  startPurgeL: 200,
  startPurgeGrams: FIXED_EXTRA_START_PURGE_GRAMS,
  skippedStartPurgeRefundGrams: computeSlicerStartPurgeRefundGrams(200),
  startPurgeOnlyOnSlotChange: true,
  autoManualLoadEnabled: true,
  manualLoadPurgeGrams: FIXED_MANUAL_LOAD_PURGE_GRAMS,
  defaultManualPurgeGrams: 1.0,
  updatedAt: 0
};

function normalizePurgeSettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  let startPurgeL = DEFAULT_PURGE_SETTINGS.startPurgeL;
  if (src.startPurgeL !== undefined && src.startPurgeL !== null) {
    const str = String(src.startPurgeL).trim().replace(",", ".");
    if (str !== "") {
      const n = Number(str);
      if (Number.isFinite(n)) {
        startPurgeL = Math.max(0, Math.min(2000, Math.round(n)));
      }
    }
  }
  return {
    startPurgeL,
    startPurgeGrams: FIXED_EXTRA_START_PURGE_GRAMS,
    skippedStartPurgeRefundGrams: computeSlicerStartPurgeRefundGrams(startPurgeL),
    startPurgeOnlyOnSlotChange: true,
    autoManualLoadEnabled: true,
    manualLoadPurgeGrams: FIXED_MANUAL_LOAD_PURGE_GRAMS,
    defaultManualPurgeGrams: 1.0,
    updatedAt: Math.max(0, Number(src.updatedAt || 0) || 0)
  };
}

function mergePurgeSettings(primary, secondary) {
  const hasPrimary = Boolean(primary && typeof primary === "object");
  const hasSecondary = Boolean(secondary && typeof secondary === "object");
  if (!hasPrimary && !hasSecondary) return normalizePurgeSettings(DEFAULT_PURGE_SETTINGS);
  if (!hasSecondary) return normalizePurgeSettings(primary);
  if (!hasPrimary) return normalizePurgeSettings(secondary);
  const p = normalizePurgeSettings(primary);
  const s = normalizePurgeSettings(secondary);
  return s.updatedAt > p.updatedAt ? s : p;
}

function resolveInitialSpoolForPrint(usageRes, snap, fileMeta) {
  const spools = Array.isArray(state.spools) ? state.spools : [];
  if (snap?.initialSlot >= 1 && snap.initialSlot <= 4) {
    const byInit = spools.find(s => Number(s.slot) === Number(snap.initialSlot));
    if (byInit) return byInit;
  }
  if (fileMeta && fileMeta.colorMap) {
    try {
      const cmap = typeof fileMeta.colorMap === "string" ? JSON.parse(fileMeta.colorMap) : fileMeta.colorMap;
      if (Array.isArray(cmap) && cmap.length > 0) {
        const tRaw = cmap[0]?.t;
        if (tRaw !== undefined && Number(tRaw) >= 0 && Number(tRaw) <= 3) {
          const byT = spools.find(s => Number(s.slot) === Number(tRaw) + 1);
          if (byT) return byT;
        }
      }
    } catch {}
  }
  if (usageRes?.spoolId) {
    const byPrimary = spools.find(s => s.id === usageRes.spoolId);
    if (byPrimary) return byPrimary;
  }
  if (Array.isArray(usageRes?.spoolUsages) && usageRes.spoolUsages.length > 0) {
    const first = spools.find(s => s.id === usageRes.spoolUsages[0].spoolId);
    if (first) return first;
  }
  return null;
}

function resolveLastSlotFromUsage(usageRes, snap) {
  const spools = Array.isArray(state.spools) ? state.spools : [];
  if (snap?.activeSlot >= 1 && snap.activeSlot <= 4) return Number(snap.activeSlot);
  const primaryId = usageRes?.spoolId || (Array.isArray(usageRes?.spoolUsages) && usageRes.spoolUsages[0]?.spoolId) || "";
  if (primaryId) {
    const sp = spools.find(s => s.id === primaryId);
    if (sp && sp.slot >= 1 && sp.slot <= 4) return Number(sp.slot);
  }
  return undefined;
}

function extractPrinterBootTimestamp(updateTimes) {
  if (!updateTimes || typeof updateTimes !== "object") return 0;
  const candidates = [
    Number(updateTimes.canvas_info?.active_canvas_id || 0),
    Number(updateTimes.canvas_info?.auto_refill || 0),
    Number(updateTimes.extruder?.filament_detect_enable || 0),
    Number(updateTimes.machine_status?.sub_status_reason_code || 0)
  ].filter(t => t > 1e12);
  if (candidates.length === 0) return 0;
  return Math.min(...candidates);
}

function resolveStartPurgeForNewPrint(usageRes, snap, fileMeta, printTimestamp) {
  const ps = normalizePurgeSettings(state.purgeSettings);
  if (!(ps.startPurgeGrams > 0) && !(ps.skippedStartPurgeRefundGrams > 0)) return { grams: 0, spoolId: "" };
  const pTs = Number(printTimestamp || 0);
  if (ps.updatedAt > 0 && pTs > 0 && pTs < ps.updatedAt - 60000) {
    return { grams: 0, spoolId: "" };
  }
  const initialSpool = resolveInitialSpoolForPrint(usageRes, snap, fileMeta);
  if (!initialSpool) return { grams: 0, spoolId: "" };

  if (ps.startPurgeOnlyOnSlotChange) {
    const hasPrePrintTray = snap && typeof snap.prePrintTraySlot === "number" && (snap.prePrintTraySlot === -1 || (snap.prePrintTraySlot >= 1 && snap.prePrintTraySlot <= 4));
    const hasReloadFlag = snap && typeof snap.initialTrayReloaded === "boolean";
    if (hasReloadFlag || hasPrePrintTray) {
      const initialSlotNum = Number(initialSpool.slot || 0);
      if (snap.initialTrayReloaded === true) {
        return ps.startPurgeGrams > 0 ? { grams: ps.startPurgeGrams, spoolId: initialSpool.id } : { grams: 0, spoolId: "" };
      }
      if (hasPrePrintTray && snap.prePrintTraySlot === -1) {
        return ps.startPurgeGrams > 0 ? { grams: ps.startPurgeGrams, spoolId: initialSpool.id } : { grams: 0, spoolId: "" };
      }
      if (hasPrePrintTray && initialSlotNum >= 1 && initialSlotNum <= 4 && snap.prePrintTraySlot !== initialSlotNum) {
        return ps.startPurgeGrams > 0 ? { grams: ps.startPurgeGrams, spoolId: initialSpool.id } : { grams: 0, spoolId: "" };
      }
      const bootAt = Number(state.lastPrinterBootAt || 0);
      const snapStart = Number(snap?.startedAtMs || 0);
      const rebootedAtStart = bootAt > 0 && snapStart > 0 && Math.abs(bootAt - snapStart) <= 120000;
      if (!rebootedAtStart && (snap.initialTrayReloaded === false || (hasPrePrintTray && initialSlotNum >= 1 && snap.prePrintTraySlot === initialSlotNum))) {
        return ps.skippedStartPurgeRefundGrams > 0
          ? { grams: round2(-ps.skippedStartPurgeRefundGrams), spoolId: initialSpool.id }
          : { grams: 0, spoolId: "" };
      }
      return ps.startPurgeGrams > 0 ? { grams: ps.startPurgeGrams, spoolId: initialSpool.id } : { grams: 0, spoolId: "" };
    }

    const cutoffTs = pTs > 0 ? pTs : Date.now();
    let prevEntry = null;
    for (const p of state.prints || []) {
      if (!p || (p.entryType === "purge" && p.purgeSource !== "auto_load")) continue;
      const ts = Number(p.timestamp || 0);
      if (ts > 0 && ts < cutoffTs) {
        if (!prevEntry || ts > Number(prevEntry.timestamp || 0)) {
          prevEntry = p;
        }
      }
    }
    if (prevEntry) {
      let prevSlot = Number(prevEntry.lastSlot || 0);
      if (!(prevSlot >= 1 && prevSlot <= 4)) {
        const spools = Array.isArray(state.spools) ? state.spools : [];
        let prevSpoolId = prevEntry.spoolId || "";
        if (Array.isArray(prevEntry.spoolUsages) && prevEntry.spoolUsages.length > 0) {
          prevSpoolId = prevEntry.spoolUsages[prevEntry.spoolUsages.length - 1]?.spoolId || prevSpoolId;
        }
        const prevSpool = spools.find(s => s.id === prevSpoolId);
        if (prevSpool && prevSpool.slot >= 1 && prevSpool.slot <= 4) {
          prevSlot = Number(prevSpool.slot);
        }
      }
      const bootAt = Number(state.lastPrinterBootAt || 0);
      const rebootedSincePrev = bootAt > 0 && bootAt > Number(prevEntry.timestamp || 0) + 15000 && (pTs <= 0 || bootAt <= pTs + 60000);
      const prevLeftFilamentLoaded =
        (prevEntry.entryType === "purge" && prevEntry.purgeSource === "auto_load") ||
        (prevEntry.entryType !== "purge" && Number(prevEntry.status) !== 1);
      if (prevLeftFilamentLoaded && !rebootedSincePrev && prevSlot >= 1 && prevSlot <= 4 && Number(initialSpool.slot) === prevSlot) {
        return ps.skippedStartPurgeRefundGrams > 0
          ? { grams: round2(-ps.skippedStartPurgeRefundGrams), spoolId: initialSpool.id }
          : { grams: 0, spoolId: "" };
      }
    }
  }

  return ps.startPurgeGrams > 0 ? { grams: ps.startPurgeGrams, spoolId: initialSpool.id } : { grams: 0, spoolId: "" };
}

function applyStartPurgeToUsageResult(usageRes, baseActualGrams, purgeInfo) {
  const baseGrams = round2(Number(baseActualGrams || 0));
  const baseUsages = Array.isArray(usageRes?.spoolUsages) && usageRes.spoolUsages.length > 0
    ? usageRes.spoolUsages.map(u => ({ spoolId: String(u.spoolId), grams: round2(Number(u.grams || 0)) })).filter(u => u.spoolId && u.grams > 0)
    : (usageRes?.spoolId && baseGrams > 0 ? [{ spoolId: String(usageRes.spoolId), grams: baseGrams }] : []);

  const purgeGrams = round2(Number(purgeInfo?.grams || 0));
  const purgeSpoolId = String(purgeInfo?.spoolId || "");
  if (purgeGrams === 0 || !purgeSpoolId) {
    return {
      spoolId: usageRes?.spoolId || baseUsages[0]?.spoolId || "",
      spoolUsages: baseUsages.length > 1 ? baseUsages : undefined,
      finalActualGrams: baseGrams,
      startPurgeGrams: 0,
      startPurgeSpoolId: ""
    };
  }

  let appliedDelta = 0;
  if (purgeGrams > 0) {
    const existing = baseUsages.find(u => u.spoolId === purgeSpoolId);
    if (existing) {
      existing.grams = round2(existing.grams + purgeGrams);
    } else {
      baseUsages.push({ spoolId: purgeSpoolId, grams: purgeGrams });
    }
    appliedDelta = purgeGrams;
  } else {
    const target = baseUsages.find(u => u.spoolId === purgeSpoolId) || baseUsages[0];
    if (target) {
      const actualRefund = Math.min(Math.abs(purgeGrams), Math.max(0, round2(target.grams - 0.1)));
      if (actualRefund > 0) {
        target.grams = round2(target.grams - actualRefund);
        appliedDelta = round2(-actualRefund);
      }
    }
  }
  baseUsages.sort((a, b) => b.grams - a.grams);
  const finalActualGrams = round2(baseUsages.reduce((a, u) => a + u.grams, 0));
  return {
    spoolId: baseUsages[0]?.spoolId || usageRes?.spoolId || "",
    spoolUsages: baseUsages.length > 1 ? baseUsages : undefined,
    finalActualGrams,
    startPurgeGrams: appliedDelta,
    startPurgeSpoolId: appliedDelta !== 0 ? purgeSpoolId : ""
  };
}

function detectIdleManualLoadPurge(opts = {}) {
  const { activeTrayZeroIdx = -2, trayUpdateTime = 0, isActivelyPrinting = false, rawState = "", now = Date.now() } = opts;
  if (!(activeTrayZeroIdx >= -1 && activeTrayZeroIdx <= 3)) return false;

  const ps = normalizePurgeSettings(state.purgeSettings);
  const prevObs = state.lastObservedTrayState && typeof state.lastObservedTrayState === "object"
    ? state.lastObservedTrayState
    : null;
  const hasRecentActiveSnap = Object.values(state.liveSnapshotsByFile || {}).some(
    s => s && !s.finalized && Number(s.lastPrintingAt || 0) > 0 && (now - Number(s.lastPrintingAt)) < 120000
  );
  const isGenuinelyIdle = !isActivelyPrinting && !ACTIVE_PRINT_STATES.has(rawState) && !hasRecentActiveSnap;
  let changed = false;

  if (
    ps.autoManualLoadEnabled &&
    ps.manualLoadPurgeGrams > 0 &&
    isGenuinelyIdle &&
    prevObs !== null &&
    typeof prevObs.trayId === "number" &&
    activeTrayZeroIdx >= 0 &&
    activeTrayZeroIdx <= 3 &&
    activeTrayZeroIdx !== prevObs.trayId &&
    !(trayUpdateTime > 0 && ps.updatedAt > 0 && trayUpdateTime < ps.updatedAt - 60000)
  ) {
    const slotNum = activeTrayZeroIdx + 1;
    const eventTs = trayUpdateTime > 0 ? trayUpdateTime : now;
    const bucket = Math.floor(eventTs / 120000);
    const cloudTaskId = `auto-load:slot${slotNum}:${bucket}`;
    const manualDeleted = new Set((state.manuallyDeletedTaskIds || []).map(String));
    const ignoredSet = new Set((state.ignoredCloudTaskIds || []).map(String));
    const targetSpool = (state.spools || []).find(s => Number(s.slot) === slotNum);

    if (targetSpool && !manualDeleted.has(cloudTaskId) && !ignoredSet.has(cloudTaskId)) {
      const alreadyExists = (state.prints || []).some(p => {
        if (!p) return false;
        if (p.cloudTaskId === cloudTaskId) return true;
        if (p.entryType === "purge" && p.purgeSource === "auto_load" && p.spoolId === targetSpool.id) {
          return Math.abs(Number(p.timestamp || 0) - eventTs) <= 180000;
        }
        return false;
      });
      if (!alreadyExists) {
        adjustSpoolsForPrintUsages(
          state.spools,
          [{ spoolId: targetSpool.id, grams: ps.manualLoadPurgeGrams }],
          -1
        );
        state.prints = state.prints || [];
        state.prints.unshift({
          id: "purge-" + now + "-" + Math.random().toString(36).slice(2, 6),
          cloudTaskId,
          filename: t("autoLoadPurgeName", { slot: slotNum }),
          entryType: "purge",
          purgeSource: "auto_load",
          status: 1,
          spoolId: targetSpool.id,
          lastSlot: slotNum,
          totalEstimatedGrams: ps.manualLoadPurgeGrams,
          progressPct: 100,
          actualGrams: ps.manualLoadPurgeGrams,
          gramsDeducted: true,
          timestamp: eventTs
        });
        changed = true;
      }
    }
  }

  if (!prevObs || prevObs.trayId !== activeTrayZeroIdx || (trayUpdateTime > 0 && trayUpdateTime > Number(prevObs.updateTime || 0))) {
    state.lastObservedTrayState = {
      trayId: activeTrayZeroIdx,
      updateTime: trayUpdateTime || prevObs?.updateTime || 0,
      observedAt: now
    };
    changed = true;
  }

  return changed;
}

const state = {
  auth: {
    loggedIn: false,
    region: "intl",
    email: "",
    token: "",
    refreshToken: "",
    user: null
  },
  printers: [],
  selectedPrinterSn: "",
  spools: [],
  prints: [],
  fileMetaCache: {},
  liveSnapshotsByFile: {},
  ignoredCloudTaskIds: [...DEFAULT_IGNORED_OLD_TASK_IDS],
  manuallyDeletedTaskIds: [],
  lastActiveSlot: null,
  lastActiveSlotAt: 0,
  purgeSettings: { ...DEFAULT_PURGE_SETTINGS },
  lastObservedTrayState: null,
  lastPrinterBootAt: 0,
  layerProfiles: [],
  fileRecoveryBaselineMs: 0,
  updatedAt: 0,
  ui: {
    historyFilter: "all",
    lastSyncTime: null
  }
};

const SESSION_STORAGE_KEY = "elegoo_cc2_user_session";
const MOBILE_APP_URL_STORAGE_KEY = "elegoo_cc2_mobile_app_url";
const QR_PAIRED_STORAGE_KEY = "elegoo_cc2_qr_paired";
const LANG_STORAGE_KEY = "elegoo_cc2_lang";
const UI_THEME_STORAGE_KEY = "elegoo_cc2_ui_theme";
const DEFAULT_UI_THEME = {
  accent: "#00D2FF",
  bgBase: "#0B0E14",
  bgCard: "#131822"
};
const UI_THEME_PRESETS = [
  { id: "cyan", nameIt: "Elegoo Ciano", nameEn: "Elegoo Cyan", accent: "#00D2FF", bgBase: "#0B0E14", bgCard: "#131822" },
  { id: "blue", nameIt: "Blu Elettrico", nameEn: "Electric Blue", accent: "#3B82F6", bgBase: "#090E18", bgCard: "#121A2A" },
  { id: "emerald", nameIt: "Verde Smeraldo", nameEn: "Emerald Green", accent: "#10B981", bgBase: "#08110E", bgCard: "#101D18" },
  { id: "orange", nameIt: "Arancio Tramonto", nameEn: "Sunset Orange", accent: "#FF7A1A", bgBase: "#120D0A", bgCard: "#1C1511" },
  { id: "purple", nameIt: "Viola Neon", nameEn: "Neon Purple", accent: "#A855F7", bgBase: "#0E0A14", bgCard: "#181224" },
  { id: "red", nameIt: "Rosso Racing", nameEn: "Racing Red", accent: "#F43F5E", bgBase: "#130A0E", bgCard: "#1E1218" },
  { id: "amber", nameIt: "Oro Ambra", nameEn: "Amber Gold", accent: "#F59E0B", bgBase: "#110F09", bgCard: "#1C1810" },
  { id: "light", nameIt: "Chiaro Pulito", nameEn: "Clean Light", accent: "#0284C7", bgBase: "#F1F5F9", bgCard: "#FFFFFF" }
];
let DEFAULT_CLOUD_APP_URL = "";

let lastSlicerStatusData = null;

const I18N = {
  it: {
    brandSubtitle: "Canvas & Bobine",
    webQrTitle: "🔒 Accesso esclusivo tramite QR Code da PC",
    webQrDesc: "Questa Web App è protetta: conoscere l'indirizzo web non consente l'accesso né il login manuale con email o password.",
    webQrStepsTitle: "Come collegare il telefono:",
    webQrStep1: "1. Apri <strong>Your Filament Manager</strong> sul tuo PC Windows.",
    webQrStep2: "2. Clicca su <strong>⚙️ Impostazioni → 📱 Collega Telefono</strong>.",
    webQrStep3: "3. Inquadra il <strong>Codice QR</strong> con la fotocamera del telefono per accedere automaticamente.",
    tabSlicer: "⚡ Elegoo Slicer",
    tabCredentials: "Email e Password",
    tabToken: "Token Cloud",
    labelRegion: "Regione Server",
    regionIntl: "🌍 Europa / Internazionale (matrix.elegoo.com)",
    regionCn: "🇨🇳 Cina (matrix.elegoo.com.cn)",
    slicerTitle: "Connessione con Elegoo Slicer",
    btnAdoptSlicer: "✅ Usa sessione già attiva in Elegoo Slicer",
    slicerPrivacyNote: "Tutto resta <strong>100% in locale</strong> sul tuo PC: nessun token o password viene inviato all'esterno.",
    labelEmail: "Email Account Elegoo",
    placeholderEmail: "nome@esempio.com",
    labelPassword: "Password",
    togglePasswordTitle: "Mostra/Nascondi",
    btnLoginSubmit: "Accedi a Elegoo Cloud",
    labelToken: "Token di Sessione Elegoo",
    placeholderToken: "Incolla il token...",
    btnTokenSubmit: "Accedi con Token",
    printerSelectTitle: "Stampante",
    btnMobileQr: "Collega Telefono",
    btnMobileQrTitle: "Collega Smartphone tramite Codice QR",
    btnSlicerResync: "Ricollega Slicer",
    btnSlicerResyncTitle: "Ricollega Elegoo Slicer",
    btnLogout: "Esci",
    statusSynced: "Sincronizzato",
    panelInventory: "🗄️ Archivio Bobine",
    panelPrints: "🧾 Registro Stampe",
    filterAll: "Tutte",
    filterCompleted: "Completate",
    filterStopped: "Stoppate",
    modalSpoolSettings: "Impostazioni Bobina",
    labelSpoolName: "Nome / Marca Bobina",
    placeholderSpoolName: "es. Jayo PLA HS",
    labelSpoolMaterial: "Materiale",
    labelSpoolColor: "Colore",
    labelInitialWeight: "Peso Bobina Piena (g)",
    labelRemainingWeight: "Grammi Attualmente Rimasti (g)",
    btnCancel: "Annulla",
    btnSave: "Salva",
    modalPrintTitle: "Rettifica Stampa",
    labelPrintFile: "File Stampa",
    labelGcodeFile: "Carica file .gcode locale (opzionale, legge i grammi esatti)",
    labelPrintStatus: "Stato",
    optCompleted: "✅ Completata",
    optStopped: "🛑 Stoppata a metà",
    optInterrupted: "⚠️ Interrotta",
    labelSpoolUsed: "Bobina Usata",
    labelMultiFilament: "🎨 Stampa multi-filamento (dividi su più bobine)",
    btnAddMultiSpool: "+ Aggiungi bobina",
    badgeMultiFilament: "Multi-filamento",
    errMultiSpoolRequired: "Aggiungi almeno una bobina con grammi > 0.",
    labelTotalSlicerGrams: "Peso Totale Slicer (g)",
    labelCompletionPct: "% Completamento",
    labelActualGrams: "Grammi Effettivamente Consumati (g)",
    modalQrTitle: "📱 Collega Telefono",
    qrCaption: "Inquadra il codice QR con la fotocamera dello smartphone per accedere subito alla Web App sincronizzata.",
    slicerWaitRunning: "Elegoo Slicer è aperto: esegui il logout e rifai l'accesso dentro Elegoo Slicer, oppure clicca qui sotto se vuoi riportarlo in primo piano.",
    slicerWaitStarting: "Elegoo Slicer avviato: completa il login nella finestra di Elegoo Slicer e questa app importerà il token da sola!",
    slicerExpired: "La sessione di Elegoo Slicer è scaduta. Clicca il pulsante qui sotto per aprire Elegoo Slicer ed eseguire un nuovo accesso.",
    slicerDefault: "Clicca il pulsante qui sotto per aprire Elegoo Slicer ed eseguire l'accesso: l'app leggerà e memorizzerà il token locale da sola senza chiederti password e senza disconnetterti.",
    btnReopenSlicer: "🔄 Riapri Elegoo Slicer",
    btnStartSlicer: "🔄 Avvia Elegoo Slicer e Accedi",
    btnOpeningSlicer: "⏳ Apertura Elegoo Slicer...",
    errInvalidQr: "QR Code non valido o scaduto. Riapri Your Filament Manager sul PC e inquadra il nuovo Codice QR.",
    errManualDisabledWeb: "Accesso manuale disabilitato sulla Web App. Scansiona il Codice QR dall'app PC.",
    errCannotOpenSlicer: "Impossibile avviare Elegoo Slicer.",
    errStartSlicerBridge: "Errore avvio bridge Elegoo Slicer: {msg}",
    errInvalidSlicerSession: "Sessione Elegoo Slicer non valida.",
    errAdoptSlicer: "Errore adozione sessione Slicer: {msg}",
    errRelinkSlicer: "Errore ricollegamento Elegoo Slicer: {msg}",
    errInvalidCredentials: "Credenziali non valide.",
    errConnection: "Errore di connessione: {msg}",
    errSessionExpired: "Sessione scaduta. Effettua di nuovo l'accesso o riesegui Ricollega Slicer.",
    errSync: "Errore di sincronizzazione: {msg}",
    errSaveServer: "Errore nel salvataggio sul server.",
    errNotLoggedInQr: "Devi prima essere connesso a Elegoo Cloud.",
    btnLoggingIn: "Accesso in corso...",
    toastSyncedNewPrints: "Sincronizzate {count} nuove stampe da Elegoo Cloud!",
    toastSyncedCloud: "Canvas e bobine sincronizzati con Elegoo Cloud!",
    toastGcodeRead: "Letti {grams} g esatti dal file G-code!",
    toastPrintRemoved: "Stampa rimossa e grammi riaccreditati.",
    toastSpoolSaved: "Peso e materiale salvati!",
    toastPrintSaved: "Stampa salvata e peso bobina aggiornato!",
    toastOpenPcApp: "Avvia Your_Filament_Manager.exe su PC Windows oppure incolla il Token Cloud.",
    updatedAtTime: "Aggiornato alle {time}",
    btnEditWeightMat: "✏️ Peso e Materiale",
    emptyArchive: "Nessuna bobina smontata",
    badgeUnmounted: "Smontata",
    badgeRemaining: "Residuo:",
    badgeOfWeight: "su {weight} g",
    emptyPrints: "Nessuna stampa registrata",
    emptyPurges: "Nessuno spurgo registrato",
    badgeCompleted: "Completata ({pct}%)",
    badgeStopped: "Stoppata ({pct}%)",
    badgeInterrupted: "Interrotta ({pct}%)",
    btnAdjustPrint: "✏️ Rettifica",
    modalEditSpool: "Modifica Bobina",
    modalAddSpool: "Aggiungi Bobina Smontata in Archivio",
    slotSuffix: " — Slot A{slot}",
    archiveSuffix: " — Archivio",
    archiveTag: "[Archivio] ",
    confirmDeleteSpool: "Eliminare \"{name}\" dall'archivio?",
    spoolDefaultName: "Bobina",
    qrRequireLogin: "Effettua prima l'accesso per generare il QR.",
    qrNoGenerator: "Generatore QR non disponibile.",
    btnDonate: "Offrimi un caffè",
    btnDonateTitle: "Supporta Giulio Cantarelli su Ko-fi",
    btnMakerWorldTitle: "Modelli 3D di Giulio Cantarelli su MakerWorld",
    authorCredit: "Creato da",
    btnDonateLink: "☕ Supporta su Ko-fi",
    btnTheme: "Colori UI",
    btnThemeTitle: "Personalizza Colori UI",
    modalThemeTitle: "🎨 Personalizza Colori UI",
    labelThemePresets: "Temi Rapidi",
    labelThemeAccent: "Colore Principale (Accento)",
    labelThemeBg: "Sfondo Principale",
    labelThemeCard: "Sfondo Card e Pannelli",
    btnThemeReset: "↺ Ripristina Default",
    btnDone: "Fatto",
    toastThemeReset: "Colori UI ripristinati ai valori originali.",
    btnSettings: "Impostazioni",
    btnSettingsTitle: "Impostazioni",
    modalSettingsTitle: "⚙️ Impostazioni",
    settingsPrecisionTitle: "📏 Precisione Grammi",
    labelSpoolPrecision: "Bobine (Canvas & Archivio)",
    labelHistoryPrecision: "Registro Stampe",
    precisionInt: "Interi",
    precisionDec1: "0,1",
    precisionDec2: "0,01",
    settingsAppearanceTitle: "🎨 Aspetto e Lingua",
    settingsConnectionsTitle: "🔗 Connessioni e Account",
    btnPurgeSettings: "Impostazioni Spurghi",
    btnPurgeSettingsTitle: "Impostazioni Spurghi e Sprechi",
    filterPurges: "💧 Spurghi",
    modalPurgeSettingsTitle: "💧 Impostazioni Spurghi",
    labelStartPurgeL: "Start G-code M6211 (parametro L)",
    hintStartPurgeL: "Stock CC2 = L200. Controlla il valore L nel tuo Start G-code su Elegoo Slicer.",
    purgeLSummary: "Rimborso automatico se spurgo saltato: <strong>-{grams} g</strong>",
    purgeInfoTitle: "Come funziona la compensazione automatica",
    purgeInfoHtml: "<strong>Compensazione deterministica sempre attiva (stato reale Canvas dal Cloud):</strong><br>• <strong>Extra firmware (+0,3 g fissi)</strong>: aggiunto quando il Canvas carica/spurga all'avvio (es. testina scarica <code>active_tray_id = -1</code> dopo stampa 100%, scarico manuale, cambio slot o riavvio).<br>• <strong>Rimborso spurgo saltato (automatico da L)</strong>: scatta quando il Cloud conferma che lo stesso slot era già caricato in testina prima dell'avvio senza ricarica (es. dopo carico manuale o stampa annullata), rimborsando lo spurgo contato a vuoto dallo slicer (-0,4 g L200, -1,0 g L400).<br>• <strong>Cambio filamento manuale (-0,3 g fissi)</strong>: rilevato automaticamente dal Cloud a stampante ferma.",
    modalQuickPurgeTitle: "💧 Registra Spurgo Manuale",
    labelQuickPurgePresets: "Scelte rapide",
    labelQuickPurgeGrams: "Grammi di spurgo (g)",
    labelQuickPurgeNote: "Nota (opzionale)",
    placeholderQuickPurgeNote: "es. Spurgo manuale, cambio colore...",
    btnRecordPurge: "💧 Registra Spurgo",
    btnQuickPurge: "💧 Spurgo",
    btnQuickPurgeTitle: "Registra spurgo manuale",
    badgePurgeManual: "💧 Spurgo",
    badgePurgeAuto: "💧 Spurgo auto",
    autoLoadPurgeName: "Spurgo cambio filamento (Slot A{slot})",
    manualPurgeDefaultName: "Spurgo manuale",
    purgePreviewAfter: "Residuo dopo spurgo: <strong>{grams} g</strong>",
    startPurgeTag: "💧 {grams}g",
    toastPurgeSettingsSaved: "Impostazioni spurghi salvate!",
    toastPurgeRecorded: "Spurgo di {grams} g registrato!",
    toastPurgeRemoved: "Spurgo rimosso e grammi riaccreditati.",
    errInvalidPurgeGrams: "Inserisci un peso di spurgo maggiore di 0.",
    labelStoppedLayer: "Layer di stop (per lettura esatta .gcode)",
    btnSlicerPostProcess: "Attiva Script G-code",
    btnSlicerPostProcessTitle: "Installa lo script di post-elaborazione G-code in Elegoo Slicer",
    btnSlicerPostProcessActive: "Script G-code ({installed}/{total})",
    toastPostProcessInstalled: "Script G-code attivato su {count} profili! Riavvia Elegoo Slicer.",
    toastPostProcessFailed: "Impossibile attivare lo script G-code: {msg}",
    toastGcodeLayerRead: "Letti {grams} g esatti fino al Layer {layer}!"
  },
  en: {
    brandSubtitle: "Canvas & Spools",
    webQrTitle: "🔒 QR Code Login Only from PC",
    webQrDesc: "This Web App is protected: having its web address does not grant access or allow manual email/password login.",
    webQrStepsTitle: "How to link your phone:",
    webQrStep1: "1. Open <strong>Your Filament Manager</strong> on your Windows PC.",
    webQrStep2: "2. Click <strong>⚙️ Settings → 📱 Link Phone</strong>.",
    webQrStep3: "3. Scan the <strong>QR Code</strong> with your phone camera to log in automatically.",
    tabSlicer: "⚡ Elegoo Slicer",
    tabCredentials: "Email & Password",
    tabToken: "Cloud Token",
    labelRegion: "Server Region",
    regionIntl: "🌍 Europe / International (matrix.elegoo.com)",
    regionCn: "🇨🇳 China (matrix.elegoo.com.cn)",
    slicerTitle: "Elegoo Slicer Connection",
    btnAdoptSlicer: "✅ Use active Elegoo Slicer session",
    slicerPrivacyNote: "Everything stays <strong>100% local</strong> on your PC: no token or password is sent outside.",
    labelEmail: "Elegoo Account Email",
    placeholderEmail: "name@example.com",
    labelPassword: "Password",
    togglePasswordTitle: "Show/Hide",
    btnLoginSubmit: "Sign in to Elegoo Cloud",
    labelToken: "Elegoo Session Token",
    placeholderToken: "Paste your token...",
    btnTokenSubmit: "Sign in with Token",
    printerSelectTitle: "Printer",
    btnMobileQr: "Link Phone",
    btnMobileQrTitle: "Link Smartphone via QR Code",
    btnSlicerResync: "Relink Slicer",
    btnSlicerResyncTitle: "Relink Elegoo Slicer",
    btnLogout: "Log out",
    statusSynced: "Synced",
    panelInventory: "🗄️ Spool Archive",
    panelPrints: "🧾 Print History",
    filterAll: "All",
    filterCompleted: "Completed",
    filterStopped: "Stopped",
    modalSpoolSettings: "Spool Settings",
    labelSpoolName: "Spool Name / Brand",
    placeholderSpoolName: "e.g. Jayo PLA HS",
    labelSpoolMaterial: "Material",
    labelSpoolColor: "Color",
    labelInitialWeight: "Full Spool Weight (g)",
    labelRemainingWeight: "Remaining Weight (g)",
    btnCancel: "Cancel",
    btnSave: "Save",
    modalPrintTitle: "Adjust Print",
    labelPrintFile: "Print File",
    labelGcodeFile: "Load local .gcode file (optional, reads exact grams)",
    labelPrintStatus: "Status",
    optCompleted: "✅ Completed",
    optStopped: "🛑 Stopped mid-print",
    optInterrupted: "⚠️ Interrupted",
    labelSpoolUsed: "Spool Used",
    labelMultiFilament: "🎨 Multi-filament print (split across spools)",
    btnAddMultiSpool: "+ Add spool",
    badgeMultiFilament: "Multi-filament",
    errMultiSpoolRequired: "Add at least one spool with grams > 0.",
    labelTotalSlicerGrams: "Slicer Total Weight (g)",
    labelCompletionPct: "% Completion",
    labelActualGrams: "Actual Filament Used (g)",
    modalQrTitle: "📱 Link Phone",
    qrCaption: "Scan this QR code with your smartphone camera to open your synced Web App immediately.",
    slicerWaitRunning: "Elegoo Slicer is open: log out and sign back in inside Elegoo Slicer, or click below to bring it to the front.",
    slicerWaitStarting: "Elegoo Slicer launched: finish signing in inside Elegoo Slicer and this app will import the token automatically!",
    slicerExpired: "Your Elegoo Slicer session expired. Click below to open Elegoo Slicer and sign in again.",
    slicerDefault: "Click the button below to open Elegoo Slicer and sign in: this app will read and save the local token without asking your password or disconnecting you.",
    btnReopenSlicer: "🔄 Bring Elegoo Slicer to Front",
    btnStartSlicer: "🔄 Launch Elegoo Slicer & Sign In",
    btnOpeningSlicer: "⏳ Opening Elegoo Slicer...",
    errInvalidQr: "Invalid or expired QR Code. Open Your Filament Manager on your PC and scan a new QR Code.",
    errManualDisabledWeb: "Manual login is disabled on the Web App. Scan the QR Code from the PC app.",
    errCannotOpenSlicer: "Unable to launch Elegoo Slicer.",
    errStartSlicerBridge: "Error starting Elegoo Slicer bridge: {msg}",
    errInvalidSlicerSession: "Invalid Elegoo Slicer session.",
    errAdoptSlicer: "Error adopting Slicer session: {msg}",
    errRelinkSlicer: "Error relinking Elegoo Slicer: {msg}",
    errInvalidCredentials: "Invalid credentials.",
    errConnection: "Connection error: {msg}",
    errSessionExpired: "Session expired. Please sign in again or click Relink Slicer.",
    errSync: "Sync error: {msg}",
    errSaveServer: "Error saving data to server.",
    errNotLoggedInQr: "Please sign in to Elegoo Cloud first.",
    btnLoggingIn: "Signing in...",
    toastSyncedNewPrints: "Synced {count} new prints from Elegoo Cloud!",
    toastSyncedCloud: "Canvas and spools synced with Elegoo Cloud!",
    toastGcodeRead: "Read exact {grams} g from G-code file!",
    toastPrintRemoved: "Print removed and grams refunded.",
    toastSpoolSaved: "Weight and material saved!",
    toastPrintSaved: "Print saved and spool weight updated!",
    toastOpenPcApp: "Launch Your_Filament_Manager.exe on Windows PC or paste your Cloud Token.",
    updatedAtTime: "Updated at {time}",
    btnEditWeightMat: "✏️ Weight & Material",
    emptyArchive: "No unmounted spools",
    badgeUnmounted: "Unmounted",
    badgeRemaining: "Left:",
    badgeOfWeight: "of {weight} g",
    emptyPrints: "No prints recorded",
    emptyPurges: "No purges recorded",
    badgeCompleted: "Completed ({pct}%)",
    badgeStopped: "Stopped ({pct}%)",
    badgeInterrupted: "Interrupted ({pct}%)",
    btnAdjustPrint: "✏️ Adjust",
    modalEditSpool: "Edit Spool",
    modalAddSpool: "Add Unmounted Spool to Archive",
    slotSuffix: " — Slot A{slot}",
    archiveSuffix: " — Archive",
    archiveTag: "[Archive] ",
    confirmDeleteSpool: "Delete \"{name}\" from archive?",
    spoolDefaultName: "Spool",
    qrRequireLogin: "Please sign in first to generate the QR code.",
    qrNoGenerator: "QR generator unavailable.",
    btnDonate: "Buy me a coffee",
    btnDonateTitle: "Support Giulio Cantarelli on Ko-fi",
    btnMakerWorldTitle: "Giulio Cantarelli's 3D Models on MakerWorld",
    authorCredit: "Created by",
    btnDonateLink: "☕ Support on Ko-fi",
    btnTheme: "UI Colors",
    btnThemeTitle: "Customize UI Colors",
    modalThemeTitle: "🎨 Customize UI Colors",
    labelThemePresets: "Quick Themes",
    labelThemeAccent: "Primary Accent Color",
    labelThemeBg: "Main Background",
    labelThemeCard: "Card & Panel Background",
    btnThemeReset: "↺ Reset Defaults",
    btnDone: "Done",
    toastThemeReset: "UI colors reset to defaults.",
    btnSettings: "Settings",
    btnSettingsTitle: "Settings",
    modalSettingsTitle: "⚙️ Settings",
    settingsPrecisionTitle: "📏 Weight Precision",
    labelSpoolPrecision: "Spools (Canvas & Archive)",
    labelHistoryPrecision: "Print History",
    precisionInt: "Whole",
    precisionDec1: "0.1",
    precisionDec2: "0.01",
    settingsAppearanceTitle: "🎨 Appearance & Language",
    settingsConnectionsTitle: "🔗 Connections & Account",
    btnPurgeSettings: "Purge Settings",
    btnPurgeSettingsTitle: "Purge & Waste Settings",
    filterPurges: "💧 Purges",
    modalPurgeSettingsTitle: "💧 Purge Settings",
    labelStartPurgeL: "Start G-code M6211 (L parameter)",
    hintStartPurgeL: "Stock CC2 = L200. Check the L value in your Elegoo Slicer Start G-code.",
    purgeLSummary: "Auto-refund when purge is skipped: <strong>-{grams} g</strong>",
    purgeInfoTitle: "How automatic compensation works",
    purgeInfoHtml: "<strong>Deterministic compensation always active (live Cloud Canvas state):</strong><br>• <strong>Extra firmware prime (+0.3 g fixed)</strong>: added whenever Canvas loads/purges at print start (e.g. head empty <code>active_tray_id = -1</code> after a 100% print, manual unload, slot swap, or restart).<br>• <strong>Skipped purge refund (auto from L)</strong>: triggers when Cloud confirms the same slot was already loaded before start with no reload (e.g. after manual load or cancelled print), refunding what the slicer overcounted (-0.4 g L200, -1.0 g L400).<br>• <strong>Manual filament load (-0.3 g fixed)</strong>: auto-detected from Cloud while idle.",
    modalQuickPurgeTitle: "💧 Log Manual Purge",
    labelQuickPurgePresets: "Quick presets",
    labelQuickPurgeGrams: "Purge weight (g)",
    labelQuickPurgeNote: "Note (optional)",
    placeholderQuickPurgeNote: "e.g. Manual purge, color swap...",
    btnRecordPurge: "💧 Log Purge",
    btnQuickPurge: "💧 Purge",
    btnQuickPurgeTitle: "Log manual purge",
    badgePurgeManual: "💧 Purge",
    badgePurgeAuto: "💧 Auto purge",
    autoLoadPurgeName: "Filament load purge (Slot A{slot})",
    manualPurgeDefaultName: "Manual purge",
    purgePreviewAfter: "Remaining after purge: <strong>{grams} g</strong>",
    startPurgeTag: "💧 {grams}g",
    toastPurgeSettingsSaved: "Purge settings saved!",
    toastPurgeRecorded: "Logged {grams} g purge!",
    toastPurgeRemoved: "Purge removed and grams refunded.",
    errInvalidPurgeGrams: "Enter a purge weight greater than 0.",
    labelStoppedLayer: "Stopped layer (for exact .gcode read)",
    btnSlicerPostProcess: "Enable G-code Script",
    btnSlicerPostProcessTitle: "Install G-code post-processing script into Elegoo Slicer",
    btnSlicerPostProcessActive: "G-code Script ({installed}/{total})",
    toastPostProcessInstalled: "G-code script enabled on {count} presets! Restart Elegoo Slicer.",
    toastPostProcessFailed: "Failed to enable G-code script: {msg}",
    toastGcodeLayerRead: "Read exact {grams} g up to Layer {layer}!"
  }
};

function getCurrentLang() {
  try {
    return localStorage.getItem(LANG_STORAGE_KEY) === "en" ? "en" : "it";
  } catch {
    return "it";
  }
}

function t(key, vars = null) {
  const lang = getCurrentLang();
  const dict = I18N[lang] || I18N.it;
  let str = dict[key] !== undefined ? dict[key] : (I18N.it[key] || key);
  if (vars && typeof vars === "object") {
    for (const [k, v] of Object.entries(vars)) {
      str = str.replaceAll(`{${k}}`, String(v));
    }
  }
  return str;
}

function applyLanguage(lang, persist = true) {
  const cleanLang = lang === "en" ? "en" : "it";
  if (persist) {
    try { localStorage.setItem(LANG_STORAGE_KEY, cleanLang); } catch {}
  }
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = cleanLang;
  }

  document.querySelectorAll("[data-i18n]").forEach(el => {
    const k = el.getAttribute("data-i18n");
    if (k) el.textContent = t(k);
  });
  document.querySelectorAll("[data-i18n-html]").forEach(el => {
    const k = el.getAttribute("data-i18n-html");
    if (k) el.innerHTML = t(k);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach(el => {
    const k = el.getAttribute("data-i18n-placeholder");
    if (k) el.setAttribute("placeholder", t(k));
  });
  document.querySelectorAll("[data-i18n-title]").forEach(el => {
    const k = el.getAttribute("data-i18n-title");
    if (k) el.setAttribute("title", t(k));
  });

  const toggleText = cleanLang === "en" ? "🌐 EN" : "🌐 IT";
  const toggleTitle = cleanLang === "en" ? "Switch to Italian" : "Switch to English";
  ["btn-lang-toggle", "btn-lang-toggle-login"].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) {
      btn.textContent = toggleText;
      btn.title = toggleTitle;
    }
  });

  if (lastSlicerStatusData) {
    updateSlicerStatusUi(lastSlicerStatusData);
  }
  renderThemePresets();
  if (state.auth && state.auth.loggedIn) {
    renderAll();
  }
}

function normalizeThemeHex(raw, fallback) {
  const cleaned = String(raw || "").trim().toUpperCase();
  const withHash = cleaned.startsWith("#") ? cleaned : `#${cleaned}`;
  if (/^#[0-9A-F]{6}$/.test(withHash)) return withHash;
  return fallback;
}

function hexToRgbTriplet(hex) {
  const clean = normalizeThemeHex(hex, "#00D2FF").slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16)
  };
}

function relativeBrightness(hex) {
  const { r, g, b } = hexToRgbTriplet(hex);
  return r * 0.299 + g * 0.587 + b * 0.114;
}

function shiftHexColor(hex, delta) {
  const { r, g, b } = hexToRgbTriplet(hex);
  const clampByte = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${clampByte(r + delta)}${clampByte(g + delta)}${clampByte(b + delta)}`.toUpperCase();
}

function computeUiThemeVars(rawTheme) {
  const tObj = rawTheme && typeof rawTheme === "object" ? rawTheme : {};
  const accent = normalizeThemeHex(tObj.accent, DEFAULT_UI_THEME.accent);
  const bgBase = normalizeThemeHex(tObj.bgBase, DEFAULT_UI_THEME.bgBase);
  const bgCard = normalizeThemeHex(tObj.bgCard, DEFAULT_UI_THEME.bgCard);
  const { r, g, b } = hexToRgbTriplet(accent);
  const bgRgb = hexToRgbTriplet(bgBase);
  const isLightBg = relativeBrightness(bgBase) > 155;
  const isLightAccent = relativeBrightness(accent) > 140;

  return {
    accent,
    bgBase,
    bgCard,
    accentRgb: `${r}, ${g}, ${b}`,
    btnPrimaryText: isLightAccent ? "#051018" : "#FFFFFF",
    bgElevated: isLightBg ? shiftHexColor(bgCard, -8) : shiftHexColor(bgCard, 12),
    bgInput: isLightBg ? shiftHexColor(bgBase, -6) : shiftHexColor(bgBase, 4),
    bgTopbar: `rgba(${bgRgb.r}, ${bgRgb.g}, ${bgRgb.b}, 0.9)`,
    isLightBg,
    textMain: isLightBg ? "#0F172A" : "#F1F5F9",
    textSecondary: isLightBg ? "#475569" : "#94A3B8",
    textMuted: isLightBg ? "#64748B" : "#64748B",
    borderSubtle: isLightBg ? "rgba(15, 23, 42, 0.12)" : "rgba(255, 255, 255, 0.08)"
  };
}

let currentUiTheme = { ...DEFAULT_UI_THEME };

function loadSavedUiTheme() {
  try {
    const raw = localStorage.getItem(UI_THEME_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_UI_THEME };
    const parsed = JSON.parse(raw);
    return {
      accent: normalizeThemeHex(parsed.accent, DEFAULT_UI_THEME.accent),
      bgBase: normalizeThemeHex(parsed.bgBase, DEFAULT_UI_THEME.bgBase),
      bgCard: normalizeThemeHex(parsed.bgCard, DEFAULT_UI_THEME.bgCard)
    };
  } catch {
    return { ...DEFAULT_UI_THEME };
  }
}

function saveUiTheme(theme) {
  try {
    localStorage.setItem(UI_THEME_STORAGE_KEY, JSON.stringify(theme));
  } catch {}
}

function syncThemeModalInputs(theme) {
  const fields = [
    ["accent", "theme-accent-picker", "theme-accent-hex"],
    ["bgBase", "theme-bg-picker", "theme-bg-hex"],
    ["bgCard", "theme-card-picker", "theme-card-hex"]
  ];
  for (const [key, pickerId, hexId] of fields) {
    const val = theme[key];
    const picker = document.getElementById(pickerId);
    const hexInp = document.getElementById(hexId);
    if (picker) picker.value = val.toLowerCase();
    if (hexInp) hexInp.value = val;
  }
  if (typeof document !== "undefined") {
    document.querySelectorAll(".theme-swatch").forEach(sw => {
      const f = sw.dataset.themeField;
      const c = normalizeThemeHex(sw.dataset.color, "");
      sw.classList.toggle("active", Boolean(f && c && theme[f] === c));
    });
  }
  renderThemePresets();
}

function applyUiTheme(rawTheme, persist = false) {
  const vars = computeUiThemeVars(rawTheme);
  currentUiTheme = { accent: vars.accent, bgBase: vars.bgBase, bgCard: vars.bgCard };
  if (persist) saveUiTheme(currentUiTheme);

  if (typeof document !== "undefined" && document.documentElement) {
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--cyan", vars.accent);
    rootStyle.setProperty("--accent-rgb", vars.accentRgb);
    rootStyle.setProperty("--border-highlight", `rgba(${vars.accentRgb}, 0.35)`);
    rootStyle.setProperty("--btn-primary-text", vars.btnPrimaryText);
    rootStyle.setProperty("--bg-base", vars.bgBase);
    rootStyle.setProperty("--bg-card", vars.bgCard);
    rootStyle.setProperty("--bg-elevated", vars.bgElevated);
    rootStyle.setProperty("--bg-input", vars.bgInput);
    rootStyle.setProperty("--bg-topbar", vars.bgTopbar);
    rootStyle.setProperty("--text-main", vars.textMain);
    rootStyle.setProperty("--text-secondary", vars.textSecondary);
    rootStyle.setProperty("--text-muted", vars.textMuted);
    rootStyle.setProperty("--border-subtle", vars.borderSubtle);

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", vars.bgBase);
  }

  syncThemeModalInputs(currentUiTheme);
  return vars;
}

function renderThemePresets() {
  if (typeof document === "undefined") return;
  const grid = document.getElementById("theme-presets-grid");
  if (!grid) return;
  const isEn = getCurrentLang() === "en";
  grid.innerHTML = UI_THEME_PRESETS.map(p => {
    const active =
      currentUiTheme.accent === p.accent &&
      currentUiTheme.bgBase === p.bgBase &&
      currentUiTheme.bgCard === p.bgCard;
    return `
      <button type="button" class="theme-preset-btn ${active ? "active" : ""}" data-preset-id="${p.id}">
        <span class="theme-preset-dots">
          <span class="theme-preset-dot" style="background:${p.accent}"></span>
          <span class="theme-preset-dot" style="background:${p.bgBase}"></span>
          <span class="theme-preset-dot" style="background:${p.bgCard}"></span>
        </span>
        <span>${escapeHtml(isEn ? p.nameEn : p.nameIt)}</span>
      </button>
    `;
  }).join("");
}

function normalizeRemoteBaseUrl(rawUrl) {
  const raw = String(rawUrl || "").trim();
  if (!raw) return "";
  let clean = raw.split("#")[0].split("?")[0].replace(/\/+$/, "");
  if (!clean) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(clean)) {
    clean = "https://" + clean;
  }
  return /^https?:\/\//i.test(clean) ? clean : "";
}

function getConfiguredRemoteSyncUrl() {
  const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  if (!isLocalhost) return "";
  try {
    const stored = localStorage.getItem(MOBILE_APP_URL_STORAGE_KEY);
    const normalized = normalizeRemoteBaseUrl(stored || DEFAULT_CLOUD_APP_URL);
    if (!normalized) return "";
    const parsed = new URL(normalized);
    if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") return "";
    return normalized;
  } catch {
    return DEFAULT_CLOUD_APP_URL;
  }
}

const BOOT_SPLASH_START_MS = Date.now();
let bootSplashHidden = false;

async function hideBootSplash(minDurationMs = 550) {
  if (bootSplashHidden) return;
  bootSplashHidden = true;
  const splash = document.getElementById("boot-splash");
  if (!splash || splash.classList.contains("hidden")) return;
  const elapsed = Date.now() - BOOT_SPLASH_START_MS;
  const waitMs = Math.max(0, minDurationMs - elapsed);
  if (waitMs > 0) {
    await new Promise(resolve => setTimeout(resolve, waitMs));
  }
  splash.classList.add("fade-out");
  setTimeout(() => {
    splash.classList.add("hidden");
  }, 280);
}

function buildMobilePairingUrl() {
  const token = String(state.auth.token || "").trim();
  const region = state.auth.region === "cn" ? "cn" : "intl";
  const inp = document.getElementById("mobile-qr-base-url");
  let clean = normalizeRemoteBaseUrl(inp ? inp.value : "");
  if (!clean) {
    try {
      clean = normalizeRemoteBaseUrl(localStorage.getItem(MOBILE_APP_URL_STORAGE_KEY));
    } catch {}
  }

  const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  if (!clean && !isLocalhost && /^https?:/i.test(window.location.protocol)) {
    clean = window.location.origin;
  }
  if (!clean) {
    clean = normalizeRemoteBaseUrl(DEFAULT_CLOUD_APP_URL);
  }

  if (clean) {
    const basePairUrl = `${clean}/#token=${encodeURIComponent(token)}&region=${encodeURIComponent(region)}`;
    const rt = String(state.auth.refreshToken || "").trim();
    if (rt) {
      const withRt = `${basePairUrl}&rt=${encodeURIComponent(rt)}`;
      if (withRt.length <= 205) return withRt;
    }
    return basePairUrl;
  }

  const baseLocalUrl = `elegoo-cc2://pair?token=${encodeURIComponent(token)}&region=${encodeURIComponent(region)}`;
  const rt = String(state.auth.refreshToken || "").trim();
  if (rt) {
    const withRt = `${baseLocalUrl}&rt=${encodeURIComponent(rt)}`;
    if (withRt.length <= 205) return withRt;
  }
  return baseLocalUrl;
}

function renderMobileQrModal() {
  const wrap = document.getElementById("mobile-qr-svg-wrap");
  if (!wrap) return;
  if (!state.auth.token) {
    wrap.innerHTML = `<p style="color:#0b0e14;font-size:0.85rem;padding:12px;">${escapeHtml(t("qrRequireLogin"))}</p>`;
    return;
  }
  const pairUrl = buildMobilePairingUrl();
  try {
    if (typeof window.generateQrSvg === "function") {
      wrap.innerHTML = window.generateQrSvg(pairUrl, 224);
    } else {
      wrap.innerHTML = `<p style="color:#0b0e14;font-size:0.85rem;padding:12px;">${escapeHtml(t("qrNoGenerator"))}</p>`;
    }
  } catch (err) {
    wrap.innerHTML = `<p style="color:#b91c1c;font-size:0.82rem;padding:12px;">${escapeHtml(err.message || String(err))}</p>`;
  }
}

function refreshOpenMobileQrModal() {
  const modal = document.getElementById("modal-mobile-qr");
  if (modal && !modal.classList.contains("hidden")) {
    renderMobileQrModal();
  }
}

function getSavedBrowserSession() {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveBrowserSession(authObj) {
  try {
    if (authObj && authObj.loggedIn && authObj.token) {
      const key = String(authObj.user?.email || authObj.email || authObj.user?.id || authObj.token).trim().toLowerCase();
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
        accountKey: key,
        email: authObj.user?.email || authObj.email || "",
        region: authObj.region || "intl",
        token: authObj.token,
        refreshToken: authObj.refreshToken || "",
        user: authObj.user || null
      }));
      refreshOpenMobileQrModal();
    } else {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {}
}

function getActiveAccountKey() {
  if (state.auth && state.auth.loggedIn) {
    const k = String(state.auth.user?.email || state.auth.email || state.auth.user?.id || state.auth.token || "").trim().toLowerCase();
    if (k && k !== "token cloud") return k;
  }
  const s = getSavedBrowserSession();
  if (s && s.accountKey) return s.accountKey;
  return String(state.auth?.token || "").trim().toLowerCase();
}

// ============================================================================
// INITIALIZATION & PERSISTENCE
// ============================================================================
let syncIntervalId = null;
let slicerPollIntervalId = null;

function activateLoginTab(mode) {
  document.querySelectorAll(".login-tab").forEach(t => {
    t.classList.toggle("active", t.dataset.tab === mode);
  });
  const fCred = document.getElementById("login-form-credentials");
  const fTok = document.getElementById("login-form-token");
  const fSlicer = document.getElementById("login-form-slicer");
  const regionGroup = document.getElementById("login-region-group");
  if (fCred) fCred.classList.toggle("hidden", mode !== "credentials");
  if (fTok) fTok.classList.toggle("hidden", mode !== "token");
  if (fSlicer) fSlicer.classList.toggle("hidden", mode !== "slicer");
  if (regionGroup) regionGroup.classList.toggle("hidden", mode === "slicer");
}

function updateSlicerStatusUi(slicerData) {
  if (slicerData) lastSlicerStatusData = slicerData;
  const box = document.getElementById("slicer-sync-status-text");
  const btn = document.getElementById("btn-slicer-force-relogin");
  const adoptBtn = document.getElementById("btn-slicer-adopt-current");
  if (!box || !btn || !slicerData) return;

  if (adoptBtn) {
    adoptBtn.classList.toggle("hidden", !slicerData.hasCurrentValidToken);
  }

  if (slicerData.waitingForFreshLogin) {
    box.textContent = slicerData.slicerRunning
      ? t("slicerWaitRunning")
      : t("slicerWaitStarting");
    btn.disabled = false;
    btn.textContent = t("btnReopenSlicer");
  } else if (slicerData.reason === "expired") {
    box.textContent = t("slicerExpired");
    btn.disabled = false;
    btn.textContent = t("btnStartSlicer");
  } else {
    box.textContent = t("slicerDefault");
    btn.disabled = false;
    btn.textContent = t("btnStartSlicer");
  }
}

async function applySlicerAuthAndOpen(slicerData, showFeedback = false) {
  state.auth = {
    loggedIn: true,
    region: slicerData.region || "intl",
    email: slicerData.user?.email || slicerData.user?.nickname || "Elegoo Slicer",
    token: slicerData.token,
    refreshToken: slicerData.refreshToken || "",
    user: slicerData.user || null
  };
  saveBrowserSession(state.auth);
  await loadPersistentState();
  showDashboardView();
  const resyncBtn = document.getElementById("btn-slicer-resync");
  if (resyncBtn) resyncBtn.classList.remove("hidden");
  renderAll();
  await syncWithElegooCloud(showFeedback);
  startAutoSyncTimer();
}

function pollSlicerRelogin() {
  if (slicerPollIntervalId) clearInterval(slicerPollIntervalId);
  slicerPollIntervalId = setInterval(async () => {
    try {
      const resp = await fetch("/api/slicer/status", { cache: "no-store" });
      if (!resp.ok) return;
      const slicerData = await resp.json();
      updateSlicerStatusUi(slicerData);
      if (slicerData.paired && slicerData.token) {
        clearInterval(slicerPollIntervalId);
        slicerPollIntervalId = null;
        await applySlicerAuthAndOpen(slicerData, true);
      }
    } catch {}
  }, 2000);
}

function applyWebAppQrOnlyLockUi(errorMessage = "") {
  const notice = document.getElementById("web-qr-only-notice");
  const tabs = document.querySelector(".login-tabs");
  const fCred = document.getElementById("login-form-credentials");
  const fTok = document.getElementById("login-form-token");
  const fSlicer = document.getElementById("login-form-slicer");
  const regionGroup = document.getElementById("login-region-group");
  const errBox = document.getElementById("login-error-box");
  const webErr = document.getElementById("web-qr-error-msg");

  if (tabs) tabs.classList.add("hidden");
  if (fCred) fCred.classList.add("hidden");
  if (fTok) fTok.classList.add("hidden");
  if (fSlicer) fSlicer.classList.add("hidden");
  if (regionGroup) regionGroup.classList.add("hidden");
  if (errBox) errBox.classList.add("hidden");
  if (notice) notice.classList.remove("hidden");

  if (webErr) {
    if (errorMessage) {
      webErr.textContent = errorMessage;
      webErr.classList.remove("hidden");
    } else {
      webErr.textContent = "";
      webErr.classList.add("hidden");
    }
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  localStorage.removeItem("elegoo_cc2_filament_db");

  bindEvents();
  applyUiTheme(loadSavedUiTheme(), false);
  applyLanguage(getCurrentLang(), false);

  const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  if (isLocalhost) {
    try {
      const infoResp = await fetch("/api/info", { cache: "no-store" });
      if (infoResp.ok) {
        const infoData = await infoResp.json();
        if (infoData && infoData.cloudAppUrl) {
          DEFAULT_CLOUD_APP_URL = normalizeRemoteBaseUrl(infoData.cloudAppUrl);
        }
      }
    } catch {}
  } else {
    applyWebAppQrOnlyLockUi();
  }

  try {
    try {
      const hashStr = String(window.location.hash || "").replace(/^#/, "");
      const hashParams = new URLSearchParams(hashStr);
      const queryParams = new URLSearchParams(window.location.search);
      const urlToken = String(hashParams.get("token") || queryParams.get("token") || "").trim();
      const urlRefresh = String(hashParams.get("rt") || hashParams.get("refreshToken") || queryParams.get("rt") || queryParams.get("refreshToken") || "").trim();
      const rawUrlRegion = String(hashParams.get("region") || queryParams.get("region") || "intl").trim().toLowerCase();
      const urlRegion = rawUrlRegion === "cn" ? "cn" : "intl";
      if (/^[a-f0-9]{32}$/i.test(urlToken)) {
        if (window.history && typeof window.history.replaceState === "function") {
          window.history.replaceState({}, document.title, window.location.pathname);
        }
        state.auth = {
          loggedIn: true,
          region: urlRegion,
          email: "Token Cloud",
          token: urlToken,
          refreshToken: urlRefresh,
          user: null
        };
        let tokenVerified = false;
        try {
          const accResp = await cloudProxyRequest("/api/v1/account-center-server/account-info/account", "GET");
          if (accResp && (accResp.code === 0 || accResp.code === 200 || !accResp.code) && accResp.data && (accResp.data.email || accResp.data.id)) {
            state.auth.user = accResp.data;
            state.auth.email = accResp.data.email || accResp.data.nickname || "Elegoo Cloud";
            tokenVerified = true;
          }
        } catch {}
        if (!isLocalhost && !tokenVerified) {
          state.auth.loggedIn = false;
          state.auth.token = "";
          saveBrowserSession(null);
          localStorage.removeItem(QR_PAIRED_STORAGE_KEY);
          applyWebAppQrOnlyLockUi(t("errInvalidQr"));
          showLoginView();
          return;
        }
        localStorage.setItem(QR_PAIRED_STORAGE_KEY, "1");
        if (isLocalhost) {
          const resyncBtn = document.getElementById("btn-slicer-resync");
          if (resyncBtn) resyncBtn.classList.remove("hidden");
        }
        saveBrowserSession(state.auth);
        await loadPersistentState();
        renderAll();
        await syncWithElegooCloud(false);
        showDashboardView();
        startAutoSyncTimer();
        return;
      }
    } catch {}

    const browserSession = getSavedBrowserSession();
    const isQrPaired = localStorage.getItem(QR_PAIRED_STORAGE_KEY) === "1";
    if (!isLocalhost && !isQrPaired) {
      saveBrowserSession(null);
    }
    if (browserSession && browserSession.token && (isLocalhost || isQrPaired)) {
      state.auth = {
        loggedIn: true,
        region: browserSession.region || "intl",
        email: browserSession.email || "",
        token: browserSession.token,
        refreshToken: browserSession.refreshToken || "",
        user: browserSession.user || null
      };
      if (isLocalhost) {
        const resyncBtn = document.getElementById("btn-slicer-resync");
        if (resyncBtn) resyncBtn.classList.remove("hidden");
        try {
          const slicerResp = await fetch("/api/slicer/status", { cache: "no-store" });
          if (slicerResp.ok) {
            const slicerData = await slicerResp.json();
            if (slicerData && slicerData.paired && slicerData.token) {
              state.auth = {
                loggedIn: true,
                region: slicerData.region || state.auth.region || "intl",
                email: slicerData.user?.email || slicerData.user?.nickname || state.auth.email || "Elegoo Slicer",
                token: slicerData.token,
                refreshToken: slicerData.refreshToken || state.auth.refreshToken || "",
                user: slicerData.user || state.auth.user || null
              };
              saveBrowserSession(state.auth);
            }
          }
        } catch {}
      }
      await loadPersistentState();
      renderAll();
      await syncWithElegooCloud(false);
      showDashboardView();
      startAutoSyncTimer();
      return;
    }

    if (isLocalhost) {
      try {
        const slicerResp = await fetch("/api/slicer/status", { cache: "no-store" });
        if (slicerResp.ok) {
          const slicerData = await slicerResp.json();
          if (slicerData && slicerData.paired && slicerData.token) {
            await applySlicerAuthAndOpen(slicerData, false);
            return;
          }
          if (slicerData && slicerData.available && slicerData.needsForcedRelogin) {
            await loadPersistentState();
            if (state.auth.loggedIn && state.auth.token) {
              try {
                const checkResp = await cloudProxyRequest("/api/v1/account-center-server/account-info/account", "GET");
                if (checkResp && (checkResp.code === 0 || checkResp.code === 200 || !checkResp.code) && checkResp.data && (checkResp.data.id || checkResp.data.email)) {
                  state.auth.user = checkResp.data;
                  state.auth.email = checkResp.data.email || state.auth.email;
                  saveBrowserSession(state.auth);
                  const resyncBtn = document.getElementById("btn-slicer-resync");
                  if (resyncBtn) resyncBtn.classList.remove("hidden");
                  renderAll();
                  await syncWithElegooCloud(false);
                  showDashboardView();
                  startAutoSyncTimer();
                  return;
                }
              } catch {}
            }
            activateLoginTab("slicer");
            updateSlicerStatusUi(slicerData);
            showLoginView();
            if (slicerData.waitingForFreshLogin) {
              pollSlicerRelogin();
            }
            return;
          }
        }
      } catch {}

      await loadPersistentState();
      if (state.auth.loggedIn && state.auth.token) {
        saveBrowserSession(state.auth);
        const resyncBtn = document.getElementById("btn-slicer-resync");
        if (resyncBtn) resyncBtn.classList.remove("hidden");
        renderAll();
        await syncWithElegooCloud(false);
        showDashboardView();
        startAutoSyncTimer();
        return;
      }
    } else {
      applyWebAppQrOnlyLockUi();
    }

    showLoginView();
  } finally {
    await hideBootSplash();
  }
});

function startAutoSyncTimer() {
  if (syncIntervalId) clearInterval(syncIntervalId);
  const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  syncIntervalId = setInterval(() => {
    if (state.auth.loggedIn && state.auth.token && (isLocalhost || !document.hidden)) {
      syncWithElegooCloud(false);
    }
  }, 10000);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.auth.loggedIn && state.auth.token) {
    syncWithElegooCloud(false);
  }
});

window.addEventListener("focus", () => {
  if (state.auth.loggedIn && state.auth.token) {
    syncWithElegooCloud(false);
  }
});

let isSavingState = false;
let isSyncingCloud = false;

function isAnyModalOpen() {
  const mSpool = document.getElementById("modal-spool");
  const mPrint = document.getElementById("modal-print");
  const mQr = document.getElementById("modal-mobile-qr");
  const mSettings = document.getElementById("modal-settings");
  const mQuickPurge = document.getElementById("modal-quick-purge");
  const mTheme = document.getElementById("modal-theme");
  return (mSpool && !mSpool.classList.contains("hidden")) ||
         (mPrint && !mPrint.classList.contains("hidden")) ||
         (mQr && !mQr.classList.contains("hidden")) ||
         (mSettings && !mSettings.classList.contains("hidden")) ||
         (mQuickPurge && !mQuickPurge.classList.contains("hidden")) ||
         (mTheme && !mTheme.classList.contains("hidden"));
}

function isSyntheticTaskId(id) {
  const s = String(id || "");
  return s.startsWith("snap:") || s.startsWith("file:");
}

function printsMatchSameSession(a, b) {
  if (!a || !b) return false;
  if (a.id && b.id && a.id === b.id) return true;
  if (a.cloudTaskId && (b.cloudTaskId === a.cloudTaskId || b.snapshotTaskId === a.cloudTaskId)) return true;
  if (a.snapshotTaskId && (b.cloudTaskId === a.snapshotTaskId || b.snapshotTaskId === a.snapshotTaskId)) return true;
  if (a.taskUuid && b.taskUuid && a.taskUuid === b.taskUuid) return true;
  return false;
}

function mergePrintStates(primaryData, secondaryData) {
  if (!secondaryData || secondaryData.empty) return primaryData;
  const merged = primaryData;
  const mergedMeta = { ...(secondaryData.fileMetaCache || {}), ...(merged.fileMetaCache || {}) };
  for (const [k, oldEntry] of Object.entries(secondaryData.fileMetaCache || {})) {
    if (oldEntry && Array.isArray(oldEntry.filamentBreakdown) && oldEntry.filamentBreakdown.length > 0) {
      const cur = mergedMeta[k];
      if (cur && (!Array.isArray(cur.filamentBreakdown) || cur.filamentBreakdown.length === 0)) {
        mergedMeta[k] = {
          ...cur,
          filamentBreakdown: oldEntry.filamentBreakdown,
          ...(oldEntry.slicerUploadedAtMs ? { slicerUploadedAtMs: oldEntry.slicerUploadedAtMs } : {})
        };
      }
    }
  }
  merged.fileMetaCache = mergedMeta;

  const mergedSnaps = { ...(secondaryData.liveSnapshotsByFile || {}) };
  for (const [k, v] of Object.entries(merged.liveSnapshotsByFile || {})) {
    const prev = mergedSnaps[k];
    if (!prev || Number(v?.updatedAt || 0) >= Number(prev?.updatedAt || 0)) {
      const nextSnap = prev?.finalized && v && !v.sessionId ? { ...v, finalized: true } : { ...v };
      const mergedDurs = mergeSlotDurations(prev?.slotDurations, v?.slotDurations);
      if (Object.keys(mergedDurs).length > 0) nextSnap.slotDurations = mergedDurs;
      mergedSnaps[k] = nextSnap;
    } else if (prev && v?.slotDurations) {
      const mergedDurs = mergeSlotDurations(prev.slotDurations, v.slotDurations);
      if (Object.keys(mergedDurs).length > 0) prev.slotDurations = mergedDurs;
    }
  }
  merged.liveSnapshotsByFile = mergedSnaps;

  const deletedSet = new Set([
    ...((secondaryData.manuallyDeletedTaskIds || []).map(String)),
    ...((merged.manuallyDeletedTaskIds || []).map(String))
  ]);
  merged.manuallyDeletedTaskIds = Array.from(deletedSet);

  const ignoredSet = new Set([
    ...((secondaryData.ignoredCloudTaskIds || []).map(String)),
    ...((merged.ignoredCloudTaskIds || []).map(String))
  ]);
  merged.ignoredCloudTaskIds = Array.from(ignoredSet);

  if (Number(secondaryData.fileRecoveryBaselineMs || 0) > 0) {
    merged.fileRecoveryBaselineMs = Number(merged.fileRecoveryBaselineMs || 0) > 0
      ? Math.min(Number(merged.fileRecoveryBaselineMs), Number(secondaryData.fileRecoveryBaselineMs))
      : Number(secondaryData.fileRecoveryBaselineMs);
  }

  merged.purgeSettings = mergePurgeSettings(merged.purgeSettings, secondaryData.purgeSettings);
  if (secondaryData.lastObservedTrayState && typeof secondaryData.lastObservedTrayState === "object") {
    const curObs = merged.lastObservedTrayState;
    if (!curObs || Number(secondaryData.lastObservedTrayState.observedAt || 0) > Number(curObs.observedAt || 0)) {
      merged.lastObservedTrayState = secondaryData.lastObservedTrayState;
    }
  }
  merged.lastPrinterBootAt = Math.max(Number(merged.lastPrinterBootAt || 0), Number(secondaryData.lastPrinterBootAt || 0));
  merged.layerProfiles = mergeLayerProfiles(merged.layerProfiles, secondaryData.layerProfiles);

  if (Array.isArray(secondaryData.prints) && Array.isArray(merged.prints)) {
    for (const sp of secondaryData.prints) {
      if (!sp) continue;
      if (sp.cloudTaskId && deletedSet.has(String(sp.cloudTaskId))) continue;
      if (sp.snapshotTaskId && deletedSet.has(String(sp.snapshotTaskId))) continue;
      const existing = merged.prints.find(p => printsMatchSameSession(p, sp));
      if (!existing) {
        merged.prints.push(sp);
        if (sp.gramsDeducted && Array.isArray(merged.spools)) {
          adjustSpoolsForPrintUsages(merged.spools, getPrintSpoolUsages(sp), -1, { respectUserEditedAt: true, printTimestamp: sp.timestamp });
        }
      } else if (!existing.userEditedPrint && (
        sp.userEditedPrint ||
        (!isSyntheticTaskId(sp.cloudTaskId) && isSyntheticTaskId(existing.cloudTaskId))
      )) {
        const oldUsages = existing.gramsDeducted ? getPrintSpoolUsages(existing) : [];
        existing.cloudTaskId = sp.cloudTaskId || existing.cloudTaskId;
        existing.snapshotTaskId = sp.snapshotTaskId || existing.snapshotTaskId;
        existing.taskUuid = sp.taskUuid || existing.taskUuid;
        existing.status = sp.status;
        existing.progressPct = sp.progressPct;
        existing.actualGrams = sp.actualGrams;
        existing.totalEstimatedGrams = sp.totalEstimatedGrams ?? existing.totalEstimatedGrams;
        existing.timestamp = sp.timestamp || existing.timestamp;
        if (sp.userEditedPrint) {
          existing.spoolId = sp.spoolId || existing.spoolId;
          existing.spoolManuallyEdited = sp.spoolManuallyEdited;
          existing.userEditedPrint = true;
          existing.userEditedAt = sp.userEditedAt;
          if (Array.isArray(sp.spoolUsages) && sp.spoolUsages.length > 0) {
            existing.spoolUsages = structuredClone(sp.spoolUsages);
          } else {
            delete existing.spoolUsages;
          }
        } else if (Array.isArray(sp.spoolUsages) && sp.spoolUsages.length > 0) {
          existing.spoolId = sp.spoolId || existing.spoolId;
          existing.spoolUsages = structuredClone(sp.spoolUsages);
        }
        if (Array.isArray(merged.spools)) {
          adjustSpoolsForPrintUsages(merged.spools, oldUsages, +1, { respectUserEditedAt: true, printTimestamp: sp.timestamp });
          adjustSpoolsForPrintUsages(merged.spools, getPrintSpoolUsages(existing), -1, { respectUserEditedAt: true, printTimestamp: sp.timestamp });
        }
      }
    }
    merged.prints.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  }
  return merged;
}

function applyLoadedDbData(data) {
  if (!data || data.empty) return;
  if (Array.isArray(data.spools) && data.spools.length > 0) state.spools = data.spools;
  if (Array.isArray(data.prints)) state.prints = data.prints;
  state.fileMetaCache = (data.fileMetaCache && typeof data.fileMetaCache === "object") ? data.fileMetaCache : {};
  state.liveSnapshotsByFile = (data.liveSnapshotsByFile && typeof data.liveSnapshotsByFile === "object") ? data.liveSnapshotsByFile : {};
  if (Array.isArray(data.ignoredCloudTaskIds)) {
    const merged = new Set([...DEFAULT_IGNORED_OLD_TASK_IDS, ...data.ignoredCloudTaskIds.map(String)]);
    state.ignoredCloudTaskIds = Array.from(merged);
  }
  if (Array.isArray(data.manuallyDeletedTaskIds)) {
    state.manuallyDeletedTaskIds = Array.from(new Set(data.manuallyDeletedTaskIds.map(String)));
  }
  if (data.lastActiveSlot) {
    state.lastActiveSlot = Number(data.lastActiveSlot);
    state.lastActiveSlotAt = Number(data.lastActiveSlotAt || 0);
  }
  if (data.purgeSettings && typeof data.purgeSettings === "object") {
    state.purgeSettings = mergePurgeSettings(state.purgeSettings, data.purgeSettings);
  }
  if (data.lastObservedTrayState && typeof data.lastObservedTrayState === "object") {
    const curObs = state.lastObservedTrayState;
    if (!curObs || Number(data.lastObservedTrayState.observedAt || 0) >= Number(curObs.observedAt || 0)) {
      state.lastObservedTrayState = data.lastObservedTrayState;
    }
  }
  state.lastPrinterBootAt = Math.max(Number(state.lastPrinterBootAt || 0), Number(data.lastPrinterBootAt || 0));
  state.layerProfiles = mergeLayerProfiles(state.layerProfiles, data.layerProfiles);
  if (Number(data.fileRecoveryBaselineMs || 0) > 0) {
    state.fileRecoveryBaselineMs = Number(state.fileRecoveryBaselineMs || 0) > 0
      ? Math.min(Number(state.fileRecoveryBaselineMs), Number(data.fileRecoveryBaselineMs))
      : Number(data.fileRecoveryBaselineMs);
  }
  if (data.updatedAt) {
    state.updatedAt = Number(data.updatedAt);
  }
  if (data.auth && data.auth.loggedIn) {
    // Adopt fresher server token if present so all devices stay synced on one Elegoo token
    const currentToken = data.auth.token || state.auth.token;
    state.auth = { ...data.auth, token: currentToken };
    saveBrowserSession(state.auth);
  }
  if (data.selectedPrinterSn) {
    state.selectedPrinterSn = data.selectedPrinterSn;
  }
}

function buildPersistentPayload(updatedAtMs = Date.now()) {
  return {
    accountKey: getActiveAccountKey(),
    auth: state.auth,
    selectedPrinterSn: state.selectedPrinterSn,
    spools: state.spools,
    prints: state.prints,
    fileMetaCache: state.fileMetaCache,
    liveSnapshotsByFile: state.liveSnapshotsByFile,
    ignoredCloudTaskIds: state.ignoredCloudTaskIds,
    manuallyDeletedTaskIds: state.manuallyDeletedTaskIds,
    lastActiveSlot: state.lastActiveSlot,
    lastActiveSlotAt: state.lastActiveSlotAt,
    purgeSettings: normalizePurgeSettings(state.purgeSettings),
    lastObservedTrayState: state.lastObservedTrayState || null,
    lastPrinterBootAt: Number(state.lastPrinterBootAt || 0),
    layerProfiles: Array.isArray(state.layerProfiles) ? state.layerProfiles : [],
    fileRecoveryBaselineMs: state.fileRecoveryBaselineMs || 0,
    baseUpdatedAt: state.updatedAt || 0,
    updatedAt: updatedAtMs
  };
}

async function postDbPayload(url, accountKey, payload) {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Account-Key": accountKey,
      "X-Elegoo-Token": state.auth.token || ""
    },
    body: JSON.stringify(payload)
  });
}

async function loadPersistentState() {
  try {
    const accountKey = getActiveAccountKey();
    const headers = {};
    if (accountKey) headers["X-Account-Key"] = accountKey;
    if (state.auth.token) headers["X-Elegoo-Token"] = state.auth.token;

    let localData = null;
    const resp = await fetch(`/api/data?account=${encodeURIComponent(accountKey)}`, {
      headers,
      cache: "no-store"
    });
    if (resp.ok) {
      localData = await resp.json();
      if (localData && !localData.empty) {
        applyLoadedDbData(localData);
      }
    }

    const remoteBase = getConfiguredRemoteSyncUrl();
    if (remoteBase && state.auth.token && accountKey) {
      try {
        const rResp = await fetch(`${remoteBase}/api/data?account=${encodeURIComponent(accountKey)}`, {
          headers,
          cache: "no-store"
        });
        if (rResp.ok) {
          const remoteData = await rResp.json();
          const localUpdated = Number((localData && !localData.empty && localData.updatedAt) || state.updatedAt || 0);
          const remoteUpdated = Number((remoteData && !remoteData.empty && remoteData.updatedAt) || 0);
          const localHasEditedSpools = (state.spools || []).some(s => s && s.userEdited);
          const remoteHasEditedSpools = (remoteData?.spools || []).some(s => s && s.userEdited);
          const localHasData = Boolean(localHasEditedSpools || (state.prints || []).length > 0);
          const remoteHasData = Boolean(remoteHasEditedSpools || (remoteData?.prints || []).length > 0 || (remoteData?.spools || []).length > 0);
          const shouldAdoptRemote = Boolean(
            remoteData && !remoteData.empty && (
              remoteUpdated > localUpdated ||
              (!localHasData && remoteHasData) ||
              (!localHasEditedSpools && remoteHasEditedSpools)
            )
          );

          if (shouldAdoptRemote) {
            const preservedAuth = state.auth && state.auth.token ? { ...state.auth } : null;
            const mergedRemote = localData && !localData.empty
              ? mergePrintStates(structuredClone(remoteData), localData)
              : remoteData;
            applyLoadedDbData(mergedRemote);
            if (preservedAuth) {
              const remoteToken = String(remoteData?.auth?.token || "").trim();
              const localTokenKnownOld = Array.isArray(remoteData.validTokens) && remoteData.validTokens.includes(preservedAuth.token);
              const keepLocalToken = !remoteToken || (preservedAuth.token !== remoteToken && !localTokenKnownOld);
              state.auth = {
                ...(remoteData.auth || {}),
                ...preservedAuth,
                token: keepLocalToken ? preservedAuth.token : remoteToken,
                refreshToken: remoteData?.auth?.refreshToken || preservedAuth.refreshToken || ""
              };
              saveBrowserSession(state.auth);
            }
            state.updatedAt = remoteUpdated;
            await postDbPayload(`/api/data?account=${encodeURIComponent(accountKey)}`, accountKey, buildPersistentPayload(remoteUpdated));
          } else if (
            (!remoteData || remoteData.empty || localUpdated > remoteUpdated) &&
            (state.spools.length > 0 || state.prints.length > 0)
          ) {
            if (remoteData && !remoteData.empty) {
              const mergedLocal = mergePrintStates(structuredClone(buildPersistentPayload(localUpdated)), remoteData);
              applyLoadedDbData(mergedLocal);
            }
            const pushTs = localUpdated || Date.now();
            postDbPayload(
              `${remoteBase}/api/data?account=${encodeURIComponent(accountKey)}`,
              accountKey,
              buildPersistentPayload(pushTs)
            ).catch(() => {});
          }
        }
      } catch (remoteErr) {
        console.warn("Sync DB remoto non riuscito:", remoteErr);
      }
    }
  } catch (e) {
    console.warn("Errore caricamento DB:", e);
  }
}

async function savePersistentState() {
  isSavingState = true;
  const accountKey = getActiveAccountKey();
  const now = Date.now();
  const payload = buildPersistentPayload(now);

  try {
    const resp = await postDbPayload(`/api/data?account=${encodeURIComponent(accountKey)}`, accountKey, payload);
    if (resp.ok) {
      state.updatedAt = now;
      const remoteBase = getConfiguredRemoteSyncUrl();
      if (remoteBase && state.auth.token && accountKey) {
        try {
          const rResp = await postDbPayload(`${remoteBase}/api/data?account=${encodeURIComponent(accountKey)}`, accountKey, payload);
          if (rResp.ok) {
            const rJson = await rResp.json().catch(() => null);
            const serverUpdatedAt = Number(rJson?.updatedAt || 0);
            if (serverUpdatedAt > Number(state.updatedAt || 0)) {
              state.updatedAt = serverUpdatedAt;
              await postDbPayload(`/api/data?account=${encodeURIComponent(accountKey)}`, accountKey, buildPersistentPayload(serverUpdatedAt)).catch(() => {});
            }
          }
        } catch {}
      }
    }
    return resp.ok;
  } catch (e) {
    console.warn("Salvataggio DB non riuscito:", e);
    return false;
  } finally {
    isSavingState = false;
  }
}

// ============================================================================
// UI NAVIGATION & TOASTS
// ============================================================================
function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  const icon = type === "success" ? "✅" : type === "error" ? "⚠️" : "💡";
  toast.innerHTML = `<span>${icon}</span><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transition = "opacity 0.25s ease";
    setTimeout(() => toast.remove(), 250);
  }, 3500);
}

function showLoginView() {
  document.getElementById("login-view").classList.remove("hidden");
  document.getElementById("app-view").classList.add("hidden");
}

function showDashboardView() {
  document.getElementById("login-view").classList.add("hidden");
  document.getElementById("app-view").classList.remove("hidden");

  const accLabel = document.getElementById("user-account-label");
  const userDisplay = state.auth.user?.nickname || state.auth.user?.email || state.auth.email || "Elegoo Cloud";
  accLabel.textContent = userDisplay;
}

// ============================================================================
// ELEGOO CLOUD SYNC & REPORT DATA PARSER
// ============================================================================
async function cloudProxyRequest(endpoint, method = "GET", body = null) {
  const resp = await fetch("/api/cloud/proxy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      region: state.auth.region,
      token: state.auth.token,
      accountKey: getActiveAccountKey(),
      endpoint,
      method,
      body
    })
  });
  const data = await resp.json();
  if (data && data._refreshedToken && data._refreshedToken !== state.auth.token) {
    state.auth.token = data._refreshedToken;
    saveBrowserSession(state.auth);
    delete data._refreshedToken;
  }
  return data;
}

function normalizeColorHex(rawColor) {
  if (!rawColor) return "#3A7BD5";
  let c = String(rawColor).trim();
  if (c.startsWith("0x") || c.startsWith("0X")) c = "#" + c.slice(2);
  if (!c.startsWith("#")) c = "#" + c;
  if (c.length >= 7) return c.slice(0, 7).toUpperCase();
  return "#3A7BD5";
}

function parseHexToRgb(hex) {
  const norm = normalizeColorHex(hex);
  if (!norm || norm.length !== 7) return null;
  return {
    r: parseInt(norm.slice(1, 3), 16),
    g: parseInt(norm.slice(3, 5), 16),
    b: parseInt(norm.slice(5, 7), 16)
  };
}

function getColorLabel(hex) {
  const norm = normalizeColorHex(hex);
  if (COLOR_NAMES_IT[norm]) return COLOR_NAMES_IT[norm];
  const rgb = parseHexToRgb(norm);
  if (!rgb) return norm;
  const { r, g, b } = rgb;
  if (r > 225 && g > 225 && b > 225) return "Bianco";
  if (r < 38 && g < 38 && b < 38) return "Nero";
  if (Math.abs(r - g) < 20 && Math.abs(g - b) < 20) return "Grigio";
  if (r > 180 && g < 85 && b < 85) return "Rosso";
  if (r > 200 && g > 170 && b < 70) return "Giallo";
  if (r > 200 && g > 95 && b < 60) return "Arancione";
  if (g > 150 && r < 100 && b < 110) return "Verde";
  if (b > 160 && r < 95) return "Blu";
  return norm;
}

function areColorsEquivalentOnCanvas(hexA, hexB) {
  const a = normalizeColorHex(hexA);
  const b = normalizeColorHex(hexB);
  if (a === b) return true;
  const labelA = getColorLabel(a);
  const labelB = getColorLabel(b);
  if (!labelA.startsWith("#") && !labelB.startsWith("#") && labelA === labelB) return true;
  const rgbA = parseHexToRgb(a);
  const rgbB = parseHexToRgb(b);
  if (!rgbA || !rgbB) return false;
  const dist = Math.sqrt(
    Math.pow(rgbA.r - rgbB.r, 2) +
    Math.pow(rgbA.g - rgbB.g, 2) +
    Math.pow(rgbA.b - rgbB.b, 2)
  );
  return dist < 60;
}

/**
 * Unpacks Elegoo Cloud report-data/list structure where each section (e.g. canvas_info, print_status)
 * is an array of { reportLinkKey, reportValue }
 */
function unpackCloudReportData(rawData) {
  if (!rawData || typeof rawData !== "object") return {};
  const result = {};
  const updateTimes = {};

  for (const [key, val] of Object.entries(rawData)) {
    if (Array.isArray(val)) {
      const subObj = {};
      const subTimes = {};
      for (const item of val) {
        const linkKey = item?.reportLinkKey;
        const rawVal = item?.reportValue;
        if (!linkKey) continue;
        subTimes[linkKey] = Number(item?.updateTime || 0);
        if (typeof rawVal === "string") {
          const trimmed = rawVal.trim();
          if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
            try {
              subObj[linkKey] = JSON.parse(trimmed);
              continue;
            } catch {}
          }
        }
        subObj[linkKey] = rawVal;
      }
      result[key] = subObj;
      updateTimes[key] = subTimes;
    } else if (typeof val === "string") {
      try { result[key] = JSON.parse(val); } catch { result[key] = val; }
    } else {
      result[key] = val;
    }
  }
  Object.defineProperty(result, "_updateTimes", { value: updateTimes, enumerable: false, configurable: true });
  return result;
}

function ensureFourCanvasSlotsExist() {
  const defaultColors = ["#FFFFFF", "#898989", "#F72221", "#000000"];
  for (let slotNum = 1; slotNum <= 4; slotNum++) {
    const exists = state.spools.some(s => Number(s.slot) === slotNum);
    if (!exists) {
      const col = defaultColors[slotNum - 1];
      state.spools.push({
        id: `spool-slot-${slotNum}`,
        name: `PLA ${getColorLabel(col)}`,
        material: "PLA",
        color: col,
        initialWeight: 1000,
        remainingWeight: 1000,
        slot: slotNum,
        createdAt: Date.now()
      });
    }
  }
}

/**
 * Synchronizes the 4 Canvas slots with the printer's live Canvas report.
 * If a spool in a slot is unmounted or changed to another color/material on the printer,
 * the previous spool is automatically moved to Archivio Bobine (slot = 0) keeping its remaining grams,
 * and the new spool (or a matching spool from Archivio) is mounted in the Canvas slot.
 */
const TERMINAL_PRINT_STATES = new Set([
  "complete", "completed", "finish", "finished", "idle", "standby",
  "stop", "stopped", "cancel", "cancelled", "error", "failed"
]);
const STOPPED_PRINT_STATES = new Set([
  "stop", "stopped", "cancel", "cancelled", "error", "failed"
]);
const COMPLETED_PRINT_STATES = new Set([
  "complete", "completed", "finish", "finished"
]);
const ACTIVE_PRINT_STATES = new Set([
  "printing", "prepare", "heating", "homing", "leveling", "pause", "paused", "resuming"
]);

function recordSnapshotEntry(snaps, key, prevSnap, params) {
  const {
    isActivelyPrinting, isTerminalState, isReachedComplete, isReachedStopped,
    prog, currentLayer, totalLayer, printDuration, totalDuration = 0,
    remainingTimeSec = -1, wasPaused = false, activeSlot, filename,
    taskUuid = "", fileCreateTime = "", fnUpdateTime = 0,
    activeTrayZeroIdx = -2, trayUpdateTime = 0, prevObservedTray = null, now
  } = params;
  if (isActivelyPrinting) {
    const sameUuid = Boolean(taskUuid && prevSnap?.taskUuid && taskUuid === prevSnap.taskUuid);
    const startedNewSession = Boolean(
      prevSnap && (
        prevSnap.finalized ||
        (taskUuid && prevSnap.taskUuid && taskUuid !== prevSnap.taskUuid) ||
        (!sameUuid && (
          (Number(prevSnap.printDuration || 0) > 60 && printDuration < Number(prevSnap.printDuration || 0) - 30) ||
          (currentLayer > 0 && Number(prevSnap.currentLayer || 0) > 0 && currentLayer < Number(prevSnap.currentLayer) - 1) ||
          (Number(prevSnap.lastPrintingAt || 0) > 0 && (now - Number(prevSnap.lastPrintingAt)) > 15 * 60 * 1000 && printDuration < 180)
        ))
      )
    );
    if (startedNewSession && prevSnap && !prevSnap.finalized && (
      Number(prevSnap.progress || 0) >= 2 || Number(prevSnap.currentLayer || 0) >= 2 || prevSnap.reachedComplete
    )) {
      const archiveKey = `${key}::prev:${prevSnap.sessionId || prevSnap.lastPrintingAt || now}`;
      if (!snaps[archiveKey]) {
        snaps[archiveKey] = {
          ...prevSnap,
          firstIdleAt: Number(prevSnap.firstIdleAt || now)
        };
      }
    }
    const basePrev = startedNewSession ? {} : (prevSnap || {});
    const inferredStart = totalDuration > 0
      ? (now - totalDuration * 1000)
      : (printDuration > 0
        ? (now - printDuration * 1000)
        : ((fnUpdateTime > 0 && fnUpdateTime <= now && now - fnUpdateTime < 12 * 3600 * 1000) ? fnUpdateTime : now));
    const prevRem = Number(basePrev.lastRemainingSec || 0);
    const nextRem = (prog >= 2 && remainingTimeSec > 0) ? remainingTimeSec : prevRem;
    const slotDurations = { ...(basePrev.slotDurations && typeof basePrev.slotDurations === "object" ? basePrev.slotDurations : {}) };
    if (activeSlot >= 1 && activeSlot <= 4) {
      const prevDur = Number(basePrev.printDuration || 0);
      let deltaSec = 0;
      if (printDuration > prevDur) {
        deltaSec = printDuration - prevDur;
      } else if (Number(basePrev.lastPrintingAt || 0) > 0 && now > Number(basePrev.lastPrintingAt)) {
        deltaSec = Math.min(120, Math.max(5, Math.round((now - Number(basePrev.lastPrintingAt)) / 1000)));
      } else {
        deltaSec = printDuration > 0 ? printDuration : 30;
      }
      if (deltaSec > 0) {
        const sKey = String(activeSlot);
        slotDurations[sKey] = Number(slotDurations[sKey] || 0) + deltaSec;
      }
    }
    const sessionStartMs = Number(basePrev.startedAtMs || inferredStart);
    let prePrintTraySlot = basePrev.prePrintTraySlot;
    if (prePrintTraySlot === undefined) {
      if (activeTrayZeroIdx === -1) {
        prePrintTraySlot = -1;
      } else if (activeTrayZeroIdx >= 0 && activeTrayZeroIdx <= 3 && trayUpdateTime > 0 && trayUpdateTime < sessionStartMs - 10000) {
        prePrintTraySlot = activeTrayZeroIdx + 1;
      } else if (prevObservedTray && typeof prevObservedTray.trayId === "number") {
        if (prevObservedTray.trayId === -1) {
          prePrintTraySlot = -1;
        } else if (prevObservedTray.trayId >= 0 && prevObservedTray.trayId <= 3) {
          prePrintTraySlot = prevObservedTray.trayId + 1;
        }
      }
    } else if (activeTrayZeroIdx === -1 && !basePrev.initialSlot && currentLayer === 0 && prog === 0 && printDuration < 15) {
      prePrintTraySlot = -1;
    }
    const passedStartPrep = currentLayer >= 1 || prog >= 1 || printDuration >= 15;
    const reloadedAtStartNow = Boolean(
      activeTrayZeroIdx >= 0 &&
      activeTrayZeroIdx <= 3 &&
      trayUpdateTime > 0 &&
      trayUpdateTime >= sessionStartMs - 10000 &&
      trayUpdateTime <= sessionStartMs + 900000 &&
      (currentLayer <= 1 || Object.keys(slotDurations).length <= 1 || (prePrintTraySlot >= 1 && prePrintTraySlot <= 4 && activeTrayZeroIdx + 1 !== prePrintTraySlot)) &&
      (!basePrev.initialSlot || activeTrayZeroIdx + 1 === basePrev.initialSlot || (currentLayer === 0 && prog === 0 && printDuration < 15))
    );
    let initialTrayReloaded = basePrev.initialTrayReloaded;
    if (reloadedAtStartNow) {
      initialTrayReloaded = true;
    } else if (
      initialTrayReloaded === undefined &&
      passedStartPrep &&
      activeTrayZeroIdx >= 0 &&
      activeTrayZeroIdx <= 3 &&
      trayUpdateTime > 0 &&
      trayUpdateTime < sessionStartMs - 10000 &&
      Object.keys(slotDurations).length <= 1 &&
      (!basePrev.initialSlot || activeTrayZeroIdx + 1 === basePrev.initialSlot)
    ) {
      initialTrayReloaded = false;
    }
    let resolvedInitialSlot = basePrev.initialSlot;
    if (reloadedAtStartNow && activeSlot >= 1 && activeSlot <= 4 && (!basePrev.initialSlot || (currentLayer === 0 && prog === 0 && printDuration < 15))) {
      resolvedInitialSlot = Number(activeSlot);
    } else if (!resolvedInitialSlot && activeSlot >= 1 && activeSlot <= 4 && (passedStartPrep || reloadedAtStartNow)) {
      resolvedInitialSlot = Number(activeSlot);
    }
    const prevLayer = Number(basePrev.currentLayer || 0);
    const prevDur = Number(basePrev.printDuration || 0);
    const nextLayer = Math.max(currentLayer, prevLayer);
    const nextDur = Math.max(printDuration, prevDur);
    let layerEnteredAtLayer = 0;
    let layerEnteredAtDurSec = 0;
    let prevLayerLastDurSec = 0;
    let layerObservedCount = 0;
    if (nextLayer > 0 && nextLayer > prevLayer) {
      layerEnteredAtLayer = nextLayer;
      layerEnteredAtDurSec = nextDur;
      prevLayerLastDurSec = (prevLayer > 0 && nextLayer === prevLayer + 1) ? prevDur : 0;
      layerObservedCount = 1;
    } else if (nextLayer > 0 && nextLayer === prevLayer) {
      layerEnteredAtLayer = Number(basePrev.layerEnteredAtLayer || nextLayer);
      layerEnteredAtDurSec = Number(basePrev.layerEnteredAtDurSec || nextDur);
      prevLayerLastDurSec = Number(basePrev.prevLayerLastDurSec || 0);
      layerObservedCount = Number(basePrev.layerObservedCount || 1) + 1;
    }
    snaps[key] = {
      sessionId: basePrev.sessionId || basePrev.startedAt || basePrev.updatedAt || now,
      startedAtMs: sessionStartMs,
      fnUpdateTime: fnUpdateTime || Number(basePrev.fnUpdateTime || 0) || undefined,
      taskUuid: taskUuid || basePrev.taskUuid || undefined,
      fileCreateTime: fileCreateTime || basePrev.fileCreateTime || undefined,
      filename: filename || basePrev.filename || undefined,
      progress: prog > 0 && prog <= 100 ? Math.max(prog, Number(basePrev.progress || 0)) : Number(basePrev.progress || 0),
      currentLayer: nextLayer,
      totalLayer: totalLayer > 0 ? totalLayer : Number(basePrev.totalLayer || 0),
      printDuration: nextDur,
      totalDuration: totalDuration > 0 ? totalDuration : Number(basePrev.totalDuration || 0),
      ...(layerEnteredAtLayer > 0 ? {
        layerEnteredAtLayer,
        layerEnteredAtDurSec,
        ...(prevLayerLastDurSec > 0 ? { prevLayerLastDurSec } : {}),
        layerObservedCount
      } : {}),
      lastRemainingSec: nextRem || undefined,
      wasPaused: Boolean(basePrev.wasPaused || wasPaused),
      initialSlot: resolvedInitialSlot,
      ...(prePrintTraySlot !== undefined ? { prePrintTraySlot } : {}),
      ...(initialTrayReloaded !== undefined ? { initialTrayReloaded } : {}),
      activeSlot: activeSlot || basePrev.activeSlot || undefined,
      slotDurations: Object.keys(slotDurations).length > 0 ? slotDurations : undefined,
      reachedComplete: Boolean(prog >= 100),
      reachedStopped: false,
      firstIdleAt: 0,
      lastPrintingAt: now,
      updatedAt: now,
      finalized: false
    };
  } else if (prevSnap && !prevSnap.finalized && (
    Number(prevSnap.lastPrintingAt || 0) > 0 ||
    (isTerminalState && (Number(prevSnap.progress || 0) >= 2 || Number(prevSnap.currentLayer || 0) >= 2 || Number(prevSnap.printDuration || 0) >= 90 || printDuration > 0))
  )) {
    const idleAnchor = (fnUpdateTime > Number(prevSnap.lastPrintingAt || 0) && fnUpdateTime <= now) ? fnUpdateTime : now;
    const isFreshFromPrint = Number(prevSnap.lastPrintingAt || 0) > 0 && (now - Number(prevSnap.lastPrintingAt)) <= 600000;
    const prevLayer = Number(prevSnap.currentLayer || 0);
    const prevDur = Number(prevSnap.printDuration || 0);
    const nextLayer = Math.max(currentLayer, prevLayer);
    const nextDur = Math.max(printDuration, prevDur);
    const layerAdvFields = (nextLayer > 0 && nextLayer > prevLayer)
      ? {
          layerEnteredAtLayer: nextLayer,
          layerEnteredAtDurSec: nextDur,
          ...(prevLayer > 0 && nextLayer === prevLayer + 1 ? { prevLayerLastDurSec: prevDur } : {}),
          layerObservedCount: 1
        }
      : {};
    snaps[key] = {
      ...prevSnap,
      ...layerAdvFields,
      filename: filename || prevSnap.filename || undefined,
      progress: prog > 0 && prog <= 100 ? Math.max(prog, Number(prevSnap.progress || 0)) : Number(prevSnap.progress || 0),
      currentLayer: nextLayer,
      totalLayer: totalLayer > 0 ? totalLayer : Number(prevSnap.totalLayer || 0),
      printDuration: nextDur,
      totalDuration: totalDuration > 0 ? totalDuration : Number(prevSnap.totalDuration || 0),
      activeSlot: activeSlot || prevSnap.activeSlot || undefined,
      reachedComplete: Boolean(prevSnap.reachedComplete || (isReachedComplete && (isFreshFromPrint || Boolean(filename)))),
      reachedStopped: Boolean(prevSnap.reachedStopped || (isReachedStopped && (isFreshFromPrint || Boolean(filename)))),
      firstIdleAt: Number(prevSnap.firstIdleAt || idleAnchor),
      lastPrintingAt: Number(prevSnap.lastPrintingAt || prevSnap.updatedAt || now),
      updatedAt: now
    };
  }
}

function syncCanvasSlotsFromCloudReport(rawReportData) {
  const unpacked = unpackCloudReportData(rawReportData);
  const machineStatus = unpacked.machine_status;
  const printStatus = unpacked.print_status;
  const canvasInfo = unpacked.canvas_info;

  const bootAt = extractPrinterBootTimestamp(unpacked?._updateTimes);
  let bootChanged = false;
  if (bootAt > Number(state.lastPrinterBootAt || 0)) {
    state.lastPrinterBootAt = bootAt;
    bootChanged = true;
  }

  const trayUpdateTime = Number(unpacked?._updateTimes?.canvas_info?.active_tray_id || 0);
  let activeTrayZeroIdx = -2;
  if (canvasInfo && canvasInfo.active_tray_id !== undefined && canvasInfo.active_tray_id !== "") {
    activeTrayZeroIdx = Number(canvasInfo.active_tray_id);
  }
  const activeSlot = activeTrayZeroIdx >= 0 && activeTrayZeroIdx <= 3 ? activeTrayZeroIdx + 1 : null;
  if (activeSlot) {
    state.lastActiveSlot = activeSlot;
    state.lastActiveSlotAt = Date.now();
  }

  // Track live printing progress and active Canvas slot
  const fn = String(printStatus?.filename || "").trim();
  const baseFn = fn ? fn.split("/").pop().split("\\").pop() : "";
  const fileCreateTime = String(printStatus?.file_create_time || "").trim();
  const taskUuid = String(printStatus?.uuid || "").trim();
  const fnUpdateTime = Number(unpacked?._updateTimes?.print_status?.filename || 0);
  const fctUpdateTime = Number(unpacked?._updateTimes?.print_status?.file_create_time || 0);
  const rawState = String(printStatus?.state || "").trim().toLowerCase();
  const machStatus = String(machineStatus?.status ?? "").trim();
  const prog = Number(machineStatus?.progress ?? printStatus?.progress ?? 0);
  const currentLayer = Number(printStatus?.current_layer || 0);
  const totalLayer = Number(printStatus?.total_layer || 0);
  const printDuration = Number(printStatus?.print_duration || 0);
  const totalDuration = Number(printStatus?.total_duration || 0);
  const rawRem = printStatus?.remaining_time_sec;
  const remainingTimeSec = (rawRem !== undefined && rawRem !== null && rawRem !== "") ? Number(rawRem) : -1;
  const wasPaused = rawState === "pause" || rawState === "paused";
  const hasException = (() => {
    try {
      const ex = machineStatus?.exception_status;
      return Array.isArray(ex) && ex.length > 0;
    } catch {
      return false;
    }
  })();

  const isTerminalState = TERMINAL_PRINT_STATES.has(rawState);
  const isActivelyPrinting = !isTerminalState && (
    ACTIVE_PRINT_STATES.has(rawState) ||
    machStatus === "2" ||
    (Boolean(fn) && (prog > 0 || printDuration > 0 || currentLayer > 0))
  );
  const isReachedComplete = COMPLETED_PRINT_STATES.has(rawState) || prog >= 100;
  const isReachedStopped = STOPPED_PRINT_STATES.has(rawState) || hasException;
  const now = Date.now();

  let validFileCreateTime = "";
  if (fn) {
    const knownMeta = findCachedFileMeta(fn, baseFn, null);
    if (knownMeta?.createTime > 0) {
      validFileCreateTime = String(Math.floor(Number(knownMeta.createTime) / 1000));
    } else if (fileCreateTime && fileCreateTime !== "0") {
      if (!fnUpdateTime || !fctUpdateTime || Math.abs(fctUpdateTime - fnUpdateTime) <= 180000) {
        validFileCreateTime = fileCreateTime;
      }
    }
  } else if (isActivelyPrinting && fileCreateTime && fileCreateTime !== "0") {
    if (!fctUpdateTime || Math.abs(now - fctUpdateTime) <= 600000) {
      validFileCreateTime = fileCreateTime;
    }
  }

  state._currentActivePrint = {
    isActivelyPrinting,
    baseFilename: baseFn,
    fileCreateTime: validFileCreateTime,
    taskUuid,
    sessionId: 0
  };

  if (fn) {
    const canonKey = normalizeFileKey(baseFn);
    const prevSnap = state.liveSnapshotsByFile[canonKey] || state.liveSnapshotsByFile[fn] || null;
    const snapParams = {
      isActivelyPrinting, isTerminalState, isReachedComplete, isReachedStopped,
      prog, currentLayer, totalLayer, printDuration, totalDuration,
      remainingTimeSec, wasPaused, activeSlot, filename: baseFn,
      taskUuid, fileCreateTime: validFileCreateTime, fnUpdateTime,
      activeTrayZeroIdx, trayUpdateTime, prevObservedTray: state.lastObservedTrayState, now
    };
    recordSnapshotEntry(state.liveSnapshotsByFile, canonKey, prevSnap, snapParams);
    state._currentActivePrint.sessionId = Number(state.liveSnapshotsByFile[canonKey]?.sessionId || 0);
    if (fn !== canonKey && state.liveSnapshotsByFile[fn]) {
      recordSnapshotEntry(state.liveSnapshotsByFile, fn, state.liveSnapshotsByFile[fn], snapParams);
    }
  } else if (!isActivelyPrinting) {
    const activeSnaps = Object.entries(state.liveSnapshotsByFile || {}).filter(([, s]) => s && !s.finalized && Number(s.lastPrintingAt || 0) > 0);
    const maxLastPrintAt = Math.max(0, ...activeSnaps.map(([, s]) => Number(s.lastPrintingAt || 0)));
    for (const [k, snap] of activeSnaps) {
      const isMostRecentFresh = Number(snap.lastPrintingAt || 0) === maxLastPrintAt && (now - maxLastPrintAt) <= 600000;
      recordSnapshotEntry(state.liveSnapshotsByFile, k, snap, {
        isActivelyPrinting: false,
        isTerminalState,
        isReachedComplete: isReachedComplete && isMostRecentFresh,
        isReachedStopped: isReachedStopped && isMostRecentFresh,
        prog: 0,
        currentLayer: 0,
        totalLayer: 0,
        printDuration: 0,
        totalDuration: 0,
        remainingTimeSec: -1,
        wasPaused: false,
        activeSlot,
        filename: snap.filename || "",
        fnUpdateTime,
        now
      });
    }
  } else if (validFileCreateTime) {
    const ckey = "ctime:" + validFileCreateTime;
    const prevSnap = state.liveSnapshotsByFile[ckey] || null;
    const cachedMeta = findCachedFileMeta("", "", { file_create_time: validFileCreateTime });
    const resolvedFn = prevSnap?.filename || cachedMeta?.filename || "";
    recordSnapshotEntry(state.liveSnapshotsByFile, ckey, prevSnap, {
      isActivelyPrinting,
      isTerminalState,
      isReachedComplete,
      isReachedStopped,
      prog,
      currentLayer,
      totalLayer,
      printDuration,
      totalDuration,
      remainingTimeSec,
      wasPaused,
      activeSlot,
      filename: resolvedFn,
      taskUuid,
      fileCreateTime: validFileCreateTime,
      fnUpdateTime,
      activeTrayZeroIdx,
      trayUpdateTime,
      prevObservedTray: state.lastObservedTrayState,
      now
    });
  }

  ensureFourCanvasSlotsExist();

  const trayLoadChanged = detectIdleManualLoadPurge({
    activeTrayZeroIdx,
    trayUpdateTime,
    isActivelyPrinting,
    rawState,
    now
  }) || bootChanged;

  if (!canvasInfo) return trayLoadChanged;

  let trays = [];
  if (Array.isArray(canvasInfo.canvas_list)) {
    for (const unit of canvasInfo.canvas_list) {
      if (Array.isArray(unit.tray_list)) {
        trays.push(...unit.tray_list);
      }
    }
  } else if (Array.isArray(canvasInfo.tray_list)) {
    trays = canvasInfo.tray_list;
  }

  if (trays.length === 0) return trayLoadChanged;

  const isZeroIndexed = trays.some(t => Number(t.tray_id ?? t.trayId) === 0);

  let canvasChanged = trayLoadChanged;

  trays.forEach((tray, idx) => {
    const rawId = tray.tray_id ?? tray.trayId;
    const slotNum = rawId !== undefined
      ? (isZeroIndexed ? Number(rawId) + 1 : Number(rawId))
      : (idx + 1);

    if (slotNum < 1 || slotNum > 4) return;

    let currentSlotSpool = state.spools.find(s => Number(s.slot) === slotNum);

    // If the physical slot on the Canvas was emptied (status === 0 and no color)
    const trayStatus = tray.status !== undefined ? Number(tray.status) : 1;
    const rawColorStr = String(tray.filament_color || tray.color || "").trim();

    if (trayStatus === 0 && !rawColorStr) {
      if (currentSlotSpool) {
        currentSlotSpool.slot = 0;
        currentSlotSpool.unmountedAt = Date.now();
        canvasChanged = true;
      }
      return;
    }

    if (!rawColorStr) return;

    const cloudColor = normalizeColorHex(rawColorStr);
    const cloudMat = String(tray.filament_type || tray.material || "PLA").trim();

    if (currentSlotSpool) {
      const prevCloudColor = normalizeColorHex(currentSlotSpool.cloudColor || currentSlotSpool.color);
      const isPlaceholder = prevCloudColor === "#3A7BD5";
      const colorChanged = !isPlaceholder && !areColorsEquivalentOnCanvas(prevCloudColor, cloudColor);

      if (colorChanged) {
        // 1. Move the old spool from the Canvas slot into the Archive (slot = 0), keeping its weights!
        currentSlotSpool.slot = 0;
        currentSlotSpool.unmountedAt = Date.now();

        // 2. Check if there is already an unmounted spool in the Archive with this new color and material family
        const getBaseMaterialFamily = (mat) => {
          const m = String(mat || "").trim().toUpperCase();
          if (m.startsWith("PLA")) return "PLA";
          if (m.startsWith("PETG")) return "PETG";
          if (m.startsWith("ABS")) return "ABS";
          if (m.startsWith("ASA")) return "ASA";
          if (m.startsWith("TPU")) return "TPU";
          if (m.startsWith("PA") || m.includes("NYLON")) return "PA";
          return m;
        };
        const archivedMatch = state.spools.find(
          s => (!s.slot || Number(s.slot) === 0) &&
               s.id !== currentSlotSpool.id &&
               areColorsEquivalentOnCanvas(s.color, cloudColor) &&
               getBaseMaterialFamily(s.material) === getBaseMaterialFamily(cloudMat)
        );

        if (archivedMatch) {
          archivedMatch.slot = slotNum;
          archivedMatch.color = cloudColor;
          archivedMatch.cloudColor = cloudColor;
        } else {
          state.spools.push({
            id: `spool-slot-${slotNum}-${Date.now()}`,
            name: `${cloudMat} ${getColorLabel(cloudColor)}`,
            material: cloudMat,
            color: cloudColor,
            cloudColor: cloudColor,
            initialWeight: 1000,
            remainingWeight: 1000,
            slot: slotNum,
            createdAt: Date.now()
          });
        }
        canvasChanged = true;
      } else {
        // Same spool in this slot: keep user's edited weight & material intact!
        if (currentSlotSpool.cloudColor !== cloudColor) {
          currentSlotSpool.cloudColor = cloudColor;
          if (!currentSlotSpool.userEdited) {
            currentSlotSpool.color = cloudColor;
          }
          canvasChanged = true;
        }
        if (isPlaceholder || !currentSlotSpool.userEdited) {
          if (currentSlotSpool.material !== cloudMat) {
            currentSlotSpool.material = cloudMat;
            canvasChanged = true;
          }
          const autoName = `${cloudMat} ${getColorLabel(cloudColor)}`;
          if (currentSlotSpool.name !== autoName) {
            currentSlotSpool.name = autoName;
            canvasChanged = true;
          }
        }
      }
    } else {
      // Slot was empty: check Archive for a matching spool or create a new one
      const getBaseMaterialFamily = (mat) => {
        const m = String(mat || "").trim().toUpperCase();
        if (m.startsWith("PLA")) return "PLA";
        if (m.startsWith("PETG")) return "PETG";
        if (m.startsWith("ABS")) return "ABS";
        if (m.startsWith("ASA")) return "ASA";
        if (m.startsWith("TPU")) return "TPU";
        if (m.startsWith("PA") || m.includes("NYLON")) return "PA";
        return m;
      };
      const archivedMatch = state.spools.find(
        s => (!s.slot || Number(s.slot) === 0) &&
             areColorsEquivalentOnCanvas(s.color, cloudColor) &&
             getBaseMaterialFamily(s.material) === getBaseMaterialFamily(cloudMat)
      );

      if (archivedMatch) {
        archivedMatch.slot = slotNum;
        archivedMatch.color = cloudColor;
        archivedMatch.cloudColor = cloudColor;
      } else {
        state.spools.push({
          id: `spool-slot-${slotNum}-${Date.now()}`,
          name: `${cloudMat} ${getColorLabel(cloudColor)}`,
          material: cloudMat,
          color: cloudColor,
          cloudColor: cloudColor,
          initialWeight: 1000,
          remainingWeight: 1000,
          slot: slotNum,
          createdAt: Date.now()
        });
      }
      canvasChanged = true;
    }
  });

  return canvasChanged;
}

function normalizeFileKey(name) {
  return String(name || "").trim().replace(/^\/+/, "").toLowerCase();
}

function cachePrinterFileMeta(f) {
  if (!f || !f.filename) return;
  const baseOnly = f.filename.split("/").pop().split("\\").pop();
  const normBase = normalizeFileKey(baseOnly);
  const prevEntry = state.fileMetaCache[normBase] || state.fileMetaCache[f.filename] || null;
  const entry = {
    filename: baseOnly,
    fullFilename: f.filename,
    totalFilamentUsed: Number(f.totalFilamentUsed ?? f.filamentUsed ?? 0),
    totalFilamentUsedLength: Number(f.totalFilamentUsedLength ?? 0),
    printTime: Number(f.printTime || 0),
    layer: Number(f.layer || 0),
    createTime: Number(f.createTime || 0),
    colorMap: f.colorMap || null,
    cachedAt: Date.now(),
    ...(Array.isArray(prevEntry?.filamentBreakdown) && prevEntry.filamentBreakdown.length > 0
      ? { filamentBreakdown: prevEntry.filamentBreakdown }
      : {}),
    ...(prevEntry?.slicerUploadedAtMs ? { slicerUploadedAtMs: prevEntry.slicerUploadedAtMs } : {})
  };
  state.fileMetaCache[f.filename] = entry;
  state.fileMetaCache[normalizeFileKey(f.filename)] = entry;
  state.fileMetaCache[normBase] = entry;
  if (entry.createTime > 0) {
    state.fileMetaCache["ctime:" + entry.createTime] = entry;
    state.fileMetaCache["ctime:" + Math.floor(entry.createTime / 1000)] = entry;
  }
}

async function syncSlicerUploadsIntoFileMetaCache() {
  const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  if (!isLocalhost) return false;
  let changed = false;
  try {
    const lpResp = await fetch("/api/slicer/layer-profiles", { cache: "no-store" });
    if (lpResp.ok) {
      const lpData = await lpResp.json();
      if (Array.isArray(lpData?.profiles) && lpData.profiles.length > 0) {
        const beforeJson = JSON.stringify(state.layerProfiles || []);
        state.layerProfiles = mergeLayerProfiles(lpData.profiles, state.layerProfiles);
        if (JSON.stringify(state.layerProfiles || []) !== beforeJson) changed = true;
      }
    }
  } catch {}
  try {
    const resp = await fetch("/api/slicer/uploads", { cache: "no-store" });
    if (!resp.ok) return false;
    const data = await resp.json();
    const uploads = Array.isArray(data?.uploads) ? data.uploads : [];
    const nowMs = Date.now();
    const uploadsByKey = new Map();

    for (const u of uploads) {
      if (!u || !u.filename || !Array.isArray(u.filamentBreakdown) || u.filamentBreakdown.length === 0) continue;
      const baseFn = String(u.filename).split("/").pop().split("\\").pop();
      const fileKey = normalizeFileKey(baseFn);
      if (!fileKey) continue;
      const upMs = Number(u.uploadedAtMs || 0);
      const bdJson = JSON.stringify(u.filamentBreakdown);

      if (!uploadsByKey.has(fileKey)) uploadsByKey.set(fileKey, []);
      uploadsByKey.get(fileKey).push({ ...u, baseFn, fileKey, uploadedAtMs: upMs });

      let matchedAny = false;
      for (const [k, entry] of Object.entries(state.fileMetaCache || {})) {
        if (!entry || typeof entry !== "object") continue;
        const eKey = normalizeFileKey(entry.filename || "");
        const sameKey = k === u.filename || k === fileKey || eKey === fileKey;
        if (!sameKey) continue;
        if (k.startsWith("ctime:") && upMs > 0 && Number(entry.createTime || 0) > 0) {
          const ctMs = Number(entry.createTime) > 1e12 ? Number(entry.createTime) : Number(entry.createTime) * 1000;
          if (Math.abs(ctMs - upMs) > 10 * 60 * 1000) continue;
        }
        matchedAny = true;
        const prevBdJson = JSON.stringify(entry.filamentBreakdown || []);
        if (prevBdJson !== bdJson || Number(entry.slicerUploadedAtMs || 0) !== upMs) {
          entry.filamentBreakdown = u.filamentBreakdown;
          entry.slicerUploadedAtMs = upMs;
          changed = true;
        }
      }

      if (!matchedAny) {
        const newEntry = {
          filename: baseFn,
          fullFilename: baseFn,
          totalFilamentUsed: Number(u.totalWeight || 0),
          totalFilamentUsedLength: 0,
          printTime: parseSlicerTimeSecFromFilename(baseFn) || 0,
          layer: 0,
          createTime: upMs || 0,
          colorMap: null,
          cachedAt: nowMs,
          filamentBreakdown: u.filamentBreakdown,
          slicerUploadedAtMs: upMs
        };
        state.fileMetaCache[baseFn] = newEntry;
        state.fileMetaCache[fileKey] = newEntry;
        changed = true;
      }
    }

    // Retroactively reconcile ALL estimated prints against their closest preceding Slicer upload (no day limit)
    for (const list of uploadsByKey.values()) {
      list.sort((a, b) => a.uploadedAtMs - b.uploadedAtMs);
    }

    for (const p of state.prints || []) {
      if (!p || p.entryType === "purge" || p.userEditedPrint || p.exactLayerGcode || p.exactSlicerBreakdown || p.spoolManuallyEdited) continue;
      const pKey = normalizeFileKey(p.filename);
      const candidates = uploadsByKey.get(pKey);
      if (!candidates || candidates.length === 0) continue;
      const pTs = Number(p.timestamp || 0);
      let bestUpload = null;
      for (const u of candidates) {
        if (u.uploadedAtMs > 0 && pTs >= u.uploadedAtMs - 5 * 60 * 1000 && pTs <= u.uploadedAtMs + 72 * 3600 * 1000) {
          if (!bestUpload || u.uploadedAtMs >= bestUpload.uploadedAtMs) {
            bestUpload = u;
          }
        }
      }
      if (!bestUpload) continue;

      const usageRes = buildSpoolUsagesForPrint(
        Number(p.actualGrams || 0),
        null,
        { filamentBreakdown: bestUpload.filamentBreakdown },
        p.filename,
        null,
        Number(p.progressPct || 100)
      );
      if (usageRes.exactSlicerBreakdown) {
        const oldUsages = p.gramsDeducted ? getPrintSpoolUsages(p) : [];
        const baseExactGrams = usageRes.exactTotalGrams > 0 ? usageRes.exactTotalGrams : Number(p.actualGrams || 0);
        const existingPurgeGrams = round2(Number(p.startPurgeGrams || 0));
        const existingPurgeSpoolId = String(p.startPurgeSpoolId || usageRes.spoolId || "");
        const applied = applyStartPurgeToUsageResult(
          usageRes,
          baseExactGrams,
          existingPurgeGrams !== 0 ? { grams: existingPurgeGrams, spoolId: existingPurgeSpoolId } : null
        );
        const nextActual = applied.finalActualGrams;
        const newUsages = applied.spoolUsages || (applied.spoolId && nextActual > 0 ? [{ spoolId: applied.spoolId, grams: nextActual }] : []);
        adjustSpoolsForPrintUsages(state.spools, oldUsages, +1, { respectUserEditedAt: true, printTimestamp: p.timestamp });
        adjustSpoolsForPrintUsages(state.spools, newUsages, -1, { respectUserEditedAt: true, printTimestamp: p.timestamp });
        p.spoolId = applied.spoolId;
        if (applied.spoolUsages) p.spoolUsages = applied.spoolUsages;
        else delete p.spoolUsages;
        p.actualGrams = nextActual;
        p.exactSlicerBreakdown = true;
        p.gramsDeducted = true;
        changed = true;
      }
    }
  } catch {}
  return changed;
}

function getLiveSnapshotForTask(filename, baseFilename, ev = null) {
  const snaps = state.liveSnapshotsByFile || {};
  const cand = (
    snaps[filename] ||
    snaps[baseFilename] ||
    snaps[normalizeFileKey(baseFilename)] ||
    (ev?.file_create_time ? snaps["ctime:" + ev.file_create_time] : null) ||
    null
  );
  if (!cand) return null;
  if (ev && (ev.begin_time || ev.end_time)) {
    const snapLastMs = Number(cand.lastPrintingAt || cand.updatedAt || cand.sessionId || 0);
    const beginMs = Number(ev.begin_time || 0) * 1000;
    const endMs = Number(ev.end_time || 0) * 1000;
    if (snapLastMs > 0) {
      if (beginMs > 0 && snapLastMs < beginMs - 60000) return null;
      if (endMs > 0 && snapLastMs > endMs + 3600 * 1000) return null;
      if (!beginMs && endMs > 0 && snapLastMs < endMs - 6 * 3600 * 1000) return null;
    }
  }
  return cand;
}

function finalizeMatchingSnapshotsForTask(filename, baseFilename, ev = null) {
  const snaps = state.liveSnapshotsByFile || {};
  const targetKey = normalizeFileKey(baseFilename);
  const taskUuid = String(ev?.task_id || "").trim();
  const ctimeKey = ev?.file_create_time ? "ctime:" + ev.file_create_time : "";
  const beginMs = Number(ev?.begin_time || 0) * 1000;
  const endMs = Number(ev?.end_time || 0) * 1000;
  let updated = false;
  for (const [k, s] of Object.entries(snaps)) {
    if (!s || s.finalized) continue;
    const rawKey = k.replace(/::prev:\d+$/, "");
    const snapKeyNorm = normalizeFileKey(String(s.filename || rawKey).split("/").pop().split("\\").pop());
    const matchesKey =
      (taskUuid && s.taskUuid && String(s.taskUuid) === taskUuid) ||
      (ctimeKey && k === ctimeKey) ||
      k === filename ||
      k === baseFilename ||
      rawKey === targetKey ||
      snapKeyNorm === targetKey;
    if (!matchesKey) continue;
    const snapLastMs = Number(s.lastPrintingAt || s.updatedAt || s.sessionId || 0);
    if (snapLastMs > 0 && (beginMs > 0 || endMs > 0) && !(taskUuid && s.taskUuid && String(s.taskUuid) === taskUuid)) {
      if (beginMs > 0 && snapLastMs < beginMs - 60000) continue;
      if (endMs > 0 && snapLastMs > endMs + 3600 * 1000) continue;
      if (!beginMs && endMs > 0 && snapLastMs < endMs - 6 * 3600 * 1000) continue;
    }
    s.finalized = true;
    updated = true;
  }
  return updated;
}

function findCachedFileMeta(filename, baseFilename, ev = null) {
  const cache = state.fileMetaCache || {};
  const direct =
    cache[filename] ||
    cache[normalizeFileKey(filename)] ||
    cache[normalizeFileKey(baseFilename)] ||
    (ev?.file_create_time ? cache["ctime:" + ev.file_create_time] : null);
  if (direct) return direct;

  const targetKey = normalizeFileKey(baseFilename);
  for (const [k, v] of Object.entries(cache)) {
    if (v && (normalizeFileKey(k) === targetKey || normalizeFileKey(v.filename) === targetKey)) {
      return v;
    }
  }
  return null;
}

function parseSlicerTimeSecFromFilename(filename) {
  const match = String(filename || "").match(/_(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?\.gcode$/i);
  if (!match) return 0;
  const d = Number(match[1] || 0);
  const h = Number(match[2] || 0);
  const m = Number(match[3] || 0);
  const s = Number(match[4] || 0);
  const total = d * 86400 + h * 3600 + m * 60 + s;
  return total > 0 ? total : 0;
}

function parseLayerHeightFromFilename(filename) {
  const match = String(filename || "").match(/_(0\.\d+)_(?:\d+h|\d+m|\d+s)/i);
  if (!match) return 0.2;
  const lh = parseFloat(match[1]);
  return lh > 0 && lh <= 1.0 ? lh : 0.2;
}

function estimateFilamentGramsFromDuration(durSec, filename) {
  const sec = Number(durSec || 0);
  if (sec <= 0) return 0;
  const layerHeight = parseLayerHeightFromFilename(filename);
  const layerScale = Math.max(0.3, Math.min(1.5, layerHeight / 0.2));
  return Math.max(0.5, round2(sec * 0.012667 * layerScale));
}

function getPrintSpoolUsages(print) {
  if (!print) return [];
  if (Array.isArray(print.spoolUsages) && print.spoolUsages.length > 0) {
    return print.spoolUsages
      .filter(u => u && u.spoolId && Number(u.grams || 0) > 0)
      .map(u => ({ spoolId: String(u.spoolId), grams: round2(Number(u.grams)) }));
  }
  if (print.spoolId && Number(print.actualGrams || 0) > 0) {
    return [{ spoolId: String(print.spoolId), grams: round2(Number(print.actualGrams)) }];
  }
  return [];
}

function adjustSpoolsForPrintUsages(spools, usages, sign, opts = {}) {
  if (!Array.isArray(spools) || !Array.isArray(usages) || usages.length === 0) return;
  for (const u of usages) {
    if (!u || !u.spoolId || !(Number(u.grams || 0) > 0)) continue;
    const target = spools.find(s => s.id === u.spoolId);
    if (!target) continue;
    if (opts.respectUserEditedAt && opts.printTimestamp && Number(opts.printTimestamp) < Number(target.userEditedAt || 0)) {
      continue;
    }
    target.remainingWeight = Math.max(0, round2(Number(target.remainingWeight || 0) + sign * Number(u.grams)));
  }
}

function mergeSlotDurations(a, b) {
  const out = {};
  for (const src of [a, b]) {
    if (!src || typeof src !== "object") continue;
    for (let s = 1; s <= 4; s++) {
      const k = String(s);
      const val = Number(src[k] || 0);
      if (val > Number(out[k] || 0)) out[k] = val;
    }
  }
  return out;
}

function getDominantSlotFromDurations(slotDurations) {
  if (!slotDurations || typeof slotDurations !== "object") return null;
  let bestSlot = null;
  let bestSec = 0;
  for (let s = 1; s <= 4; s++) {
    const sec = Number(slotDurations[String(s)] || 0);
    if (sec > bestSec) {
      bestSec = sec;
      bestSlot = s;
    }
  }
  return bestSec > 0 ? bestSlot : null;
}

function resolveSlotForPrint(fileMeta, filename, ev = null) {
  const baseFilename = String(filename || "").split("/").pop().split("\\").pop();
  const snap = getLiveSnapshotForTask(filename, baseFilename, ev);

  // 1. Prefer dominant slot actually tracked while printing
  const dominantSlot = getDominantSlotFromDurations(snap?.slotDurations);
  if (dominantSlot >= 1 && dominantSlot <= 4) {
    return dominantSlot;
  }

  // 2. Prefer live active slot captured while printing (always beats colorMap[0])
  if (snap && snap.activeSlot >= 1 && snap.activeSlot <= 4) {
    return Number(snap.activeSlot);
  }

  // 3. Fallback to colorMap from Elegoo Slicer / printer file metadata
  if (fileMeta && fileMeta.colorMap) {
    try {
      const cmap = typeof fileMeta.colorMap === "string" ? JSON.parse(fileMeta.colorMap) : fileMeta.colorMap;
      if (Array.isArray(cmap) && cmap.length > 0) {
        const tRaw = cmap[0].t;
        const tSlot = tRaw !== undefined && Number(tRaw) >= 0 && Number(tRaw) <= 3 ? Number(tRaw) + 1 : null;

        if (cmap[0].color) {
          if (tSlot) {
            const tSpool = state.spools.find(s => Number(s.slot) === tSlot);
            if (tSpool && areColorsEquivalentOnCanvas(tSpool.color, cmap[0].color)) {
              return tSlot;
            }
          }
          const matchByColor = state.spools.find(
            s => s.slot >= 1 && s.slot <= 4 && areColorsEquivalentOnCanvas(s.color, cmap[0].color)
          );
          if (matchByColor) return Number(matchByColor.slot);
        }

        if (tSlot) return tSlot;
      }
    } catch {}
  }

  // 4. Fallback to last active slot
  if (state.lastActiveSlot >= 1 && state.lastActiveSlot <= 4) {
    return Number(state.lastActiveSlot);
  }

  return 1;
}

function buildSpoolUsagesForPrint(totalActualGrams, snap, fileMeta, filename, ev = null, progressPct = 100) {
  const totalGrams = round2(Number(totalActualGrams || 0));

  // Priority #1: Exact per-filament breakdown from Elegoo Slicer start_upload logs (includes flushing volumes)
  const rawBreakdown = Array.isArray(fileMeta?.filamentBreakdown) ? fileMeta.filamentBreakdown : null;
  if (rawBreakdown && rawBreakdown.length > 0) {
    const validEntries = rawBreakdown.filter(e => e && Number(e.slot) >= 1 && Number(e.slot) <= 4 && Number(e.grams) > 0);
    if (validEntries.length > 0) {
      const rawSum = validEntries.reduce((a, e) => a + Number(e.grams), 0);
      const pctNum = Number(progressPct);
      let scale = 1;
      if (Number.isFinite(pctNum) && pctNum > 0 && pctNum < 100) {
        scale = pctNum / 100;
      } else if (totalGrams > 0 && Math.abs(rawSum - totalGrams) > Math.max(0.5, totalGrams * 0.05)) {
        scale = totalGrams / rawSum;
      }
      const bySpool = new Map();
      for (const entry of validEntries) {
        const scaledGrams = round2(Number(entry.grams) * scale);
        if (scaledGrams <= 0) continue;
        const sp = state.spools.find(s => Number(s.slot) === Number(entry.slot)) || state.spools[0];
        if (!sp) continue;
        bySpool.set(sp.id, round2((bySpool.get(sp.id) || 0) + scaledGrams));
      }
      const usages = Array.from(bySpool.entries())
        .map(([spoolId, grams]) => ({ spoolId, grams }))
        .filter(u => u.grams > 0)
        .sort((a, b) => b.grams - a.grams);
      if (usages.length > 0) {
        const exactTotalGrams = round2(usages.reduce((a, u) => a + u.grams, 0));
        return {
          spoolId: usages[0].spoolId,
          spoolUsages: usages.length > 1 ? usages : undefined,
          exactTotalGrams,
          exactSlicerBreakdown: true
        };
      }
    }
  }

  // Priority #2: Proportional split by tracked slotDurations during printing
  const rawDurs = snap?.slotDurations && typeof snap.slotDurations === "object" ? snap.slotDurations : null;
  if (rawDurs && totalGrams > 0) {
    let entries = [];
    for (let s = 1; s <= 4; s++) {
      const sec = Number(rawDurs[String(s)] || 0);
      if (sec > 0) entries.push([s, sec]);
    }
    if (entries.length >= 2) {
      const sumAll = entries.reduce((acc, [, sec]) => acc + sec, 0);
      entries = entries.filter(([, sec]) => !(sec < 20 && sec / sumAll < 0.01));
    }
    if (entries.length >= 2) {
      const totalSec = entries.reduce((acc, [, sec]) => acc + sec, 0);
      const rawAlloc = entries.map(([slotNum, sec]) => ({
        slotNum,
        grams: round2((totalGrams * sec) / totalSec)
      }));
      const allocSum = round2(rawAlloc.reduce((a, x) => a + x.grams, 0));
      const diff = round2(totalGrams - allocSum);
      if (diff !== 0) {
        let largest = rawAlloc[0];
        for (const item of rawAlloc) {
          if (item.grams > largest.grams) largest = item;
        }
        largest.grams = Math.max(0, round2(largest.grams + diff));
      }
      const bySpool = new Map();
      for (const item of rawAlloc) {
        if (item.grams <= 0) continue;
        const sp = state.spools.find(s => Number(s.slot) === item.slotNum) || state.spools[0];
        if (!sp) continue;
        bySpool.set(sp.id, round2((bySpool.get(sp.id) || 0) + item.grams));
      }
      const usages = Array.from(bySpool.entries())
        .map(([spoolId, grams]) => ({ spoolId, grams }))
        .filter(u => u.grams > 0)
        .sort((a, b) => b.grams - a.grams);
      if (usages.length >= 2) {
        return { spoolId: usages[0].spoolId, spoolUsages: usages };
      }
    }
  }
  const slotUsed = resolveSlotForPrint(fileMeta, filename, ev) || snap?.activeSlot || 1;
  const targetSpool = state.spools.find(s => Number(s.slot) === Number(slotUsed)) || state.spools[0];
  return { spoolId: targetSpool ? targetSpool.id : "", spoolUsages: undefined };
}

function reconcileExistingPrintsAndSpools() {
  let changed = false;
  const manualDeleted = new Set((state.manuallyDeletedTaskIds || []).map(String));
  const defaultIgnored = new Set(DEFAULT_IGNORED_OLD_TASK_IDS);

  if (Array.isArray(state.ignoredCloudTaskIds)) {
    const cleanedIgnored = state.ignoredCloudTaskIds.filter(id => {
      const sid = String(id);
      return defaultIgnored.has(sid) || manualDeleted.has(sid);
    });
    if (cleanedIgnored.length !== state.ignoredCloudTaskIds.length) {
      state.ignoredCloudTaskIds = cleanedIgnored;
      changed = true;
    }
  }

  // Self-heal snapshot prints falsely marked Completed (100%) when live snapshot proved significant remaining time
  const snapValues = Object.values(state.liveSnapshotsByFile || {});
  for (const p of state.prints || []) {
    if (!p || p.entryType === "purge" || p.userEditedPrint || !String(p.cloudTaskId || "").startsWith("snap:") || Number(p.status) !== 1) continue;
    const matchedSnap = snapValues.find(s => s && typeof s === "object" && (
      (p.taskUuid && s.taskUuid && s.taskUuid === p.taskUuid) ||
      (s.sessionId && String(p.cloudTaskId).endsWith(":" + s.sessionId))
    ));
    if (!matchedSnap || matchedSnap.reachedComplete) continue;
    const snapIdleGap = Number(matchedSnap.firstIdleAt || 0) > Number(matchedSnap.lastPrintingAt || 0)
      ? Math.round((Number(matchedSnap.firstIdleAt) - Number(matchedSnap.lastPrintingAt)) / 1000)
      : 60;
    const snapProg = Number(matchedSnap.progress || 0);
    if (Number(matchedSnap.lastRemainingSec || 0) > Math.max(180, snapIdleGap + 120) && snapProg > 0 && snapProg < 95) {
      const newPct = Math.round(snapProg);
      const fm = findCachedFileMeta(p.filename, p.filename, null);
      const baseGrams = Number(fm?.totalFilamentUsed ?? p.totalEstimatedGrams ?? p.actualGrams ?? 0);
      const newPrintGrams = round2((baseGrams * newPct) / 100);
      const purgeGrams = round2(Number(p.startPurgeGrams || 0));
      const purgeSpoolId = String(p.startPurgeSpoolId || p.spoolId || "");
      const prevActual = Number(p.actualGrams || 0);
      const prevPrintGrams = Math.max(0, round2(prevActual - purgeGrams));
      const oldUsages = p.gramsDeducted ? getPrintSpoolUsages(p) : [];
      const newActual = Math.max(0.1, round2(newPrintGrams + purgeGrams));
      const refund = round2(prevActual - newActual);
      p.status = 3;
      p.progressPct = newPct;
      if (Array.isArray(p.spoolUsages) && p.spoolUsages.length > 0 && prevPrintGrams > 0) {
        const baseScaled = p.spoolUsages.map(u => {
          const baseU = u.spoolId === purgeSpoolId ? Math.max(0, Number(u.grams || 0) - purgeGrams) : Number(u.grams || 0);
          return {
            spoolId: u.spoolId,
            grams: round2((baseU * newPrintGrams) / prevPrintGrams)
          };
        });
        const sumScaled = round2(baseScaled.reduce((a, x) => a + x.grams, 0));
        const diffScaled = round2(newPrintGrams - sumScaled);
        if (diffScaled !== 0 && baseScaled[0]) {
          baseScaled[0].grams = Math.max(0, round2(baseScaled[0].grams + diffScaled));
        }
        const applied = applyStartPurgeToUsageResult(
          { spoolId: baseScaled[0]?.spoolId || p.spoolId, spoolUsages: baseScaled.filter(u => u.grams > 0) },
          newPrintGrams,
          purgeGrams !== 0 ? { grams: purgeGrams, spoolId: purgeSpoolId } : null
        );
        p.actualGrams = applied.finalActualGrams;
        p.spoolId = applied.spoolId;
        if (applied.spoolUsages) p.spoolUsages = applied.spoolUsages;
        else delete p.spoolUsages;
      } else {
        p.actualGrams = newActual;
      }
      if (p.gramsDeducted && refund > 0) {
        adjustSpoolsForPrintUsages(state.spools, oldUsages, +1);
        adjustSpoolsForPrintUsages(state.spools, getPrintSpoolUsages(p), -1);
      }
      changed = true;
    }
  }

  for (const p of state.prints || []) {
    if (!p || p.entryType === "purge" || p.gramsDeducted) continue;

    const fileMeta = (!p.spoolManuallyEdited || Number(p.actualGrams || 0) <= 0)
      ? findCachedFileMeta(p.filename, p.filename, null)
      : null;

    if (Number(p.actualGrams || 0) <= 0) {
      let recoveredGrams = 0;
      const metaGrams = Number(fileMeta?.totalFilamentUsed ?? fileMeta?.totalFilamentUsedGrams ?? 0);
      if (metaGrams > 0) {
        recoveredGrams = round2(metaGrams);
      } else {
        const durSec = parseSlicerTimeSecFromFilename(p.filename) || Number(p.duration || 0);
        if (durSec > 0) {
          recoveredGrams = round2(estimateFilamentGramsFromDuration(durSec, p.filename));
        }
      }
      if (recoveredGrams > 0) {
        p.totalEstimatedGrams = recoveredGrams;
        p.actualGrams = recoveredGrams;
        changed = true;
      }
    }

    if (!p.spoolManuallyEdited && p.cloudTaskId && !String(p.cloudTaskId).startsWith("manual-")) {
      if (fileMeta) {
        const resolvedSlot = resolveSlotForPrint(fileMeta, p.filename, null);
        const resolvedSpool = state.spools.find(s => Number(s.slot) === Number(resolvedSlot));
        if (resolvedSpool && resolvedSpool.id !== p.spoolId) {
          p.spoolId = resolvedSpool.id;
          changed = true;
        }
      }
    }

    const usagesToDeduct = getPrintSpoolUsages(p);
    if (usagesToDeduct.length > 0) {
      adjustSpoolsForPrintUsages(state.spools, usagesToDeduct, -1);
      p.gramsDeducted = true;
      changed = true;
    } else {
      const spool = state.spools.find(s => s.id === p.spoolId) || state.spools[0];
      if (spool) {
        p.gramsDeducted = true;
        changed = true;
      }
    }
  }

  // Self-heal single-color stopped prints where syncSlicerUploadsIntoFileMetaCache overwrote exactLayerGcode with linear progressPct%
  for (const p of state.prints || []) {
    if (
      !p || p.entryType === "purge" || p.userEditedPrint || p.spoolManuallyEdited ||
      !p.exactLayerGcode || !p.exactSlicerBreakdown || Array.isArray(p.spoolUsages) ||
      Number(p.status) === 1 || !(Number(p.stoppedLayer || 0) > 0) || !(Number(p.totalEstimatedGrams || 0) > 0)
    ) continue;
    const purgeG = round2(Number(p.startPurgeGrams || 0));
    const naiveTotal = round2(round2((Number(p.totalEstimatedGrams) * Number(p.progressPct || 0)) / 100) + purgeG);
    if (Math.abs(Number(p.actualGrams || 0) - naiveTotal) > 0.15) continue;
    const lm = lookupExactLayerGrams(p.filename, Number(p.stoppedLayer), Number(p.totalLayers || 0), Number(p.totalEstimatedGrams), null);
    if (!lm || !(lm.exactGrams > 0)) continue;
    let baseExact = lm.exactGrams;
    if (typeof p.stoppedLayerFrac === "number" && p.stoppedLayerFrac >= 0 && p.stoppedLayerFrac < 1) {
      const prevLm = Number(p.stoppedLayer) > 1
        ? lookupExactLayerGrams(p.filename, Number(p.stoppedLayer) - 1, Number(p.totalLayers || 0), Number(p.totalEstimatedGrams), null)
        : null;
      const prevG = prevLm ? prevLm.exactGrams : 0;
      baseExact = round2(prevG + (lm.exactGrams - prevG) * p.stoppedLayerFrac);
    }
    const expectedTotal = Math.max(0.1, round2(baseExact + purgeG));
    if (Math.abs(Number(p.actualGrams || 0) - expectedTotal) >= 0.25) {
      const oldUsages = p.gramsDeducted ? getPrintSpoolUsages(p) : [];
      p.actualGrams = expectedTotal;
      delete p.exactSlicerBreakdown;
      if (p.gramsDeducted) {
        adjustSpoolsForPrintUsages(state.spools, oldUsages, +1);
        adjustSpoolsForPrintUsages(state.spools, getPrintSpoolUsages(p), -1);
      }
      changed = true;
    }
  }

  return changed;
}

function markSnapshotsFinalized(snaps, keys) {
  let updated = false;
  for (const k of keys) {
    if (snaps[k] && !snaps[k].finalized) {
      snaps[k].finalized = true;
      updated = true;
    }
  }
  return updated;
}

async function recoverMissingPrintsFromSnapshots(sn, nowMs = Date.now()) {
  const snaps = state.liveSnapshotsByFile || {};
  const cache = state.fileMetaCache || {};
  const manualDeleted = new Set((state.manuallyDeletedTaskIds || []).map(String));
  const ignoredSet = new Set((state.ignoredCloudTaskIds || []).map(String));
  const activeInfo = state._currentActivePrint || {};
  const maxPrintTs = Math.max(0, ...(state.prints || []).filter(p => p && p.entryType !== "purge").map(p => Number(p?.timestamp || 0)));

  const groups = new Map();
  let snapshotsUpdated = false;
  for (const [snapKey, snap] of Object.entries(snaps)) {
    if (!snap || typeof snap !== "object") continue;

    let resolvedFn = snap.filename || "";
    let ctimeSec = String(snap.fileCreateTime || "");
    if (snapKey.startsWith("ctime:")) {
      ctimeSec = snapKey.slice(6);
      const cm = cache[snapKey] || cache[snapKey + "000"];
      if (snap.filename && cm?.filename && normalizeFileKey(snap.filename) !== normalizeFileKey(cm.filename)) {
        if (!snap.finalized) {
          snap.finalized = true;
          snapshotsUpdated = true;
        }
        continue;
      }
      if (!resolvedFn && cm && cm.filename) resolvedFn = cm.filename;
    } else if (!resolvedFn) {
      resolvedFn = snapKey.replace(/::prev:\d+$/, "");
    }
    if (!resolvedFn) continue;

    const baseFilename = String(resolvedFn).split("/").pop().split("\\").pop();
    const fileKey = normalizeFileKey(baseFilename);
    if (!fileKey) continue;

    const fileMeta = findCachedFileMeta(resolvedFn, baseFilename, ctimeSec ? { file_create_time: ctimeSec } : null);
    if (!ctimeSec && fileMeta?.createTime) {
      ctimeSec = String(Math.floor(Number(fileMeta.createTime) / 1000));
    }

    const sessionTag = snap.sessionId ? String(snap.sessionId) : "legacy";
    const groupKey = `${fileKey}::${sessionTag}`;
    let g = groups.get(groupKey);
    if (!g) {
      g = {
        fileKey,
        baseFilename,
        resolvedFn,
        fileCreateTimeSec: ctimeSec,
        fileMeta,
        keys: [],
        sessionId: Number(snap.sessionId || 0),
        startedAtMs: 0,
        taskUuid: "",
        progress: 0,
        currentLayer: 0,
        totalLayer: 0,
        layerEnteredAtLayer: 0,
        layerEnteredAtDurSec: 0,
        prevLayerLastDurSec: 0,
        layerObservedCount: 0,
        printDuration: 0,
        totalDuration: 0,
        lastRemainingSec: 0,
        wasPaused: false,
        initialSlot: null,
        prePrintTraySlot: undefined,
        initialTrayReloaded: undefined,
        activeSlot: null,
        slotDurations: {},
        lastActiveMs: 0,
        firstIdleAt: 0,
        reachedComplete: false,
        reachedStopped: false,
        finalized: false
      };
      groups.set(groupKey, g);
    }

    g.keys.push(snapKey);
    if (!g.fileCreateTimeSec && ctimeSec) g.fileCreateTimeSec = ctimeSec;
    if (!g.fileMeta && fileMeta) g.fileMeta = fileMeta;
    const sStart = Number(snap.startedAtMs || snap.sessionId || 0);
    if (sStart > 0) g.startedAtMs = g.startedAtMs ? Math.min(g.startedAtMs, sStart) : sStart;
    if (!g.taskUuid && snap.taskUuid) g.taskUuid = String(snap.taskUuid);
    g.progress = Math.max(g.progress, Number(snap.progress || 0));
    const snapCurL = Number(snap.currentLayer || 0);
    if (snapCurL > g.currentLayer) {
      g.layerEnteredAtLayer = Number(snap.layerEnteredAtLayer || 0);
      g.layerEnteredAtDurSec = Number(snap.layerEnteredAtDurSec || 0);
      g.prevLayerLastDurSec = Number(snap.prevLayerLastDurSec || 0);
      g.layerObservedCount = Number(snap.layerObservedCount || 0);
    } else if (snapCurL > 0 && snapCurL === g.currentLayer && Number(snap.layerEnteredAtLayer || 0) === snapCurL) {
      if (!g.layerEnteredAtLayer || (Number(snap.layerEnteredAtDurSec || 0) > 0 && (!g.layerEnteredAtDurSec || Number(snap.layerEnteredAtDurSec) < g.layerEnteredAtDurSec))) {
        g.layerEnteredAtLayer = Number(snap.layerEnteredAtLayer);
        g.layerEnteredAtDurSec = Number(snap.layerEnteredAtDurSec || 0);
      }
      if (!g.prevLayerLastDurSec && Number(snap.prevLayerLastDurSec || 0) > 0) {
        g.prevLayerLastDurSec = Number(snap.prevLayerLastDurSec);
      }
      g.layerObservedCount = Math.max(g.layerObservedCount, Number(snap.layerObservedCount || 0));
    }
    g.currentLayer = Math.max(g.currentLayer, snapCurL);
    g.totalLayer = Math.max(g.totalLayer, Number(snap.totalLayer || 0));
    g.printDuration = Math.max(g.printDuration, Number(snap.printDuration || 0));
    g.totalDuration = Math.max(g.totalDuration, Number(snap.totalDuration || 0));
    const remSec = Number(snap.lastRemainingSec || 0);
    if (remSec > 0) g.lastRemainingSec = g.lastRemainingSec ? Math.min(g.lastRemainingSec, remSec) : remSec;
    if (snap.wasPaused) g.wasPaused = true;
    if (!g.initialSlot && snap.initialSlot >= 1 && snap.initialSlot <= 4) g.initialSlot = Number(snap.initialSlot);
    if (snap.prePrintTraySlot === -1) {
      g.prePrintTraySlot = -1;
    } else if (g.prePrintTraySlot === undefined && snap.prePrintTraySlot !== undefined) {
      g.prePrintTraySlot = snap.prePrintTraySlot;
    }
    if (snap.initialTrayReloaded === true) {
      g.initialTrayReloaded = true;
    } else if (g.initialTrayReloaded === undefined && snap.initialTrayReloaded === false) {
      g.initialTrayReloaded = false;
    }
    if (!g.activeSlot && snap.activeSlot >= 1 && snap.activeSlot <= 4) g.activeSlot = Number(snap.activeSlot);
    g.slotDurations = mergeSlotDurations(g.slotDurations, snap.slotDurations);
    g.lastActiveMs = Math.max(g.lastActiveMs, Number(snap.lastPrintingAt || snap.updatedAt || 0));
    g.firstIdleAt = Math.max(g.firstIdleAt, Number(snap.firstIdleAt || 0));
    if (snap.reachedComplete) g.reachedComplete = true;
    if (snap.reachedStopped) g.reachedStopped = true;
    if (snap.finalized) g.finalized = true;
  }

  let recoveredCount = 0;

  for (const g of groups.values()) {
    if (g.finalized) {
      if (markSnapshotsFinalized(snaps, g.keys)) snapshotsUpdated = true;
      continue;
    }

    const isSameActivePrint = activeInfo.isActivelyPrinting && (
      (activeInfo.taskUuid && g.taskUuid)
        ? activeInfo.taskUuid === g.taskUuid
        : (
            (!activeInfo.sessionId || !g.sessionId || Number(activeInfo.sessionId) === Number(g.sessionId)) && (
              (activeInfo.baseFilename && normalizeFileKey(activeInfo.baseFilename) === g.fileKey) ||
              (g.fileCreateTimeSec && activeInfo.fileCreateTime === g.fileCreateTimeSec)
            )
          )
    );
    if (isSameActivePrint) continue;

    const elapsedSinceActive = nowMs - g.lastActiveMs;
    const supersededByNewerActivity = Boolean(activeInfo.isActivelyPrinting) || maxPrintTs > g.lastActiveMs + 5000;
    if (!supersededByNewerActivity && elapsedSinceActive < 70000) {
      continue;
    }

    // Cancelled immediately or during pre-heating / homing / bed-leveling / first purge before real extrusion
    if (!g.reachedComplete && g.currentLayer < 2 && g.progress < 2) {
      if (markSnapshotsFinalized(snaps, g.keys)) snapshotsUpdated = true;
      continue;
    }

    const sessionStamp = g.sessionId || g.fileCreateTimeSec || Math.floor((g.lastActiveMs || nowMs) / 1000);
    const syntheticTaskId = `snap:${g.fileKey}:${sessionStamp}`;

    if (manualDeleted.has(syntheticTaskId) || ignoredSet.has(syntheticTaskId)) {
      if (markSnapshotsFinalized(snaps, g.keys)) snapshotsUpdated = true;
      continue;
    }

    const sessionStartAnchor = g.startedAtMs || g.sessionId || 0;
    const alreadyRecorded = (state.prints || []).some(p => {
      if (!p || p.entryType === "purge") return false;
      if (p.cloudTaskId === syntheticTaskId || p.snapshotTaskId === syntheticTaskId) return true;
      if (g.taskUuid && p.taskUuid && p.taskUuid === g.taskUuid) return true;
      if (g.taskUuid && p.taskUuid && p.taskUuid !== g.taskUuid) return false;
      if (normalizeFileKey(p.filename) !== g.fileKey) return false;
      if (!sessionStartAnchor) return true;
      const pTs = Number(p.timestamp || 0);
      return pTs >= sessionStartAnchor - 15000 && Math.abs(pTs - g.lastActiveMs) <= 2 * 3600 * 1000;
    });

    if (alreadyRecorded) {
      if (markSnapshotsFinalized(snaps, g.keys)) snapshotsUpdated = true;
      continue;
    }

    let fileMeta = g.fileMeta;
    if (!fileMeta && sn && typeof cloudProxyRequest === "function") {
      try {
        const singleFileResp = await cloudProxyRequest(
          `/api/v1/device-management-server/local-file/filename?serialNo=${encodeURIComponent(sn)}&filename=${encodeURIComponent(g.baseFilename)}`,
          "GET"
        );
        if (singleFileResp && singleFileResp.data && singleFileResp.data.filename) {
          cachePrinterFileMeta(singleFileResp.data);
          fileMeta = findCachedFileMeta(g.resolvedFn, g.baseFilename, null);
          snapshotsUpdated = true;
        }
      } catch {}
    }

    let isEstimatedFromTime = false;
    let totalFilamentUsedGrams = Number(fileMeta?.totalFilamentUsed ?? fileMeta?.totalFilamentUsedGrams ?? 0);
    if (totalFilamentUsedGrams <= 0) {
      const lenMm = Number(fileMeta?.totalFilamentUsedLength ?? 0);
      if (lenMm > 0) totalFilamentUsedGrams = round2((lenMm / 1000) * 2.98);
    }
    if (totalFilamentUsedGrams <= 0) {
      const slicerSec = parseSlicerTimeSecFromFilename(g.baseFilename);
      const estSec = slicerSec || g.printDuration;
      if (estSec > 0) {
        totalFilamentUsedGrams = estimateFilamentGramsFromDuration(estSec, g.baseFilename);
        isEstimatedFromTime = true;
      }
    }
    if (totalFilamentUsedGrams <= 0) continue;

    const effectiveTotalLayer = g.totalLayer || Number(fileMeta?.layer || 0);
    const estPrintSec = Number(fileMeta?.printTime || g.totalDuration || parseSlicerTimeSecFromFilename(g.baseFilename) || 0);
    const startMs = g.startedAtMs || g.sessionId || g.lastActiveMs;
    const endMs = g.firstIdleAt && g.firstIdleAt >= g.lastActiveMs
      ? g.firstIdleAt
      : (g.lastActiveMs + Math.min(65000, Math.max(0, nowMs - g.lastActiveMs)));
    const wallDurationSec = startMs > 0 && endMs > startMs ? Math.round((endMs - startMs) / 1000) : 0;

    const idleGapSec = endMs > g.lastActiveMs ? Math.round((endMs - g.lastActiveMs) / 1000) : 60;
    const remainingLayers = (effectiveTotalLayer > 0 && g.currentLayer > 0)
      ? Math.max(0, effectiveTotalLayer - g.currentLayer)
      : -1;
    const remContradictsComplete = g.lastRemainingSec > 0 && g.lastRemainingSec > Math.max(180, idleGapSec + 120);
    const wallLooksComplete = estPrintSec > 0 && !g.wasPaused && !remContradictsComplete && wallDurationSec >= estPrintSec * 0.94;
    const layersContradictComplete = effectiveTotalLayer >= 10 && g.currentLayer > 0 &&
      remainingLayers > Math.max(4, Math.ceil(effectiveTotalLayer * 0.05)) &&
      !(g.lastRemainingSec > 0 && g.lastRemainingSec <= idleGapSec + 90) &&
      g.progress < 97 &&
      !wallLooksComplete;
    const cannotBeComplete = Boolean(g.reachedStopped || remContradictsComplete || layersContradictComplete);

    const isComplete = g.reachedComplete || (
      !cannotBeComplete && (
        g.progress >= 95 ||
        (effectiveTotalLayer > 0 && g.currentLayer >= Math.max(2, effectiveTotalLayer - 2)) ||
        (g.lastRemainingSec > 0 && g.lastRemainingSec <= Math.max(90, idleGapSec + 45) && g.progress >= 85) ||
        (wallLooksComplete && g.progress >= 80) ||
        (estPrintSec > 0 && estPrintSec <= 360 && g.progress >= 70 && (
          g.printDuration + Math.min(90, idleGapSec + 15) >= estPrintSec * 0.90 ||
          wallLooksComplete
        ))
      )
    );

    const taskStatus = isComplete ? 1 : 3;
    const stoppedLayer = !isComplete && g.currentLayer > 0 ? Math.round(g.currentLayer) : 0;
    const knownTotalLayers = effectiveTotalLayer > 0 ? Math.round(effectiveTotalLayer) : 0;
    let progressPct = 100;
    if (!isComplete) {
      if (g.progress > 0 && g.progress < 100) {
        progressPct = Math.round(g.progress);
      } else if (effectiveTotalLayer > 0 && g.currentLayer > 0) {
        progressPct = Math.max(1, Math.min(99, Math.round((g.currentLayer / effectiveTotalLayer) * 100)));
      } else if (estPrintSec > 0 && g.printDuration > 240) {
        progressPct = Math.max(1, Math.min(99, Math.round(((g.printDuration - 240) / estPrintSec) * 100)));
      } else {
        if (markSnapshotsFinalized(snaps, g.keys)) snapshotsUpdated = true;
        continue;
      }
    }

    const timingHint = {
      printDuration: g.printDuration,
      layerEnteredAtLayer: g.layerEnteredAtLayer,
      layerEnteredAtDurSec: g.layerEnteredAtDurSec,
      prevLayerLastDurSec: g.prevLayerLastDurSec,
      layerObservedCount: g.layerObservedCount,
      progress: g.progress,
      lastPrintingAt: g.lastActiveMs,
      endTimeMs: endMs,
      wasPaused: g.wasPaused
    };
    const layerMatch = taskStatus !== 1 && stoppedLayer > 0
      ? lookupExactLayerGrams(g.baseFilename, stoppedLayer, knownTotalLayers, totalFilamentUsedGrams, fileMeta, timingHint)
      : null;
    const actualGrams = layerMatch ? layerMatch.exactGrams : round2((totalFilamentUsedGrams * progressPct) / 100);
    const evHint = g.fileCreateTimeSec ? { file_create_time: g.fileCreateTimeSec } : null;
    const printEndTs = endMs || g.lastActiveMs || nowMs;
    const snapHint = {
      initialSlot: g.initialSlot,
      activeSlot: g.activeSlot,
      slotDurations: g.slotDurations,
      startedAtMs: g.startedAtMs || undefined,
      ...(g.prePrintTraySlot !== undefined ? { prePrintTraySlot: g.prePrintTraySlot } : {}),
      ...(g.initialTrayReloaded !== undefined ? { initialTrayReloaded: g.initialTrayReloaded } : {})
    };
    const usageRes = layerMatch?.spoolUsages
      ? { spoolId: layerMatch.spoolUsages[0].spoolId, spoolUsages: layerMatch.spoolUsages, exactSlicerBreakdown: true, exactTotalGrams: layerMatch.exactGrams }
      : buildSpoolUsagesForPrint(
          actualGrams,
          snapHint,
          fileMeta,
          g.baseFilename,
          evHint,
          progressPct
        );
    if (layerMatch && !layerMatch.spoolUsages && usageRes) {
      if (Array.isArray(usageRes.spoolUsages) && usageRes.spoolUsages.length > 1) {
        const uSum = usageRes.spoolUsages.reduce((a, u) => a + Number(u.grams || 0), 0);
        if (uSum > 0) {
          usageRes.spoolUsages = usageRes.spoolUsages.map(u => ({
            spoolId: u.spoolId,
            grams: round2((Number(u.grams || 0) * layerMatch.exactGrams) / uSum)
          }));
          const diff = round2(layerMatch.exactGrams - usageRes.spoolUsages.reduce((a, u) => a + u.grams, 0));
          if (diff !== 0 && usageRes.spoolUsages[0]) {
            usageRes.spoolUsages[0].grams = Math.max(0, round2(usageRes.spoolUsages[0].grams + diff));
          }
          usageRes.exactTotalGrams = layerMatch.exactGrams;
        }
      }
      usageRes.exactSlicerBreakdown = false;
    }
    const baseFinalGrams = layerMatch
      ? layerMatch.exactGrams
      : (usageRes.exactSlicerBreakdown && usageRes.exactTotalGrams > 0
          ? usageRes.exactTotalGrams
          : actualGrams);
    const purgeInfo = resolveStartPurgeForNewPrint(usageRes, snapHint, fileMeta, printEndTs);
    const applied = applyStartPurgeToUsageResult(usageRes, baseFinalGrams, purgeInfo);
    const finalActualGrams = applied.finalActualGrams;
    const spoolId = applied.spoolId;
    const lastSlot = resolveLastSlotFromUsage(applied, snapHint);
    const usagesToDeduct = applied.spoolUsages || (spoolId && finalActualGrams > 0 ? [{ spoolId, grams: finalActualGrams }] : []);
    if (usagesToDeduct.length > 0) {
      adjustSpoolsForPrintUsages(state.spools, usagesToDeduct, -1);
    }

    state.prints.unshift({
      id: "print-" + nowMs + "-" + Math.random().toString(36).slice(2, 6),
      cloudTaskId: syntheticTaskId,
      snapshotTaskId: syntheticTaskId,
      taskUuid: g.taskUuid || undefined,
      filename: g.baseFilename,
      status: taskStatus,
      spoolId,
      ...(lastSlot ? { lastSlot } : {}),
      ...(applied.spoolUsages ? { spoolUsages: applied.spoolUsages } : {}),
      ...(usageRes.exactSlicerBreakdown ? { exactSlicerBreakdown: true } : {}),
      ...(stoppedLayer > 0 ? { stoppedLayer } : {}),
      ...(knownTotalLayers > 0 ? { totalLayers: knownTotalLayers } : {}),
      ...(layerMatch ? { exactLayerGcode: true } : {}),
      ...(layerMatch && typeof layerMatch.layerFrac === "number" ? { stoppedLayerFrac: layerMatch.layerFrac } : {}),
      ...(applied.startPurgeGrams !== 0 ? { startPurgeGrams: applied.startPurgeGrams, startPurgeSpoolId: applied.startPurgeSpoolId } : {}),
      totalEstimatedGrams: round2(totalFilamentUsedGrams),
      progressPct,
      actualGrams: finalActualGrams,
      gramsDeducted: true,
      estimatedFromTime: isEstimatedFromTime,
      timestamp: printEndTs
    });

    markSnapshotsFinalized(snaps, g.keys);
    recoveredCount++;
    snapshotsUpdated = true;
  }

  return { recoveredCount, snapshotsUpdated };
}

function recoverMissedPrintsFromFileCache(nowMs = Date.now()) {
  const activePrintInfo = state._currentActivePrint || {};
  let baselineUpdated = false;

  if (!state.fileRecoveryBaselineMs || Number(state.fileRecoveryBaselineMs) <= 0) {
    const hasHistory =
      (Array.isArray(state.prints) && state.prints.length > 0) ||
      Object.keys(state.liveSnapshotsByFile || {}).length > 0;
    if (hasHistory) {
      const spoolTimes = (state.spools || []).map(s => Number(s?.createdAt || 0)).filter(t => t > 0);
      const minSpoolCreated = spoolTimes.length > 0 ? Math.min(...spoolTimes) : 0;
      state.fileRecoveryBaselineMs = Math.max(minSpoolCreated, nowMs - 7 * 86400 * 1000);
    } else {
      state.fileRecoveryBaselineMs = nowMs;
    }
    baselineUpdated = true;
  }

  const baselineMs = Number(state.fileRecoveryBaselineMs || 0);
  const manualDeleted = new Set((state.manuallyDeletedTaskIds || []).map(String));
  const ignoredSet = new Set((state.ignoredCloudTaskIds || []).map(String));

  const uniqueMap = new Map();
  for (const entry of Object.values(state.fileMetaCache || {})) {
    if (!entry || !entry.filename) continue;
    const baseFilename = String(entry.filename).split("/").pop().split("\\").pop();
    const fileKey = normalizeFileKey(baseFilename);
    if (!fileKey) continue;
    const rawCt = Number(entry.createTime || 0);
    const createTimeMs = rawCt > 1e12 ? rawCt : (rawCt > 1e9 ? rawCt * 1000 : 0);
    if (createTimeMs <= 0) continue;
    const createTimeSec = Math.floor(createTimeMs / 1000);
    const dedupKey = `${fileKey}::${createTimeSec}`;
    if (!uniqueMap.has(dedupKey)) {
      uniqueMap.set(dedupKey, { entry, baseFilename, fileKey, createTimeMs, createTimeSec });
    }
  }

  const candidates = Array.from(uniqueMap.values()).sort((a, b) => a.createTimeMs - b.createTimeMs);
  if (candidates.length === 0) return { recoveredCount: 0, baselineUpdated };

  const allStartTimestamps = [];
  for (const c of candidates) allStartTimestamps.push(c.createTimeMs);
  for (const s of Object.values(state.liveSnapshotsByFile || {})) {
    if (!s || typeof s !== "object") continue;
    const st = Number(s.startedAtMs || s.sessionId || 0);
    if (st > 0) allStartTimestamps.push(st);
  }
  for (const p of state.prints || []) {
    if (!p || p.entryType === "purge") continue;
    const fm = findCachedFileMeta(p.filename, p.filename, null);
    const estSec = Number(fm?.printTime || parseSlicerTimeSecFromFilename(p.filename) || 0);
    const st = Number(p.timestamp || 0) - estSec * 1000;
    if (st > 0) allStartTimestamps.push(st);
  }

  const snapEntries = Object.entries(state.liveSnapshotsByFile || {});
  let recoveredCount = 0;

  for (const cand of candidates) {
    if (cand.createTimeMs <= baselineMs) continue;

    const syntheticTaskId = `file:${cand.fileKey}:${cand.createTimeSec}`;
    if (manualDeleted.has(syntheticTaskId) || ignoredSet.has(syntheticTaskId)) continue;

    const isSameActivePrint = activePrintInfo.isActivelyPrinting && (
      (activePrintInfo.baseFilename && normalizeFileKey(activePrintInfo.baseFilename) === cand.fileKey) ||
      (activePrintInfo.fileCreateTime && String(activePrintInfo.fileCreateTime) === String(cand.createTimeSec))
    );
    if (isSameActivePrint) continue;

    const estPrintSec = Number(cand.entry.printTime || parseSlicerTimeSecFromFilename(cand.baseFilename) || 0);
    if (nowMs < cand.createTimeMs + Math.max(180, estPrintSec) * 1000 + 180000) continue;

    const hasMatchingSnap = snapEntries.some(([k, s]) => {
      if (!s || typeof s !== "object") return false;
      if (String(s.fileCreateTime || "") === String(cand.createTimeSec)) return true;
      if (k === `ctime:${cand.createTimeSec}` || k === `ctime:${cand.createTimeMs}`) return true;
      const rawKey = k.replace(/::prev:\d+$/, "");
      const snapFileKey = normalizeFileKey(String(s.filename || rawKey).split("/").pop().split("\\").pop());
      if (snapFileKey !== cand.fileKey) return false;
      const snapTs = Number(s.startedAtMs || s.sessionId || s.lastPrintingAt || s.updatedAt || 0);
      if (snapTs <= 0) return false;
      const windowEnd = cand.createTimeMs + Math.max(estPrintSec * 2500, 4 * 3600 * 1000);
      return snapTs >= cand.createTimeMs - 120000 && snapTs <= windowEnd;
    });
    if (hasMatchingSnap) continue;

    const hasMatchingPrint = (state.prints || []).some(p => {
      if (!p || p.entryType === "purge") return false;
      if (p.cloudTaskId === syntheticTaskId || p.snapshotTaskId === syntheticTaskId) return true;
      if (normalizeFileKey(p.filename) !== cand.fileKey) return false;
      const pTs = Number(p.timestamp || 0);
      const windowEnd = cand.createTimeMs + Math.max(estPrintSec * 2500, 6 * 3600 * 1000);
      return pTs >= cand.createTimeMs - 120000 && pTs <= windowEnd;
    });
    if (hasMatchingPrint) continue;

    let nextStartMs = Infinity;
    for (const t of allStartTimestamps) {
      if (t > cand.createTimeMs + 5000 && t < nextStartMs) nextStartMs = t;
    }
    const gapSec = Number.isFinite(nextStartMs) ? Math.round((nextStartMs - cand.createTimeMs) / 1000) : Infinity;
    const preheatCutoffSec = estPrintSec > 0
      ? Math.min(240, Math.max(90, Math.round(estPrintSec * 0.25)))
      : 240;

    if (gapSec <= preheatCutoffSec + 60) continue;

    let taskStatus = 1;
    let progressPct = 100;
    let endMs = Math.min(nowMs - 60000, cand.createTimeMs + (estPrintSec > 0 ? (estPrintSec + 180) * 1000 : 600000));
    if (estPrintSec > 0 && gapSec < estPrintSec * 0.90) {
      taskStatus = 3;
      progressPct = Math.max(1, Math.min(99, Math.round(((gapSec - preheatCutoffSec) / estPrintSec) * 100)));
      endMs = cand.createTimeMs + gapSec * 1000;
    }

    let isEstimatedFromTime = false;
    let totalFilamentUsedGrams = Number(cand.entry.totalFilamentUsed ?? cand.entry.totalFilamentUsedGrams ?? 0);
    if (totalFilamentUsedGrams <= 0) {
      const lenMm = Number(cand.entry.totalFilamentUsedLength ?? 0);
      if (lenMm > 0) totalFilamentUsedGrams = round2((lenMm / 1000) * 2.98);
    }
    if (totalFilamentUsedGrams <= 0 && estPrintSec > 0) {
      totalFilamentUsedGrams = estimateFilamentGramsFromDuration(estPrintSec, cand.baseFilename);
      isEstimatedFromTime = true;
    }
    if (totalFilamentUsedGrams <= 0) continue;

    const actualGrams = round2((totalFilamentUsedGrams * progressPct) / 100);
    const slotUsed = resolveSlotForPrint(cand.entry, cand.baseFilename, { file_create_time: String(cand.createTimeSec) }) || 1;
    const targetSpool = state.spools.find(s => Number(s.slot) === Number(slotUsed)) || state.spools[0];
    const baseUsage = { spoolId: targetSpool ? targetSpool.id : "", spoolUsages: undefined };
    const purgeInfo = resolveStartPurgeForNewPrint(baseUsage, null, cand.entry, endMs);
    const applied = applyStartPurgeToUsageResult(baseUsage, actualGrams, purgeInfo);
    const spoolId = applied.spoolId;
    const finalActualGrams = applied.finalActualGrams;
    const lastSlot = resolveLastSlotFromUsage(applied, null);
    const usagesToDeduct = applied.spoolUsages || (spoolId && finalActualGrams > 0 ? [{ spoolId, grams: finalActualGrams }] : []);
    if (usagesToDeduct.length > 0) {
      adjustSpoolsForPrintUsages(state.spools, usagesToDeduct, -1);
    }

    state.prints.unshift({
      id: "print-" + nowMs + "-" + Math.random().toString(36).slice(2, 6),
      cloudTaskId: syntheticTaskId,
      snapshotTaskId: syntheticTaskId,
      filename: cand.baseFilename,
      status: taskStatus,
      spoolId,
      ...(lastSlot ? { lastSlot } : {}),
      ...(applied.spoolUsages ? { spoolUsages: applied.spoolUsages } : {}),
      ...(applied.startPurgeGrams !== 0 ? { startPurgeGrams: applied.startPurgeGrams, startPurgeSpoolId: applied.startPurgeSpoolId } : {}),
      totalEstimatedGrams: round2(totalFilamentUsedGrams),
      progressPct,
      actualGrams: finalActualGrams,
      gramsDeducted: true,
      estimatedFromTime: isEstimatedFromTime,
      timestamp: endMs
    });

    recoveredCount++;
  }

  return { recoveredCount, baselineUpdated };
}

async function syncWithElegooCloud(showFeedback = false) {
  if (!state.auth.loggedIn || !state.auth.token) return;
  if (isSavingState || isSyncingCloud) return;
  if (!showFeedback && isAnyModalOpen()) return;

  isSyncingCloud = true;
  const syncIcon = document.getElementById("sync-icon");
  if (syncIcon) syncIcon.classList.add("spinning");

  try {
    await loadPersistentState();
    ensureFourCanvasSlotsExist();
    let anyCloudStateChanged = reconcileExistingPrintsAndSpools();

    // 1. Fetch Printer List
    const devResp = await cloudProxyRequest("/api/v1/device-management-server/device/list", "GET");
    if (devResp && Array.isArray(devResp.data) && devResp.data.length > 0) {
      state.printers = devResp.data;
      if (!state.selectedPrinterSn || !state.printers.some(p => p.serialNo === state.selectedPrinterSn)) {
        state.selectedPrinterSn = state.printers[0].serialNo;
        anyCloudStateChanged = true;
      }
      renderPrinterSelect();
    } else if (devResp && (devResp.code === 401 || devResp.code === "401")) {
      const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
      let healed = false;
      if (isLocalhost) {
        try {
          const slicerResp = await fetch("/api/slicer/status", { cache: "no-store" });
          if (slicerResp.ok) {
            const slicerData = await slicerResp.json();
            if (slicerData?.paired && slicerData.token && slicerData.token !== state.auth.token) {
              state.auth.token = slicerData.token;
              if (slicerData.user) state.auth.user = slicerData.user;
              saveBrowserSession(state.auth);
              healed = true;
            }
          }
        } catch {}
      } else {
        const prevTok = state.auth.token;
        await loadPersistentState();
        if (state.auth.token && state.auth.token !== prevTok) {
          healed = true;
        }
      }
      if (healed) {
        isSyncingCloud = false;
        return await syncWithElegooCloud(showFeedback);
      }
      showToast(t("errSessionExpired"), "error");
      return;
    }

    const sn = state.selectedPrinterSn;
    if (!sn) {
      renderAll();
      return;
    }

    // 2. Fetch Live Report Data (Canvas Colors, Materials & Active Print Progress)
    const reportResp = await cloudProxyRequest(
      `/api/v1/device-management-server/device/report-data/list?deviceCode=${encodeURIComponent(sn)}`,
      "GET"
    );

    if (reportResp && reportResp.data) {
      const cChanged = syncCanvasSlotsFromCloudReport(reportResp.data);
      if (cChanged) anyCloudStateChanged = true;
    }

    // 3. Fetch Local Files List on Printer (caches exact totalFilamentUsed & colorMap before files are ever deleted)
    try {
      const filesResp = await cloudProxyRequest(
        `/api/v1/device-management-server/local-file/page?serialNo=${encodeURIComponent(sn)}&pageNo=1&pageSize=100`,
        "GET"
      );
      const fileList = filesResp?.data?.list || filesResp?.data?.records || (Array.isArray(filesResp?.data) ? filesResp.data : []);
      for (const f of fileList) {
        cachePrinterFileMeta(f);
      }
    } catch {}

    // 3b. Merge exact per-filament weights (incl. flushing volumes) from local Elegoo Slicer logs
    if (await syncSlicerUploadsIntoFileMetaCache()) {
      anyCloudStateChanged = true;
    }

    // 4. Fetch Print Task History from Cloud
    const historyResp = await cloudProxyRequest(
      `/api/v1/device-management-server/device/event-data/page?deviceCode=${encodeURIComponent(sn)}&pageNo=1&pageSize=50&eventKey=history_task&sort=create_time,desc`,
      "GET"
    );

    const historyItems = historyResp?.data?.list || historyResp?.data?.records || [];
    let newPrintsProcessed = 0;

    const orderedItems = [...historyItems].reverse();

    for (const item of orderedItems) {
      const cloudId = String(item.id || "");
      if (!cloudId) continue;

      // Skip old historical tasks or manually deleted tasks
      if (DEFAULT_IGNORED_OLD_TASK_IDS.includes(cloudId)) continue;
      if ((state.manuallyDeletedTaskIds || []).includes(cloudId)) continue;
      if (state.ignoredCloudTaskIds.includes(cloudId)) continue;
      if (state.prints.some(p => p.cloudTaskId === cloudId)) continue;

      let ev = null;
      try {
        ev = typeof item.eventValue === "string" ? JSON.parse(item.eventValue) : item.eventValue;
      } catch {
        continue;
      }
      if (!ev || !ev.task_name) continue;

      const filename = ev.task_name;
      const baseFilename = filename.split("/").pop().split("\\").pop();
      const taskStatus = Number(ev.task_status || 1); // 1=Completed, 2=Exception, 3=Stopped
      const beginTimeSec = Number(ev.begin_time || 0);
      const endTimeSec = Number(ev.end_time || 0);
      const durationSec = endTimeSec > beginTimeSec ? (endTimeSec - beginTimeSec) : 0;

      const snapshot = getLiveSnapshotForTask(filename, baseFilename, ev);

      // Look up exact slicer metadata from printer file list or single file detail
      let fileMeta = findCachedFileMeta(filename, baseFilename, ev);

      if (!fileMeta) {
        const tryNames = filename === baseFilename ? [filename] : [filename, baseFilename];
        for (const qName of tryNames) {
          try {
            const singleFileResp = await cloudProxyRequest(
              `/api/v1/device-management-server/local-file/filename?serialNo=${encodeURIComponent(sn)}&filename=${encodeURIComponent(qName)}`,
              "GET"
            );
            if (singleFileResp && singleFileResp.data && singleFileResp.data.filename) {
              cachePrinterFileMeta(singleFileResp.data);
              fileMeta = findCachedFileMeta(filename, baseFilename, ev);
              anyCloudStateChanged = true;
              break;
            }
          } catch {}
        }
      }

      const estimatedPrintTimeSec = Number(fileMeta?.printTime || parseSlicerTimeSecFromFilename(baseFilename) || 0);
      const preheatCutoffSec = estimatedPrintTimeSec > 0
        ? Math.min(240, Math.max(90, Math.round(estimatedPrintTimeSec * 0.25)))
        : 240;

      // Ignore prints cancelled immediately or during pre-heating / bed-leveling / purge before extrusion started
      if (taskStatus !== 1) {
        const cancelledPreExtrusion =
          (snapshot && !snapshot.reachedComplete && Number(snapshot.currentLayer || 0) < 2 && Number(snapshot.progress || 0) < 2) ||
          (!snapshot && durationSec <= preheatCutoffSec);
        if (cancelledPreExtrusion) {
          if (finalizeMatchingSnapshotsForTask(filename, baseFilename, ev)) {
            anyCloudStateChanged = true;
          }
          continue;
        }
      }

      let isEstimatedFromTime = false;
      let totalFilamentUsedGrams = Number(
        fileMeta?.totalFilamentUsed ??
        ev?.totalFilamentUsed ??
        0
      );

      if (totalFilamentUsedGrams <= 0) {
        const lenMm = Number(fileMeta?.totalFilamentUsedLength ?? ev?.totalFilamentUsedLength ?? 0);
        if (lenMm > 0) {
          totalFilamentUsedGrams = round2((lenMm / 1000) * 2.98);
        }
      }

      // Fallback for prints sent via LAN from ElegooSlicer that do not appear in Cloud local-file/page
      if (totalFilamentUsedGrams <= 0) {
        const slicerSec = parseSlicerTimeSecFromFilename(baseFilename);
        const snapDurSec = Number(snapshot?.printDuration || 0);
        const netExtrusionSec = durationSec > 300 ? Math.max(60, durationSec - 240) : durationSec;
        const estSec = slicerSec || snapDurSec || netExtrusionSec;
        if (estSec > 0) {
          const layerHeight = parseLayerHeightFromFilename(baseFilename);
          const layerScale = Math.max(0.3, Math.min(1.5, layerHeight / 0.2));
          totalFilamentUsedGrams = Math.max(0.5, round2(estSec * 0.012667 * layerScale));
          isEstimatedFromTime = true;
        }
      }

      if (totalFilamentUsedGrams <= 0) {
        continue;
      }

      const slotUsed = resolveSlotForPrint(fileMeta, filename, ev);

      // Determine completion percentage (100% if completed, or partial % if stopped/interrupted)
      let progressPct = 100;

      if (taskStatus === 1) {
        progressPct = 100;
      } else {
        if (snapshot && snapshot.progress > 0 && snapshot.progress < 100) {
          progressPct = Math.round(snapshot.progress);
        } else if (snapshot && snapshot.totalLayer > 0 && snapshot.currentLayer > 0) {
          progressPct = Math.max(1, Math.min(99, Math.round((snapshot.currentLayer / snapshot.totalLayer) * 100)));
        } else if (estimatedPrintTimeSec > 0 && durationSec > preheatCutoffSec) {
          const netExtrusionSec = durationSec - preheatCutoffSec;
          progressPct = Math.max(1, Math.min(99, Math.round((netExtrusionSec / estimatedPrintTimeSec) * 100)));
        } else if (durationSec > preheatCutoffSec) {
          progressPct = 50;
        } else {
          if (finalizeMatchingSnapshotsForTask(filename, baseFilename, ev)) {
            anyCloudStateChanged = true;
          }
          continue;
        }
      }

      if (finalizeMatchingSnapshotsForTask(filename, baseFilename, ev)) {
        anyCloudStateChanged = true;
      }

      const stoppedLayer = taskStatus !== 1 && snapshot && Number(snapshot.currentLayer || 0) > 0 ? Math.round(Number(snapshot.currentLayer)) : 0;
      const knownTotalLayers = Math.round(Number(snapshot?.totalLayer || fileMeta?.layer || 0));
      const timingHint = snapshot ? {
        printDuration: Number(snapshot.printDuration || 0),
        layerEnteredAtLayer: Number(snapshot.layerEnteredAtLayer || 0),
        layerEnteredAtDurSec: Number(snapshot.layerEnteredAtDurSec || 0),
        prevLayerLastDurSec: Number(snapshot.prevLayerLastDurSec || 0),
        layerObservedCount: Number(snapshot.layerObservedCount || 0),
        progress: Number(snapshot.progress || 0),
        lastPrintingAt: Number(snapshot.lastPrintingAt || 0),
        endTimeMs: endTimeSec > 0 ? endTimeSec * 1000 : 0,
        wasPaused: Boolean(snapshot.wasPaused)
      } : null;
      const layerMatch = taskStatus !== 1 && stoppedLayer > 0
        ? lookupExactLayerGrams(baseFilename, stoppedLayer, knownTotalLayers, totalFilamentUsedGrams, fileMeta, timingHint)
        : null;
      const actualGrams = layerMatch ? layerMatch.exactGrams : round2((totalFilamentUsedGrams * progressPct) / 100);
      const usageRes = layerMatch?.spoolUsages
        ? { spoolId: layerMatch.spoolUsages[0].spoolId, spoolUsages: layerMatch.spoolUsages, exactSlicerBreakdown: true, exactTotalGrams: layerMatch.exactGrams }
        : buildSpoolUsagesForPrint(actualGrams, snapshot, fileMeta, filename, ev, progressPct);
      if (layerMatch && !layerMatch.spoolUsages && usageRes) {
        if (Array.isArray(usageRes.spoolUsages) && usageRes.spoolUsages.length > 1) {
          const uSum = usageRes.spoolUsages.reduce((a, u) => a + Number(u.grams || 0), 0);
          if (uSum > 0) {
            usageRes.spoolUsages = usageRes.spoolUsages.map(u => ({
              spoolId: u.spoolId,
              grams: round2((Number(u.grams || 0) * layerMatch.exactGrams) / uSum)
            }));
            const diff = round2(layerMatch.exactGrams - usageRes.spoolUsages.reduce((a, u) => a + u.grams, 0));
            if (diff !== 0 && usageRes.spoolUsages[0]) {
              usageRes.spoolUsages[0].grams = Math.max(0, round2(usageRes.spoolUsages[0].grams + diff));
            }
            usageRes.exactTotalGrams = layerMatch.exactGrams;
          }
        }
        usageRes.exactSlicerBreakdown = false;
      }
      const finalActualGrams = layerMatch
        ? layerMatch.exactGrams
        : (usageRes.exactSlicerBreakdown && usageRes.exactTotalGrams > 0
            ? usageRes.exactTotalGrams
            : actualGrams);
      const spoolId = usageRes.spoolId;

      const printTimestamp = endTimeSec > 0 ? endTimeSec * 1000 : Date.now();
      const fileKey = normalizeFileKey(baseFilename);
      const taskUuid = String(ev.task_id || "").trim();
      const existingSnapPrint = state.prints.find(p => {
        if (!p || p.entryType === "purge" || !isSyntheticTaskId(p.cloudTaskId)) return false;
        if (taskUuid && p.taskUuid && p.taskUuid === taskUuid) return true;
        if (taskUuid && p.taskUuid && p.taskUuid !== taskUuid) return false;
        if (String(p.cloudTaskId || "").startsWith("file:") && ev.file_create_time && String(p.cloudTaskId).endsWith(":" + ev.file_create_time)) {
          return true;
        }
        if (normalizeFileKey(p.filename) !== fileKey) return false;
        const pTs = Number(p.timestamp || 0);
        if (beginTimeSec > 0 && pTs < (beginTimeSec * 1000) - 60000) return false;
        return Math.abs(pTs - printTimestamp) <= 4 * 3600 * 1000;
      });

      if (existingSnapPrint) {
        existingSnapPrint.snapshotTaskId = existingSnapPrint.snapshotTaskId || existingSnapPrint.cloudTaskId;
        existingSnapPrint.cloudTaskId = cloudId;
        if (taskUuid) existingSnapPrint.taskUuid = taskUuid;
        existingSnapPrint.timestamp = printTimestamp;
        if (!existingSnapPrint.userEditedPrint) {
          const prevActual = Number(existingSnapPrint.actualGrams || 0);
          const oldUsages = existingSnapPrint.gramsDeducted ? getPrintSpoolUsages(existingSnapPrint) : [];
          const existingPurgeGrams = round2(Number(existingSnapPrint.startPurgeGrams || 0));
          const existingPurgeSpoolId = String(existingSnapPrint.startPurgeSpoolId || existingSnapPrint.spoolId || spoolId || "");
          existingSnapPrint.status = taskStatus;
          existingSnapPrint.progressPct = progressPct;
          existingSnapPrint.totalEstimatedGrams = round2(totalFilamentUsedGrams);
          existingSnapPrint.estimatedFromTime = isEstimatedFromTime;
          existingSnapPrint.gramsDeducted = true;
          if (layerMatch) {
            if (stoppedLayer > 0) existingSnapPrint.stoppedLayer = stoppedLayer;
            existingSnapPrint.exactLayerGcode = true;
            if (typeof layerMatch.layerFrac === "number") existingSnapPrint.stoppedLayerFrac = layerMatch.layerFrac;
          }
          if (usageRes.exactSlicerBreakdown && !existingSnapPrint.spoolManuallyEdited) {
            existingSnapPrint.exactSlicerBreakdown = true;
          }
          let newUsages;
          if (existingSnapPrint.spoolManuallyEdited) {
            const targetTotal = Math.max(0.1, round2(finalActualGrams + existingPurgeGrams));
            if (Array.isArray(existingSnapPrint.spoolUsages) && existingSnapPrint.spoolUsages.length > 0 && prevActual > 0) {
              newUsages = existingSnapPrint.spoolUsages.map(u => ({
                spoolId: u.spoolId,
                grams: round2((Number(u.grams || 0) * targetTotal) / prevActual)
              }));
              const sumS = round2(newUsages.reduce((a, x) => a + x.grams, 0));
              const diffS = round2(targetTotal - sumS);
              if (diffS !== 0 && newUsages[0]) newUsages[0].grams = Math.max(0, round2(newUsages[0].grams + diffS));
              existingSnapPrint.spoolUsages = newUsages.filter(u => u.grams > 0);
            } else {
              const spId = existingSnapPrint.spoolId || spoolId;
              newUsages = spId && targetTotal > 0 ? [{ spoolId: spId, grams: targetTotal }] : [];
            }
            existingSnapPrint.actualGrams = targetTotal;
          } else {
            const applied = applyStartPurgeToUsageResult(
              usageRes,
              finalActualGrams,
              existingPurgeGrams !== 0 ? { grams: existingPurgeGrams, spoolId: existingPurgeSpoolId } : null
            );
            existingSnapPrint.actualGrams = applied.finalActualGrams;
            if (applied.spoolId) existingSnapPrint.spoolId = applied.spoolId;
            if (applied.spoolUsages) {
              existingSnapPrint.spoolUsages = applied.spoolUsages;
              newUsages = applied.spoolUsages;
            } else {
              delete existingSnapPrint.spoolUsages;
              const spId = existingSnapPrint.spoolId || spoolId;
              newUsages = spId && applied.finalActualGrams > 0 ? [{ spoolId: spId, grams: applied.finalActualGrams }] : [];
            }
            const lastSlot = resolveLastSlotFromUsage(applied, snapshot);
            if (lastSlot) existingSnapPrint.lastSlot = lastSlot;
          }
          adjustSpoolsForPrintUsages(state.spools, oldUsages, +1);
          adjustSpoolsForPrintUsages(state.spools, newUsages, -1);
        }
        anyCloudStateChanged = true;
      } else {
        const purgeInfo = resolveStartPurgeForNewPrint(usageRes, snapshot, fileMeta, printTimestamp);
        const applied = applyStartPurgeToUsageResult(usageRes, finalActualGrams, purgeInfo);
        const lastSlot = resolveLastSlotFromUsage(applied, snapshot);
        const usagesToDeduct = applied.spoolUsages || (applied.spoolId && applied.finalActualGrams > 0 ? [{ spoolId: applied.spoolId, grams: applied.finalActualGrams }] : []);
        if (usagesToDeduct.length > 0) {
          adjustSpoolsForPrintUsages(state.spools, usagesToDeduct, -1);
        }

        state.prints.unshift({
          id: "print-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
          cloudTaskId: cloudId,
          taskUuid: taskUuid || undefined,
          filename: baseFilename,
          status: taskStatus,
          spoolId: applied.spoolId,
          ...(lastSlot ? { lastSlot } : {}),
          ...(applied.spoolUsages ? { spoolUsages: applied.spoolUsages } : {}),
          ...(usageRes.exactSlicerBreakdown ? { exactSlicerBreakdown: true } : {}),
          ...(stoppedLayer > 0 ? { stoppedLayer } : {}),
          ...(knownTotalLayers > 0 ? { totalLayers: knownTotalLayers } : {}),
          ...(layerMatch ? { exactLayerGcode: true } : {}),
          ...(layerMatch && typeof layerMatch.layerFrac === "number" ? { stoppedLayerFrac: layerMatch.layerFrac } : {}),
          ...(applied.startPurgeGrams !== 0 ? { startPurgeGrams: applied.startPurgeGrams, startPurgeSpoolId: applied.startPurgeSpoolId } : {}),
          totalEstimatedGrams: round2(totalFilamentUsedGrams),
          progressPct,
          actualGrams: applied.finalActualGrams,
          gramsDeducted: true,
          estimatedFromTime: isEstimatedFromTime,
          timestamp: printTimestamp
        });

        newPrintsProcessed++;
      }
    }

    const { recoveredCount, snapshotsUpdated } = await recoverMissingPrintsFromSnapshots(sn);
    if (recoveredCount > 0) {
      newPrintsProcessed += recoveredCount;
      anyCloudStateChanged = true;
    } else if (snapshotsUpdated) {
      anyCloudStateChanged = true;
    }

    const fileRecovery = recoverMissedPrintsFromFileCache();
    if (fileRecovery.recoveredCount > 0) {
      newPrintsProcessed += fileRecovery.recoveredCount;
      anyCloudStateChanged = true;
    } else if (fileRecovery.baselineUpdated) {
      anyCloudStateChanged = true;
    }

    state.prints.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    state.ui.lastSyncTime = new Date();

    if (anyCloudStateChanged || newPrintsProcessed > 0) {
      await savePersistentState();
    }
    if (!isAnyModalOpen()) {
      renderAll();
    }

    if (showFeedback) {
      showToast(
        newPrintsProcessed > 0
          ? t("toastSyncedNewPrints", { count: newPrintsProcessed })
          : t("toastSyncedCloud"),
        "success"
      );
    }
  } catch (err) {
    console.error("Errore sync Cloud:", err);
    if (showFeedback) {
      showToast(t("errSync", { msg: err.message || err }), "error");
    }
  } finally {
    isSyncingCloud = false;
    if (syncIcon) syncIcon.classList.remove("spinning");
  }
}

// ============================================================================
// RENDERING
// ============================================================================
function renderAll() {
  ensureFourCanvasSlotsExist();
  renderSyncTimestamp();
  renderCanvasSlots();
  renderInventoryGrid();
  renderHistoryList();
}

function renderSyncTimestamp() {
  const el = document.getElementById("last-sync-time");
  if (!el) return;
  if (state.ui.lastSyncTime) {
    const locale = getCurrentLang() === "en" ? "en-US" : "it-IT";
    el.textContent = t("updatedAtTime", { time: state.ui.lastSyncTime.toLocaleTimeString(locale) });
  } else {
    el.textContent = t("statusSynced");
  }
}

function renderPrinterSelect() {
  const sel = document.getElementById("printer-select");
  if (!sel) return;
  sel.classList.toggle("hidden", state.printers.length <= 1);
  if (state.printers.length === 0) {
    sel.innerHTML = `<option value="">Centauri Carbon 2</option>`;
    return;
  }
  sel.innerHTML = state.printers
    .map(p => {
      const name = p.deviceName || "Centauri Carbon 2";
      const selected = p.serialNo === state.selectedPrinterSn ? "selected" : "";
      return `<option value="${escapeHtml(p.serialNo)}" ${selected}>${escapeHtml(name)}</option>`;
    })
    .join("");
}

/**
 * Clean Stylized Spool SVG with non-overlapping percentage centered inside the hub
 */
function createStylizedSpoolSvg(colorHex, percentage, size = 156) {
  const pct = Math.max(0, Math.min(100, Number(percentage) || 0));
  const pctText = `${Math.round(pct)}%`;

  const filamentR = 54;
  const fontSize = size < 110 ? 18 : 20;

  return `
    <svg viewBox="0 0 120 120" class="spool-svg" style="width:${size}px;height:${size}px">
      <circle cx="60" cy="60" r="56" fill="#111622" stroke="rgba(255,255,255,0.18)" stroke-width="1.5" />
      <circle cx="60" cy="60" r="${filamentR}" fill="${colorHex}" stroke="rgba(255,255,255,0.15)" stroke-width="1" />

      <circle cx="60" cy="60" r="30" fill="#0b0e14" stroke="rgba(255,255,255,0.28)" stroke-width="2" />

      <text x="60" y="60"
        text-anchor="middle"
        dominant-baseline="central"
        fill="#ffffff"
        font-family="'JetBrains Mono', monospace"
        font-size="${fontSize}"
        font-weight="800">${pctText}</text>
    </svg>
  `;
}

function renderCanvasSlots() {
  const grid = document.getElementById("canvas-slots-grid");
  if (!grid) return;

  let html = "";

  for (let slotNum = 1; slotNum <= 4; slotNum++) {
    const spool = state.spools.find(s => Number(s.slot) === slotNum);
    if (!spool) continue;

    const pct = spool.initialWeight > 0
      ? Math.max(0, Math.min(100, (spool.remainingWeight / spool.initialWeight) * 100))
      : 0;
    const barColor = pct > 35 ? "var(--cyan)" : pct > 15 ? "var(--amber)" : "var(--rose)";

    html += `
      <div class="canvas-slot-card">
        <div class="slot-top-row">
          <span class="slot-number-badge">SLOT A${slotNum}</span>
          <span class="slot-material-tag">${escapeHtml(spool.material)}</span>
        </div>

        <div class="spool-visual-wrap">
          ${createStylizedSpoolSvg(spool.color, pct, 156)}
        </div>

        <div class="slot-spool-name" title="${escapeHtml(spool.name)}">${escapeHtml(spool.name)}</div>

        <div class="slot-weight-line">
          ${formatGrams(spool.remainingWeight, currentDisplayPrecision.spoolDecimals)} g <small>/ ${formatInitialWeight(spool.initialWeight, currentDisplayPrecision.spoolDecimals)} g</small>
        </div>

        <div class="progress-bar-track">
          <div class="progress-bar-fill" style="width:${pct}%; background:${barColor}"></div>
        </div>

        <div class="slot-actions-row">
          <button type="button" class="btn btn-glass btn-xs" onclick="openEditSpoolModal('${spool.id}')">
            ${escapeHtml(t("btnEditWeightMat"))}
          </button>
          <button type="button" class="btn btn-glass btn-xs btn-purge-quick" title="${escapeHtml(t("btnQuickPurgeTitle"))}" onclick="openQuickPurgeModal('${spool.id}')">
            ${escapeHtml(t("btnQuickPurge"))}
          </button>
        </div>
      </div>
    `;
  }

  grid.innerHTML = html;
}

/**
 * Renders ONLY unmounted spools (slot === 0) in Archivio Bobine Smontate,
 * never repeating the 4 spools already mounted in the Canvas.
 */
function renderInventoryGrid() {
  const grid = document.getElementById("inventory-grid");
  const badge = document.getElementById("inventory-count-badge");
  if (!grid) return;

  const archivedSpools = state.spools.filter(s => !s.slot || Number(s.slot) === 0);
  if (badge) badge.textContent = archivedSpools.length;

  if (archivedSpools.length === 0) {
    grid.innerHTML = `
      <div style="grid-column: 1 / -1; text-align:center; padding: 18px; color: var(--text-muted); font-size: 0.85rem;">
        ${escapeHtml(t("emptyArchive"))}
      </div>
    `;
    return;
  }

  grid.innerHTML = archivedSpools
    .map(spool => {
      const pct = spool.initialWeight > 0
        ? Math.max(0, Math.min(100, (spool.remainingWeight / spool.initialWeight) * 100))
        : 0;
      const barColor = pct > 35 ? "var(--cyan)" : pct > 15 ? "var(--amber)" : "var(--rose)";

      return `
        <div class="inventory-card">
          <div class="inv-card-top">
            ${createStylizedSpoolSvg(spool.color, pct, 86)}
            <div class="inv-title-block">
              <h4 title="${escapeHtml(spool.name)}">${escapeHtml(spool.name)}</h4>
              <div class="inv-sub-badges">
                <span class="badge badge-outline">${escapeHtml(t("badgeUnmounted"))}</span>
                <span class="badge badge-outline">${escapeHtml(spool.material)}</span>
              </div>
            </div>
          </div>

          <div class="inv-weight-row">
            <span>${escapeHtml(t("badgeRemaining"))} <strong style="color:var(--cyan)">${formatGrams(spool.remainingWeight, currentDisplayPrecision.spoolDecimals)} g</strong></span>
            <span style="color:var(--text-muted)">${escapeHtml(t("badgeOfWeight", { weight: formatInitialWeight(spool.initialWeight, currentDisplayPrecision.spoolDecimals) }))}</span>
          </div>

          <div class="progress-bar-track">
            <div class="progress-bar-fill" style="width:${pct}%; background:${barColor}"></div>
          </div>

          <div class="inv-actions">
            <button type="button" class="btn btn-glass btn-xs" title="${escapeHtml(t("btnQuickPurgeTitle"))}" onclick="openQuickPurgeModal('${spool.id}')">
              💧
            </button>
            <button type="button" class="btn btn-glass btn-xs" onclick="openEditSpoolModal('${spool.id}')">
              ${escapeHtml(t("btnEditWeightMat"))}
            </button>
            <button type="button" class="btn btn-glass btn-danger-hover btn-xs" onclick="deleteSpool('${spool.id}')">
              🗑️
            </button>
          </div>
        </div>
      `;
    })
    .join("");
}

function renderHistoryList() {
  const listEl = document.getElementById("history-list");
  const countBadge = document.getElementById("prints-count-badge");
  if (!listEl) return;

  if (countBadge) countBadge.textContent = state.prints.filter(p => p.entryType !== "purge").length;

  const hfilter = state.ui.historyFilter;
  const filtered = state.prints.filter(p => {
    if (hfilter === "purges") return p.entryType === "purge";
    if (hfilter === "completed") return p.entryType !== "purge" && Number(p.status) === 1;
    if (hfilter === "stopped") return p.entryType !== "purge" && Number(p.status) !== 1;
    return p.entryType !== "purge";
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div style="text-align:center; padding: 18px; color: var(--text-muted); font-size: 0.85rem;">
        ${escapeHtml(hfilter === "purges" ? t("emptyPurges") : t("emptyPrints"))}
      </div>
    `;
    return;
  }

  const locale = getCurrentLang() === "en" ? "en-US" : "it-IT";
  listEl.innerHTML = filtered
    .map(p => {
      const spool = state.spools.find(s => s.id === p.spoolId) || state.spools[0];
      const spoolName = spool ? spool.name : "Slot A1";
      const spoolColor = spool ? spool.color : "#00d2ff";
      const isPurge = p.entryType === "purge";
      const isCompleted = Number(p.status) === 1;
      const isStopped = Number(p.status) === 3;

      const rowClass = isPurge ? "status-purge" : isCompleted ? "status-completed" : isStopped ? "status-stopped" : "status-error";
      const statusBadge = isPurge
        ? `<span class="badge badge-purge">${escapeHtml(p.purgeSource === "auto_load" ? t("badgePurgeAuto") : t("badgePurgeManual"))}</span>`
        : isCompleted
          ? `<span class="badge badge-success">${escapeHtml(t("badgeCompleted", { pct: p.progressPct }))}</span>`
          : isStopped
            ? `<span class="badge badge-warning">${escapeHtml(t("badgeStopped", { pct: p.progressPct }))}</span>`
            : `<span class="badge badge-danger">${escapeHtml(t("badgeInterrupted", { pct: p.progressPct }))}</span>`;

      const dateStr = new Date(p.timestamp || Date.now()).toLocaleString(locale, {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });

      const usages = getPrintSpoolUsages(p);
      const isMulti = usages.length > 1;
      const dotsHtml = isMulti
        ? `<span class="history-color-dots">${usages.map(u => {
            const sp = state.spools.find(s => s.id === u.spoolId);
            const col = sp ? sp.color : "#00d2ff";
            return `<span class="history-color-dot" style="background:${col}"></span>`;
          }).join("")}</span>`
        : `<span class="history-color-dot" style="background:${spoolColor}"></span>`;
      const spoolLabelText = isMulti
        ? usages.map(u => {
            const sp = state.spools.find(s => s.id === u.spoolId);
            return `${sp ? sp.name : u.spoolId} (${formatGrams(u.grams, currentDisplayPrecision.historyDecimals, { keepSubGram: true })}g)`;
          }).join(" + ")
        : spoolName;

      const gramsText = `-${formatGrams(p.actualGrams, currentDisplayPrecision.historyDecimals, { keepSubGram: true })} g`;
      const spVal = round2(Number(p.startPurgeGrams || 0));
      const spFormatted = formatGrams(Math.abs(spVal), currentDisplayPrecision.historyDecimals, { keepSubGram: true });
      const spLabel = spVal > 0 ? `+${spFormatted}` : `-${spFormatted}`;
      const startPurgeTagHtml = !isPurge && spVal !== 0
        ? `<span>•</span><span class="badge-start-purge">${escapeHtml(t("startPurgeTag", { grams: spLabel }))}</span>`
        : "";
      const editBtnHtml = isPurge
        ? ""
        : `<button type="button" class="btn btn-glass btn-xs" onclick="openEditPrintModal('${p.id}')">
              ${escapeHtml(t("btnAdjustPrint"))}
            </button>`;

      return `
        <div class="history-row ${rowClass}">
          <div class="history-main-info">
            ${dotsHtml}
            <div>
              <div class="history-title">${escapeHtml(p.filename)}</div>
              <div class="history-meta">
                ${statusBadge}
                <span>•</span>
                <span>${escapeHtml(spoolLabelText)}</span>
                ${startPurgeTagHtml}
                <span>•</span>
                <span>${dateStr}</span>
              </div>
            </div>
          </div>

          <div class="history-consumption-box">
            <span class="grams-deducted">${gramsText}</span>
            ${editBtnHtml}
            <button type="button" class="btn btn-glass btn-danger-hover btn-xs" onclick="deletePrintRecord('${p.id}')">
              🗑️
            </button>
          </div>
        </div>
      `;
    })
    .join("");
}

// ============================================================================
// ACTIONS & MODALS
// ============================================================================
let spoolModalOrigInitial = 1000;
let spoolModalOrigRemaining = 1000;
let spoolModalRemManuallyEdited = false;

function recalcSpoolRemainingForNewBase(origInitial, origRemaining, newInitial) {
  const oInit = Number(origInitial);
  const oRem = Number(origRemaining);
  const nInit = Number(newInitial);
  if (!Number.isFinite(oInit) || !Number.isFinite(oRem) || !Number.isFinite(nInit)) {
    return Number.isFinite(oRem) ? Math.max(0, round2(oRem)) : 0;
  }
  return Math.max(0, round2(oRem + (nInit - oInit)));
}

window.openEditSpoolModal = function (spoolId = null) {
  const modal = document.getElementById("modal-spool");
  const title = document.getElementById("modal-spool-title");

  if (spoolId) {
    const spool = state.spools.find(s => s.id === spoolId);
    if (!spool) return;
    const slotText = spool.slot >= 1 && spool.slot <= 4 ? t("slotSuffix", { slot: spool.slot }) : t("archiveSuffix");
    title.textContent = t("modalEditSpool") + slotText;
    document.getElementById("spool-id").value = spool.id;
    document.getElementById("spool-slot").value = String(spool.slot || 0);
    document.getElementById("spool-name").value = spool.name;
    document.getElementById("spool-material").value = spool.material || "PLA";
    document.getElementById("spool-color-picker").value = spool.color || "#00d2ff";
    document.getElementById("spool-color-hex").value = (spool.color || "#00D2FF").toUpperCase();
    document.getElementById("spool-initial-weight").value = spool.initialWeight;
    document.getElementById("spool-remaining-weight").value = spool.remainingWeight;
    spoolModalOrigInitial = Number(spool.initialWeight ?? 1000);
    spoolModalOrigRemaining = Number(spool.remainingWeight ?? spoolModalOrigInitial);
    spoolModalRemManuallyEdited = false;
  } else {
    title.textContent = t("modalAddSpool");
    document.getElementById("spool-id").value = "";
    document.getElementById("spool-slot").value = "0";
    document.getElementById("spool-name").value = "";
    document.getElementById("spool-material").value = "PLA HS";
    document.getElementById("spool-color-picker").value = "#00d2ff";
    document.getElementById("spool-color-hex").value = "#00D2FF";
    document.getElementById("spool-initial-weight").value = 1000;
    document.getElementById("spool-remaining-weight").value = 1000;
    spoolModalOrigInitial = 1000;
    spoolModalOrigRemaining = 1000;
    spoolModalRemManuallyEdited = false;
  }

  modal.classList.remove("hidden");
};

window.deleteSpool = async function (spoolId) {
  const spool = state.spools.find(s => s.id === spoolId);
  if (!spool) return;
  if (!confirm(t("confirmDeleteSpool", { name: spool.name }))) return;
  state.spools = state.spools.filter(s => s.id !== spoolId);
  await savePersistentState();
  renderAll();
};

function buildSpoolOptionsHtml(selectedId = "") {
  return state.spools
    .map(s => {
      const slotTag = s.slot >= 1 && s.slot <= 4 ? `[Slot A${s.slot}] ` : t("archiveTag");
      const sel = s.id === selectedId ? " selected" : "";
      return `<option value="${s.id}"${sel}>${slotTag}${escapeHtml(s.name)} (${formatGrams(s.remainingWeight, currentDisplayPrecision.spoolDecimals)}g)</option>`;
    })
    .join("");
}

function syncActualGramsFromMultiRows() {
  const rowsWrap = document.getElementById("print-multi-rows");
  const actualInp = document.getElementById("print-actual-grams");
  if (!rowsWrap || !actualInp) return;
  let sum = 0;
  rowsWrap.querySelectorAll(".multi-spool-grams").forEach(inp => {
    sum += parseFloat(String(inp.value).replace(",", ".")) || 0;
  });
  actualInp.value = round2(sum);
}

function renderMultiSpoolRows(rows = []) {
  const rowsWrap = document.getElementById("print-multi-rows");
  if (!rowsWrap) return;
  rowsWrap.innerHTML = rows
    .map(r => `
      <div class="multi-spool-row">
        <select class="multi-spool-select">${buildSpoolOptionsHtml(r.spoolId || "")}</select>
        <input type="number" class="multi-spool-grams" min="0" max="10000" step="0.1" value="${round2(r.grams || 0)}" />
        <button type="button" class="btn btn-glass btn-danger-hover btn-xs btn-remove-multi" title="Rimuovi">✕</button>
      </div>
    `)
    .join("");
  rowsWrap.querySelectorAll(".multi-spool-grams").forEach(inp => {
    inp.addEventListener("input", syncActualGramsFromMultiRows);
  });
  rowsWrap.querySelectorAll(".btn-remove-multi").forEach(btn => {
    btn.addEventListener("click", () => {
      btn.closest(".multi-spool-row")?.remove();
      syncActualGramsFromMultiRows();
    });
  });
}

function setPrintMultiMode(enabled, initialRows = null) {
  const toggle = document.getElementById("print-multi-toggle");
  const box = document.getElementById("print-multi-box");
  const singleGroup = document.getElementById("print-single-spool-group");
  const singleSelect = document.getElementById("print-spool-select");
  if (!toggle || !box || !singleGroup || !singleSelect) return;

  toggle.checked = Boolean(enabled);
  if (enabled) {
    box.classList.remove("hidden");
    singleGroup.classList.add("hidden");
    singleSelect.removeAttribute("required");
    if (Array.isArray(initialRows)) {
      renderMultiSpoolRows(initialRows);
      syncActualGramsFromMultiRows();
    } else if (document.querySelectorAll("#print-multi-rows .multi-spool-row").length === 0) {
      const actual = parseFloat(document.getElementById("print-actual-grams").value) || 0;
      const firstId = singleSelect.value || state.spools[0]?.id || "";
      const secondSpool = state.spools.find(s => s.id !== firstId && s.slot >= 1 && s.slot <= 4) || state.spools.find(s => s.id !== firstId) || state.spools[0];
      const firstG = round2(actual / 2);
      const secondG = Math.max(0, round2(actual - firstG));
      renderMultiSpoolRows([
        { spoolId: firstId, grams: firstG },
        { spoolId: secondSpool ? secondSpool.id : firstId, grams: secondG }
      ]);
      syncActualGramsFromMultiRows();
    }
  } else {
    box.classList.add("hidden");
    singleGroup.classList.remove("hidden");
    singleSelect.setAttribute("required", "required");
  }
}

window.openEditPrintModal = function (printId = null) {
  const modal = document.getElementById("modal-print");
  const spoolSelect = document.getElementById("print-spool-select");

  spoolSelect.innerHTML = buildSpoolOptionsHtml("");

  if (printId) {
    const p = state.prints.find(x => x.id === printId);
    if (!p) return;
    document.getElementById("print-id").value = p.id;
    document.getElementById("print-filename").value = p.filename;
    document.getElementById("print-status").value = String(p.status);
    if (p.spoolId) spoolSelect.value = p.spoolId;
    document.getElementById("print-total-grams").value = p.totalEstimatedGrams || 0;
    document.getElementById("print-progress-pct").value = p.progressPct || 100;
    document.getElementById("print-actual-grams").value = p.actualGrams || 0;
    const stopGroup = document.getElementById("print-stopped-layer-group");
    const stopInp = document.getElementById("print-stopped-layer");
    let initialStoppedLayer = p.stoppedLayer > 0 ? Math.round(p.stoppedLayer) : 0;
    if (!initialStoppedLayer && Number(p.status) !== 1) {
      let snap = getLiveSnapshotForTask(p.filename, p.filename, null);
      if (!snap && p.taskUuid) {
        snap = Object.values(state.liveSnapshotsByFile || {}).find(s => s && s.taskUuid && s.taskUuid === p.taskUuid) || null;
      }
      if (snap && Number(snap.currentLayer || 0) > 0) {
        initialStoppedLayer = Math.round(Number(snap.currentLayer));
      }
    }
    if (stopInp) stopInp.value = initialStoppedLayer > 0 ? initialStoppedLayer : "";
    if (stopGroup) stopGroup.classList.toggle("hidden", Number(p.status) === 1);
    if (Array.isArray(p.spoolUsages) && p.spoolUsages.length > 1) {
      setPrintMultiMode(true, p.spoolUsages);
    } else {
      renderMultiSpoolRows([]);
      setPrintMultiMode(false);
    }
  } else {
    document.getElementById("print-id").value = "";
    document.getElementById("print-filename").value = "";
    document.getElementById("print-status").value = "1";
    document.getElementById("print-total-grams").value = 50;
    document.getElementById("print-progress-pct").value = 100;
    document.getElementById("print-actual-grams").value = 50;
    renderMultiSpoolRows([]);
    setPrintMultiMode(false);
  }

  modal.classList.remove("hidden");
};

window.openQuickPurgeModal = function (spoolId = "") {
  const modal = document.getElementById("modal-quick-purge");
  const spoolSelect = document.getElementById("quick-purge-spool");
  const gramsInp = document.getElementById("quick-purge-grams");
  const noteInp = document.getElementById("quick-purge-note");
  if (!modal || !spoolSelect || !gramsInp) return;

  const fallbackSpoolId = spoolId || state.spools.find(s => Number(s.slot) === 1)?.id || state.spools[0]?.id || "";
  spoolSelect.innerHTML = buildSpoolOptionsHtml(fallbackSpoolId);
  if (fallbackSpoolId) spoolSelect.value = fallbackSpoolId;

  const ps = normalizePurgeSettings(state.purgeSettings);
  gramsInp.value = ps.defaultManualPurgeGrams > 0 ? ps.defaultManualPurgeGrams : 1.0;
  if (noteInp) noteInp.value = "";
  updateQuickPurgePreview();
  modal.classList.remove("hidden");
};

function updateQuickPurgePreview() {
  const previewEl = document.getElementById("quick-purge-preview");
  const spoolSelect = document.getElementById("quick-purge-spool");
  const gramsInp = document.getElementById("quick-purge-grams");
  if (!previewEl || !spoolSelect || !gramsInp) return;

  const sp = state.spools.find(s => s.id === spoolSelect.value);
  const g = Math.max(0, parseFloat(String(gramsInp.value || "0").replace(",", ".")) || 0);
  if (!sp) {
    previewEl.innerHTML = "";
    return;
  }
  const after = Math.max(0, round2(Number(sp.remainingWeight || 0) - g));
  previewEl.innerHTML = t("purgePreviewAfter", { grams: formatGrams(after, currentDisplayPrecision.spoolDecimals) });
}

window.deletePrintRecord = async function (printId) {
  const idx = state.prints.findIndex(p => p.id === printId);
  if (idx === -1) return;
  const p = state.prints[idx];
  const isPurge = p.entryType === "purge";

  adjustSpoolsForPrintUsages(state.spools, getPrintSpoolUsages(p), +1);

  if (p.cloudTaskId && (isPurge || !String(p.cloudTaskId).startsWith("manual-"))) {
    state.manuallyDeletedTaskIds = state.manuallyDeletedTaskIds || [];
    for (const idToIgnore of [p.cloudTaskId, p.snapshotTaskId].filter(Boolean).map(String)) {
      if (!state.ignoredCloudTaskIds.includes(idToIgnore)) {
        state.ignoredCloudTaskIds.push(idToIgnore);
      }
      if (!state.manuallyDeletedTaskIds.includes(idToIgnore)) {
        state.manuallyDeletedTaskIds.push(idToIgnore);
      }
    }
  }

  state.prints.splice(idx, 1);
  await savePersistentState();
  renderAll();
  showToast(isPurge ? t("toastPurgeRemoved") : t("toastPrintRemoved"), "info");
};

// ============================================================================
// EVENTS
// ============================================================================
function bindEvents() {
  ["btn-lang-toggle", "btn-lang-toggle-login"].forEach(id => {
    const langBtn = document.getElementById(id);
    if (langBtn) {
      langBtn.addEventListener("click", () => {
        const next = getCurrentLang() === "en" ? "it" : "en";
        applyLanguage(next, true);
      });
    }
  });

  document.querySelectorAll(".login-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      activateLoginTab(tab.dataset.tab);
    });
  });

  const btnSlicerForceRelogin = document.getElementById("btn-slicer-force-relogin");
  if (btnSlicerForceRelogin) {
    btnSlicerForceRelogin.addEventListener("click", async () => {
      const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
      if (!isLocalhost) {
        showToast(t("toastOpenPcApp"), "info");
        activateLoginTab("token");
        return;
      }

      btnSlicerForceRelogin.disabled = true;
      btnSlicerForceRelogin.textContent = t("btnOpeningSlicer");
      try {
        const resp = await fetch("/api/slicer/force-relogin", { method: "POST" });
        const data = await resp.json();
        if (!data.ok) {
          btnSlicerForceRelogin.disabled = false;
          btnSlicerForceRelogin.textContent = t("btnStartSlicer");
          showToast(data.error || t("errCannotOpenSlicer"), "error");
          return;
        }
        updateSlicerStatusUi({
          waitingForFreshLogin: true,
          slicerRunning: data.slicerRunning
        });
        pollSlicerRelogin();
      } catch (err) {
        btnSlicerForceRelogin.disabled = false;
        btnSlicerForceRelogin.textContent = t("btnStartSlicer");
        showToast(t("errStartSlicerBridge", { msg: err.message || err }), "error");
      }
    });
  }

  const btnSlicerAdoptCurrent = document.getElementById("btn-slicer-adopt-current");
  if (btnSlicerAdoptCurrent) {
    btnSlicerAdoptCurrent.addEventListener("click", async () => {
      btnSlicerAdoptCurrent.disabled = true;
      try {
        const resp = await fetch("/api/slicer/adopt-current", { method: "POST" });
        const data = await resp.json();
        if (data.ok && data.token) {
          if (slicerPollIntervalId) {
            clearInterval(slicerPollIntervalId);
            slicerPollIntervalId = null;
          }
          await applySlicerAuthAndOpen(data, true);
        } else {
          showToast(data.error || t("errInvalidSlicerSession"), "error");
        }
      } catch (err) {
        showToast(t("errAdoptSlicer", { msg: err.message || err }), "error");
      } finally {
        btnSlicerAdoptCurrent.disabled = false;
      }
    });
  }

  const btnSlicerResync = document.getElementById("btn-slicer-resync");
  if (btnSlicerResync) {
    btnSlicerResync.addEventListener("click", async () => {
      document.getElementById("modal-settings")?.classList.add("hidden");
      if (syncIntervalId) {
        clearInterval(syncIntervalId);
        syncIntervalId = null;
      }
      saveBrowserSession(null);
      state.auth.loggedIn = false;
      state.auth.token = "";
      showLoginView();
      activateLoginTab("slicer");
      try {
        const resp = await fetch("/api/slicer/force-relogin", { method: "POST" });
        const data = await resp.json();
        updateSlicerStatusUi({
          waitingForFreshLogin: true,
          slicerRunning: data.slicerRunning
        });
        pollSlicerRelogin();
      } catch (err) {
        showToast(t("errRelinkSlicer", { msg: err.message || err }), "error");
      }
    });
  }

  document.getElementById("toggle-password-btn").addEventListener("click", () => {
    const inp = document.getElementById("login-password");
    inp.type = inp.type === "password" ? "text" : "password";
  });

  document.getElementById("login-form-credentials").addEventListener("submit", async (e) => {
    e.preventDefault();
    const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
    if (!isLocalhost) {
      applyWebAppQrOnlyLockUi(t("errManualDisabledWeb"));
      return;
    }
    const errBox = document.getElementById("login-error-box");
    errBox.classList.add("hidden");

    const email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;
    const region = document.getElementById("login-region").value;
    const btn = document.getElementById("btn-login-submit");

    btn.disabled = true;
    btn.textContent = t("btnLoggingIn");

    try {
      const resp = await fetch("/api/cloud/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, region })
      });
      const data = await resp.json();

      if (!data.ok || !data.token) {
        errBox.textContent = data.error || t("errInvalidCredentials");
        errBox.classList.remove("hidden");
        return;
      }

      state.auth = {
        loggedIn: true,
        region,
        email: data.user?.email || email,
        token: data.token,
        refreshToken: data.refreshToken || "",
        user: data.user || null
      };

      saveBrowserSession(state.auth);
      state.spools = [];
      state.prints = [];
      state.printers = [];
      state.selectedPrinterSn = "";

      await loadPersistentState();
      showDashboardView();
      renderAll();
      await syncWithElegooCloud(true);
      startAutoSyncTimer();
    } catch (err) {
      errBox.textContent = t("errConnection", { msg: err.message || err });
      errBox.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = t("btnLoginSubmit");
    }
  });

  document.getElementById("login-form-token").addEventListener("submit", async (e) => {
    e.preventDefault();
    const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
    if (!isLocalhost) {
      applyWebAppQrOnlyLockUi(t("errManualDisabledWeb"));
      return;
    }
    const token = document.getElementById("login-token-input").value.trim();
    const region = document.getElementById("login-region").value;
    if (!token) return;

    state.auth = {
      loggedIn: true,
      region,
      email: "Token Cloud",
      token,
      refreshToken: "",
      user: null
    };

    try {
      const accResp = await cloudProxyRequest("/api/v1/account-center-server/account-info/account", "GET");
      if (accResp && accResp.data && (accResp.data.email || accResp.data.id)) {
        state.auth.user = accResp.data;
        state.auth.email = accResp.data.email || accResp.data.nickname || "Token Cloud";
      }
    } catch {}

    saveBrowserSession(state.auth);
    state.spools = [];
    state.prints = [];
    state.printers = [];
    state.selectedPrinterSn = "";

    await loadPersistentState();
    showDashboardView();
    renderAll();
    await syncWithElegooCloud(true);
    startAutoSyncTimer();
  });

  document.getElementById("btn-logout").addEventListener("click", async () => {
    document.getElementById("modal-settings")?.classList.add("hidden");
    if (syncIntervalId) clearInterval(syncIntervalId);
    saveBrowserSession(null);
    try { localStorage.removeItem(QR_PAIRED_STORAGE_KEY); } catch {}
    state.auth.loggedIn = false;
    state.auth.token = "";
    const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
    if (!isLocalhost) {
      applyWebAppQrOnlyLockUi();
    }
    showLoginView();
  });

  document.getElementById("printer-select").addEventListener("change", (e) => {
    state.selectedPrinterSn = e.target.value;
    savePersistentState();
    syncWithElegooCloud(true);
  });

  const colorPicker = document.getElementById("spool-color-picker");
  const colorHex = document.getElementById("spool-color-hex");
  const matSelect = document.getElementById("spool-material");
  const nameInp = document.getElementById("spool-name");

  // Auto-update spool name when material changes if name matches a standard "<Material> <Color>" pattern
  matSelect.addEventListener("change", () => {
    const curName = nameInp.value.trim();
    const colorLabel = getColorLabel(colorPicker.value);
    const knownMats = ["PLA", "PLA+", "PLA HS", "PLA Matte", "PLA Silk", "PLA-CF", "PETG", "Rapid PETG", "ABS", "ASA", "TPU", "PA-CF", "PETG-CF"];
    for (const m of knownMats) {
      if (curName.toLowerCase() === `${m} ${colorLabel}`.toLowerCase()) {
        nameInp.value = `${matSelect.value} ${colorLabel}`;
        break;
      }
    }
  });

  colorPicker.addEventListener("input", () => {
    colorHex.value = colorPicker.value.toUpperCase();
  });

  colorHex.addEventListener("input", () => {
    if (/^#[0-9A-Fa-f]{6}$/.test(colorHex.value)) {
      colorPicker.value = colorHex.value;
    }
  });

  document.querySelectorAll(".color-swatch").forEach(sw => {
    sw.addEventListener("click", () => {
      const c = sw.dataset.color;
      colorPicker.value = c;
      colorHex.value = c.toUpperCase();
    });
  });

  const spoolInitInp = document.getElementById("spool-initial-weight");
  const spoolRemInp = document.getElementById("spool-remaining-weight");

  spoolInitInp.addEventListener("input", () => {
    if (spoolModalRemManuallyEdited) return;
    const newInit = parseFloat(String(spoolInitInp.value).replace(",", "."));
    if (!Number.isFinite(newInit) || newInit <= 0) return;
    spoolRemInp.value = recalcSpoolRemainingForNewBase(
      spoolModalOrigInitial,
      spoolModalOrigRemaining,
      newInit
    );
  });

  spoolRemInp.addEventListener("input", () => {
    spoolModalRemManuallyEdited = true;
  });

  document.getElementById("form-spool").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("spool-id").value;
    const slot = Number(document.getElementById("spool-slot").value || 0);
    const name = document.getElementById("spool-name").value.trim() || t("spoolDefaultName");
    const material = document.getElementById("spool-material").value;
    const color = document.getElementById("spool-color-picker").value;
    const initialWeight = Math.max(1, parseFloat(String(document.getElementById("spool-initial-weight").value).replace(",", ".")) || 1000);
    let remainingWeight = Math.max(0, parseFloat(String(document.getElementById("spool-remaining-weight").value).replace(",", ".")) || 0);
    if (!spoolModalRemManuallyEdited) {
      remainingWeight = recalcSpoolRemainingForNewBase(
        spoolModalOrigInitial,
        spoolModalOrigRemaining,
        initialWeight
      );
    }

    if (id) {
      const existing = state.spools.find(s => s.id === id);
      if (existing) {
        existing.name = name;
        existing.material = material;
        existing.color = normalizeColorHex(color);
        existing.initialWeight = round2(initialWeight);
        existing.remainingWeight = round2(remainingWeight);
        existing.manualRemainingWeight = round2(remainingWeight);
        existing.userEdited = true;
        existing.userEditedAt = Date.now();
        existing.userEditVersion = Number(existing.userEditVersion || 0) + 1;
      }
    } else {
      state.spools.push({
        id: "spool-" + Date.now(),
        name,
        material,
        slot,
        color: normalizeColorHex(color),
        initialWeight: round2(initialWeight),
        remainingWeight: round2(remainingWeight),
        manualRemainingWeight: round2(remainingWeight),
        userEdited: true,
        userEditedAt: Date.now(),
        userEditVersion: 1,
        createdAt: Date.now()
      });
    }

    document.getElementById("modal-spool").classList.add("hidden");
    renderAll();
    const saved = await savePersistentState();
    if (saved) {
      showToast(t("toastSpoolSaved"), "success");
    } else {
      showToast(t("errSaveServer"), "error");
    }
  });

  document.querySelectorAll("#history-filters .filter-pill").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#history-filters .filter-pill").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.ui.historyFilter = btn.dataset.hfilter;
      renderHistoryList();
    });
  });

  const totGramsInp = document.getElementById("print-total-grams");
  const pctInp = document.getElementById("print-progress-pct");
  const statusInp = document.getElementById("print-status");
  const actualGramsInp = document.getElementById("print-actual-grams");
  const stopLayerGroup = document.getElementById("print-stopped-layer-group");
  const stopLayerInp = document.getElementById("print-stopped-layer");

  const applyLayerLookupInPrintModal = (showFeedback = false) => {
    const statusVal = Number(statusInp.value || 1);
    const stopLayerVal = Math.round(Number(stopLayerInp?.value || 0));
    const fn = document.getElementById("print-filename")?.value?.trim() || "";
    const totG = parseFloat(totGramsInp.value) || 0;
    if (statusVal !== 1 && stopLayerVal > 0 && fn) {
      const match = lookupExactLayerGrams(fn, stopLayerVal, 0, totG, null);
      if (match && match.exactGrams > 0) {
        actualGramsInp.value = match.exactGrams;
        if (match.totalLayers > 0) {
          pctInp.value = Math.max(1, Math.min(99, Math.round((stopLayerVal / match.totalLayers) * 100)));
        }
        if (match.spoolUsages && match.spoolUsages.length >= 2) {
          setPrintMultiMode(true, match.spoolUsages);
        }
        if (showFeedback) {
          showToast(t("toastGcodeLayerRead", { grams: match.exactGrams, layer: stopLayerVal }), "success");
        }
        return true;
      }
    }
    return false;
  };

  const recalcPrintModalGrams = () => {
    const tot = parseFloat(totGramsInp.value) || 0;
    const pct = Math.max(0, Math.min(100, parseFloat(pctInp.value) || 0));
    actualGramsInp.value = round2((tot * pct) / 100);
  };

  totGramsInp.addEventListener("input", recalcPrintModalGrams);
  pctInp.addEventListener("input", recalcPrintModalGrams);
  if (stopLayerInp) {
    stopLayerInp.addEventListener("input", () => {
      applyLayerLookupInPrintModal(false);
    });
    stopLayerInp.addEventListener("change", () => {
      applyLayerLookupInPrintModal(false);
    });
  }
  statusInp.addEventListener("change", () => {
    if (stopLayerGroup) {
      stopLayerGroup.classList.toggle("hidden", statusInp.value === "1");
    }
    if (statusInp.value === "1") {
      pctInp.value = 100;
      recalcPrintModalGrams();
    } else {
      applyLayerLookupInPrintModal(false);
    }
  });

  const multiToggle = document.getElementById("print-multi-toggle");
  if (multiToggle) {
    multiToggle.addEventListener("change", () => {
      setPrintMultiMode(multiToggle.checked);
    });
  }
  const btnAddMultiSpool = document.getElementById("btn-add-multi-spool");
  if (btnAddMultiSpool) {
    btnAddMultiSpool.addEventListener("click", () => {
      const currentRows = Array.from(document.querySelectorAll("#print-multi-rows .multi-spool-row")).map(row => ({
        spoolId: row.querySelector(".multi-spool-select")?.value || "",
        grams: parseFloat(String(row.querySelector(".multi-spool-grams")?.value || "0").replace(",", ".")) || 0
      }));
      const usedIds = new Set(currentRows.map(r => r.spoolId));
      const nextSpool = state.spools.find(s => !usedIds.has(s.id) && s.slot >= 1 && s.slot <= 4) || state.spools.find(s => !usedIds.has(s.id)) || state.spools[0];
      currentRows.push({ spoolId: nextSpool ? nextSpool.id : "", grams: 0 });
      renderMultiSpoolRows(currentRows);
    });
  }

  // Read exact filament grams directly from a local .gcode file
  const gcodeFileInput = document.getElementById("gcode-file-input");
  if (gcodeFileInput) {
    gcodeFileInput.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      document.getElementById("print-filename").value = file.name;

      try {
        const statusVal = Number(document.getElementById("print-status")?.value || 1);
        let stopLayerVal = Math.round(Number(document.getElementById("print-stopped-layer")?.value || 0));
        if (statusVal !== 1 && file.size <= 150 * 1024 * 1024) {
          const fullText = await file.text();
          const profile = parseGcodeLayerProfileJs(fullText, file.name);
          if (profile) {
            state.layerProfiles = mergeLayerProfiles([profile], state.layerProfiles);
            totGramsInp.value = profile.totalGrams;
            if (stopLayerVal <= 0) {
              const editId = document.getElementById("print-id")?.value || "";
              const editingPrint = editId ? state.prints.find(x => x.id === editId) : null;
              let snap = getLiveSnapshotForTask(file.name, file.name, null);
              if (!snap && editingPrint?.taskUuid) {
                snap = Object.values(state.liveSnapshotsByFile || {}).find(s => s && s.taskUuid && s.taskUuid === editingPrint.taskUuid) || null;
              }
              if (snap && Number(snap.currentLayer || 0) > 0) {
                stopLayerVal = Math.round(Number(snap.currentLayer));
                if (stopLayerInp) stopLayerInp.value = stopLayerVal;
              }
            }
            if (stopLayerVal > 0 && applyLayerLookupInPrintModal(true)) {
              gcodeFileInput.value = "";
              return;
            }
            recalcPrintModalGrams();
            showToast(t("toastGcodeRead", { grams: profile.totalGrams }), "success");
            gcodeFileInput.value = "";
            return;
          }
        }
        // Read first 120KB and last 120KB of the .gcode file where Orca/ElegooSlicer writes filament used [g]
        const headBlob = file.slice(0, 120000);
        const tailBlob = file.size > 120000 ? file.slice(file.size - 120000) : null;
        const headText = await headBlob.text();
        const tailText = tailBlob ? await tailBlob.text() : "";
        const combined = headText + "\n" + tailText;

        // Match per-extruder "; filament used [g] = 56.4, 0, 0, 56.3" first to preserve slot indices
        const perSlotMatch = combined.match(/;\s*filament used \[g\]\s*=\s*([0-9.,;\s]+)/i);
        const totalMatch = combined.match(/;\s*total filament used \[g\]\s*=\s*([0-9.,;\s]+)/i);
        let parsedMultiRows = [];
        let sumGrams = 0;

        if (perSlotMatch && perSlotMatch[1]) {
          const rawTokens = perSlotMatch[1]
            .split(/[;,\s]+/)
            .map(v => parseFloat(v))
            .filter(v => !isNaN(v));
          const activeEntries = [];
          rawTokens.forEach((g, idx) => {
            if (g > 0.05) {
              const slotNum = idx + 1;
              const sp = state.spools.find(s => Number(s.slot) === slotNum) || state.spools[0];
              if (sp) activeEntries.push({ spoolId: sp.id, grams: round2(g) });
            }
          });
          if (activeEntries.length >= 2) {
            const combinedBySpool = new Map();
            for (const entry of activeEntries) {
              combinedBySpool.set(entry.spoolId, round2((combinedBySpool.get(entry.spoolId) || 0) + entry.grams));
            }
            parsedMultiRows = Array.from(combinedBySpool.entries()).map(([spoolId, grams]) => ({ spoolId, grams }));
            sumGrams = round2(parsedMultiRows.reduce((a, x) => a + x.grams, 0));
          } else {
            sumGrams = round2(rawTokens.filter(v => v > 0).reduce((a, b) => a + b, 0));
          }
        }
        if (sumGrams <= 0 && totalMatch && totalMatch[1]) {
          const parts = totalMatch[1]
            .split(/[;,\s]+/)
            .map(v => parseFloat(v))
            .filter(v => !isNaN(v) && v > 0);
          sumGrams = round2(parts.reduce((a, b) => a + b, 0));
        }

        if (sumGrams > 0) {
          totGramsInp.value = sumGrams;
          recalcPrintModalGrams();
          if (parsedMultiRows.length >= 2) {
            setPrintMultiMode(true, parsedMultiRows);
          }
          showToast(t("toastGcodeRead", { grams: sumGrams }), "success");
        }
      } catch (err) {
        console.warn("Errore lettura G-code:", err);
      }
      gcodeFileInput.value = "";
    });
  }

  document.getElementById("form-print").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("print-id").value;
    const filename = document.getElementById("print-filename").value.trim();
    const status = Number(document.getElementById("print-status").value || 1);
    const totalEstimatedGrams = round2(parseFloat(totGramsInp.value) || 0);
    const progressPct = Math.max(1, Math.min(100, Math.round(parseFloat(pctInp.value) || 100)));
    const isMulti = Boolean(document.getElementById("print-multi-toggle")?.checked);

    let newUsages = [];
    if (isMulti) {
      const bySpool = new Map();
      document.querySelectorAll("#print-multi-rows .multi-spool-row").forEach(row => {
        const sid = row.querySelector(".multi-spool-select")?.value || "";
        const g = round2(parseFloat(String(row.querySelector(".multi-spool-grams")?.value || "0").replace(",", ".")) || 0);
        if (sid && g > 0) {
          bySpool.set(sid, round2((bySpool.get(sid) || 0) + g));
        }
      });
      newUsages = Array.from(bySpool.entries()).map(([spoolId, grams]) => ({ spoolId, grams }));
      if (newUsages.length === 0) {
        showToast(t("errMultiSpoolRequired"), "error");
        return;
      }
    } else {
      const spoolId = document.getElementById("print-spool-select").value;
      const actualGramsSingle = round2(parseFloat(actualGramsInp.value) || 0);
      if (spoolId && actualGramsSingle > 0) {
        newUsages = [{ spoolId, grams: actualGramsSingle }];
      }
    }

    const primarySpoolId = newUsages[0]?.spoolId || document.getElementById("print-spool-select").value || "";
    const actualGrams = newUsages.length > 0
      ? round2(newUsages.reduce((a, u) => a + u.grams, 0))
      : round2(parseFloat(actualGramsInp.value) || 0);

    if (id) {
      const existing = state.prints.find(p => p.id === id);
      if (existing) {
        const oldUsages = existing.gramsDeducted ? getPrintSpoolUsages(existing) : [];
        adjustSpoolsForPrintUsages(state.spools, oldUsages, +1);
        adjustSpoolsForPrintUsages(state.spools, newUsages, -1);

        existing.filename = filename;
        existing.status = status;
        existing.spoolId = primarySpoolId;
        if (newUsages.length > 1) {
          existing.spoolUsages = newUsages;
        } else {
          delete existing.spoolUsages;
        }
        existing.spoolManuallyEdited = true;
        existing.userEditedPrint = true;
        existing.userEditedAt = Date.now();
        existing.totalEstimatedGrams = totalEstimatedGrams;
        existing.progressPct = progressPct;
        existing.actualGrams = actualGrams;
        existing.gramsDeducted = true;
        const stopLayerVal = Math.round(Number(document.getElementById("print-stopped-layer")?.value || 0));
        if (status !== 1 && stopLayerVal > 0) {
          existing.stoppedLayer = stopLayerVal;
          const lm = lookupExactLayerGrams(filename, stopLayerVal, 0, totalEstimatedGrams, null);
          if (lm) existing.exactLayerGcode = true;
        }
      }
    } else {
      adjustSpoolsForPrintUsages(state.spools, newUsages, -1);

      state.prints.unshift({
        id: "print-" + Date.now(),
        cloudTaskId: "manual-" + Date.now(),
        filename,
        status,
        spoolId: primarySpoolId,
        ...(newUsages.length > 1 ? { spoolUsages: newUsages } : {}),
        spoolManuallyEdited: true,
        userEditedPrint: true,
        userEditedAt: Date.now(),
        totalEstimatedGrams,
        progressPct,
        actualGrams,
        gramsDeducted: true,
        timestamp: Date.now()
      });
    }

    document.getElementById("modal-print").classList.add("hidden");
    await savePersistentState();
    renderAll();
    showToast(t("toastPrintSaved"), "success");
  });

  document.querySelectorAll("[data-close]").forEach(btn => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-close");
      document.getElementById(target).classList.add("hidden");
    });
  });

  async function syncMobileCloudNow() {
    const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
    if (!isLocalhost) return;

    const remoteBase = getConfiguredRemoteSyncUrl();
    const accountKey = getActiveAccountKey();
    if (!remoteBase || !state.auth.token || !accountKey) return;

    try {
      await loadPersistentState();
      const pushTs = state.updatedAt || Date.now();
      await postDbPayload(
        `${remoteBase}/api/data?account=${encodeURIComponent(accountKey)}`,
        accountKey,
        buildPersistentPayload(pushTs)
      );
      state.updatedAt = pushTs;
      renderAll();
    } catch {}
  }

  const btnMobileQr = document.getElementById("btn-mobile-qr");
  if (btnMobileQr) {
    btnMobileQr.addEventListener("click", () => {
      document.getElementById("modal-settings")?.classList.add("hidden");
      if (!state.auth.token) {
        showToast(t("errNotLoggedInQr"), "error");
        return;
      }
      renderMobileQrModal();
      document.getElementById("modal-mobile-qr").classList.remove("hidden");
      syncMobileCloudNow();
    });
  }

  const btnTheme = document.getElementById("btn-theme-settings");
  if (btnTheme) {
    btnTheme.addEventListener("click", () => {
      document.getElementById("modal-settings")?.classList.add("hidden");
      syncThemeModalInputs(currentUiTheme);
      document.getElementById("modal-theme").classList.remove("hidden");
    });
  }

  const syncPrecisionButtons = () => {
    document.querySelectorAll(".precision-btn").forEach(btn => {
      const target = btn.dataset.target;
      const dec = Number(btn.dataset.decimals);
      const cur = target === "history" ? currentDisplayPrecision.historyDecimals : currentDisplayPrecision.spoolDecimals;
      btn.classList.toggle("active", dec === cur);
    });
  };

  document.querySelectorAll(".precision-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.target;
      const dec = normalizeDisplayDecimals(btn.dataset.decimals);
      saveDisplayPrecision({
        spoolDecimals: target === "spool" ? dec : currentDisplayPrecision.spoolDecimals,
        historyDecimals: target === "history" ? dec : currentDisplayPrecision.historyDecimals
      });
      syncPrecisionButtons();
      renderAll();
    });
  });

  const updatePurgeLControls = (rawL) => {
    const lVal = Math.max(0, Math.min(2000, Math.round(Number(rawL) || 0)));
    const refund = computeSlicerStartPurgeRefundGrams(lVal);
    const summaryEl = document.getElementById("purge-l-summary");
    if (summaryEl) {
      summaryEl.innerHTML = t("purgeLSummary", { grams: refund.toFixed(1) });
    }
    document.querySelectorAll(".purge-l-btn").forEach(btn => {
      btn.classList.toggle("active", Number(btn.dataset.l) === lVal);
    });
  };

  const refreshPostProcessBtn = async () => {
    const btn = document.getElementById("btn-slicer-postprocess");
    const lbl = document.getElementById("btn-slicer-postprocess-label");
    if (!btn) return;
    const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
    if (!isLocalhost) {
      btn.classList.add("hidden");
      return;
    }
    try {
      const resp = await fetch("/api/slicer/postprocess-status", { cache: "no-store" });
      if (!resp.ok) {
        btn.classList.add("hidden");
        return;
      }
      const d = await resp.json();
      if (!d || !d.ok) {
        btn.classList.add("hidden");
        return;
      }
      btn.classList.remove("hidden");
      if (lbl) {
        lbl.textContent = d.installedCount > 0
          ? t("btnSlicerPostProcessActive", { installed: d.installedCount, total: d.totalCount })
          : t("btnSlicerPostProcess");
      }
    } catch {
      btn.classList.add("hidden");
    }
  };

  const btnSlicerPostProcess = document.getElementById("btn-slicer-postprocess");
  if (btnSlicerPostProcess) {
    btnSlicerPostProcess.addEventListener("click", async () => {
      try {
        const resp = await fetch("/api/slicer/install-postprocess", { method: "POST" });
        const d = await resp.json();
        if (d && d.ok) {
          showToast(t("toastPostProcessInstalled", { count: d.updatedCount || 0 }), "success");
          await refreshPostProcessBtn();
        } else {
          showToast(t("toastPostProcessFailed", { msg: d?.error || "error" }), "error");
        }
      } catch (err) {
        showToast(t("toastPostProcessFailed", { msg: err.message || err }), "error");
      }
    });
  }

  const printStatusSelect = document.getElementById("print-status");
  if (printStatusSelect) {
    printStatusSelect.addEventListener("change", () => {
      const stopGroup = document.getElementById("print-stopped-layer-group");
      if (stopGroup) stopGroup.classList.toggle("hidden", Number(printStatusSelect.value) === 1);
    });
  }

  const btnAppSettings = document.getElementById("btn-app-settings");
  if (btnAppSettings) {
    btnAppSettings.addEventListener("click", () => {
      const ps = normalizePurgeSettings(state.purgeSettings);
      const lInp = document.getElementById("setting-start-purge-l");
      if (lInp) lInp.value = ps.startPurgeL;
      const infoBox = document.getElementById("purge-info-box");
      if (infoBox) infoBox.classList.add("hidden");
      updatePurgeLControls(ps.startPurgeL);
      syncPrecisionButtons();
      refreshPostProcessBtn();
      document.getElementById("modal-settings").classList.remove("hidden");
    });
  }

  const btnPurgeInfoToggle = document.getElementById("btn-purge-info-toggle");
  if (btnPurgeInfoToggle) {
    btnPurgeInfoToggle.addEventListener("click", () => {
      const infoBox = document.getElementById("purge-info-box");
      if (infoBox) infoBox.classList.toggle("hidden");
    });
  }

  const startPurgeLInp = document.getElementById("setting-start-purge-l");
  if (startPurgeLInp) {
    startPurgeLInp.addEventListener("input", () => {
      updatePurgeLControls(startPurgeLInp.value);
    });
  }

  document.querySelectorAll(".purge-l-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.l || "200";
      if (startPurgeLInp) startPurgeLInp.value = val;
      updatePurgeLControls(val);
    });
  });

  const formPurgeSettings = document.getElementById("form-purge-settings");
  if (formPurgeSettings) {
    formPurgeSettings.addEventListener("submit", async (e) => {
      e.preventDefault();
      state.purgeSettings = normalizePurgeSettings({
        startPurgeL: document.getElementById("setting-start-purge-l").value,
        updatedAt: Date.now()
      });
      const saved = await savePersistentState();
      if (saved) showToast(t("toastPurgeSettingsSaved"), "success");
      else showToast(t("errSaveServer"), "error");
    });
  }

  const quickPurgeSpool = document.getElementById("quick-purge-spool");
  const quickPurgeGrams = document.getElementById("quick-purge-grams");
  if (quickPurgeSpool) quickPurgeSpool.addEventListener("change", updateQuickPurgePreview);
  if (quickPurgeGrams) quickPurgeGrams.addEventListener("input", updateQuickPurgePreview);
  document.querySelectorAll(".purge-preset-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      if (quickPurgeGrams) {
        quickPurgeGrams.value = btn.dataset.grams || "1.0";
        updateQuickPurgePreview();
      }
    });
  });

  const formQuickPurge = document.getElementById("form-quick-purge");
  if (formQuickPurge) {
    formQuickPurge.addEventListener("submit", async (e) => {
      e.preventDefault();
      const spoolId = document.getElementById("quick-purge-spool").value;
      const grams = round2(parseFloat(String(document.getElementById("quick-purge-grams").value || "0").replace(",", ".")) || 0);
      const note = String(document.getElementById("quick-purge-note").value || "").trim();
      if (!spoolId || !(grams > 0)) {
        showToast(t("errInvalidPurgeGrams"), "error");
        return;
      }
      const targetSpool = state.spools.find(s => s.id === spoolId);
      if (!targetSpool) return;
      const now = Date.now();
      const rand = Math.random().toString(36).slice(2, 6);
      adjustSpoolsForPrintUsages(state.spools, [{ spoolId: targetSpool.id, grams }], -1);
      state.prints.unshift({
        id: "purge-" + now + "-" + rand,
        cloudTaskId: "manual-purge-" + now + "-" + rand,
        filename: note || t("manualPurgeDefaultName"),
        entryType: "purge",
        purgeSource: "manual",
        status: 1,
        spoolId: targetSpool.id,
        ...(targetSpool.slot >= 1 && targetSpool.slot <= 4 ? { lastSlot: Number(targetSpool.slot) } : {}),
        totalEstimatedGrams: grams,
        progressPct: 100,
        actualGrams: grams,
        gramsDeducted: true,
        timestamp: now
      });
      state.prints.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      document.getElementById("modal-quick-purge").classList.add("hidden");
      renderAll();
      const saved = await savePersistentState();
      if (saved) showToast(t("toastPurgeRecorded", { grams }), "success");
      else showToast(t("errSaveServer"), "error");
    });
  }

  const themePresetsGrid = document.getElementById("theme-presets-grid");
  if (themePresetsGrid) {
    themePresetsGrid.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-preset-id]");
      if (!btn) return;
      const preset = UI_THEME_PRESETS.find(p => p.id === btn.dataset.presetId);
      if (!preset) return;
      applyUiTheme({ accent: preset.accent, bgBase: preset.bgBase, bgCard: preset.bgCard }, true);
    });
  }

  const themeFieldBindings = [
    ["accent", "theme-accent-picker", "theme-accent-hex"],
    ["bgBase", "theme-bg-picker", "theme-bg-hex"],
    ["bgCard", "theme-card-picker", "theme-card-hex"]
  ];
  for (const [fieldKey, pickerId, hexId] of themeFieldBindings) {
    const picker = document.getElementById(pickerId);
    const hexInp = document.getElementById(hexId);
    if (picker) {
      picker.addEventListener("input", () => {
        applyUiTheme({ ...currentUiTheme, [fieldKey]: picker.value }, true);
      });
    }
    if (hexInp) {
      hexInp.addEventListener("input", () => {
        const clean = hexInp.value.trim();
        const withHash = clean.startsWith("#") ? clean : `#${clean}`;
        if (/^#[0-9A-Fa-f]{6}$/.test(withHash)) {
          applyUiTheme({ ...currentUiTheme, [fieldKey]: withHash }, true);
        }
      });
    }
  }

  document.querySelectorAll(".theme-swatch").forEach(sw => {
    sw.addEventListener("click", () => {
      const f = sw.dataset.themeField;
      const c = sw.dataset.color;
      if (!f || !c) return;
      applyUiTheme({ ...currentUiTheme, [f]: c }, true);
    });
  });

  const btnThemeReset = document.getElementById("btn-theme-reset");
  if (btnThemeReset) {
    btnThemeReset.addEventListener("click", () => {
      applyUiTheme(DEFAULT_UI_THEME, true);
      showToast(t("toastThemeReset"), "success");
    });
  }
}

function round1(num) {
  return Math.round((Number(num) + Number.EPSILON) * 10) / 10;
}

function round2(num) {
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}

const DISPLAY_PRECISION_STORAGE_KEY = "yfm_display_precision";

function normalizeDisplayDecimals(val) {
  return Number(val) >= 1 ? 1 : 0;
}

function loadDisplayPrecision() {
  try {
    const raw = JSON.parse(localStorage.getItem(DISPLAY_PRECISION_STORAGE_KEY) || "null");
    return {
      spoolDecimals: normalizeDisplayDecimals(raw?.spoolDecimals),
      historyDecimals: normalizeDisplayDecimals(raw?.historyDecimals)
    };
  } catch {
    return { spoolDecimals: 0, historyDecimals: 0 };
  }
}

let currentDisplayPrecision = loadDisplayPrecision();

function saveDisplayPrecision(next) {
  currentDisplayPrecision = {
    spoolDecimals: normalizeDisplayDecimals(next?.spoolDecimals),
    historyDecimals: normalizeDisplayDecimals(next?.historyDecimals)
  };
  try {
    localStorage.setItem(DISPLAY_PRECISION_STORAGE_KEY, JSON.stringify(currentDisplayPrecision));
  } catch {}
}

function formatGrams(value, decimals = 0, opts = {}) {
  const num = round2(value);
  const d = normalizeDisplayDecimals(decimals);
  if (d === 0) {
    if (opts.keepSubGram && num !== 0 && Math.abs(num) < 0.5) {
      return String(num);
    }
    return String(Math.round(num));
  }
  return num.toFixed(d);
}

function formatInitialWeight(value, decimals = 0) {
  const num = round2(value);
  return Number.isInteger(num) ? String(Math.round(num)) : formatGrams(num, decimals);
}

function normalizeLayerProfile(raw) {
  if (!raw || typeof raw !== "object") return null;
  const filename = String(raw.filename || "").trim();
  const baseName = filename ? filename.split("/").pop().split("\\").pop() : "";
  const fileKey = String(raw.fileKey || normalizeFileKey(baseName)).trim().toLowerCase();
  if (!fileKey || !Array.isArray(raw.points) || raw.points.length === 0) return null;
  const points = raw.points
    .filter(pt => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])))
    .map(pt => {
      const l = Math.max(0, Math.round(Number(pt[0])));
      const g = Math.max(0, round2(Number(pt[1])));
      if (pt.length >= 4 && Number.isFinite(Number(pt[2])) && Number.isFinite(Number(pt[3]))) {
        const sec = Math.max(0, Math.round(Number(pt[2]) * 10) / 10);
        const pct = Math.max(0, Math.min(100, round2(Number(pt[3]))));
        return [l, g, sec, pct];
      }
      if (pt.length >= 3 && Number.isFinite(Number(pt[2]))) {
        const sec = Math.max(0, Math.round(Number(pt[2]) * 10) / 10);
        return [l, g, sec];
      }
      return [l, g];
    })
    .sort((a, b) => a[0] - b[0]);
  if (points.length === 0) return null;
  const totalLayers = Math.max(1, Math.round(Number(raw.totalLayers || (points[points.length - 1][0] + 1))));
  const totalGrams = Math.max(0, round2(Number(raw.totalGrams || points[points.length - 1][1])));
  if (totalGrams <= 0) return null;
  let byT;
  if (raw.byT && typeof raw.byT === "object") {
    const clean = {};
    for (const [k, arr] of Object.entries(raw.byT)) {
      if (!Array.isArray(arr) || arr.length === 0) continue;
      const pts = arr
        .filter(pt => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])))
        .map(pt => [Math.max(0, Math.round(Number(pt[0]))), Math.max(0, round2(Number(pt[1])))])
        .sort((a, b) => a[0] - b[0]);
      if (pts.length > 0) clean[String(k)] = pts;
    }
    if (Object.keys(clean).length >= 2) byT = clean;
  }
  return {
    filename: baseName || fileKey,
    fileKey,
    totalLayers,
    totalGrams,
    points,
    ...(byT ? { byT } : {}),
    createdAt: Math.max(0, Number(raw.createdAt || Date.now()))
  };
}

function mergeLayerProfiles(primaryList, secondaryList) {
  const byKey = new Map();
  const addAll = (list) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const p = normalizeLayerProfile(raw);
      if (!p) continue;
      const prev = byKey.get(p.fileKey);
      if (!prev || p.createdAt >= prev.createdAt) {
        byKey.set(p.fileKey, p);
      }
    }
  };
  addAll(secondaryList);
  addAll(primaryList);
  return Array.from(byKey.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 40);
}

function interpolateLayerColumn(points, targetLayer, colIdx) {
  if (!Array.isArray(points) || points.length === 0) return null;
  const layer = Math.max(0, Number(targetLayer || 0));
  const valAt = (pt) => (Array.isArray(pt) && pt.length > colIdx && Number.isFinite(Number(pt[colIdx]))) ? Number(pt[colIdx]) : null;
  if (layer <= points[0][0]) return valAt(points[0]);
  const last = points[points.length - 1];
  if (layer >= last[0]) return valAt(last);
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1];
    const p1 = points[i];
    if (layer <= p1[0]) {
      const v0 = valAt(p0);
      const v1 = valAt(p1);
      if (v0 === null || v1 === null) return null;
      const span = p1[0] - p0[0];
      if (span <= 0) return v1;
      const frac = (layer - p0[0]) / span;
      return v0 + (v1 - v0) * frac;
    }
  }
  return valAt(last);
}

function interpolateLayerPoints(points, targetLayer) {
  const v = interpolateLayerColumn(points, targetLayer, 1);
  return v === null ? 0 : round2(v);
}

function lookupExactLayerGrams(filename, stoppedLayer, totalLayers, totalEstimatedGrams, fileMeta, timingHint = null) {
  const stopL = Math.round(Number(stoppedLayer || 0));
  if (stopL <= 0) return null;
  const list = Array.isArray(state.layerProfiles) ? state.layerProfiles : [];
  if (list.length === 0) return null;
  const targetKey = normalizeFileKey(filename);
  let profile = list.find(p => p && p.fileKey === targetKey) || null;
  let matchedBy = "exact";
  if (!profile && totalLayers > 0 && totalEstimatedGrams > 0) {
    const tolG = Math.max(0.5, totalEstimatedGrams * 0.02);
    profile = list.find(p =>
      p &&
      Math.abs(Number(p.totalLayers || 0) - Number(totalLayers)) <= 2 &&
      Math.abs(Number(p.totalGrams || 0) - Number(totalEstimatedGrams)) <= tolG
    ) || null;
    matchedBy = "fuzzy";
  }
  if (!profile || !Array.isArray(profile.points) || profile.points.length === 0) return null;

  const lastPtLayer = Number(profile.points[profile.points.length - 1][0] || 0);
  const profileTotalLayers = Number(profile.totalLayers || totalLayers || 1);
  const isOneBased = lastPtLayer >= profileTotalLayers;
  const maxIdx = isOneBased ? lastPtLayer : Math.max(0, profileTotalLayers - 1);
  const curIdx = isOneBased
    ? Math.max(0, Math.min(maxIdx, stopL))
    : Math.max(0, Math.min(maxIdx, stopL - 1));
  const prevIdx = isOneBased
    ? Math.max(0, Math.min(maxIdx, stopL - 1))
    : (stopL >= 2 ? Math.max(0, Math.min(maxIdx, stopL - 2)) : -1);

  let evalLayer = curIdx;
  let layerFrac = null;
  let fracMethod = "";
  let scaleFirstLayer = false;

  if (timingHint && typeof timingHint === "object") {
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const snapDur = Number(timingHint.printDuration || 0);
    const extraSec = (
      Number(timingHint.endTimeMs || 0) > 0 &&
      Number(timingHint.lastPrintingAt || 0) > 0 &&
      Number(timingHint.endTimeMs) > Number(timingHint.lastPrintingAt) &&
      !timingHint.wasPaused
    )
      ? Math.min(90, (Number(timingHint.endTimeMs) - Number(timingHint.lastPrintingAt)) / 1000)
      : 0;
    const stopDurSec = snapDur > 0 ? (snapDur + extraSec) : 0;

    const t0 = prevIdx >= 0 ? interpolateLayerColumn(profile.points, prevIdx, 2) : 0;
    const t1 = interpolateLayerColumn(profile.points, curIdx, 2);
    const layerDurSec = (t0 !== null && t1 !== null && t1 > t0) ? (t1 - t0) : 0;

    const b0 = prevIdx >= 0 ? interpolateLayerColumn(profile.points, prevIdx, 3) : 0;
    const b1 = interpolateLayerColumn(profile.points, curIdx, 3);
    const bSpan = (b0 !== null && b1 !== null && b1 > b0) ? (b1 - b0) : 0;

    let byteFrac = null;
    const progVal = Number(timingHint.progress || 0);
    if (bSpan >= 1.0 && progVal > 0 && progVal < 100) {
      const pMid = progVal + 0.5;
      if (pMid >= b0 - 0.5 && pMid <= b1 + 0.5) {
        byteFrac = clamp01((pMid - b0) / bSpan);
      }
    }

    const enteredLayer = Number(timingHint.layerEnteredAtLayer || 0);
    const enteredDur = Number(timingHint.layerEnteredAtDurSec || 0);
    const prevLastDur = Number(timingHint.prevLayerLastDurSec || 0);

    let frac = 0.5;
    if (
      layerDurSec >= 3 &&
      enteredLayer === stopL &&
      enteredDur > 0 &&
      prevLastDur > 0 &&
      enteredDur >= prevLastDur &&
      stopDurSec >= prevLastDur
    ) {
      const lowerEntry = Math.max(prevLastDur, enteredDur - layerDurSec);
      const upperEntry = enteredDur;
      const entryDur = (lowerEntry + upperEntry) / 2;
      frac = clamp01((stopDurSec - entryDur) / layerDurSec);
      fracMethod = "layer_time";
    } else if (
      layerDurSec >= 3 &&
      enteredLayer === stopL &&
      enteredDur > 0 &&
      stopDurSec > enteredDur
    ) {
      const minElapsed = stopDurSec - enteredDur;
      const minFrac = clamp01(minElapsed / layerDurSec);
      if (byteFrac !== null && byteFrac >= minFrac - 0.1) {
        frac = Math.max(minFrac, byteFrac);
        fracMethod = "byte_progress";
      } else if (t0 !== null && t1 !== null && stopDurSec >= t0 && stopDurSec <= t1) {
        frac = Math.max(minFrac, clamp01((stopDurSec - t0) / layerDurSec));
        fracMethod = "global_time";
      } else {
        frac = clamp01((minElapsed + Math.min(30, layerDurSec * 0.25)) / layerDurSec);
        fracMethod = "layer_elapsed";
      }
    } else if (byteFrac !== null) {
      frac = byteFrac;
      fracMethod = "byte_progress";
    } else if (layerDurSec >= 3 && stopDurSec > 0 && t0 !== null && t1 !== null && stopDurSec >= t0 && stopDurSec <= t1) {
      frac = clamp01((stopDurSec - t0) / layerDurSec);
      fracMethod = "global_time";
    } else {
      frac = 0.5;
      fracMethod = "midpoint";
    }

    layerFrac = round2(frac);
    if (prevIdx >= 0) {
      evalLayer = prevIdx + frac;
    } else {
      evalLayer = 0;
      scaleFirstLayer = true;
    }
  }

  const exactGrams = scaleFirstLayer
    ? round2(interpolateLayerPoints(profile.points, 0) * layerFrac)
    : interpolateLayerPoints(profile.points, evalLayer);
  if (!(exactGrams > 0)) return null;
  let spoolUsages;
  if (profile.byT && typeof profile.byT === "object") {
    const bySpool = new Map();
    let sumT = 0;
    for (const [tKey, pts] of Object.entries(profile.byT)) {
      const gRaw = interpolateLayerPoints(pts, evalLayer);
      const g = scaleFirstLayer ? round2(gRaw * layerFrac) : gRaw;
      if (g > 0.01) {
        sumT += g;
        const slotNum = Number(tKey) + 1;
        const sp = state.spools.find(s => Number(s.slot) === slotNum) || state.spools[0];
        if (sp) bySpool.set(sp.id, round2((bySpool.get(sp.id) || 0) + g));
      }
    }
    if (bySpool.size >= 2 && sumT > 0) {
      const usages = Array.from(bySpool.entries())
        .map(([spoolId, grams]) => ({ spoolId, grams: round2((grams * exactGrams) / sumT) }))
        .sort((a, b) => b.grams - a.grams);
      const diff = round2(exactGrams - usages.reduce((a, u) => a + u.grams, 0));
      if (diff !== 0 && usages[0]) usages[0].grams = Math.max(0, round2(usages[0].grams + diff));
      spoolUsages = usages.filter(u => u.grams > 0);
    }
  }
  return {
    exactGrams,
    ...(spoolUsages && spoolUsages.length >= 2 ? { spoolUsages } : {}),
    ...(layerFrac !== null ? { layerFrac, fracMethod } : {}),
    totalLayers: Number(profile.totalLayers || totalLayers || 0),
    matchedBy
  };
}

function parseDurationStringSecJs(raw) {
  let total = 0;
  const rx = /(\d+(?:\.\d+)?)\s*(d|h|m|s)/gi;
  let m;
  while ((m = rx.exec(String(raw || ""))) !== null) {
    const v = parseFloat(m[1]);
    if (!Number.isFinite(v)) continue;
    const u = m[2].toLowerCase();
    if (u === "d") total += v * 86400;
    else if (u === "h") total += v * 3600;
    else if (u === "m") total += v * 60;
    else if (u === "s") total += v;
  }
  return total;
}

function downsampleLayerPointsJs(rawPts, maxPts) {
  if (!Array.isArray(rawPts) || rawPts.length === 0) return [];
  if (rawPts.length <= maxPts) return rawPts;
  const out = [];
  const lastIdx = rawPts.length - 1;
  let prevIdx = -1;
  for (let i = 0; i < maxPts; i++) {
    const idx = Math.round((i * lastIdx) / (maxPts - 1));
    if (idx === prevIdx) continue;
    prevIdx = idx;
    out.push(rawPts[idx]);
  }
  return out;
}

function parseGcodeLayerProfileJs(fullText, filename) {
  const text = String(fullText || "");
  const totalBytes = Math.max(1, text.length);
  const lines = text.split(/\r?\n/);
  const mmByT = [0, 0, 0, 0];
  let relativeE = true;
  let relativeXYZ = false;
  let lastE = 0;
  let curX = 0;
  let curY = 0;
  let curZ = 0;
  let curF = 1800;
  let cumSec = 0;
  let modelTimeMetaSec = 0;
  let estTimeMetaSec = 0;
  let bytesRead = 0;
  let curLayer = -1;
  let curT = 0;
  let layerCountMeta = 0;
  let footerMm = [];
  let footerGrams = [];
  let totalGramsMeta = 0;
  let densities = [];
  let diameters = [];
  const snapshots = [];
  const recordSnap = () => {
    if (curLayer < 0) return;
    const bytePct = Math.min(100, Math.max(0, (bytesRead / totalBytes) * 100));
    if (snapshots.length > 0 && snapshots[snapshots.length - 1][0] === curLayer) {
      snapshots[snapshots.length - 1] = [curLayer, mmByT[0], mmByT[1], mmByT[2], mmByT[3], cumSec, bytePct];
    } else {
      snapshots.push([curLayer, mmByT[0], mmByT[1], mmByT[2], mmByT[3], cumSec, bytePct]);
    }
  };
  const parseNums = (s) => String(s || "").split(/[;,\s]+/).map(v => parseFloat(v)).filter(v => Number.isFinite(v));
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    bytesRead += raw.length + 1;
    if (!raw) continue;
    if (raw[0] === ";") {
      const ml = raw.match(/^;\s*LAYER:(\d+)/i) || raw.match(/^;\s*layer_num\s*=\s*(\d+)/i);
      if (ml) { recordSnap(); curLayer = parseInt(ml[1], 10); continue; }
      const mc = raw.match(/^;\s*LAYER_COUNT:(\d+)/i);
      if (mc) { layerCountMeta = Math.max(layerCountMeta, parseInt(mc[1], 10)); continue; }
      const mtIdx = raw.toLowerCase().indexOf("model printing time:");
      if (mtIdx >= 0) {
        let sub = raw.slice(mtIdx + 20);
        const nextSemi = sub.indexOf(";");
        if (nextSemi >= 0) sub = sub.slice(0, nextSemi);
        const sec = parseDurationStringSecJs(sub);
        if (sec > 0) modelTimeMetaSec = sec;
      }
      const eq = raw.indexOf("=");
      if (eq > 0) {
        if (/filament used \[mm\]/i.test(raw)) footerMm = parseNums(raw.slice(eq + 1));
        else if (/total filament used \[g\]/i.test(raw)) totalGramsMeta = parseNums(raw.slice(eq + 1)).filter(v => v > 0).reduce((a, b) => a + b, 0);
        else if (/filament used \[g\]/i.test(raw)) footerGrams = parseNums(raw.slice(eq + 1));
        else if (/filament_density/i.test(raw)) densities = parseNums(raw.slice(eq + 1));
        else if (/filament_diameter/i.test(raw)) diameters = parseNums(raw.slice(eq + 1));
        else if (/estimated printing time \(normal mode\)/i.test(raw)) {
          const sec = parseDurationStringSecJs(raw.slice(eq + 1));
          if (sec > 0) estTimeMetaSec = sec;
        }
      }
      continue;
    }
    const semi = raw.indexOf(";");
    const line = (semi >= 0 ? raw.slice(0, semi) : raw).trim();
    if (!line) continue;
    const ch = line[0].toUpperCase();
    if (ch === "G") {
      if ((line[1] === "0" || line[1] === "1" || line[1] === "2" || line[1] === "3") && (line.length === 2 || line[2] === " " || line[2] === "\t")) {
        let dx = 0, dy = 0, dz = 0, deltaE = 0, hasE = false;
        const toks = line.split(/\s+/);
        for (let k = 1; k < toks.length; k++) {
          const tok = toks[k];
          if (tok.length < 2) continue;
          const ax = tok[0].toUpperCase();
          if (ax !== "X" && ax !== "Y" && ax !== "Z" && ax !== "E" && ax !== "F") continue;
          const val = parseFloat(tok.slice(1));
          if (!Number.isFinite(val)) continue;
          if (ax === "X") {
            if (relativeXYZ) { dx = val; curX += val; } else { dx = val - curX; curX = val; }
          } else if (ax === "Y") {
            if (relativeXYZ) { dy = val; curY += val; } else { dy = val - curY; curY = val; }
          } else if (ax === "Z") {
            if (relativeXYZ) { dz = val; curZ += val; } else { dz = val - curZ; curZ = val; }
          } else if (ax === "E") {
            hasE = true;
            deltaE = relativeE ? val : (val - lastE);
            if (!relativeE) lastE = val;
          } else if (ax === "F" && val > 0) {
            curF = val;
          }
        }
        if (curLayer >= 0) {
          if (hasE) mmByT[curT] += deltaE;
          if (curF > 0) {
            const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (dist > 0) cumSec += dist / (curF / 60);
            else if (hasE && Math.abs(deltaE) > 0) cumSec += Math.abs(deltaE) / (curF / 60);
          }
        }
      } else if (line[1] === "4" && (line.length === 2 || line[2] === " " || line[2] === "\t")) {
        if (curLayer >= 0) {
          const toks = line.split(/\s+/);
          for (let k = 1; k < toks.length; k++) {
            const tok = toks[k];
            if (tok.length < 2) continue;
            const ax = tok[0].toUpperCase();
            const val = parseFloat(tok.slice(1));
            if (!Number.isFinite(val) || val <= 0) continue;
            if (ax === "P") cumSec += val / 1000;
            else if (ax === "S") cumSec += val;
          }
        }
      } else if (/^G90\b/i.test(line)) {
        relativeXYZ = false;
      } else if (/^G91\b/i.test(line)) {
        relativeXYZ = true;
      } else if (/^G92\b/i.test(line)) {
        const toks = line.split(/\s+/);
        for (let k = 1; k < toks.length; k++) {
          const tok = toks[k];
          if (tok.length < 2) continue;
          const ax = tok[0].toUpperCase();
          const val = parseFloat(tok.slice(1));
          if (!Number.isFinite(val)) continue;
          if (ax === "X") curX = val;
          else if (ax === "Y") curY = val;
          else if (ax === "Z") curZ = val;
          else if (ax === "E") lastE = val;
        }
      }
    } else if (ch === "M") {
      if (/^M83\b/i.test(line)) relativeE = true;
      else if (/^M82\b/i.test(line)) relativeE = false;
      else if (/^M6211\b/i.test(line)) {
        const mt = line.match(/(?:^|\s)T(\d+)/i);
        if (mt) {
          const ti = parseInt(mt[1], 10);
          if (ti >= 0 && ti < 4) curT = ti;
        }
        if (curLayer >= 0) {
          const ml = line.match(/(?:^|\s)L(\d+(?:\.\d+)?)/i);
          if (ml) {
            const lv = parseFloat(ml[1]);
            if (lv > 67) mmByT[curT] += lv - 67;
          }
          cumSec += 60;
        }
      }
    } else if (ch === "T" && line.length <= 3) {
      const ti = parseInt(line.slice(1), 10);
      if (ti >= 0 && ti < 4) curT = ti;
    }
  }
  recordSnap();
  const gPerMm = [0, 1, 2, 3].map(t => {
    if (footerGrams[t] > 0.01 && footerMm[t] > 1) return footerGrams[t] / footerMm[t];
    const dens = densities[t] > 0.2 ? densities[t] : 1.24;
    const diam = diameters[t] > 0.5 ? diameters[t] : 1.75;
    return dens * Math.PI * (diam / 2) * (diam / 2) / 1000;
  });
  let slicerTotal = totalGramsMeta > 0 ? totalGramsMeta : footerGrams.filter(v => v > 0).reduce((a, b) => a + b, 0);
  const trackedFinal = [0, 1, 2, 3].reduce((a, t) => a + Math.max(0, mmByT[t]) * gPerMm[t], 0);
  if (slicerTotal <= 0) slicerTotal = trackedFinal;
  if (snapshots.length === 0 || slicerTotal <= 0) return null;
  const diff = slicerTotal - trackedFinal;
  const startOverhead = diff > 0 && diff <= 3 ? diff : 0;
  let scale = 1;
  if (trackedFinal > 0.1 && Math.abs(diff) > 0.05) {
    const c = Math.max(0.1, slicerTotal - startOverhead) / trackedFinal;
    if (c >= 0.85 && c <= 1.15) scale = c;
  }
  const targetModelSec = modelTimeMetaSec > 0 ? modelTimeMetaSec : (estTimeMetaSec > 150 ? estTimeMetaSec - 110 : estTimeMetaSec);
  const rawTotalSec = snapshots.length > 0 ? snapshots[snapshots.length - 1][5] : 0;
  const timeScale = (targetModelSec > 0 && rawTotalSec > 0) ? (targetModelSec / rawTotalSec) : 1;
  const activeTools = [0, 1, 2, 3].filter(t => mmByT[t] * gPerMm[t] > 0.05);
  const rawPoints = snapshots.map(s => {
    let sum = startOverhead;
    for (let t = 0; t < 4; t++) sum += Math.max(0, s[t + 1]) * gPerMm[t] * scale;
    return [s[0], round2(Math.min(slicerTotal, sum)), Math.round(s[5] * timeScale * 10) / 10, round2(s[6])];
  });
  const points = downsampleLayerPointsJs(rawPoints, 250);
  const byT = {};
  if (activeTools.length >= 2) {
    for (const t of activeTools) {
      const tPts = snapshots.map(s => [s[0], round2(Math.max(0, s[t + 1]) * gPerMm[t] * scale)]);
      byT[String(t)] = downsampleLayerPointsJs(tPts, 120);
    }
  }
  return normalizeLayerProfile({
    filename,
    totalLayers: layerCountMeta > 0 ? layerCountMeta : snapshots[snapshots.length - 1][0] + 1,
    totalGrams: round2(slicerTotal),
    points,
    ...(activeTools.length >= 2 ? { byT } : {}),
    createdAt: Date.now()
  });
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
