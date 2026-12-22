(() => {
  "use strict";
  let lang = "cs";
  let dict = {};
  let selectedLicensePath = "";
  let allBoards = [];
  let allSensors = [];
  let allTransports = [];
  let selectedTransports = new Set(["cloudflare_https"]);
  let lastGeneratedFiles = {};
  let lastChecksText = "";
  let lastSnippetText = "";

  const $ = (id) => document.getElementById(id);
  const setBadge = (id, text, kind = "") => {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.className = `badge${kind ? " " + kind : ""}`;
  };
  const setBanner = (kind, text, showRetry = false) => {
    const box = $("conn-banner");
    const txt = $("conn-banner-text");
    const retry = $("btn-conn-retry");
    if (box) box.className = `status-banner ${kind}`;
    if (txt) txt.textContent = text;
    if (retry) retry.hidden = !showRetry;
  };
  const friendlyError = (errMsg, status = null) => {
    const raw = String(errMsg || "");
    if (status === 503 || /503|unavailable|ECONNREFUSED|ENOTFOUND|fetch failed/i.test(raw)) {
      return dict.errUnreachable || "Server or station is currently unreachable (HTTP 503).";
    }
    if (status === 401 || status === 403) {
      return lang === "en" ? "Access denied — check your access token." : "Přístup zamítnut — zkontrolujte přístupový token.";
    }
    return raw || (lang === "en" ? "Action failed. Try again." : "Akce se nezdařila. Zkuste to znovu.");
  };
  const appendLog = (msg) => {
    const el = $("fw-log");
    if (!el) return;
    const ts = new Date().toLocaleTimeString();
    el.textContent = (el.textContent === "Ready." ? "" : el.textContent + "\n") + `[${ts}] ${msg}`;
    el.scrollTop = el.scrollHeight;
  };
  const setJson = (id, obj) => {
    const el = $(id);
    if (el) el.textContent = JSON.stringify(obj, null, 2);
  };

  async function applyLang(next) {
    lang = next === "en" ? "en" : "cs";
    dict = await window.skyDesktop.desktop.getTranslations(lang);
    document.documentElement.lang = lang;
    for (const el of document.querySelectorAll("[data-i18n]")) {
      const k = el.getAttribute("data-i18n");
      if (dict[k]) el.textContent = dict[k];
    }
    for (const el of document.querySelectorAll("[data-i18n-placeholder]")) {
      const k = el.getAttribute("data-i18n-placeholder");
      if (dict[k]) el.placeholder = dict[k];
    }
    $("btn-lang-cs").classList.toggle("active", lang === "cs");
    $("btn-lang-en").classList.toggle("active", lang === "en");
    if (allTransports.length) renderTransports();
  }

  for (const tab of document.querySelectorAll(".tab")) {
    tab.addEventListener("click", () => {
      const id = tab.dataset.tab;
      for (const t of document.querySelectorAll(".tab")) t.classList.toggle("active", t === tab);
      for (const p of document.querySelectorAll(".panel")) p.classList.toggle("active", p.id === `panel-${id}`);
    });
  }

  $("btn-lang-cs").addEventListener("click", () => applyLang("cs"));
  $("btn-lang-en").addEventListener("click", () => applyLang("en"));

  // ---- CONNECTION & UPDATER (DEFAULT LANDING TAB) ----
  async function testConnection() {
    setBadge("conn-badge", "…", "warn");
    const res = await window.skyDesktop.companion.runDiagnostics();
    if (res?.ok) {
      setBadge("conn-badge", lang === "en" ? "Connected" : "Připojeno", "ok");
      setBanner("ok", dict.bannerConnected || "Connected.", false);
      $("conn-status").textContent = dict.bannerConnected || "Connected.";
    } else {
      const msg = friendlyError(res?.error, res?.status || null);
      setBadge("conn-badge", res?.status ? `HTTP ${res.status}` : (lang === "en" ? "Offline" : "Nedostupné"), "err");
      setBanner("err", msg, true);
      $("conn-status").textContent = msg;
    }
    setJson("out-companion", res);
  }

  function formatMb(bytes) {
    return (Math.max(0, Number(bytes || 0)) / (1024 * 1024)).toFixed(1);
  }

  function renderUpdater(st) {
    if (!st) return;
    $("sel-upd-channel").value = st.channel || "stable";
    const phase = st.phase || "";
    const kind = (st.status === "available" || st.status === "downloaded" || phase === "DOWNLOAD_COMPLETE" || phase === "RESTART_REQUIRED")
      ? "ok"
      : (st.status === "error" || phase === "ERROR")
        ? "err"
        : (st.status === "offline" || st.status === "downloading" || phase === "PREPARING_DOWNLOAD" || phase === "DOWNLOADING" || phase === "VERIFYING" || phase === "INSTALLING")
          ? "warn"
          : "";
    setBadge("upd-badge", phase || st.status || "idle", kind);
    const dlBtn = $("btn-upd-download");
    const instBtn = $("btn-upd-install");
    const progWrap = $("upd-progress-wrap");
    const progBar = $("upd-progress");
    const progTxt = $("upd-progress-text");

    const isBusyDl = phase === "PREPARING_DOWNLOAD" || phase === "DOWNLOADING" || phase === "VERIFYING" || st.status === "downloading";
    const canRetryDl = (st.status === "error" || st.status === "offline") && Boolean(st.downloadUrl);
    dlBtn.hidden = !(st.status === "available" || isBusyDl || canRetryDl);
    dlBtn.disabled = isBusyDl;
    dlBtn.textContent = canRetryDl
      ? (lang === "en" ? "Retry download" : "Stáhnout znovu")
      : (lang === "en" ? "Download" : "Stáhnout");

    instBtn.hidden = !(st.status === "downloaded" || phase === "DOWNLOAD_COMPLETE" || phase === "INSTALLING");
    instBtn.disabled = phase === "INSTALLING";

    if (progWrap && progBar && progTxt) {
      const showProg = phase === "PREPARING_DOWNLOAD" || phase === "DOWNLOADING" || phase === "VERIFYING" || st.status === "downloading";
      progWrap.hidden = !showProg;
      if (showProg) {
        progBar.value = Math.max(0, Math.min(100, Number(st.progressPct || 0)));
        if (phase === "PREPARING_DOWNLOAD") {
          progTxt.textContent = lang === "en" ? "Preparing download…" : "Připravuji stahování…";
        } else if (phase === "VERIFYING") {
          progTxt.textContent = lang === "en" ? "Verifying SHA-256…" : "Ověřuji integritu SHA-256…";
        } else {
          const total = Number(st.totalBytes || st.assetSize || 0);
          const got = Number(st.downloadedBytes || 0);
          const speedMb = Number(st.speedBps || 0) > 0 ? ` · ${formatMb(st.speedBps)} MB/s` : "";
          progTxt.textContent = total > 0
            ? `${st.progressPct || 0} % · ${formatMb(got)} / ${formatMb(total)} MB${speedMb}`
            : `${formatMb(got)} MB${speedMb}`;
        }
      }
    }

    if (st.status === "error" || phase === "ERROR") {
      $("upd-status").textContent = `${dict.updaterErrorPrefix || "Update error"}: ${friendlyError(st.error)}`;
    } else if (st.status === "offline") {
      $("upd-status").textContent = dict.updaterOffline || "Offline — skipped.";
    } else if (st.status === "not_available") {
      $("upd-status").textContent = dict.updaterUpToDate || "You are up to date.";
    } else if (phase === "PREPARING_DOWNLOAD") {
      $("upd-status").textContent = lang === "en" ? "Preparing download…" : "Připravuji stahování…";
    } else if (phase === "DOWNLOADING") {
      $("upd-status").textContent = lang === "en" ? `Downloading v${st.availableVersion}…` : `Stahuji v${st.availableVersion}…`;
    } else if (phase === "VERIFYING") {
      $("upd-status").textContent = lang === "en" ? `Verifying v${st.availableVersion}…` : `Ověřuji v${st.availableVersion}…`;
    } else if (phase === "INSTALLING") {
      $("upd-status").textContent = lang === "en" ? "Launching installer…" : "Spouštím instalátor…";
    } else if (phase === "RESTART_REQUIRED") {
      $("upd-status").textContent = lang === "en" ? "Installer launched. Restarting…" : "Instalátor spuštěn. Restartuji…";
    } else if (st.status === "available" || st.status === "downloaded") {
      $("upd-status").textContent = st.status === "downloaded"
        ? (lang === "en" ? `v${st.availableVersion} downloaded and verified.` : `v${st.availableVersion} stažena a ověřena.`)
        : `v${st.availableVersion} (${phase || st.status})`;
    } else {
      $("upd-status").textContent = `v${st.currentVersion || "?"}`;
    }
  }

  if (typeof window.skyDesktop.updater.onState === "function") {
    window.skyDesktop.updater.onState((st) => renderUpdater(st));
  }

  $("btn-save-conn").addEventListener("click", async () => {
    try {
      const res = await window.skyDesktop.desktop.saveConnection({
        baseUrl: $("inp-url").value.trim(),
        apiToken: $("inp-token").value.trim(),
      });
      $("inp-token").value = "";
      setBadge("conn-badge", lang === "en" ? "Saved" : "Uloženo", "ok");
      $("conn-status").textContent = dict.statusSaved || "Saved.";
      if (res.hasToken) await testConnection();
    } catch (err) {
      setBadge("conn-badge", lang === "en" ? "Error" : "Chyba", "err");
      setBanner("err", friendlyError(err.message), false);
      $("conn-status").textContent = friendlyError(err.message);
    }
  });

  $("btn-test-conn").addEventListener("click", testConnection);
  $("btn-conn-retry").addEventListener("click", testConnection);

  $("btn-clear-conn").addEventListener("click", async () => {
    await window.skyDesktop.desktop.clearConnection();
    setBadge("conn-badge", lang === "en" ? "No token" : "Bez tokenu", "warn");
    setBanner("warn", dict.bannerNoToken || "Token missing.", false);
    $("conn-status").textContent = dict.statusCleared || "Cleared.";
  });

  $("sel-upd-channel").addEventListener("change", async (e) => {
    renderUpdater(await window.skyDesktop.updater.setChannel(e.target.value));
  });
  $("btn-upd-check").addEventListener("click", async () => {
    const res = await window.skyDesktop.updater.checkForUpdates();
    renderUpdater(res?.state || res);
  });
  $("btn-upd-download").addEventListener("click", async () => {
    const btn = $("btn-upd-download");
    const progWrap = $("upd-progress-wrap");
    const progTxt = $("upd-progress-text");
    if (btn) btn.disabled = true;
    if (progWrap) progWrap.hidden = false;
    if (progTxt) progTxt.textContent = lang === "en" ? "Preparing download…" : "Připravuji stahování…";
    $("upd-status").textContent = lang === "en" ? "Preparing download…" : "Připravuji stahování…";
    setBadge("upd-badge", "PREPARING_DOWNLOAD", "warn");
    try {
      const res = await window.skyDesktop.updater.downloadUpdate();
      renderUpdater(res?.state || res);
    } catch (err) {
      if (btn) btn.disabled = false;
      $("upd-status").textContent = friendlyError(err?.message);
      setBadge("upd-badge", "ERROR", "err");
    }
  });
  $("btn-upd-install").addEventListener("click", async () => {
    const btn = $("btn-upd-install");
    const statusEl = $("upd-status");
    const showLaunching = () => {
      if (btn) btn.disabled = true;
      if (statusEl) statusEl.textContent = lang === "en" ? "Launching installer…" : "Spouštím instalátor…";
      setBadge("upd-badge", lang === "en" ? "Launching" : "Spouštím", "warn");
    };
    const showError = (msg) => {
      if (btn) btn.disabled = false;
      const reason = friendlyError(msg || (lang === "en" ? "Unknown error" : "Neznámá chyba"));
      if (statusEl) statusEl.textContent = lang === "en"
        ? `Failed to launch installer: ${reason}`
        : `Instalaci se nepodařilo spustit: ${reason}`;
      setBadge("upd-badge", "error", "err");
    };
    try {
      let res = await window.skyDesktop.updater.installNow();
      if (!res?.ok && res?.code === "UNSIGNED_BUILD_GUARD") {
        const confirmed = confirm(lang === "en"
          ? "This build is not Authenticode-signed. Launch the downloaded installer and restart SkySensor Desktop now?"
          : "Toto sestavení není digitálně podepsáno. Spustit stažený instalátor a restartovat SkySensor Desktop?");
        if (!confirmed) return;
        showLaunching();
        res = await window.skyDesktop.updater.installNow({ forceUnsignedConfirmed: true });
      }
      if (res?.ok) {
        if (statusEl) statusEl.textContent = lang === "en" ? "Installer launched." : "Instalátor spuštěn.";
        setBadge("upd-badge", lang === "en" ? "Installing" : "Instaluji", "ok");
      } else {
        showError(res?.error);
      }
    } catch (err) {
      showError(err?.message);
    }
  });

  $("lnk-device-settings").addEventListener("click", (e) => {
    e.preventDefault();
    window.skyDesktop.desktop.openExternal("https://skysensor.me/dashboard/device-settings");
  });

  // ---- FIRMWARE BUILDER TAB ----
  const normalizeSearch = (val) =>
    String(val ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

  const matchesTokens = (haystack, query) => {
    const tokens = normalizeSearch(query).trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) return true;
    const norm = normalizeSearch(haystack);
    return tokens.every((tok) => norm.includes(tok));
  };

  let lastBoardMatches = 0;
  let lastSensorMatches = 0;
  const updateCatalogBadge = () => {
    const bStr = lastBoardMatches === allBoards.length ? `${allBoards.length}` : `${lastBoardMatches}/${allBoards.length}`;
    const sStr = lastSensorMatches === allSensors.length ? `${allSensors.length}` : `${lastSensorMatches}/${allSensors.length}`;
    setBadge("fw-status-badge", `${bStr} / ${sStr}`, (lastBoardMatches === 0 || lastSensorMatches === 0) ? "warn" : "ok");
  };

  const allCombos = [];
  const closeAllCombos = (except = null) => {
    for (const c of allCombos) {
      if (c !== except) c.close();
    }
  };
  document.addEventListener("mousedown", (e) => {
    if (!e.target.closest?.(".combo-wrap")) closeAllCombos();
  });

  function createCombo({ inputId, hiddenId, listId, selectedId, getItems, getMeta, getHaystack, onMatchCount }) {
    const inp = $(inputId);
    const hid = $(hiddenId);
    const list = $(listId);
    const selLbl = $(selectedId);
    let activeIdx = -1;
    let currentMatches = [];

    const setSelected = (item, syncInput = true) => {
      hid.value = item ? (item.id || "") : "";
      if (selLbl) selLbl.textContent = item ? `Vybráno: ${item.name || item.label || item.id} (${item.id})` : "";
      if (syncInput && item) inp.value = item.name || item.label || item.id || "";
      if (typeof syncGpioField === "function") syncGpioField();
    };

    const close = () => {
      list.hidden = true;
      inp.setAttribute("aria-expanded", "false");
      activeIdx = -1;
    };

    const updateActive = () => {
      const btns = list.querySelectorAll(".combo-opt");
      btns.forEach((b, i) => {
        b.classList.toggle("is-active", i === activeIdx);
        if (i === activeIdx) b.scrollIntoView({ block: "nearest" });
      });
    };

    const renderList = (query = "", open = true) => {
      const items = getItems();
      currentMatches = items.filter((it) => matchesTokens(getHaystack(it), query));
      onMatchCount(currentMatches.length);
      updateCatalogBadge();

      list.innerHTML = "";
      const meta = document.createElement("div");
      meta.className = "combo-meta";
      meta.textContent = `${currentMatches.length} / ${items.length} shod`;
      list.appendChild(meta);

      if (!currentMatches.length) {
        const empty = document.createElement("div");
        empty.className = "combo-empty";
        empty.textContent = `0 / ${items.length} shod`;
        list.appendChild(empty);
        activeIdx = -1;
      } else {
        activeIdx = 0;
        currentMatches.forEach((item, i) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.role = "option";
          btn.className = `combo-opt${i === activeIdx ? " is-active" : ""}`;
          const title = document.createElement("span");
          title.textContent = item.name || item.label || item.id;
          const info = document.createElement("small");
          info.textContent = getMeta(item);
          btn.append(title, info);
          btn.addEventListener("mousedown", (e) => {
            e.preventDefault();
            setSelected(item, true);
            close();
          });
          list.appendChild(btn);
        });
      }
      if (open) {
        closeAllCombos(api);
        list.hidden = false;
        inp.setAttribute("aria-expanded", "true");
      }
    };

    const api = { renderList, setSelected, close };
    allCombos.push(api);
    close();

    inp.addEventListener("focus", () => renderList(inp.value, true));
    inp.addEventListener("input", () => renderList(inp.value, true));
    inp.addEventListener("blur", () => setTimeout(close, 120));
    inp.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (list.hidden) renderList(inp.value, true);
        if (currentMatches.length) {
          activeIdx = (activeIdx + 1) % currentMatches.length;
          updateActive();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (list.hidden) renderList(inp.value, true);
        if (currentMatches.length) {
          activeIdx = (activeIdx - 1 + currentMatches.length) % currentMatches.length;
          updateActive();
        }
      } else if (e.key === "Enter") {
        if (!list.hidden && activeIdx >= 0 && currentMatches[activeIdx]) {
          e.preventDefault();
          setSelected(currentMatches[activeIdx], true);
          close();
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        inp.value = "";
        renderList("", false);
        close();
      }
    });

    return api;
  }

  const boardCombo = createCombo({
    inputId: "fw-board-search",
    hiddenId: "fw-board",
    listId: "fw-board-results",
    selectedId: "fw-board-selected",
    getItems: () => allBoards,
    getMeta: (b) => `${b.id || ""}${b.mcu ? ` · ${b.mcu}` : ""}`,
    getHaystack: (b) => {
      const tags = Array.isArray(b.tags) ? b.tags.join(" ") : (b.tags || "");
      const transports = Array.isArray(b.transports) ? b.transports.join(" ") : (b.transport || "");
      return `${b.id || ""} ${b.name || ""} ${b.label || ""} ${b.mcu || ""} ${b.family || ""} ${transports} ${b.bus || ""} ${tags}`;
    },
    onMatchCount: (n) => { lastBoardMatches = n; },
  });

  const sensorCombo = createCombo({
    inputId: "fw-sensor-search",
    hiddenId: "fw-sensor",
    listId: "fw-sensor-results",
    selectedId: "fw-sensor-selected",
    getItems: () => allSensors,
    getMeta: (s) => {
      const bus = Array.isArray(s.buses) ? s.buses.join("/") : (s.bus || s.interface || "");
      return `${s.id || ""}${bus ? ` · ${bus}` : ""}`;
    },
    getHaystack: (s) => {
      const busStr = Array.isArray(s.buses) ? s.buses.join(" ") : (s.bus || s.interface || "");
      const tags = Array.isArray(s.tags) ? s.tags.join(" ") : (s.tags || "");
      const transports = Array.isArray(s.transports) ? s.transports.join(" ") : (s.transport || "");
      return `${s.id || ""} ${s.name || ""} ${s.label || ""} ${s.mcu || ""} ${transports} ${busStr} ${s.category || ""} ${tags}`;
    },
    onMatchCount: (n) => { lastSensorMatches = n; },
  });

  function sensorNeedsGpio(sensor) {
    if (!sensor) return false;
    const bus = String(sensor.bus || sensor.interface || "").toLowerCase();
    const buses = Array.isArray(sensor.buses) ? sensor.buses.map((x) => String(x).toLowerCase()) : [];
    const pinsNeeded = Array.isArray(sensor.pinsNeeded) ? sensor.pinsNeeded.map((x) => String(x).toLowerCase()) : [];
    return ["digital", "onewire", "gpio", "analog"].includes(bus)
      || buses.some((b) => ["digital", "onewire", "gpio", "analog"].includes(b))
      || pinsNeeded.includes("pin");
  }

  function suggestGpioPin(board, sensor) {
    const pins = Array.isArray(board?.pins) ? board.pins.filter((p) => !p.reserved) : [];
    if (!pins.length) return null;
    const role = String(sensor?.bus || "").toLowerCase() === "analog" ? "analog"
      : String(sensor?.bus || "").toLowerCase() === "onewire" ? "onewire"
      : "digital";
    const preferred = pins.find((p) => Array.isArray(p.roles) && p.roles.includes(role) && !p.strapping)
      || pins.find((p) => Array.isArray(p.roles) && p.roles.includes(role))
      || pins[0];
    return preferred ? { gpio: preferred.gpio, candidates: pins.filter((p) => Array.isArray(p.roles) && p.roles.includes(role)).map((p) => p.gpio).slice(0, 6) } : null;
  }

  function syncGpioField() {
    const wrap = $("fw-gpio-wrap");
    const inp = $("fw-gpio-pin");
    const hint = $("fw-gpio-hint");
    if (!wrap || !inp) return;
    const isCustom = Boolean($("fw-custom-toggle")?.checked);
    const sensor = allSensors.find((s) => s.id === $("fw-sensor")?.value) || null;
    const board = allBoards.find((b) => b.id === $("fw-board")?.value) || null;
    const need = isCustom || sensorNeedsGpio(sensor);
    wrap.hidden = !need;
    inp.disabled = !need;
    if (need && !isCustom) {
      const sug = suggestGpioPin(board, sensor);
      if (sug) {
        const validSet = new Set(sug.candidates);
        if (!inp.value || !validSet.has(Number(inp.value))) inp.value = String(sug.gpio);
        if (hint) hint.textContent = `Volné piny pro ${board?.name || board?.id || "desku"}: ${sug.candidates.map((g) => "GPIO" + g).join(", ")}`;
      } else if (hint) {
        hint.textContent = "Zadejte číslo GPIO pinu pro signál senzoru.";
      }
    } else if (hint) {
      hint.textContent = "Volitelné GPIO pro vlastní hardware.";
    }
  }

  function getSelectedTransports() {
    return Array.from(selectedTransports);
  }

  function syncCredentialPanels() {
    const tSet = selectedTransports;
    const needsWifi = tSet.has("cloudflare_https") || tSet.has("lan_https") || tSet.has("mqtts") || tSet.has("gateway_ap");
    const needsHttps = tSet.has("cloudflare_https") || tSet.has("lan_https");
    const needsLan = tSet.has("lan_https");
    const needsHmac = tSet.has("ble") || tSet.has("esp_now") || tSet.has("usb_uart") || tSet.has("lora") || tSet.has("gateway_ap");
    const needsMqtts = tSet.has("mqtts");
    const needsEspNow = tSet.has("esp_now");
    const needsUart = tSet.has("usb_uart");
    const needsLora = tSet.has("lora");
    const toggle = (id, show) => { const el = $(id); if (el) el.hidden = !show; };
    toggle("fw-cred-wifi", needsWifi);
    toggle("fw-cred-https", needsHttps);
    toggle("fw-api-url", tSet.has("cloudflare_https"));
    toggle("fw-lan-api-url", needsLan);
    toggle("fw-cred-hmac", needsHmac);
    toggle("fw-cred-mqtts", needsMqtts);
    toggle("fw-cred-espnow", needsEspNow);
    toggle("fw-cred-uart", needsUart);
    toggle("fw-cred-lora", needsLora);
    setBadge("fw-transport-badge", `${tSet.size}`, tSet.size ? "ok" : "err");
  }

  function renderTransports() {
    const list = $("fw-transports-list");
    if (!list) return;
    list.innerHTML = "";
    for (const tr of allTransports) {
      const checked = selectedTransports.has(tr.id);
      const lbl = document.createElement("label");
      lbl.className = `transport-opt${checked ? " is-selected" : ""}`;
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = tr.id;
      cb.checked = checked;
      cb.addEventListener("change", () => {
        if (cb.checked) selectedTransports.add(tr.id);
        else if (selectedTransports.size > 1) selectedTransports.delete(tr.id);
        else { cb.checked = true; return; }
        lbl.classList.toggle("is-selected", cb.checked);
        syncCredentialPanels();
      });
      const meta = document.createElement("div");
      meta.className = "transport-opt-meta";
      const title = document.createElement("span");
      title.textContent = lang === "en" ? (tr.name_en || tr.name_cs || tr.id) : (tr.name_cs || tr.name_en || tr.id);
      const desc = document.createElement("small");
      desc.textContent = lang === "en" ? (tr.description_en || tr.securityModel || "") : (tr.description_cs || tr.securityModel || "");
      meta.append(title, desc);
      lbl.append(cb, meta);
      list.appendChild(lbl);
    }
    syncCredentialPanels();
  }

  function buildExportCredentials() {
    if (!$("fw-include-secrets")?.checked) return null;
    const tSet = selectedTransports;
    const out = {};
    const val = (id) => String($(id)?.value ?? "").trim();
    if (tSet.has("cloudflare_https") || tSet.has("lan_https") || tSet.has("mqtts") || tSet.has("gateway_ap")) {
      if (val("fw-wifi-ssid")) out.wifiSsid = val("fw-wifi-ssid");
      if (val("fw-wifi-pass")) out.wifiPass = val("fw-wifi-pass");
      if ($("fw-wifi-hidden")?.checked || tSet.has("gateway_ap")) {
        out.wifiHidden = Boolean($("fw-wifi-hidden")?.checked || tSet.has("gateway_ap"));
        const chRaw = val("fw-wifi-channel");
        if (chRaw !== "") {
          const ch = Number(chRaw);
          if (Number.isInteger(ch) && ch >= 1 && ch <= 14) out.wifiChannel = ch;
        }
        if (val("fw-wifi-bssid")) out.wifiBssid = val("fw-wifi-bssid");
      }
    }
    if (tSet.has("cloudflare_https") || tSet.has("lan_https")) {
      if (val("fw-api-key")) out.apiKey = val("fw-api-key");
      if (tSet.has("cloudflare_https") && val("fw-api-url")) out.apiUrl = val("fw-api-url");
      if (tSet.has("lan_https") && val("fw-lan-api-url")) out.lanApiUrl = val("fw-lan-api-url");
    }
    if (tSet.has("ble") || tSet.has("esp_now") || tSet.has("usb_uart") || tSet.has("lora") || tSet.has("gateway_ap")) {
      if (val("fw-hmac-key")) out.hmacKey = val("fw-hmac-key");
      const kv = Number(val("fw-key-version"));
      if (Number.isFinite(kv) && kv >= 1) out.keyVersion = kv;
    }
    if (tSet.has("mqtts")) {
      if (val("fw-mqtts-host")) out.mqttsHost = val("fw-mqtts-host");
      const mp = Number(val("fw-mqtts-port"));
      if (Number.isFinite(mp) && mp >= 1) out.mqttsPort = mp;
      if (val("fw-mqtts-user")) out.mqttsUser = val("fw-mqtts-user");
      if (val("fw-mqtts-pass")) out.mqttsPass = val("fw-mqtts-pass");
    }
    return Object.keys(out).length ? out : null;
  }

  function buildFirmwarePayload() {
    const isCustom = $("fw-custom-toggle").checked;
    const sensorId = $("fw-sensor").value;
    const sensorObj = allSensors.find((s) => s.id === sensorId) || null;
    const gpioRaw = $("fw-gpio-pin")?.value;
    const gpioNum = gpioRaw !== "" && gpioRaw != null ? Number(gpioRaw) : NaN;
    const sensorEntry = sensorId ? { id: sensorId, instanceId: "s1" } : null;
    if (sensorEntry && (sensorNeedsGpio(sensorObj) || isCustom) && Number.isFinite(gpioNum)) {
      sensorEntry.pin = gpioNum;
      sensorEntry.pins = { data: gpioNum };
    }
    const rawNodeId = String($("fw-node-id")?.value ?? "").trim()
      || (isCustom ? $("fw-custom-name").value.trim() : "skysensor-node");
    const nodeId = rawNodeId.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "skysensor-node";
    const intervalSeconds = Math.max(5, Math.min(86400, Number($("fw-interval")?.value) || 60));
    const keyVersion = Math.max(1, Number($("fw-key-version")?.value) || 1);
    const endpoints = {};
    const apiUrl = String($("fw-api-url")?.value ?? "").trim();
    const lanApiUrl = String($("fw-lan-api-url")?.value ?? "").trim();
    const mqttsHost = String($("fw-mqtts-host")?.value ?? "").trim();
    const mqttsPort = Number($("fw-mqtts-port")?.value);
    const gatewayMac = String($("fw-gateway-mac")?.value ?? "").trim();
    if (apiUrl) endpoints.apiUrl = apiUrl;
    if (lanApiUrl) endpoints.lanApiUrl = lanApiUrl;
    if (mqttsHost) endpoints.mqttsHost = mqttsHost;
    if (Number.isFinite(mqttsPort) && mqttsPort >= 1) endpoints.mqttsPort = mqttsPort;
    if (gatewayMac) endpoints.gatewayMac = gatewayMac;

    const uartBaud = Number($("fw-uart-baud")?.value) || 115200;
    const loraSsRaw = String($("fw-lora-ss")?.value ?? "").trim();
    const loraRstRaw = String($("fw-lora-rst")?.value ?? "").trim();
    const loraDio0Raw = String($("fw-lora-dio0")?.value ?? "").trim();
    const loraPins = (loraSsRaw || loraRstRaw || loraDio0Raw) ? {
      ss: loraSsRaw !== "" ? Number(loraSsRaw) : 5,
      rst: loraRstRaw !== "" ? Number(loraRstRaw) : 14,
      dio0: loraDio0Raw !== "" ? Number(loraDio0Raw) : 2,
    } : undefined;

    const powerSource = $("fw-power-source")?.value === "battery" ? "battery" : "mains";
    const wifiSsid = String($("fw-wifi-ssid")?.value ?? "").trim();
    const wifiHidden = Boolean($("fw-wifi-hidden")?.checked);
    const wifiChannelRaw = String($("fw-wifi-channel")?.value ?? "").trim();
    const wifiBssid = String($("fw-wifi-bssid")?.value ?? "").trim();
    const wifi = { hidden: wifiHidden };
    if (wifiSsid !== "") wifi.ssid = wifiSsid;
    if (wifiHidden && wifiChannelRaw !== "") wifi.channel = Number(wifiChannelRaw);
    if (wifiHidden && wifiBssid !== "") wifi.bssid = wifiBssid;

    const payload = {
      nodeId,
      intervalSeconds,
      powerSource,
      wifi,
      keyVersion,
      endpoints,
      uartBaud,
      ...(loraPins ? { loraPins } : {}),
      transports: getSelectedTransports(),
      boardId: isCustom ? "" : $("fw-board").value,
      sensors: sensorEntry ? [sensorEntry] : [],
    };
    if (isCustom) {
      const [mcuRaw] = ($("fw-custom-mcu").value.trim() || "esp32dev / arduino").split("/");
      const pioBoard = (mcuRaw || "esp32dev").trim();
      const lower = pioBoard.toLowerCase();
      const family = lower.includes("8266") || lower.includes("d1_mini") || lower.includes("nodemcu") ? "esp8266" : "esp32";
      const pioPlatform = family === "esp8266" ? "espressif8266" : "espressif32@6.13.0";
      const busText = $("fw-custom-bus").value.trim();
      const sdaMatch = busText.match(/sda\s*=\s*(\d+)/i);
      const sclMatch = busText.match(/scl\s*=\s*(\d+)/i);
      const sda = sdaMatch ? Number(sdaMatch[1]) : 21;
      const scl = sclMatch ? Number(sclMatch[1]) : 22;
      payload.i2cPins = { sda, scl };
      const customPins = [
        { gpio: sda, label: `GPIO${sda}`, roles: ["i2c_sda", "digital"] },
        { gpio: scl, label: `GPIO${scl}`, roles: ["i2c_scl", "digital"] },
      ];
      if (Number.isFinite(gpioNum) && gpioNum !== sda && gpioNum !== scl) {
        customPins.push({ gpio: gpioNum, label: `GPIO${gpioNum}`, roles: ["digital", "onewire", "analog"] });
      }
      payload.customBoard = {
        id: "custom_board",
        name: $("fw-custom-name").value.trim() || "Custom board",
        mcu: pioBoard,
        family,
        pioPlatform,
        pioBoard,
        ramKb: family === "esp8266" ? 80 : 320,
        flashKb: 4096,
        capabilities: ["i2c", "spi", "uart", "digital", "onewire", "analog", "wifi_24g", "ble", "esp_now", "usb_uart"],
        transports: family === "esp8266" ? ["cloudflare_https", "lan_https", "mqtts", "esp_now", "usb_uart"] : ["cloudflare_https", "lan_https", "mqtts", "ble", "esp_now", "usb_uart"],
        defaultI2c: { sda, scl },
        isCustom: true,
        pins: customPins,
      };
    }
    return payload;
  }

  function formatGeneratedProject(fileContents = {}) {
    const names = Object.keys(fileContents);
    const parts = names.map((name) => {
      const comment = name.endsWith(".ini") ? ";" : (name.endsWith(".md") ? "<!--" : "//");
      const suffix = name.endsWith(".md") ? " -->" : "";
      return `${comment} ===== ${name} =====${suffix}\n${String(fileContents[name] || "").trimEnd()}`;
    });
    return parts.join("\n\n") + "\n";
  }

  function renderSelectedPreviewFile() {
    const sel = $("fw-file-select");
    const out = $("fw-snippet-out");
    if (!out) return;
    const key = sel?.value || "__ALL__";
    if (key === "__ALL__") {
      lastSnippetText = formatGeneratedProject(lastGeneratedFiles);
    } else {
      lastSnippetText = String(lastGeneratedFiles[key] || "");
    }
    out.textContent = lastSnippetText;
  }

  function populateFileSelect(fileContents = {}) {
    const sel = $("fw-file-select");
    if (!sel) return;
    sel.innerHTML = "";
    const allOpt = document.createElement("option");
    allOpt.value = "__ALL__";
    allOpt.textContent = lang === "en" ? `All files (${Object.keys(fileContents).length})` : `Všechny soubory (${Object.keys(fileContents).length})`;
    sel.appendChild(allOpt);
    for (const name of Object.keys(fileContents)) {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = name;
      sel.appendChild(opt);
    }
    sel.value = fileContents["src/main.cpp"] ? "src/main.cpp" : "__ALL__";
  }

  async function showSnippet() {
    const panel = $("fw-snippet-panel");
    const out = $("fw-snippet-out");
    if (!panel || !out) return;
    panel.hidden = false;
    out.textContent = lang === "en" ? "Generating project…" : "Generuji projekt…";
    try {
      const res = await window.skyDesktop.firmware.generateProject(buildFirmwarePayload());
      if (!res?.ok) {
        const errs = Array.isArray(res?.errors) ? res.errors : [];
        const msg = errs.length
          ? errs.map((err) => (lang === "en" ? (err.en || err.message || err.cs || err.code) : (err.cs || err.message || err.en || err.code))).join("\n- ")
          : (lang === "en" ? "Invalid configuration." : "Neplatná konfigurace.");
        lastGeneratedFiles = {};
        lastSnippetText = "";
        out.textContent = (lang === "en" ? "Cannot generate project:\n- " : "Nelze vygenerovat projekt:\n- ") + msg;
        return;
      }
      lastGeneratedFiles = res.fileContents || {};
      populateFileSelect(lastGeneratedFiles);
      renderSelectedPreviewFile();
    } catch (err) {
      lastGeneratedFiles = {};
      lastSnippetText = "";
      out.textContent = friendlyError(err?.message);
    }
  }

  async function loadFirmwareCatalog() {
    const [boards, sensors, transports] = await Promise.all([
      window.skyDesktop.firmware.getBoards(),
      window.skyDesktop.firmware.getSensors(),
      window.skyDesktop.firmware.getTransports(),
    ]);
    allBoards = boards || [];
    allSensors = sensors || [];
    allTransports = transports || [];
    lastBoardMatches = allBoards.length;
    lastSensorMatches = allSensors.length;
    if (allBoards.length && !$("fw-board").value) boardCombo.setSelected(allBoards[0], false);
    if (allSensors.length && !$("fw-sensor").value) sensorCombo.setSelected(allSensors[0], false);
    renderTransports();
    updateCatalogBadge();
  }
  const syncCustomFieldsState = (enabled) => {
    const box = $("fw-custom-fields");
    if (box) {
      box.hidden = !enabled;
      box.classList.toggle("is-disabled", !enabled);
    }
    for (const id of ["fw-custom-name", "fw-custom-mcu", "fw-custom-bus"]) {
      const inp = $(id);
      if (inp) inp.disabled = !enabled;
    }
  };
  syncCustomFieldsState($("fw-custom-toggle").checked);
  const syncWifiHiddenOpts = () => {
    const box = $("fw-wifi-hidden-opts");
    const enabled = Boolean($("fw-wifi-hidden")?.checked);
    if (box) box.hidden = !enabled;
  };
  syncWifiHiddenOpts();
  $("fw-wifi-hidden")?.addEventListener("change", syncWifiHiddenOpts);

  const lockWheelScroll = (el) => {
    if (!el) return;
    el.addEventListener("wheel", (e) => {
      const atTop = el.scrollTop <= 0 && e.deltaY < 0;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1 && e.deltaY > 0;
      if (atTop || atBottom) e.preventDefault();
    }, { passive: false });
  };
  lockWheelScroll($("fw-snippet-out"));
  lockWheelScroll($("fw-board-results"));
  lockWheelScroll($("fw-sensor-results"));
  lockWheelScroll($("fw-transports-list"));

  $("fw-file-select")?.addEventListener("change", renderSelectedPreviewFile);
  $("btn-fw-import-manifest")?.addEventListener("click", () => {
    $("fw-manifest-file")?.click();
  });
  $("fw-manifest-file")?.addEventListener("change", async (ev) => {
    const statusEl = $("fw-manifest-status");
    const file = ev.target?.files?.[0];
    if (!file) return;
    try {
      const rawText = await file.text();
      const res = await window.skyDesktop.firmware.importManifest(rawText);
      if (!res?.ok || !res.config) {
        const errMsg = res?.error || (lang === "en" ? "Invalid manifest file." : "Neplatný soubor manifestu.");
        if (statusEl) statusEl.textContent = errMsg;
        appendLog(`Manifest import failed: ${errMsg}`);
        return;
      }
      const c = res.config;
      if ($("fw-node-id")) $("fw-node-id").value = c.nodeId || "";
      if ($("fw-interval")) $("fw-interval").value = String(c.intervalSeconds || 60);
      if (c.boardId && $("fw-board")) {
        $("fw-board").value = c.boardId;
        const bObj = allBoards.find((b) => b.id === c.boardId);
        if (bObj && $("fw-board-search")) $("fw-board-search").value = bObj.name || bObj.id;
        if (bObj && $("fw-board-selected")) $("fw-board-selected").textContent = `${bObj.name} (${bObj.mcu || bObj.id})`;
      }
      if (Array.isArray(c.transports) && c.transports.length > 0) {
        selectedTransports = new Set(c.transports);
        renderTransports();
      }
      if ($("fw-wifi-ssid")) $("fw-wifi-ssid").value = c.wifi?.ssid || "";
      if ($("fw-wifi-hidden")) {
        $("fw-wifi-hidden").checked = Boolean(c.wifi?.hidden);
        if ($("fw-wifi-hidden-opts")) $("fw-wifi-hidden-opts").hidden = !c.wifi?.hidden;
      }
      if ($("fw-wifi-channel")) $("fw-wifi-channel").value = c.wifi?.channel != null ? String(c.wifi.channel) : "";
      if ($("fw-wifi-bssid")) $("fw-wifi-bssid").value = c.wifi?.bssid || "";
      if (c.endpoints?.apiUrl && $("fw-api-url")) $("fw-api-url").value = c.endpoints.apiUrl;
      if (c.endpoints?.lanApiUrl && $("fw-lan-api-url")) $("fw-lan-api-url").value = c.endpoints.lanApiUrl;
      if (c.endpoints?.mqttsHost && $("fw-mqtts-host")) $("fw-mqtts-host").value = c.endpoints.mqttsHost;
      if (c.endpoints?.mqttsPort && $("fw-mqtts-port")) $("fw-mqtts-port").value = String(c.endpoints.mqttsPort);

      const valRes = await window.skyDesktop.firmware.validateConfig(buildFirmwarePayload());
      const strippedNote = Array.isArray(res.strippedSecrets) && res.strippedSecrets.length
        ? (lang === "en" ? ` · stripped secrets: ${res.strippedSecrets.join(", ")}` : ` · odstraněna tajemství: ${res.strippedSecrets.join(", ")}`)
        : "";
      const validLabel = valRes?.valid
        ? (lang === "en" ? "valid" : "validní")
        : (lang === "en" ? `${valRes?.errors?.length || 0} validation error(s)` : `chyby validace: ${valRes?.errors?.length || 0}`);
      const msg = (lang === "en"
        ? `Imported ${c.nodeId} (${c.boardId || "custom"}, ${c.transports.join("+")}, ${validLabel})${strippedNote}`
        : `Načteno ${c.nodeId} (${c.boardId || "vlastní"}, ${c.transports.join("+")}, ${validLabel})${strippedNote}`);
      if (statusEl) statusEl.textContent = msg;
      appendLog(msg);
      setBadge("fw-validate-badge", valRes?.valid ? "OK" : "ERR", valRes?.valid ? "ok" : "err");
    } catch (err) {
      const errMsg = err?.message || (lang === "en" ? "Manifest read failed." : "Chyba čtení manifestu.");
      if (statusEl) statusEl.textContent = errMsg;
      appendLog(`Manifest import error: ${errMsg}`);
    } finally {
      ev.target.value = "";
    }
  });
  $("btn-fw-pick-dir")?.addEventListener("click", async () => {
    const res = await window.skyDesktop.firmware.pickDir();
    if (res?.ok && res.path) $("fw-project-dir").value = res.path;
  });
  $("btn-fw-export")?.addEventListener("click", async () => {
    const sum = $("fw-export-summary");
    let targetDir = $("fw-project-dir").value.trim();
    if (!targetDir) {
      const picked = await window.skyDesktop.firmware.pickDir();
      if (!picked?.ok || !picked.path) return;
      targetDir = picked.path;
      $("fw-project-dir").value = targetDir;
    }
    if (sum) sum.textContent = lang === "en" ? "Exporting project…" : "Exportuji projekt…";
    const credentials = buildExportCredentials();
    const res = await window.skyDesktop.firmware.generateProject(buildFirmwarePayload(), targetDir, credentials);
    if (!res?.ok) {
      const errs = Array.isArray(res?.errors) ? res.errors : [];
      const msg = errs.length
        ? errs.map((err) => (lang === "en" ? (err.en || err.message || err.cs || err.code) : (err.cs || err.message || err.en || err.code))).join(" · ")
        : (res?.error || (lang === "en" ? "Export failed." : "Export se nezdařil."));
      if (sum) sum.textContent = msg;
      appendLog(`Export failed: ${msg}`);
      return;
    }
    const secNote = res.wroteSecrets
      ? (lang === "en" ? " (+ include/skysensor_credentials.h)" : " (+ include/skysensor_credentials.h)")
      : "";
    const okMsg = lang === "en"
      ? `Exported ${res.fileCount} files to ${targetDir}${secNote}.`
      : `Exportováno ${res.fileCount} souborů do ${targetDir}${secNote}.`;
    if (sum) sum.textContent = okMsg;
    appendLog(okMsg);
    setJson("out-firmware", { ok: true, targetDir, fileCount: res.fileCount, wroteSecrets: res.wroteSecrets, files: res.files });
  });

  $("fw-custom-toggle").addEventListener("change", (e) => {
    syncCustomFieldsState(e.target.checked);
    syncGpioField();
    if (e.target.checked) showSnippet();
  });
  $("btn-fw-snippet").addEventListener("click", showSnippet);
  $("btn-fw-snippet-copy").addEventListener("click", async () => {
    if (!lastSnippetText) return;
    try {
      await navigator.clipboard.writeText(lastSnippetText);
      $("btn-fw-snippet-copy").textContent = "Zkopírováno!";
      setTimeout(() => { $("btn-fw-snippet-copy").textContent = "Kopírovat"; }, 1200);
    } catch {}
  });
  $("btn-fw-snippet-dl").addEventListener("click", async () => {
    if (!lastSnippetText) await showSnippet();
    if (!lastSnippetText) return;
    const selected = $("fw-file-select")?.value || "__ALL__";
    const dlName = selected === "__ALL__" ? "skysensor_firmware_bundle.txt" : selected.split("/").pop();
    const blob = new Blob([lastSnippetText], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = dlName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $("btn-fw-status").addEventListener("click", async () => {
    const [st, cat] = await Promise.all([
      window.skyDesktop.firmware.getStatus(),
      window.skyDesktop.firmware.getCatalogSummary(),
    ]);
    setBadge("fw-status-badge", st?.ready ? "OK" : "Error", st?.ready ? "ok" : "err");
    setJson("out-firmware", { status: st, catalog: cat });
  });

  $("btn-fw-validate").addEventListener("click", async () => {
    const res = await window.skyDesktop.firmware.validateConfig(buildFirmwarePayload());
    const errs = Array.isArray(res?.errors) ? res.errors : [];
    const ok = Boolean(res?.valid !== false && errs.length === 0);
    setBadge("fw-validate-badge", ok ? "OK" : `${errs.length} ${lang === "en" ? "error(s)" : "chyb"}`, ok ? "ok" : "err");
    if (ok) {
      const warns = Array.isArray(res?.warnings) ? res.warnings.length : 0;
      $("fw-validate-summary").textContent = lang === "en"
        ? `Selection is compatible${warns ? ` (${warns} warning(s))` : ""}.`
        : `Vybraná kombinace je kompatibilní${warns ? ` (${warns} upozornění)` : ""}.`;
    } else {
      $("fw-validate-summary").textContent = errs
        .map((err) => (lang === "en" ? (err.en || err.message || err.cs || err.code) : (err.cs || err.message || err.en || err.code)))
        .join(" · ");
    }
    setJson("out-firmware", res);
  });

  $("btn-fw-tc-check").addEventListener("click", async () => {
    setBadge("fw-tc-badge", "…", "warn");
    const res = await window.skyDesktop.firmware.checkToolchain();
    const hasPio = Boolean(res?.platformio?.found || res?.platformio?.path);
    setBadge("fw-tc-badge", hasPio ? "Ready" : "Missing", hasPio ? "ok" : "warn");
    appendLog(`Build tools: ${hasPio ? "ready" : "missing"}`);
    setJson("out-firmware", res);
  });

  $("btn-fw-ports").addEventListener("click", async () => {
    const ports = await window.skyDesktop.firmware.listPorts();
    const list = Array.isArray(ports) ? ports : (ports?.ports || []);
    const pSel = $("fw-port");
    pSel.innerHTML = `<option value="">— (${list.length}) —</option>`;
    for (const p of list) {
      const opt = document.createElement("option");
      opt.value = p.path || p.comName || p;
      opt.textContent = p.label || p.friendlyName || opt.value;
      pSel.appendChild(opt);
    }
    appendLog(`USB ports found: ${list.length}`);
    setJson("out-firmware", ports);
  });

  $("btn-fw-build").addEventListener("click", async () => {
    const projectDir = $("fw-project-dir").value.trim();
    if (!projectDir) { appendLog("Missing project directory."); return; }
    appendLog(`Building ${projectDir}…`);
    const res = await window.skyDesktop.firmware.buildProject({ projectDir });
    appendLog(res?.ok ? "Build finished." : `Build failed: ${res?.error || res?.exitCode || "unknown"}`);
    setJson("out-firmware", res);
  });

  $("btn-fw-flash").addEventListener("click", async () => {
    const projectDir = $("fw-project-dir").value.trim();
    const port = $("fw-port").value;
    if (!projectDir || !port) { appendLog("Select both project directory and USB port."); return; }
    appendLog(`Flashing ${port}…`);
    const res = await window.skyDesktop.firmware.flashProject({ projectDir, port });
    appendLog(res?.ok ? "Flash finished." : `Flash failed: ${res?.error || res?.exitCode || "unknown"}`);
    setJson("out-firmware", res);
  });

  $("btn-fw-log-clear").addEventListener("click", () => { $("fw-log").textContent = "Ready."; });

  // ---- MAINTENANCE (COMPANION) TAB ----
  function renderChecksPanel(checks = []) {
    const panel = $("comp-checks-panel");
    const copyBtn = $("btn-comp-copy");
    if (!panel) return;
    panel.innerHTML = "";
    if (!Array.isArray(checks) || !checks.length) {
      panel.hidden = true;
      if (copyBtn) copyBtn.hidden = true;
      lastChecksText = "";
      return;
    }
    const statusLabel = (st) => {
      const map = {
        ok: "OK",
        pass: "OK",
        warning: "WARNING",
        warn: "WARNING",
        error: "ERROR",
        err: "ERROR",
        not_configured: lang === "en" ? "NOT CONFIGURED" : "NENÍ NASTAVENO",
        not_connected: lang === "en" ? "NOT CONNECTED" : "NEPŘIPOJENO",
        not_supported: lang === "en" ? "NOT SUPPORTED" : "NEPODPOROVÁNO",
      };
      return map[st] || st.toUpperCase();
    };
    const badgeKind = (st) => {
      if (st === "ok" || st === "pass") return "ok";
      if (st === "error" || st === "err") return "err";
      return "warn";
    };
    const lines = [];
    for (const c of checks) {
      const st = String(c.status || "ok").toLowerCase();
      const kind = badgeKind(st);
      const title = lang === "en"
        ? (c.title_en || c.label || c.name || c.title || c.id || "Check")
        : (c.title_cs || c.label || c.name || c.title || c.id || "Kontrola");
      const detail = lang === "en"
        ? (c.detail_en || c.detail || c.message || c.summary || "")
        : (c.detail_cs || c.detail || c.message || c.summary || "");
      const rec = lang === "en" ? (c.recommendation_en || "") : (c.recommendation_cs || "");
      lines.push(`[${statusLabel(st)}] ${title}${detail ? " — " + detail : ""}${rec ? " (" + rec + ")" : ""}`);
      const row = document.createElement("div");
      row.className = "check-row";
      const meta = document.createElement("div");
      meta.className = "check-row-meta";
      const strong = document.createElement("strong");
      strong.textContent = title;
      meta.appendChild(strong);
      if (detail) {
        const sp = document.createElement("span");
        sp.textContent = detail;
        meta.appendChild(sp);
      }
      if (rec) {
        const recEl = document.createElement("span");
        recEl.className = "muted";
        recEl.textContent = rec;
        meta.appendChild(recEl);
      }
      if (c.needsSetup) {
        const setupBtn = document.createElement("button");
        setupBtn.type = "button";
        setupBtn.className = "secondary";
        setupBtn.textContent = lang === "en" ? "Open connection settings" : "Otevřít nastavení připojení";
        setupBtn.addEventListener("click", () => {
          document.querySelector('[data-tab="settings"], [data-tab="connection"]')?.click();
          $("inp-url")?.focus();
        });
        meta.appendChild(setupBtn);
      }
      const badge = document.createElement("span");
      badge.className = `badge ${kind}`;
      badge.textContent = statusLabel(st);
      row.append(meta, badge);
      panel.appendChild(row);
    }
    lastChecksText = lines.join("\n");
    panel.hidden = false;
    if (copyBtn) copyBtn.hidden = false;
  }

  $("btn-comp-copy").addEventListener("click", async () => {
    if (!lastChecksText) return;
    try {
      await navigator.clipboard.writeText(lastChecksText);
      $("btn-comp-copy").textContent = "Zkopírováno!";
      setTimeout(() => { $("btn-comp-copy").textContent = "Kopírovat výpis"; }, 1200);
    } catch {}
  });

  async function runAndRenderStationChecks() {
    setBadge("comp-diag-badge", "…", "warn");
    const res = await window.skyDesktop.companion.runDiagnostics();
    if (res?.ok) {
      const checks = res.report?.checks || [];
      const sum = res.report?.summary || {};
      const hasErr = (sum.error || 0) > 0;
      const hasWarn = (sum.warning || 0) > 0 || (sum.not_configured || 0) > 0 || (sum.not_connected || 0) > 0;
      setBadge("comp-diag-badge", hasErr ? "ERROR" : hasWarn ? "WARNING" : "OK", hasErr ? "err" : hasWarn ? "warn" : "ok");
      $("comp-diag-summary").textContent = lang === "en"
        ? `OK: ${sum.ok || 0} · Warning: ${sum.warning || 0} · Error: ${sum.error || 0} · Not configured: ${sum.not_configured || 0} · Not connected: ${sum.not_connected || 0} · Not supported: ${sum.not_supported || 0}`
        : `OK: ${sum.ok || 0} · Varování: ${sum.warning || 0} · Chyby: ${sum.error || 0} · Nenastaveno: ${sum.not_configured || 0} · Nepřipojeno: ${sum.not_connected || 0} · Nepodporováno: ${sum.not_supported || 0}`;
      renderChecksPanel(checks);
    } else {
      setBadge("comp-diag-badge", lang === "en" ? "Unavailable" : "Nedostupné", "err");
      $("comp-diag-summary").textContent = friendlyError(res?.error, res?.status || null);
      renderChecksPanel([{ title_cs: "Diagnostika stanice", title_en: "Station diagnostics", status: "error", detail_cs: friendlyError(res?.error, res?.status || null), detail_en: friendlyError(res?.error, res?.status || null) }]);
    }
    setJson("out-companion", res);
  }

  $("btn-comp-status").addEventListener("click", runAndRenderStationChecks);
  $("btn-comp-diag").addEventListener("click", runAndRenderStationChecks);

  $("btn-comp-bak-list").addEventListener("click", async () => {
    const res = await window.skyDesktop.companion.listBackups();
    const count = res?.backups?.length || 0;
    setBadge("comp-backup-badge", `${count}`, "ok");
    $("comp-backup-summary").textContent = lang === "en" ? `${count} backup(s) saved.` : `Uloženo záloh: ${count}.`;
    setJson("out-companion", res);
  });

  $("btn-comp-bak-cats").addEventListener("click", async () => {
    const res = await window.skyDesktop.companion.getBackupCategories();
    setBadge("comp-backup-badge", `${res?.categories?.length || 0}`, "ok");
    $("comp-backup-summary").textContent = `Categories: ${res?.categories?.length || 0}`;
    setJson("out-companion", res);
  });

  $("btn-comp-bak-export").addEventListener("click", async () => {
    setBadge("comp-backup-badge", "…", "warn");
    try {
      const res = await window.skyDesktop.companion.exportBackup({});
      setBadge("comp-backup-badge", res?.ok ? "OK" : "Error", res?.ok ? "ok" : "err");
      $("comp-backup-summary").textContent = res?.ok ? (lang === "en" ? "Backup exported." : "Záloha byla vytvořena.") : friendlyError(res?.error);
      setJson("out-companion", res);
    } catch (err) {
      setBadge("comp-backup-badge", "Error", "err");
      $("comp-backup-summary").textContent = friendlyError(err.message);
    }
  });

  $("btn-comp-bak-verify").addEventListener("click", async () => {
    setBadge("comp-backup-badge", "…", "warn");
    try {
      const res = await window.skyDesktop.companion.verifyBackup({});
      setBadge("comp-backup-badge", res?.ok ? "OK" : "Error", res?.ok ? "ok" : "err");
      $("comp-backup-summary").textContent = res?.ok ? (lang === "en" ? "Backup is valid." : "Záloha je v pořádku.") : friendlyError(res?.error);
      setJson("out-companion", res);
    } catch (err) {
      setBadge("comp-backup-badge", "Error", "err");
      $("comp-backup-summary").textContent = friendlyError(err.message);
    }
  });

  $("inp-lic-file").addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    selectedLicensePath = f?.path || f?.name || "";
    $("comp-lic-summary").textContent = selectedLicensePath
      ? (lang === "en" ? `Selected: ${f.name}` : `Vybrán soubor: ${f.name}`)
      : "";
  });

  $("btn-comp-lic-verify").addEventListener("click", async () => {
    if (!selectedLicensePath) {
      $("comp-lic-summary").textContent = lang === "en" ? "Choose a license .json file first." : "Nejdříve vyberte soubor licence (.json).";
      return;
    }
    const res = await window.skyDesktop.companion.verifyLicense({
      deviceId: $("inp-lic-device").value.trim(),
      licensePath: selectedLicensePath,
    });
    setBadge("comp-lic-badge", res?.valid ? "OK" : "Invalid", res?.valid ? "ok" : "err");
    $("comp-lic-summary").textContent = res?.valid
      ? (lang === "en" ? "License is valid." : "Licence je platná.")
      : friendlyError(res?.error);
    setJson("out-companion", res);
  });

  applyLang("cs").then(async () => {
    const [conn, upd] = await Promise.all([
      window.skyDesktop.desktop.loadConnection(),
      window.skyDesktop.updater.getState(),
    ]);
    if (conn?.baseUrl) $("inp-url").value = conn.baseUrl;
    if (conn?.hasToken) {
      setBadge("conn-badge", lang === "en" ? "Token set" : "Token uložen", "ok");
      setBanner("ok", dict.bannerConnected || "Connected.", false);
    } else {
      setBadge("conn-badge", lang === "en" ? "No token" : "Bez tokenu", "warn");
      setBanner("warn", dict.bannerNoToken || "Token missing.", false);
    }
    renderUpdater(upd);
    loadFirmwareCatalog().catch(() => {});
  });
})();
