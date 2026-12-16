/* H9 Command WebView Controller */
(function () {
  "use strict";

  const Native = window.H9Native || null;
  const $ = (id) => document.getElementById(id);

  const state = {
    tileBaseUrl: "",
    transport: "OFFLINE",
    statusText: "Offline",
    activeTab: "map",
    radio: { mode: 1, freq10: 14480000, am: false, spk: false, rssiDb: 35, noise: 30, toneLabel: "NONE", txOn: false, phoneAudioOn: false, audioStat: null, audioVu: { rx: 0, tx: 0 } },
    phoneGps: { valid: false, lat: 39.9208, lon: 32.8541, acc: null, alt: null, speedKmh: null },
    radioGps: { valid: false, lat: 0, lon: 0, sats: 0, sentence: "" },
    gpsSource: "auto", // auto | phone | radio
    settings: {
      callsign: "TA2TST-7",
      comment: "TD-H9 H9 Command",
      sym: "/>",
      path: "WIDE1-1",
      aprsFreq10: 14480000,
      txRegion: "r1",
      volPtt: false,
      theme: "dark",
      lang: "en",
      txRoute: "RF", // RF | NET | BOTH
      aprsIsHost: "euro.aprs2.net",
      aprsIsPort: 14580,
      passcode: "",
      autoIGate: false,
      compGpsMode: "auto", // auto | phone | radio | none
      specCustomStartMhz: 144.0,
      specCustomEndMhz: 146.0,
      specCustomBins: 120,
      ttsAprs: false,
      awayBot: false,
      awayText: "Mobil QRT, mesaj alindi 73",
      audioSq: 0,
      audioMask: 0,
      audioRxGain: 4,
      audioTxVol: 24,
      lastBleAddress: "",
      lastBleName: "",
      autoReconnect: false,
      rfCfgOpen: true,
    },
    rfCfg: {
      offsetMode: "0", // "0", "-60000", ..., "custom"
      customTxFreq10: 14500000,
      rxToneRaw: 0xFFFF,
      txToneRaw: 0xFFFF,
      narrow: false,
      power: 0, // 0=LOW, 1=MID, 2=HIGH
    },
    radioUiMode: "vfo", // "vfo" | "ch"
    channelBank: "radio", // "radio" | "app"
    activeChannelKey: "", // e.g. "radio:2" or "app:0"
    chQuery: "",
    revActive: false,
    revSaved: null,
    radioChannels: [],
    chSync: { running: false, progress: 0, total: 199 },
    streams: [
      { name: "SomaFM Groove (Test Stream)", url: "https://ice1.somafm.com/groovesalad-128-mp3" },
    ],
    customRepeaters: [],
    foxRays: [],
    qsoLog: [],
    pktSeq: 1,
    stations: {}, // call -> { call, lat, lon, text, symCode, kind, wx, ts, track:[[lat,lon]] }
    packets: [],  // newest first
    chats: {},    // peer -> [{ dir:'in'|'out', text, ts, id, status:'SENT'|'ACK'|'REJ' }]
    activePeer: "",
    channels: [
      { name: "APRS TR", freq10: 14480000, am: false, toneLabel: "" },
      { name: "2m CALL", freq10: 14550000, am: false, toneLabel: "" },
      { name: "PMR CH1", freq10: 44600625, am: false, toneLabel: "" },
    ],
    qthPresets: [
      { name: "HOME", lat: 39.9208, lon: 32.8541 },
      { name: "CLUB", lat: 39.9334, lon: 32.8597 },
    ],
    catchHits: [],
    skipList: [],
    aprsFilter: "ALL",
    mapLayer: "dark",
    spec: {
      running: false,
      start10: 14440000,
      step10: 6666,
      bins: 120,
      am: false,
      cur: [],
      peak: [],
      floor: [],
      sweeps: 0,
      lastTick: 0,
      cmap: "turbo",
      tapFreq10: 0,
    },
    scan: {
      running: false,
      start10: 14400000,
      end10: 14600000,
      step10: 2500,
      am: false,
      threshDb: 10,
      passes: 0,
      baseline: [],
      hits: {}, // freq10 -> { freq10, count, peakDb, lastTs }
    },
    toneScan: {
      running: false,
      freq10: 14550000,
      lastTone: "NONE",
      hits: [], // { freq10, toneLabel, rssiDb, time }
    },
    msgSeq: 1,
    bleFound: {},
    aprsIsRx: { connected: false, status: "Offline", count: 0, radiusKm: 50 },
  };

  let map = null;
  let tileLayer = null;
  const mapMarkers = {};
  const mapTracks = {};
  const MAX_STATION_MARKERS = 350;
  const stationOrder = [];
  let meMarker = null;
  let issMarker = null;
  let issFootprint = null;
  let issTrackLayers = [];
  let issData = { active: false, follow: false };
  let feedTimer = null;
  let pttPressed = false;

  function escHtml(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), 2500);
  }

  function haptic(kind = 0) {
    Native && Native.haptic && Native.haptic(kind);
  }

  function persistState() {
    if (!Native) return;
    try {
      const payload = {
        settings: state.settings,
        channels: state.channels,
        radioChannels: state.radioChannels,
        rfCfg: state.rfCfg,
        radioUiMode: state.radioUiMode,
        channelBank: state.channelBank,
        activeChannelKey: state.activeChannelKey,
        qthPresets: state.qthPresets,
        skipList: state.skipList,
        gpsSource: state.gpsSource,
        chats: state.chats,
        msgSeq: state.msgSeq,
        isRadiusKm: state.aprsIsRx.radiusKm,
        streams: state.streams,
        customRepeaters: state.customRepeaters,
        foxRays: state.foxRays,
        qsoLog: state.qsoLog,
      };
      Native.saveStateJson(JSON.stringify(payload));
    } catch (_) {}
  }

  function loadPersisted(jsonStr) {
    if (!jsonStr) return;
    try {
      const p = JSON.parse(jsonStr);
      if (p.settings) Object.assign(state.settings, p.settings);
      if (state.settings.txRegion !== "r2") state.settings.txRegion = "r1";
      if (Number(state.settings.audioMask) !== 0) state.settings.audioMask = 0;
      if (Number(state.settings.audioRxGain) > 14) state.settings.audioRxGain = 14;
      if (p.rfCfg) Object.assign(state.rfCfg, p.rfCfg);
      if (p.radioUiMode === "ch" || p.radioUiMode === "vfo") state.radioUiMode = p.radioUiMode;
      if (p.channelBank === "radio" || p.channelBank === "app") state.channelBank = p.channelBank;
      if (typeof p.activeChannelKey === "string") state.activeChannelKey = p.activeChannelKey;
      if (Array.isArray(p.radioChannels)) state.radioChannels = p.radioChannels;
      if (Array.isArray(p.channels)) state.channels = p.channels;
      if (Array.isArray(p.qthPresets)) state.qthPresets = p.qthPresets;
      if (Array.isArray(p.skipList)) state.skipList = p.skipList;
      if (p.gpsSource) state.gpsSource = p.gpsSource;
      if (p.chats) state.chats = p.chats;
      if (p.msgSeq) state.msgSeq = p.msgSeq;
      if (p.isRadiusKm !== undefined) state.aprsIsRx.radiusKm = p.isRadiusKm;
      if (Array.isArray(p.streams)) state.streams = p.streams;
      if (Array.isArray(p.customRepeaters)) state.customRepeaters = p.customRepeaters;
      if (Array.isArray(p.foxRays)) state.foxRays = p.foxRays;
      if (Array.isArray(p.qsoLog)) state.qsoLog = p.qsoLog;
    } catch (_) {}
  }

  function fmtFreq(f10) {
    const mhz = Math.floor(f10 / 100000);
    const rem = String(Math.floor(f10 % 100000)).padStart(5, "0");
    return `${mhz}.${rem}`;
  }

  function isTxSafe(f10) {
    const max2m = state.settings.txRegion === "r2" ? 14800000 : 14600000;
    return (f10 >= 14400000 && f10 <= max2m) || (f10 >= 43000000 && f10 <= 44000000);
  }

  function resetRev() {
    state.revActive = false;
    state.revSaved = null;
  }

  function confirmAction(msg, onConfirm) {
    openPrompt("Confirm Action", `
      <div class="small" style="margin-bottom:8px;">${escHtml(msg)}</div>
      <div class="row-actions">
        <button id="p-cfm-cancel" class="ctrl-btn" style="flex:1;" type="button">CANCEL</button>
        <button id="p-cfm-ok" class="ctrl-btn danger" style="flex:1;" type="button">YES, CLEAR</button>
      </div>
    `);
    $("p-cfm-cancel").onclick = closePrompt;
    $("p-cfm-ok").onclick = () => {
      closePrompt();
      onConfirm && onConfirm();
    };
  }

  function activeGps() {
    if (state.gpsSource === "phone") return { ...state.phoneGps, src: "PHONE" };
    if (state.gpsSource === "radio") return { ...state.radioGps, src: "RADIO" };
    if (state.phoneGps.valid) return { ...state.phoneGps, src: "PHONE" };
    if (state.radioGps.valid) return { ...state.radioGps, src: "RADIO" };
    return { valid: false, lat: state.phoneGps.lat, lon: state.phoneGps.lon, src: "NONE" };
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371.0;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
    const km = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const y = Math.sin(dLon) * Math.cos((lat2 * Math.PI) / 180);
    const x =
      Math.cos((lat1 * Math.PI) / 180) * Math.sin((lat2 * Math.PI) / 180) -
      Math.sin((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.cos(dLon);
    const brg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    return { km, brg: Math.round(brg), card: dirs[Math.round(brg / 45) % 8] };
  }

  function rssiToS(db) {
    const dbm = db - 160;
    if (dbm <= -121) return { s: "S0", dbm, pct: 6 };
    if (dbm >= -73) {
      const over = Math.min(40, dbm + 73);
      return { s: `S9+${over}`, dbm, pct: Math.min(100, 72 + (over / 40) * 28) };
    }
    const unit = Math.max(1, Math.min(9, Math.round((dbm + 127) / 6)));
    return { s: `S${unit}`, dbm, pct: Math.round((unit / 9) * 72) };
  }

  function updateTopBar() {
    const pill = $("btn-conn");
    pill.className = "pill conn-" + state.transport.toLowerCase();
    $("conn-label").textContent = state.transport;
    $("top-freq").textContent = fmtFreq(state.radio.freq10);
    $("top-mod").textContent = state.radio.am ? "AM" : "FM";
    $("top-tx").classList.toggle("hidden", !state.radio.txOn);

    const sm = rssiToS(state.radio.rssiDb);
    $("top-smeter").textContent = sm.s;
    const bEl = $("top-batt");
    if (bEl) {
      const bv = Number(state.radio.battCv || 0);
      if (bv > 0) {
        bEl.textContent = `${(bv / 100).toFixed(2)}V`;
        bEl.classList.remove("hidden");
      } else {
        bEl.classList.add("hidden");
      }
    }

    const g = activeGps();
    const gEl = $("btn-gps");
    gEl.textContent = g.valid ? `GPS ${g.src[0]}` : "NO GPS";
    gEl.className = "badge " + (g.valid ? "gps-ok" : "gps-wait");
  }

  const CTCSS_TENTHS = [
    670, 693, 719, 744, 770, 797, 825, 854, 885, 915, 948, 974, 1000, 1035, 1072, 1109, 1148,
    1188, 1230, 1273, 1318, 1365, 1413, 1462, 1514, 1567, 1598, 1622, 1655, 1679, 1713,
    1738, 1773, 1799, 1835, 1862, 1899, 1928, 1966, 1995, 2035, 2065, 2107, 2181, 2257,
    2291, 2336, 2418, 2503, 2541,
  ];
  const DCS_CODES = [
    0x023, 0x025, 0x026, 0x031, 0x032, 0x036, 0x043, 0x047, 0x051, 0x053, 0x054, 0x065,
    0x071, 0x072, 0x073, 0x074, 0x114, 0x115, 0x116, 0x122, 0x125, 0x131, 0x132, 0x134,
    0x143, 0x145, 0x152, 0x155, 0x156, 0x162, 0x165, 0x172, 0x174, 0x205, 0x212, 0x223,
    0x225, 0x226, 0x243, 0x244, 0x245, 0x246, 0x251, 0x252, 0x255, 0x261, 0x263, 0x265,
    0x266, 0x271, 0x274, 0x306, 0x311, 0x315, 0x325, 0x331, 0x332, 0x343, 0x346, 0x351,
    0x356, 0x364, 0x365, 0x371, 0x411, 0x412, 0x413, 0x423, 0x431, 0x432, 0x445, 0x446,
    0x452, 0x454, 0x455, 0x462, 0x464, 0x465, 0x466, 0x503, 0x506, 0x516, 0x523, 0x526,
    0x532, 0x546, 0x565, 0x606, 0x612, 0x624, 0x627, 0x631, 0x632, 0x654, 0x662, 0x664,
    0x703, 0x712, 0x723, 0x731, 0x732, 0x734, 0x743, 0x754,
  ];
  const PRESET_OFFSETS = [0, -60000, 60000, -760000, 760000, -160000, 160000, -500000, 500000];

  function ctcssTenthsToBcd(t) {
    return ((Math.floor(t / 1000) % 10) << 12) | ((Math.floor(t / 100) % 10) << 8) |
      ((Math.floor(t / 10) % 10) << 4) | (t % 10);
  }

  function formatRfTone(raw) {
    const t = Number(raw) & 0xFFFF;
    if (!t || t === 0xFFFF) return "OFF";
    if (t & 0x8000) {
      const inv = (t & 0x4000) ? "I" : "N";
      return `D${(t >> 8) & 7}${(t >> 4) & 7}${t & 7}${inv}`;
    }
    const n3 = (t >> 12) & 0xF, n2 = (t >> 8) & 0xF, n1 = (t >> 4) & 0xF, n0 = t & 0xF;
    if (n3 > 9 || n2 > 9 || n1 > 9 || n0 > 9) return "OFF";
    const tenths = n3 * 1000 + n2 * 100 + n1 * 10 + n0;
    return tenths ? `${(tenths / 10).toFixed(1)} Hz` : "OFF";
  }

  function populateToneSelect(sel) {
    if (!sel) return;
    let html = `<option value="65535">OFF</option>`;
    CTCSS_TENTHS.forEach((t) => {
      const bcd = ctcssTenthsToBcd(t);
      html += `<option value="${bcd}">${(t / 10).toFixed(1)} Hz</option>`;
    });
    DCS_CODES.forEach((c) => {
      const v = 0x8000 | c;
      html += `<option value="${v}">${formatRfTone(v)}</option>`;
    });
    DCS_CODES.forEach((c) => {
      const v = 0xC000 | c;
      html += `<option value="${v}">${formatRfTone(v)}</option>`;
    });
    sel.innerHTML = html;
  }

  function setSelectToneValue(sel, raw) {
    if (!sel) return;
    const v = String((raw == null || raw === 0) ? 0xFFFF : (Number(raw) & 0xFFFF));
    if (![...sel.options].some((o) => o.value === v)) {
      const opt = document.createElement("option");
      opt.value = v;
      opt.textContent = formatRfTone(Number(v));
      sel.appendChild(opt);
    }
    sel.value = v;
  }

  function effectiveTxFreq10() {
    const f10 = state.radio.freq10;
    if (state.rfCfg.offsetMode === "custom") {
      const c = Number(state.rfCfg.customTxFreq10) || f10;
      return Math.max(1800000, Math.min(60000000, Math.round(c)));
    }
    const d = Number(state.rfCfg.offsetMode) || 0;
    return d === 0 ? f10 : Math.max(1800000, Math.min(60000000, f10 + d));
  }

  function pushRfCfg() {
    const rf = state.rfCfg;
    const txArg = rf.offsetMode === "0" ? 0 : effectiveTxFreq10();
    Native && Native.rfCfg(txArg, rf.rxToneRaw, rf.txToneRaw, !!rf.narrow, rf.power);
  }

  function syncRfUi() {
    const rf = state.rfCfg;
    const open = state.settings.rfCfgOpen !== false;
    $("rf-cfg-body").classList.toggle("hidden", !open);
    $("btn-rf-toggle").textContent = open ? "HIDE" : "SHOW";
    $("radio-mode-seg").querySelectorAll("button").forEach((b) =>
      b.classList.toggle("active", b.dataset.rmode === state.radioUiMode)
    );
    $("ch-active-bar").classList.toggle("hidden", state.radioUiMode !== "ch");
    $("rf-offset").value = rf.offsetMode;
    $("rf-custom-tx-wrap").classList.toggle("hidden", rf.offsetMode !== "custom");
    $("rf-custom-tx").value = (effectiveTxFreq10() / 100000).toFixed(5);
    setSelectToneValue($("rf-rx-tone"), rf.rxToneRaw);
    setSelectToneValue($("rf-tx-tone"), rf.txToneRaw);
    $("rf-bw-seg").querySelectorAll("button").forEach((b) =>
      b.classList.toggle("active", Number(b.dataset.bw) === (rf.narrow ? 1 : 0))
    );
    $("rf-pwr-seg").querySelectorAll("button").forEach((b) =>
      b.classList.toggle("active", Number(b.dataset.pwr) === Number(rf.power))
    );
  }

  function activeBankList() {
    return state.channelBank === "radio" ? state.radioChannels : state.channels;
  }

  function applyChannel(ch, key) {
    if (!ch) return;
    stopSpectrumAndScan();
    state.revActive = false;
    state.revSaved = null;
    const rx10 = ch.rxFreq10 ?? ch.freq10;
    const tx10 = ch.txFreq10 ?? rx10;
    const diff = tx10 - rx10;
    state.rfCfg.offsetMode = PRESET_OFFSETS.includes(diff) ? String(diff) : "custom";
    state.rfCfg.customTxFreq10 = tx10;
    state.rfCfg.rxToneRaw = ch.rxToneRaw ?? 0xFFFF;
    state.rfCfg.txToneRaw = ch.txToneRaw ?? 0xFFFF;
    state.rfCfg.narrow = !!ch.narrow;
    state.rfCfg.power = Number(ch.power || 0);
    state.radio.freq10 = rx10;
    state.radio.am = !!ch.am;
    state.activeChannelKey = key;
    syncRfUi();
    pushRfCfg();
    Native && Native.tune(rx10, !!ch.am, state.radio.spk);
    persistState();
    updateTopBar();
    updateRadioView();
    renderChannels();
  }

  function stepActiveChannel(delta) {
    const bank = activeBankList();
    if (!bank.length) {
      toast(state.channelBank === "radio" ? "Sync radio channels first" : "No app saved channels");
      return;
    }
    let idx = bank.findIndex((c, i) =>
      (state.channelBank === "radio" ? `radio:${c.number}` : `app:${i}`) === state.activeChannelKey
    );
    idx = idx < 0 ? 0 : (idx + delta + bank.length) % bank.length;
    const ch = bank[idx];
    const key = state.channelBank === "radio" ? `radio:${ch.number}` : `app:${idx}`;
    applyChannel(ch, key);
  }

  function updateRadioView() {
    const f10 = state.radio.freq10;
    const tx10 = effectiveTxFreq10();
    $("vfo-freq-btn").textContent = fmtFreq(f10);
    const txOk = isTxSafe(tx10);
    const tag = $("vfo-band-tag");
    tag.textContent = txOk ? "HAM TX OK" : "RX ONLY";
    tag.style.color = txOk ? "var(--green)" : "var(--amber)";

    const vfoCard = document.querySelector(".vfo-card");
    if (vfoCard) vfoCard.classList.toggle("tx-active", !!state.radio.txOn);
    const revBtn = $("btn-radio-rev");
    if (revBtn) {
      revBtn.classList.toggle("danger", !!state.revActive);
      revBtn.disabled = !state.revActive && tx10 === f10;
    }

    const rf = state.rfCfg;
    const txTxt = tx10 === f10 ? "Simplex" : `TX ${fmtFreq(tx10)}`;
    const rxT = formatRfTone(rf.rxToneRaw), txT = formatRfTone(rf.txToneRaw);
    const toneTxt = rxT === txT ? `Tone:${rxT}` : `RX:${rxT} TX:${txT}`;
    const pwrTxt = ["LOW", "MID", "HIGH"][rf.power] || "LOW";
    $("vfo-rf-summary").textContent = `${txTxt} · ${toneTxt} · ${rf.narrow ? "NARROW" : "WIDE"} · ${pwrTxt}`;

    if (state.radioUiMode === "ch") {
      const bank = activeBankList();
      const idx = bank.findIndex((c, i) =>
        (state.channelBank === "radio" ? `radio:${c.number}` : `app:${i}`) === state.activeChannelKey
      );
      const cur = idx >= 0 ? bank[idx] : null;
      $("ch-active-lbl").textContent = cur
        ? (cur.number ? `CH${cur.number} ${cur.name}` : cur.name)
        : (bank.length ? `${bank.length} CH READY` : "NO CH");
    }

    $("btn-radio-mod").textContent = `MODE: ${state.radio.am ? "AM" : "FM"}`;
    $("btn-radio-spk").textContent = `SPK: ${state.radio.spk ? "ON" : "MUTE"}`;
    $("btn-radio-spk").classList.toggle("primary", state.radio.spk);

    const sm = rssiToS(state.radio.rssiDb);
    $("meter-s-text").textContent = `${sm.s} (${sm.dbm} dBm)`;
    $("meter-fill").style.width = `${sm.pct}%`;
    $("meter-tone-badge").textContent = `TONE: ${state.radio.toneLabel || "NONE"}`;
    $("meter-noise-text").textContent = `NOISE: ${state.radio.noise}`;

    const txToneTag = rf.txToneRaw !== 0xFFFF ? ` · ${txT}` : "";
    const ptt = $("btn-ptt");
    ptt.disabled = !txOk || state.transport === "OFFLINE";
    ptt.classList.toggle("active", state.radio.txOn);
    ptt.textContent = state.radio.txOn
      ? `TX ${fmtFreq(tx10)}${txToneTag} (RELEASE TO STOP)`
      : txOk
        ? `HOLD TO PTT (${tx10 === f10 ? "SIMPLEX" : "TX " + fmtFreq(tx10)}${txToneTag})`
        : "PTT LOCKED (TX OUTSIDE HAM BAND)";

    const catchBtn = $("btn-catch");
    const catching = state.radio.mode === 4;
    catchBtn.textContent = catching ? "STOP" : "CATCH";
    catchBtn.classList.toggle("danger", catching);

    const paBtn = $("btn-phone-audio");
    const paOn = !!state.radio.phoneAudioOn;
    paBtn.disabled = state.transport === "OFFLINE";
    paBtn.textContent = `PHONE AUDIO: ${paOn ? "ON" : "OFF"}`;
    paBtn.classList.toggle("danger", paOn);
    paBtn.classList.toggle("primary", !paOn);

    const ast = state.radio.audioStat;
    const bkMic = ast ? (Number(ast.bkMicLevel) || 0) : 0;
    const badge = $("audio-stat-badge");
    if (state.radio.txOn) {
      badge.textContent = bkMic > 0 ? `TX BK ${bkMic}` : (paOn ? "TX MIC · BK 0" : "TX");
      badge.className = "badge " + (bkMic > 0 ? "gps-ok" : "gps-wait");
    } else if (!paOn) {
      badge.textContent = "OFF";
      badge.className = "badge";
    } else if (ast && ast.adcErr) {
      badge.textContent = `ADC ERR ${ast.adcErr}`;
      badge.className = "badge gps-wait";
    } else if (ast && ast.adcActive) {
      badge.textContent = ast.squelchOpen ? "RX LIVE" : "SQ CLOSED";
      badge.className = "badge " + (ast.squelchOpen ? "gps-ok" : "");
    } else {
      badge.textContent = "WAIT";
      badge.className = "badge";
    }

    const vu = state.radio.audioVu || { rx: 0, tx: 0 };
    const vuPct = state.radio.txOn ? (vu.tx || 0) : (vu.rx || 0);
    $("audio-vu-fill").style.width = `${Math.max(0, Math.min(100, vuPct))}%`;
    const errTxt = ast ? `err=${ast.adcErr}` : "--";
    $("audio-vu-text").textContent = state.radio.txOn
      ? `TX Phone ${vu.tx || 0}% | BK4819 MIC ${bkMic} | ${paOn ? "DAC->BK" : "RADIO MIC"}`
      : `RX ${vu.rx || 0}% | TX ${vu.tx || 0}% | PC6+PA0 (${errTxt})`;
  }

  function renderChannels() {
    $("ch-bank-seg").querySelectorAll("button").forEach((b) =>
      b.classList.toggle("active", b.dataset.bank === state.channelBank)
    );
    $("btn-ch-sync").disabled = state.chSync.running;
    $("btn-ch-sync").textContent = state.chSync.running ? `${state.chSync.progress}/199` : "SYNC RADIO";
    $("ch-sync-status").textContent = state.chSync.running
      ? `Reading TD-H9 memories ${state.chSync.progress}/199... (${state.radioChannels.length} found)`
      : (state.channelBank === "radio"
          ? `${state.radioChannels.length} TD-H9 memory channel(s) loaded.`
          : `${state.channels.length} app saved channel(s).`);

    const q = (state.chQuery || "").trim().toLowerCase();
    const box = $("channel-list");
    if (state.channelBank === "radio") {
      const items = state.radioChannels.filter((c) => {
        if (!q) return true;
        const hay = `ch${c.number} ${c.number} ${c.name} ${fmtFreq(c.rxFreq10)} ${fmtFreq(c.txFreq10)} ${c.rxToneLabel || ""} ${c.txToneLabel || ""}`.toLowerCase();
        return hay.includes(q);
      });
      $("ch-count").textContent = q ? `${items.length}/${state.radioChannels.length}` : state.radioChannels.length;
      if (!state.radioChannels.length) {
        box.innerHTML = `<div class="muted small">Connect TD-H9 (or start Demo) and tap SYNC RADIO to load channels 1..199</div>`;
        return;
      }
      if (!items.length) {
        box.innerHTML = `<div class="muted small">No radio channels match "${escHtml(q)}"</div>`;
        return;
      }
      box.innerHTML = items
        .map((c) => {
          const origIdx = state.radioChannels.indexOf(c);
          const txDiff = c.txFreq10 !== c.rxFreq10 ? ` &rarr; TX ${fmtFreq(c.txFreq10)}` : "";
          const tones = (c.rxToneRaw !== 0xFFFF || c.txToneRaw !== 0xFFFF)
            ? `<span class="badge">${escHtml(c.rxToneLabel || formatRfTone(c.rxToneRaw))}/${escHtml(c.txToneLabel || formatRfTone(c.txToneRaw))}</span>`
            : "";
          const active = state.activeChannelKey === `radio:${c.number}` ? " selected" : "";
          return `<div class="list-row${active}">
            <div class="list-row-main" data-rch-tune="${origIdx}">
              <div class="list-row-title">CH ${c.number} ${escHtml(c.name)} <span class="badge">${c.am ? "AM" : "FM"}</span>${c.narrow ? `<span class="badge">N</span>` : ""}${tones}</div>
              <div class="list-row-sub mono">${fmtFreq(c.rxFreq10)}${txDiff} · ${["L", "M", "H"][c.power || 0]}</div>
            </div>
            <button class="mini-btn primary" data-rch-tune="${origIdx}" type="button">TUNE</button>
            <button class="mini-btn" data-rch-save="${origIdx}" type="button">+APP</button>
          </div>`;
        })
        .join("");
      box.querySelectorAll("[data-rch-tune]").forEach((el) =>
        el.addEventListener("click", () => {
          const ch = state.radioChannels[Number(el.dataset.rchTune)];
          if (!ch) return;
          haptic(0);
          applyChannel(ch, `radio:${ch.number}`);
          toast(`CH${ch.number} ${ch.name} (${fmtFreq(ch.rxFreq10)})`);
        })
      );
      box.querySelectorAll("[data-rch-save]").forEach((el) =>
        el.addEventListener("click", () => {
          const ch = state.radioChannels[Number(el.dataset.rchSave)];
          if (!ch) return;
          state.channels.push({
            name: ch.name,
            freq10: ch.rxFreq10,
            txFreq10: ch.txFreq10,
            rxToneRaw: ch.rxToneRaw,
            txToneRaw: ch.txToneRaw,
            am: ch.am,
            narrow: ch.narrow,
            power: ch.power,
            toneLabel: ch.txToneRaw !== 0xFFFF ? formatRfTone(ch.txToneRaw) : (ch.rxToneRaw !== 0xFFFF ? formatRfTone(ch.rxToneRaw) : ""),
          });
          persistState();
          toast(`Copied CH${ch.number} ${ch.name} to APP SAVED`);
        })
      );
      return;
    }

    const appItems = state.channels.map((c, idx) => ({ c, idx })).filter(({ c }) => {
      if (!q) return true;
      const f = c.rxFreq10 ?? c.freq10;
      const tx = c.txFreq10 ?? f;
      const tl = (c.txToneRaw && c.txToneRaw !== 0xFFFF) ? formatRfTone(c.txToneRaw) : (c.toneLabel || "");
      const hay = `${c.name} ${fmtFreq(f)} ${fmtFreq(tx)} ${tl}`.toLowerCase();
      return hay.includes(q);
    });
    $("ch-count").textContent = q ? `${appItems.length}/${state.channels.length}` : state.channels.length;
    if (!state.channels.length) {
      box.innerHTML = `<div class="muted small">No app saved channels</div>`;
      return;
    }
    if (!appItems.length) {
      box.innerHTML = `<div class="muted small">No app channels match "${escHtml(q)}"</div>`;
      return;
    }
    box.innerHTML = appItems
      .map(({ c, idx }) => {
        const f = c.rxFreq10 ?? c.freq10;
        const tx = c.txFreq10 ?? f;
        const txDiff = tx !== f ? ` &rarr; TX ${fmtFreq(tx)}` : "";
        const tl = (c.txToneRaw && c.txToneRaw !== 0xFFFF) ? formatRfTone(c.txToneRaw) : (c.toneLabel && c.toneLabel !== "NONE" ? c.toneLabel : "");
        const active = state.activeChannelKey === `app:${idx}` ? " selected" : "";
        return `<div class="list-row${active}">
          <div class="list-row-main" data-ch-tune="${idx}">
            <div class="list-row-title">${escHtml(c.name)} <span class="badge">${c.am ? "AM" : "FM"}</span>${c.narrow ? `<span class="badge">N</span>` : ""}${tl ? `<span class="badge">${escHtml(tl)}</span>` : ""}</div>
            <div class="list-row-sub mono">${fmtFreq(f)}${txDiff}</div>
          </div>
          <button class="mini-btn primary" data-ch-tune="${idx}" type="button">TUNE</button>
          <button class="mini-btn" data-ch-edit="${idx}" type="button">EDIT</button>
          <button class="mini-btn danger" data-ch-del="${idx}" type="button">&times;</button>
        </div>`;
      })
      .join("");
    box.querySelectorAll("[data-ch-tune]").forEach((el) =>
      el.addEventListener("click", () => {
        const idx = Number(el.dataset.chTune);
        const ch = state.channels[idx];
        if (!ch) return;
        haptic(0);
        applyChannel(ch, `app:${idx}`);
        toast(`Tuned ${ch.name} (${fmtFreq(ch.rxFreq10 ?? ch.freq10)})`);
      })
    );
    box.querySelectorAll("[data-ch-edit]").forEach((el) =>
      el.addEventListener("click", () => openEditChannelPrompt(Number(el.dataset.chEdit)))
    );
    box.querySelectorAll("[data-ch-del]").forEach((el) =>
      el.addEventListener("click", () => {
        state.channels.splice(Number(el.dataset.chDel), 1);
        persistState();
        renderChannels();
      })
    );
  }

  function openEditChannelPrompt(idx) {
    const ch = state.channels[idx];
    if (!ch) return;
    const rx10 = ch.rxFreq10 ?? ch.freq10 ?? 14480000;
    const tx10 = ch.txFreq10 ?? rx10;
    openPrompt(`Edit Channel #${idx + 1}`, `
      <label>Name<input id="p-ec-name" type="text" maxlength="16" value="${escHtml(ch.name || "CH")}" /></label>
      <div class="form-grid">
        <label>RX (MHz)<input id="p-ec-rx" type="number" step="0.005" value="${(rx10 / 100000).toFixed(5)}" /></label>
        <label>TX (MHz)<input id="p-ec-tx" type="number" step="0.005" value="${(tx10 / 100000).toFixed(5)}" /></label>
        <label>Mode<select id="p-ec-am"><option value="0"${!ch.am ? " selected" : ""}>FM</option><option value="1"${ch.am ? " selected" : ""}>AM</option></select></label>
        <label>BW<select id="p-ec-bw"><option value="0"${!ch.narrow ? " selected" : ""}>WIDE 25k</option><option value="1"${ch.narrow ? " selected" : ""}>NARROW</option></select></label>
        <label>Power<select id="p-ec-pwr"><option value="0"${(ch.power || 0) === 0 ? " selected" : ""}>LOW</option><option value="1"${ch.power === 1 ? " selected" : ""}>MID</option><option value="2"${ch.power === 2 ? " selected" : ""}>HIGH</option></select></label>
        <label>RX Tone<select id="p-ec-rxtone"></select></label>
        <label>TX Tone<select id="p-ec-txtone"></select></label>
      </div>
      <button id="p-ec-save" class="ctrl-btn primary full" type="button">SAVE CHANGES</button>
    `);
    populateToneSelect($("p-ec-rxtone"));
    populateToneSelect($("p-ec-txtone"));
    setSelectToneValue($("p-ec-rxtone"), ch.rxToneRaw ?? 0xFFFF);
    setSelectToneValue($("p-ec-txtone"), ch.txToneRaw ?? 0xFFFF);
    $("p-ec-save").onclick = () => {
      const nRx = Math.round(Number($("p-ec-rx").value) * 100000);
      const nTx = Math.round(Number($("p-ec-tx").value) * 100000);
      if (nRx < 1800000 || nRx > 60000000 || nTx < 1800000 || nTx > 60000000 || isNaN(nRx) || isNaN(nTx)) {
        toast("Freq must be 18-600 MHz");
        return;
      }
      const rxTone = Number($("p-ec-rxtone").value);
      const txTone = Number($("p-ec-txtone").value);
      const lblTone = txTone !== 0xFFFF ? txTone : rxTone;
      state.channels[idx] = {
        ...ch,
        name: ($("p-ec-name").value || "CH").trim(),
        freq10: nRx,
        rxFreq10: nRx,
        txFreq10: nTx,
        rxToneRaw: rxTone,
        txToneRaw: txTone,
        am: $("p-ec-am").value === "1",
        narrow: $("p-ec-bw").value === "1",
        power: Number($("p-ec-pwr").value) || 0,
        toneLabel: lblTone !== 0xFFFF ? formatRfTone(lblTone) : "",
      };
      persistState();
      renderChannels();
      closePrompt();
      toast(`Updated ${state.channels[idx].name}`);
    };
  }

  function renderCatchHits() {
    const box = $("catch-list");
    if (!state.catchHits.length) {
      box.innerHTML = `<div class="muted small">Press CATCH near a transmitting radio to detect freq + CTCSS/DCS</div>`;
      return;
    }
    box.innerHTML = state.catchHits
      .map(
        (h, i) => `<div class="list-row">
          <div class="list-row-main">
            <div class="list-row-title mono">${fmtFreq(h.freq10)} <span class="badge">${h.toneLabel}</span></div>
            <div class="list-row-sub">${h.rssiDb - 160} dBm &middot; ${h.time}</div>
          </div>
          <button class="mini-btn primary" data-catch-tune="${i}" type="button">LISTEN</button>
          <button class="mini-btn accent" data-catch-save="${i}" type="button">SAVE</button>
          <button class="mini-btn danger" data-catch-del="${i}" type="button">&times;</button>
        </div>`
      )
      .join("");
    box.querySelectorAll("[data-catch-tune]").forEach((b) =>
      b.addEventListener("click", () => {
        const h = state.catchHits[Number(b.dataset.catchTune)];
        if (!h) return;
        resetRev();
        state.radio.freq10 = h.freq10;
        state.radio.am = false;
        state.radio.spk = true;
        if (h.toneRaw != null && h.toneRaw !== 0xFFFF) {
          state.rfCfg.rxToneRaw = h.toneRaw;
          state.rfCfg.txToneRaw = h.toneRaw;
          syncRfUi();
          pushRfCfg();
        }
        Native && Native.tune(h.freq10, false, true);
        updateTopBar();
        updateRadioView();
      })
    );
    box.querySelectorAll("[data-catch-save]").forEach((b) =>
      b.addEventListener("click", () => {
        const h = state.catchHits[Number(b.dataset.catchSave)];
        if (!h) return;
        const tr = h.toneRaw != null ? h.toneRaw : 0xFFFF;
        state.channels.push({
          name: `CATCH ${fmtFreq(h.freq10).slice(0, 7)}`,
          freq10: h.freq10,
          rxFreq10: h.freq10,
          txFreq10: h.freq10,
          rxToneRaw: tr,
          txToneRaw: tr,
          am: false,
          toneLabel: h.toneLabel && h.toneLabel !== "NONE" ? h.toneLabel : "",
        });
        persistState();
        renderChannels();
        toast(`Saved ${fmtFreq(h.freq10)}`);
      })
    );
    box.querySelectorAll("[data-catch-del]").forEach((b) =>
      b.addEventListener("click", () => {
        state.catchHits.splice(Number(b.dataset.catchDel), 1);
        renderCatchHits();
      })
    );
  }

  /* ---------------- MAP ---------------- */
  function initMap() {
    if (map || typeof L === "undefined") return;
    map = L.map("map-canvas", {
      zoomControl: false,
      attributionControl: false,
      preferCanvas: true,
      maxZoom: 18,
    }).setView([39.9208, 32.8541], 12);
    setMapLayer(state.mapLayer);

    let pressTimer = null;
    map.on("mousedown touchstart", (e) => {
      clearTimeout(pressTimer);
      const touches = e.originalEvent && e.originalEvent.touches;
      if ((touches && touches.length > 1) || !e.latlng) return;
      const lat = e.latlng.lat;
      const lng = e.latlng.lng;
      pressTimer = setTimeout(() => openCustomPinPrompt(lat, lng), 650);
    });
    map.on("mouseup touchend touchmove dragstart movestart zoomstart", () => clearTimeout(pressTimer));
    map.on("contextmenu", (e) => e.latlng && openCustomPinPrompt(e.latlng.lat, e.latlng.lng));
  }

  function setMapLayer(layer) {
    state.mapLayer = layer;
    const el = $("map-canvas");
    if (el) el.classList.toggle("dark-tiles", layer === "dark");
    if (!map) return;
    if (tileLayer) map.removeLayer(tileLayer);
    const tileSrc = layer === "dark" ? "osm" : layer;
    const url = `${state.tileBaseUrl}/tiles/${tileSrc}/{z}/{x}/{y}.png`;
    tileLayer = L.tileLayer(url, {
      maxZoom: 18,
      minZoom: 2,
      updateWhenZooming: false,
      keepBuffer: 2,
    }).addTo(map);
  }

  function updateMeMarker() {
    if (!map) return;
    const g = activeGps();
    if (!g.valid) return;
    const icon = L.divIcon({ className: "", html: `<div class="aprs-pin me">${escHtml(state.settings.callsign)}</div>` });
    if (!meMarker) {
      meMarker = L.marker([g.lat, g.lon], { icon }).addTo(map);
      if (Object.keys(mapMarkers).length === 0) map.setView([g.lat, g.lon], 12);
    } else {
      meMarker.setLatLng([g.lat, g.lon]).setIcon(icon);
    }
  }

  function updateStationOnMap(st) {
    if (!map || st.lat == null || st.lon == null) return;
    const cls = st.kind === "WX" ? "wx" : st.custom ? "custom" : "";
    const icon = L.divIcon({ className: "", html: `<div class="aprs-pin ${cls}">${escHtml(st.call)}</div>` });
    if (!mapMarkers[st.call]) {
      if (stationOrder.length >= MAX_STATION_MARKERS) {
        const oldCall = stationOrder.shift();
        if (oldCall && mapMarkers[oldCall]) {
          map.removeLayer(mapMarkers[oldCall]);
          delete mapMarkers[oldCall];
        }
        if (oldCall && mapTracks[oldCall]) {
          map.removeLayer(mapTracks[oldCall]);
          delete mapTracks[oldCall];
        }
        if (oldCall) delete state.stations[oldCall];
      }
      stationOrder.push(st.call);
      const m = L.marker([st.lat, st.lon], { icon }).addTo(map);
      m.on("click", () => showStationSheet(st.call));
      mapMarkers[st.call] = m;
    } else {
      mapMarkers[st.call].setLatLng([st.lat, st.lon]).setIcon(icon);
    }
    if (st.track.length > 1) {
      if (!mapTracks[st.call]) {
        mapTracks[st.call] = L.polyline(st.track, { color: "#00e5ff", weight: 2, opacity: 0.7 }).addTo(map);
      } else {
        mapTracks[st.call].setLatLngs(st.track);
      }
    }
    $("map-count").textContent = `${Object.keys(state.stations).length} stations`;
  }

  function clearIssLayers() {
    if (!map) return;
    if (issMarker) { map.removeLayer(issMarker); issMarker = null; }
    if (issFootprint) { map.removeLayer(issFootprint); issFootprint = null; }
    issTrackLayers.forEach((l) => map.removeLayer(l));
    issTrackLayers = [];
  }

  function renderIssOnMap(d) {
    issData = { ...issData, ...d };
    const fab = $("btn-map-iss");
    const hud = $("iss-hud");
    fab.classList.toggle("iss-on", !!issData.active);
    if (!issData.active || d.lat == null || d.lon == null) {
      hud.classList.add("hidden");
      clearIssLayers();
      return;
    }
    const visTag = d.elDeg != null ? (d.elDeg >= 0 ? `EL ${Math.round(d.elDeg)}° AOS` : `EL ${Math.round(d.elDeg)}°`) : `${Math.round(d.altKm || 418)}km`;
    hud.textContent = `ISS (${d.source || "LIVE"}) · ${d.lat.toFixed(2)}, ${d.lon.toFixed(2)} · ${visTag}`;
    hud.classList.remove("hidden");

    if (!map) return;
    const icon = L.divIcon({ className: "", html: `<div class="aprs-pin iss">ISS ${visTag}</div>` });
    if (!issMarker) {
      issMarker = L.marker([d.lat, d.lon], { icon, zIndexOffset: 900 }).addTo(map);
      issMarker.on("click", showIssSheet);
    } else {
      issMarker.setLatLng([d.lat, d.lon]).setIcon(icon);
    }
    const radiusM = (d.footprintKm || 2200) * 1000;
    if (!issFootprint) {
      issFootprint = L.circle([d.lat, d.lon], {
        radius: radiusM,
        color: "#e879f9",
        weight: 1.4,
        dashArray: "5 5",
        fillColor: "#e879f9",
        fillOpacity: 0.06,
      }).addTo(map);
    } else {
      issFootprint.setLatLng([d.lat, d.lon]).setRadius(radiusM);
    }
    issTrackLayers.forEach((l) => map.removeLayer(l));
    issTrackLayers = [];
    const pts = d.track || [];
    if (pts.length > 1) {
      let seg = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        if (Math.abs(pts[i][1] - pts[i - 1][1]) > 180) {
          if (seg.length > 1) issTrackLayers.push(L.polyline(seg, { color: "#e879f9", weight: 2, opacity: 0.75 }).addTo(map));
          seg = [pts[i]];
        } else {
          seg.push(pts[i]);
        }
      }
      if (seg.length > 1) issTrackLayers.push(L.polyline(seg, { color: "#e879f9", weight: 2, opacity: 0.75 }).addTo(map));
    }
    if (issData.follow) map.setView([d.lat, d.lon], Math.max(map.getZoom(), 3));
  }

  function showIssSheet() {
    if (!issData.active) return;
    const d = issData;
    const lookTxt = d.azDeg != null
      ? `AZ ${Math.round(d.azDeg)}° · EL ${Math.round(d.elDeg)}° · ${Math.round(d.slantKm)} km`
      : "Enable Phone/Radio GPS for AZ/EL look angles";
    const sh = $("station-sheet");
    sh.innerHTML = `
      <div class="row-between">
        <div><strong>ISS (ZARYA / ARISS)</strong> <span class="badge">${d.source || "LIVE"}</span></div>
        <button class="icon-btn" id="btn-iss-sheet-x" type="button">&times;</button>
      </div>
      <div class="small mono" style="color:#f5d0fe; margin:3px 0;">
        ${d.lat?.toFixed(3)}, ${d.lon?.toFixed(3)} · Alt ${Math.round(d.altKm || 418)} km · ${Math.round(d.velKmh || 27580)} km/h
      </div>
      <div class="small muted">${lookTxt}</div>
      <div class="row-actions" style="margin-top:8px; flex-wrap:wrap;">
        <button class="mini-btn primary" id="btn-iss-aprs-tune" type="button">145.825 APRS</button>
        <button class="mini-btn accent" id="btn-iss-voice-tune" type="button">145.800 VOICE</button>
        <button class="mini-btn" id="btn-iss-follow" type="button">${issData.follow ? "UNFOLLOW" : "FOLLOW"}</button>
        <button class="mini-btn danger" id="btn-iss-stop" type="button">STOP</button>
      </div>
    `;
    sh.classList.remove("hidden");
    $("btn-iss-sheet-x").onclick = () => sh.classList.add("hidden");
    $("btn-iss-aprs-tune").onclick = () => {
      stopSpectrumAndScan();
      state.radio.freq10 = 14582500; state.radio.am = false; state.radio.spk = true;
      Native && Native.aprsMode(14582500, true);
      updateTopBar(); updateRadioView(); toast("Tuned 145.82500 MHz ISS APRS");
    };
    $("btn-iss-voice-tune").onclick = () => {
      stopSpectrumAndScan();
      state.radio.freq10 = 14580000; state.radio.am = false; state.radio.spk = true;
      Native && Native.tune(14580000, false, true);
      updateTopBar(); updateRadioView(); toast("Tuned 145.80000 MHz ISS Voice");
    };
    $("btn-iss-follow").onclick = () => {
      issData.follow = !issData.follow;
      if (issData.follow && map && d.lat != null) map.setView([d.lat, d.lon], 4);
      showIssSheet();
    };
    $("btn-iss-stop").onclick = () => {
      issData.follow = false;
      sh.classList.add("hidden");
      Native && Native.stopIssTrack();
    };
  }

  function showStationSheet(call) {
    const st = state.stations[call];
    if (!st) return;
    const g = activeGps();
    const dist =
      g.valid && st.lat != null
        ? (() => {
            const d = haversineKm(g.lat, g.lon, st.lat, st.lon);
            return `${d.km.toFixed(1)} km &middot; ${d.card} (${d.brg}&deg;)`;
          })()
        : `${st.lat?.toFixed(4)}, ${st.lon?.toFixed(4)}`;
    const wx = st.wx
      ? `<div class="small" style="color:var(--amber);">WX: ${st.wx.temp ?? "--"}&deg;C &middot; Wind ${st.wx.wind ?? "--"} km/h &middot; RH ${st.wx.hum ?? "--"}% &middot; ${st.wx.press ?? "--"} hPa</div>`
      : "";
    const sh = $("station-sheet");
    sh.innerHTML = `
      <div class="row-between">
        <div><strong>${escHtml(st.call)}</strong> <span class="badge">${escHtml(st.kind)}</span> <span class="badge">${escHtml(st.source || "RF")}</span></div>
        <button class="icon-btn" id="btn-sheet-close" type="button">&times;</button>
      </div>
      <div class="small muted">${dist}</div>
      <div class="small" style="margin:4px 0;">${escHtml(st.text || "(No comment)")}</div>
      ${wx}
      <div class="row-actions" style="margin-top:6px;">
        <button class="mini-btn primary" id="btn-sheet-msg" type="button">CHAT / REPLY</button>
        <button class="mini-btn" id="btn-sheet-center" type="button">CENTER MAP</button>
      </div>
    `;
    sh.classList.remove("hidden");
    $("btn-sheet-close").onclick = () => sh.classList.add("hidden");
    $("btn-sheet-center").onclick = () => map && map.setView([st.lat, st.lon], 14);
    $("btn-sheet-msg").onclick = () => {
      sh.classList.add("hidden");
      state.chats[st.call] = state.chats[st.call] || [];
      state.activePeer = st.call;
      switchTab("aprs");
      renderChat();
    };
  }

  function openCustomPinPrompt(lat, lon) {
    openPrompt("Send Custom APRS Map Pin", `
      <div class="muted small mono">${lat.toFixed(5)}, ${lon.toFixed(5)}</div>
      <label>Pin Comment<input id="p-pin-txt" type="text" maxlength="36" value="${escHtml(state.settings.comment)}" /></label>
      <button id="p-pin-tx" class="ctrl-btn primary full" type="button">TRANSMIT PIN ON ${fmtFreq(state.settings.aprsFreq10)}</button>
    `);
    $("p-pin-tx").onclick = () => {
      const cmt = $("p-pin-txt").value || state.settings.comment;
      sendAprsPos(lat, lon, cmt);
      closePrompt();
    };
  }

  /* ---------------- SPECTRUM + WATERFALL ---------------- */
  function colormapRgb(norm, mode) {
    const v = Math.max(0, Math.min(1, norm));
    if (mode === "thermal") {
      return [Math.round(255 * Math.min(1, v * 1.8)), Math.round(255 * Math.max(0, v * 2 - 0.7)), Math.round(255 * Math.max(0, v * 3 - 2))];
    }
    if (mode === "viridis") {
      const r = Math.round(68 + 185 * Math.pow(v, 1.8));
      const g = Math.round(1 + 230 * Math.pow(v, 0.85));
      const b = Math.round(84 + 100 * Math.sin(v * Math.PI));
      return [r, g, b];
    }
    // turbo-like vivid cyan -> green -> yellow -> red
    if (v < 0.25) return [8, Math.round(40 + v * 4 * 160), Math.round(90 + v * 4 * 165)];
    if (v < 0.55) {
      const t = (v - 0.25) / 0.3;
      return [Math.round(t * 90), Math.round(200 + t * 55), Math.round(255 - t * 180)];
    }
    if (v < 0.82) {
      const t = (v - 0.55) / 0.27;
      return [Math.round(90 + t * 165), Math.round(255 - t * 40), Math.round(75 - t * 75)];
    }
    const t = (v - 0.82) / 0.18;
    return [255, Math.round(215 - t * 180), Math.round(t * 60)];
  }

  function resizeSpectrumCanvases() {
    ["cv-spec", "cv-water"].forEach((id) => {
      const cv = $(id);
      if (!cv) return;
      const w = cv.clientWidth || 320;
      const h = cv.clientHeight || 180;
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
      }
    });
  }

  function drawSpectrumFrame(advanceWaterfall = true) {
    resizeSpectrumCanvases();
    const cv = $("cv-spec");
    const wf = $("cv-water");
    const s = state.spec;
    const n = s.cur.length;
    if (!cv || !wf || !n) return;

    const ctx = cv.getContext("2d");
    const W = cv.width, H = cv.height;
    ctx.fillStyle = "#06090f";
    ctx.fillRect(0, 0, W, H);

    // Grid
    ctx.strokeStyle = "#172033";
    ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      const y = (H * i) / 5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    for (let i = 1; i < 6; i++) {
      const x = (W * i) / 6;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }

    const minDb = 30, maxDb = 125;
    const toY = (db) => H - 18 - ((Math.max(minDb, Math.min(maxDb, db)) - minDb) / (maxDb - minDb)) * (H - 26);

    // Peak hold (yellow)
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * W;
      const y = toY(s.peak[i] ?? minDb);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "rgba(255, 214, 10, 0.78)";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Live fill + trace (cyan)
    let maxIdx = 0;
    let maxVal = -1;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const val = s.cur[i] ?? minDb;
      if (val > maxVal) { maxVal = val; maxIdx = i; }
      const x = (i / (n - 1)) * W;
      const y = toY(val);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#00e5ff";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineTo(W, H - 16);
    ctx.lineTo(0, H - 16);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, "rgba(0, 229, 255, 0.35)");
    grad.addColorStop(1, "rgba(0, 229, 255, 0.02)");
    ctx.fillStyle = grad;
    ctx.fill();

    // Live Peak Marker
    const fStart = s.start10, fEnd = s.start10 + (n - 1) * s.step10;
    const pkX = (maxIdx / Math.max(1, n - 1)) * W;
    const pkY = toY(maxVal);
    ctx.fillStyle = "#ffd60a";
    ctx.beginPath();
    ctx.moveTo(pkX, Math.max(12, pkY - 3));
    ctx.lineTo(pkX - 4, Math.max(4, pkY - 10));
    ctx.lineTo(pkX + 4, Math.max(4, pkY - 10));
    ctx.closePath();
    ctx.fill();
    ctx.font = "10px monospace";
    const pkTxt = `PK ${fmtFreq(s.start10 + maxIdx * s.step10)} (${maxVal - 160}dBm)`;
    ctx.fillText(pkTxt, Math.min(W - 140, Math.max(4, pkX - 50)), Math.max(12, pkY - 12));

    // Selected Tap Cursor (crosshair dot + full waterfall hairline)
    const curEl = $("spec-cursor");
    if (s.tapFreq10 && s.tapFreq10 >= fStart && s.tapFreq10 <= fEnd && fEnd > fStart) {
      const ratio = (s.tapFreq10 - fStart) / (fEnd - fStart);
      const tx = ratio * W;
      const binIdx = Math.min(n - 1, Math.max(0, Math.round(ratio * (n - 1))));
      const selDb = (s.cur[binIdx] || minDb) - 160;
      const ty = toY(s.cur[binIdx] || minDb);
      ctx.beginPath();
      ctx.arc(tx, ty, 5, 0, Math.PI * 2);
      ctx.fillStyle = "#ff4dff";
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      if (curEl) {
        curEl.classList.remove("hidden");
        curEl.style.left = `${(ratio * 100).toFixed(2)}%`;
        const lbl = $("spec-cursor-lbl");
        if (lbl) {
          lbl.textContent = `${fmtFreq(s.tapFreq10)} (${selDb}dBm)`;
          lbl.style.left = ratio > 0.65 ? "-125px" : "4px";
        }
      }
    } else if (curEl) {
      curEl.classList.add("hidden");
    }

    // Freq axis labels + Spectrum Pro overlay (Avg trace, M1/M2 markers)
    if (window.H9SpecPro) {
      window.H9SpecPro.drawOverlay(ctx, W, H, s, toY, fmtFreq);
      const dEl = $("spec-delta-readout");
      if (dEl) dEl.textContent = window.H9SpecPro.getReadoutText(s, fmtFreq);
    }
    ctx.fillStyle = "#8b9bb5";
    ctx.font = "10px monospace";
    ctx.fillText(fmtFreq(fStart), 4, H - 4);
    ctx.fillText(fmtFreq(Math.round((fStart + fEnd) / 2)), W / 2 - 28, H - 4);
    ctx.fillText(fmtFreq(fEnd), W - 58, H - 4);

    if (!advanceWaterfall) return;

    // Waterfall scroll down 2px and paint new line
    const wctx = wf.getContext("2d");
    const WW = wf.width, WH = wf.height;
    wctx.drawImage(wf, 0, 0, WW, WH - 2, 0, 2, WW, WH - 2);
    const row = wctx.createImageData(WW, 2);
    for (let x = 0; x < WW; x++) {
      const binIdx = Math.min(n - 1, Math.floor((x / WW) * n));
      const norm = ((s.cur[binIdx] || minDb) - minDb) / 68;
      const [r, g, b] = colormapRgb(norm, s.cmap);
      for (let py = 0; py < 2; py++) {
        const p = (py * WW + x) * 4;
        row.data[p] = r; row.data[p + 1] = g; row.data[p + 2] = b; row.data[p + 3] = 255;
      }
    }
    wctx.putImageData(row, 0, 0);
  }

  function resolveSpectrumRange() {
    const val = $("spec-preset").value;
    if (val !== "custom") {
      return val.split(",").map(Number);
    }
    let sMhz = Number($("spec-c-start").value || 144.0);
    let eMhz = Number($("spec-c-end").value || 146.0);
    sMhz = Math.max(18.0, Math.min(599.9, isNaN(sMhz) ? 144.0 : sMhz));
    eMhz = Math.max(sMhz + 0.05, Math.min(600.0, isNaN(eMhz) ? sMhz + 2.0 : eMhz));
    const bins = Math.max(24, Math.min(240, Math.round(Number($("spec-c-bins").value || 120))));
    state.settings.specCustomStartMhz = sMhz;
    state.settings.specCustomEndMhz = eMhz;
    state.settings.specCustomBins = bins;
    persistState();
    return [Math.round(sMhz * 100000), Math.round(eMhz * 100000), bins];
  }

  function startSpectrumFromPreset() {
    if (state.transport === "OFFLINE") { toast("Connect radio or start Demo first"); return; }
    window.H9Session && window.H9Session.acquire("spec");
    stopSmartScan(true);
    stopToneScan(false);
    const [a, b, bins] = resolveSpectrumRange();
    const step10 = Math.max(100, Math.round((b - a) / (bins - 1)));
    state.spec.start10 = a;
    state.spec.step10 = step10;
    state.spec.bins = bins;
    state.spec.cur = new Array(bins).fill(38);
    state.spec.peak = new Array(bins).fill(38);
    window.H9SpecPro && window.H9SpecPro.resetAvg();
    state.spec.running = true;
    $("btn-spec-run").textContent = "STOP";
    $("btn-spec-run").classList.add("danger");
    $("spec-tap-readout").textContent = `${fmtFreq(a)} - ${fmtFreq(a + (bins - 1) * step10)} MHz (${bins} bins)`;
    Native && Native.specStart(a, step10, bins, state.spec.am);
  }

  function stopSpectrum(sendCmd = true) {
    if (!state.spec.running) return;
    state.spec.running = false;
    window.H9Session && window.H9Session.release("spec");
    $("btn-spec-run").textContent = "START";
    $("btn-spec-run").classList.remove("danger");
    if (sendCmd && Native) Native.specStop();
  }

  function stopSpectrumAndScan() {
    stopSpectrum(false);
    stopSmartScan(false);
    resetRev();
    stopToneScan(false);
    window.H9Tools && window.H9Tools.stopDualWatch && window.H9Tools.stopDualWatch();
    window.H9Pro && window.H9Pro.stopRf && window.H9Pro.stopRf();
  }

  function bindSpectrumTap(cvId) {
    $(cvId).addEventListener("click", (e) => {
      const s = state.spec;
      if (!s.bins) return;
      const rect = e.target.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const binIdx = Math.min(s.cur.length - 1, Math.max(0, Math.round(ratio * (s.bins - 1))));
      const f10 = Math.round(s.start10 + ratio * (s.bins - 1) * s.step10);
      const binDb = (s.cur[binIdx] || 30) - 160;
      s.tapFreq10 = f10;
      drawSpectrumFrame(false);
      stopSpectrum(true);
      state.radio.freq10 = f10;
      state.radio.am = s.am;
      state.radio.spk = true;
      Native && Native.tune(f10, s.am, true);
      if (state.rfCfg.offsetMode !== "0") pushRfCfg();
      $("spec-tap-readout").textContent = `Selected: ${fmtFreq(f10)} (${binDb} dBm, ${s.am ? "AM" : "FM"})`;
      updateTopBar();
      updateRadioView();
      toast(`Tuned ${fmtFreq(f10)} MHz`);
    });
  }

  /* ---------------- APRS + CHAT + QTH ---------------- */
  function renderAprsBanner() {
    const g = activeGps();
    const b = $("aprs-gps-badge");
    b.textContent = g.valid ? `GPS READY (${g.src})` : "GPS WAIT";
    b.className = "badge " + (g.valid ? "gps-ok" : "gps-wait");
    $("aprs-gps-coords").textContent = g.valid
      ? `${g.lat.toFixed(5)}, ${g.lon.toFixed(5)} -> ${fmtFreq(state.settings.aprsFreq10)}`
      : "No valid GPS fix yet (tap GPS MENU to check Phone/Radio)";
  }

  function renderGpsModal() {
    $("gps-mode-seg").querySelectorAll("button").forEach((b) =>
      b.classList.toggle("active", b.dataset.gsrc === state.gpsSource)
    );
    const active = activeGps();
    const pg = state.phoneGps;
    $("gps-phone-badge").textContent = pg.valid ? "FIX OK" : "WAIT";
    $("gps-phone-badge").className = "badge " + (pg.valid ? "gps-ok" : "gps-wait");
    $("gps-phone-info").textContent = pg.valid
      ? `${pg.lat.toFixed(5)}, ${pg.lon.toFixed(5)} | acc ${pg.acc != null ? Math.round(pg.acc) + "m" : "--"}${
          pg.alt != null ? " | alt " + Math.round(pg.alt) + "m" : ""
        }${pg.speedKmh != null ? " | " + Math.round(pg.speedKmh) + " km/h" : ""}`
      : "Waiting for phone GPS fix...";
    $("gps-card-phone").classList.toggle("selected", active.src === "PHONE" || state.gpsSource === "phone");

    const rg = state.radioGps;
    $("gps-radio-badge").textContent = rg.valid ? "FIX OK" : "WAIT";
    $("gps-radio-badge").className = "badge " + (rg.valid ? "gps-ok" : "gps-wait");
    $("gps-radio-info").textContent = rg.valid
      ? `${rg.lat.toFixed(5)}, ${rg.lon.toFixed(5)}${rg.sats ? " | sats " + rg.sats : ""}\n${rg.sentence || ""}`
      : rg.sentence || "Waiting for TD-H9 NMEA stream...";
    $("gps-card-radio").classList.toggle("selected", active.src === "RADIO" || state.gpsSource === "radio");
  }

  function renderRouteUi() {
    const r = state.settings.txRoute || "RF";
    $("aprs-route-seg").querySelectorAll("button").forEach((b) =>
      b.classList.toggle("active", b.dataset.route === r)
    );
    $("chk-auto-igate").checked = !!state.settings.autoIGate;
    const lbl =
      r === "BOTH"
        ? "Dual TX: sends RF on radio AND uploads to aprs.fi"
        : r === "NET"
          ? "Internet only: uploads straight to aprs.fi (radio optional)"
          : "RF only: sends AX.25 over TD-H9 radio (tap aprs.fi ↑ per packet)";
    $("aprs-is-status").textContent = lbl;
  }

  function renderQthPresets() {
    const box = $("qth-list");
    box.innerHTML = state.qthPresets
      .map(
        (q, i) => `<div class="list-row">
          <div class="list-row-main">
            <div class="list-row-title">${escHtml(q.name)}</div>
            <div class="list-row-sub mono">${q.lat.toFixed(4)}, ${q.lon.toFixed(4)}</div>
          </div>
          <button class="mini-btn primary" data-qth-tx="${i}" type="button">TX QTH</button>
          <button class="mini-btn danger" data-qth-del="${i}" type="button">DEL</button>
        </div>`
      )
      .join("");
    box.querySelectorAll("[data-qth-tx]").forEach((el) =>
      el.addEventListener("click", () => {
        const q = state.qthPresets[Number(el.dataset.qthTx)];
        if (q) sendAprsPos(q.lat, q.lon, `${q.name} ${state.settings.comment}`);
      })
    );
    box.querySelectorAll("[data-qth-del]").forEach((el) =>
      el.addEventListener("click", () => {
        state.qthPresets.splice(Number(el.dataset.qthDel), 1);
        persistState();
        renderQthPresets();
      })
    );
  }

  function resolveComposerGps() {
    const mode = state.settings.compGpsMode || "auto";
    if (mode === "none") return { mode, valid: false, none: true, src: "NO GPS" };
    if (mode === "phone") return { ...state.phoneGps, mode, src: "PHONE" };
    if (mode === "radio") return { ...state.radioGps, mode, src: "RADIO" };
    if (state.phoneGps.valid) return { ...state.phoneGps, mode, src: "PHONE" };
    if (state.radioGps.valid) return { ...state.radioGps, mode, src: "RADIO" };
    return { valid: false, mode, src: "WAIT" };
  }

  function renderComposerUi() {
    if ($("comp-call") && document.activeElement !== $("comp-call")) {
      $("comp-call").value = state.settings.callsign || "";
    }
    const mode = state.settings.compGpsMode || "auto";
    $("comp-gps-seg").querySelectorAll("button").forEach((b) =>
      b.classList.toggle("active", b.dataset.cgps === mode)
    );
    const g = resolveComposerGps();
    const badge = $("comp-gps-badge");
    if (mode === "none") {
      badge.textContent = "NO GPS";
      badge.className = "badge";
      $("comp-gps-preview").textContent = "Locationless mode: sends APRS Status (>) or DM (:CALL:) only";
    } else if (g.valid) {
      badge.textContent = `${g.src} OK`;
      badge.className = "badge gps-ok";
      $("comp-gps-preview").textContent = `${g.src}: ${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}`;
    } else {
      badge.textContent = `${g.src} WAIT`;
      badge.className = "badge gps-wait";
      $("comp-gps-preview").textContent = `Waiting for ${mode.toUpperCase()} GPS fix (or pick NO GPS)`;
    }
  }

  function renderChat() {
    const peers = Object.keys(state.chats);
    if (!state.chats[state.activePeer]) state.activePeer = peers[0] || "";
    const strip = $("chat-peers");
    strip.innerHTML = peers.length
      ? peers
          .map(
            (p) => `<span class="peer-chip ${p === state.activePeer ? "active" : ""}">
              <button class="peer-chip-name" data-peer="${escHtml(p)}" type="button">${escHtml(p)}</button>
              <button class="peer-chip-del" data-peer-del="${escHtml(p)}" type="button" title="Delete ${escHtml(p)}">&times;</button>
            </span>`
          )
          .join("")
      : `<span class="muted small">Tap + CALLSIGN or click a station on Map to message</span>`;
    strip.querySelectorAll("[data-peer]").forEach((b) =>
      b.addEventListener("click", () => {
        state.activePeer = b.dataset.peer;
        renderChat();
      })
    );
    strip.querySelectorAll("[data-peer-del]").forEach((b) =>
      b.addEventListener("click", () => {
        const peer = b.dataset.peerDel;
        delete state.chats[peer];
        if (state.activePeer === peer) state.activePeer = Object.keys(state.chats)[0] || "";
        persistState();
        renderChat();
        toast(`Deleted chat ${peer}`);
      })
    );

    const th = $("chat-thread");
    const msgs = state.chats[state.activePeer] || [];
    th.innerHTML = msgs.length
      ? msgs
          .map(
            (m, i) => `<div class="bubble ${m.dir}">
              <div>${escHtml(m.text)}</div>
              <div class="bubble-meta">
                <span>${escHtml(m.time)}</span>
                ${m.dir === "out" ? `<span class="badge">${escHtml(m.status)}</span>` : ""}
                <button class="bubble-del" data-msg-del="${i}" type="button">&times;</button>
              </div>
            </div>`
          )
          .join("")
      : `<div class="muted small">No messages with ${escHtml(state.activePeer || "...")} yet</div>`;
    th.querySelectorAll("[data-msg-del]").forEach((b) =>
      b.addEventListener("click", () => {
        const arr = state.chats[state.activePeer];
        if (!arr) return;
        arr.splice(Number(b.dataset.msgDel), 1);
        persistState();
        renderChat();
      })
    );
    th.scrollTop = th.scrollHeight;
  }

  function uploadSinglePacket(p) {
    if (!Native || !p || !p.raw) return;
    if (!state.settings.callsign || state.settings.callsign === "N0CALL") {
      toast("Set licensed callsign in Settings first");
      return;
    }
    p.isState = "WAIT";
    renderPacketFeed();
    Native.uploadPacketToAprsIs(
      p.id,
      p.raw,
      state.settings.callsign,
      state.settings.passcode || "",
      state.settings.aprsIsHost || "euro.aprs2.net",
      Number(state.settings.aprsIsPort || 14580)
    );
  }

  function renderAprsIsRxUi() {
    const rx = state.aprsIsRx;
    const btn = $("btn-is-rx");
    btn.textContent = rx.connected ? "STOP RX" : "LIVE RX";
    btn.classList.toggle("danger", rx.connected);
    btn.classList.toggle("primary", !rx.connected);
    $("is-rx-status").textContent = rx.connected
      ? `${rx.status} · ${rx.count} pkts`
      : rx.status || "Offline (internet filtered feed)";
    $("is-rx-radius").value = String(rx.radiusKm ?? 50);
  }

  function startLiveAprsIsRx() {
    if (!Native) return;
    const g = activeGps();
    let lat = g.valid ? g.lat : 39.9208;
    let lon = g.valid ? g.lon : 32.8541;
    if (!g.valid && map) {
      const c = map.getCenter();
      lat = c.lat;
      lon = c.lng;
    }
    const radVal = $("is-rx-radius").value;
    const radiusKm = radVal !== "" ? Number(radVal) : state.aprsIsRx.radiusKm;
    state.aprsIsRx.radiusKm = radiusKm;
    persistState();
    Native.startAprsIsRx(
      state.settings.aprsIsHost || "euro.aprs2.net",
      Number(state.settings.aprsIsPort || 14580),
      state.settings.callsign || "N0CALL",
      state.settings.passcode || "",
      lat,
      lon,
      radiusKm
    );
    toast(radiusKm === 0 ? "Connecting APRS-IS (ALL WORLD)..." : `Connecting APRS-IS (${radiusKm} km)...`);
  }

  function schedulePacketFeedRender() {
    if (feedTimer) return;
    feedTimer = setTimeout(() => {
      feedTimer = null;
      renderPacketFeed();
    }, 350);
  }

  function renderPacketFeed() {
    const g = activeGps();
    const flt = state.aprsFilter;
    const list = state.packets.filter((p) => flt === "ALL" || p.kind === flt).slice(0, 60);
    const box = $("packet-feed");
    box.innerHTML = list.length
      ? list
          .map((p) => {
            const d =
              g.valid && p.lat != null ? ` &middot; ${haversineKm(g.lat, g.lon, p.lat, p.lon).km.toFixed(1)}km` : "";
            const srcBadge = `<span class="badge" style="color:${p.source === "IS" ? "var(--blue)" : "var(--green)"}">${escHtml(p.source || "RF")}</span>`;
            const upCls = p.isState === "OK" ? "pkt-upload-ok" : "";
            const upLbl = p.isState === "OK" ? "aprs.fi &#10003;" : p.isState === "WAIT" ? "..." : "aprs.fi &uarr;";
            const upBtn = p.source === "IS" ? "" : `<button class="mini-btn ${upCls}" data-pkt-up="${escHtml(p.id)}" type="button">${upLbl}</button>`;
            return `<div class="list-row">
              <div class="list-row-main">
                <div class="list-row-title">${escHtml(p.src)} <span class="badge">${escHtml(p.kind)}</span>${srcBadge}<span class="muted small">${d}</span></div>
                <div class="list-row-sub">${escHtml(p.text || p.raw)}</div>
              </div>
              <span class="muted small mono">${escHtml(p.time)}</span>
              ${upBtn}
              <button class="mini-btn danger" data-pkt-del="${escHtml(p.id)}" type="button">&times;</button>
            </div>`;
          })
          .join("")
      : `<div class="muted small">Listening on ${fmtFreq(state.settings.aprsFreq10)}...</div>`;
    box.querySelectorAll("[data-pkt-up]").forEach((b) =>
      b.addEventListener("click", () => {
        const pkt = state.packets.find((x) => x.id === b.dataset.pktUp);
        if (pkt) uploadSinglePacket(pkt);
      })
    );
    box.querySelectorAll("[data-pkt-del]").forEach((b) =>
      b.addEventListener("click", () => {
        state.packets = state.packets.filter((x) => x.id !== b.dataset.pktDel);
        renderPacketFeed();
      })
    );
  }

  function sendAprsPos(lat, lon, comment) {
    if (!Native) return;
    stopSpectrumAndScan();
    const sym = state.settings.sym || "/>";
    const route = state.settings.txRoute || "RF";
    const res = JSON.parse(
      Native.sendAprsPosition(
        state.settings.aprsFreq10,
        state.settings.callsign,
        state.settings.path,
        lat,
        lon,
        sym[0],
        sym[1],
        comment,
        route,
        state.settings.aprsIsHost || "euro.aprs2.net",
        Number(state.settings.aprsIsPort || 14580),
        state.settings.passcode || ""
      )
    );
    if (!res.ok) { toast(res.error || "APRS TX blocked"); return; }
    const time = new Date().toTimeString().slice(0, 5);
    const pkt = {
      id: "tx" + (++state.pktSeq),
      src: state.settings.callsign,
      kind: "POS",
      lat,
      lon,
      text: comment,
      raw: res.tnc2,
      time,
      isState: res.netQueued ? "WAIT" : "",
    };
    state.packets.unshift(pkt);
    renderPacketFeed();
    if (res.rfSent && res.netQueued) toast("RF sent + uploading to aprs.fi...");
    else if (res.netQueued) toast(res.rfErr ? `aprs.fi uploading (${res.rfErr})` : "Uploading to aprs.fi...");
    else toast("APRS RF Beacon transmitted!");
  }

  function sendAprsChatMsg() {
    if (!state.activePeer) { toast("Select or add a callsign first"); return; }
    const txt = $("chat-input").value.trim();
    if (!txt || !Native) return;
    stopSpectrumAndScan();
    const id = String((state.msgSeq++ % 99) + 1);
    const route = state.settings.txRoute || "RF";
    const res = JSON.parse(
      Native.sendAprsMessage(
        state.settings.aprsFreq10,
        state.settings.callsign,
        state.settings.path,
        state.activePeer,
        txt,
        id,
        route,
        state.settings.aprsIsHost || "euro.aprs2.net",
        Number(state.settings.aprsIsPort || 14580),
        state.settings.passcode || ""
      )
    );
    if (!res.ok) { toast(res.error || "Send failed"); return; }
    $("chat-input").value = "";
    const time = new Date().toTimeString().slice(0, 5);
    state.chats[state.activePeer] = state.chats[state.activePeer] || [];
    state.chats[state.activePeer].push({ dir: "out", text: txt, time, id, status: "SENT" });
    persistState();
    renderChat();
  }

  function sendAprsComposite(route) {
    if (!Native) return;
    const callVal = ($("comp-call").value || state.settings.callsign || "").toUpperCase().trim();
    if (!callVal || callVal === "N0CALL") { toast("Enter a valid Callsign-SSID first"); return; }
    if (callVal !== state.settings.callsign) {
      state.settings.callsign = callVal;
      persistState();
      updateMeMarker();
    }
    const toCall = ($("comp-to").value || "").toUpperCase().trim();
    const txt = ($("comp-msg").value || "").trim();
    const gps = resolveComposerGps();
    stopSpectrumAndScan();

    let resStr = "";
    let kind = "STS";
    let lat = null;
    let lon = null;
    let bodySummary = txt;
    let dmId = "";

    if (toCall) {
      if (!txt) { toast("Enter message text for DM"); return; }
      dmId = String((state.msgSeq++ % 99) + 1);
      resStr = Native.sendAprsMessage(
        state.settings.aprsFreq10,
        callVal,
        state.settings.path,
        toCall,
        txt,
        dmId,
        route,
        state.settings.aprsIsHost || "euro.aprs2.net",
        Number(state.settings.aprsIsPort || 14580),
        state.settings.passcode || ""
      );
      kind = "MSG";
      bodySummary = `-> ${toCall}: ${txt}`;
    } else if (gps.none || (gps.mode !== "none" && !gps.valid)) {
      if (gps.mode !== "none") {
        toast(`${gps.mode.toUpperCase()} GPS not ready; switch to NO GPS or wait`);
        return;
      }
      if (!txt) { toast("Enter status/message text for locationless TX"); return; }
      resStr = Native.sendAprsStatus(
        state.settings.aprsFreq10,
        callVal,
        state.settings.path,
        txt,
        route,
        state.settings.aprsIsHost || "euro.aprs2.net",
        Number(state.settings.aprsIsPort || 14580),
        state.settings.passcode || ""
      );
      kind = "STS";
    } else {
      const sym = state.settings.sym || "/>";
      const comment = txt || state.settings.comment;
      lat = gps.lat;
      lon = gps.lon;
      resStr = Native.sendAprsPosition(
        state.settings.aprsFreq10,
        callVal,
        state.settings.path,
        lat,
        lon,
        sym[0],
        sym[1],
        comment,
        route,
        state.settings.aprsIsHost || "euro.aprs2.net",
        Number(state.settings.aprsIsPort || 14580),
        state.settings.passcode || ""
      );
      kind = "POS";
      bodySummary = comment;
    }

    const res = JSON.parse(resStr || "{}");
    if (!res.ok) { toast(res.error || "Send failed"); return; }
    const time = new Date().toTimeString().slice(0, 5);
    if (toCall) {
      state.chats[toCall] = state.chats[toCall] || [];
      state.chats[toCall].push({ dir: "out", text: txt, time, id: dmId, status: "SENT" });
      state.activePeer = toCall;
      persistState();
      renderChat();
    }
    state.packets.unshift({
      id: "tx" + (++state.pktSeq),
      src: callVal,
      kind,
      source: route === "NET" ? "IS" : "RF",
      lat,
      lon,
      text: bodySummary,
      raw: res.tnc2 || "",
      time,
      isState: res.netQueued ? "WAIT" : "",
    });
    renderPacketFeed();
    if (res.rfSent && res.netQueued) toast("Sent via RF + uploading to aprs.fi!");
    else if (res.netQueued) toast(res.rfErr ? `aprs.fi OK (${res.rfErr})` : "Uploaded to aprs.fi (World)!");
    else toast("Sent via RF!");
  }

  /* ---------------- SMART SCANNER + TONE SCAN ---------------- */
  function startSmartScan() {
    if (state.transport === "OFFLINE") { toast("Connect radio or start Demo first"); return; }
    window.H9Session && window.H9Session.acquire("scan");
    stopSpectrum(false);
    stopToneScan(false);
    const s10 = Math.round(Number($("scan-start").value) * 100000);
    const e10 = Math.round(Number($("scan-end").value) * 100000);
    const step10 = Number($("scan-step").value);
    if (!Number.isFinite(s10) || !Number.isFinite(e10) || !Number.isFinite(step10) ||
        s10 < 1800000 || e10 > 60000000 || e10 <= s10 || step10 <= 0) {
      toast("Invalid scan range (18-600 MHz, start < end)");
      return;
    }
    const isAm = $("scan-am") && $("scan-am").value === "1";
    const bins = Math.min(240, Math.max(12, Math.floor((e10 - s10) / step10) + 1));
    state.scan.start10 = s10;
    state.scan.end10 = s10 + (bins - 1) * step10;
    state.scan.step10 = step10;
    state.scan.am = isAm;
    state.scan.threshDb = Number($("scan-thresh").value);
    state.scan.passes = 0;
    state.scan.baseline = new Array(bins).fill(120);
    state.scan.running = true;
    $("btn-scan-run").textContent = "STOP SCAN";
    $("btn-scan-run").classList.add("danger");
    $("scan-status").textContent = `Pass 1 (${isAm ? "AM" : "FM"}): calibrating noise floor...`;
    Native && Native.specStart(s10, step10, bins, isAm);
  }

  function stopSmartScan(sendCmd = true) {
    if (!state.scan.running) return;
    state.scan.running = false;
    window.H9Session && window.H9Session.release("scan");
    $("btn-scan-run").textContent = "START SCAN";
    $("btn-scan-run").classList.remove("danger");
    $("scan-status").textContent = `Stopped after ${state.scan.passes} sweeps`;
    if (sendCmd && Native) Native.specStop();
  }

  function renderScanHits() {
    const arr = Object.values(state.scan.hits).sort((a, b) => b.count - a.count || b.peakDb - a.peakDb);
    $("scan-hits-count").textContent = `${arr.length} hits`;
    const box = $("scan-hits");
    box.innerHTML = arr.length
      ? arr
          .map(
            (h) => `<div class="list-row">
              <div class="list-row-main">
                <div class="list-row-title mono">${fmtFreq(h.freq10)} <span class="badge">${h.am ? "AM" : "FM"}</span> <span class="badge">${h.count}x</span></div>
                <div class="list-row-sub">Peak ${h.peakDb - 160} dBm &middot; ${h.lastTs}</div>
              </div>
              <button class="mini-btn primary" data-sc-tune="${h.freq10}" type="button">TUNE</button>
              <button class="mini-btn accent" data-sc-tone="${h.freq10}" type="button">TONE</button>
              <button class="mini-btn danger" data-sc-skip="${h.freq10}" type="button">SKIP</button>
              <button class="mini-btn danger" data-sc-del="${h.freq10}" type="button">&times;</button>
            </div>`
          )
          .join("")
      : `<div class="muted small">Press START SCAN to hunt active frequencies</div>`;

    box.querySelectorAll("[data-sc-tune]").forEach((b) =>
      b.addEventListener("click", () => {
        const f10 = Number(b.dataset.scTune);
        const hit = state.scan.hits[f10];
        const useAm = !!(hit && hit.am);
        stopSmartScan(true);
        resetRev();
        state.radio.freq10 = f10;
        state.radio.am = useAm;
        state.radio.spk = true;
        Native && Native.tune(f10, useAm, true);
        switchTab("radio");
        updateTopBar();
        updateRadioView();
      })
    );
    box.querySelectorAll("[data-sc-tone]").forEach((b) =>
      b.addEventListener("click", () => {
        const f10 = Number(b.dataset.scTone);
        $("tone-freq").value = (f10 / 100000).toFixed(5);
        startToneScan();
      })
    );
    box.querySelectorAll("[data-sc-skip]").forEach((b) =>
      b.addEventListener("click", () => {
        const f10 = Number(b.dataset.scSkip);
        if (!state.skipList.includes(f10)) state.skipList.push(f10);
        delete state.scan.hits[f10];
        persistState();
        renderScanHits();
        renderSkipList();
      })
    );
    box.querySelectorAll("[data-sc-del]").forEach((b) =>
      b.addEventListener("click", () => {
        delete state.scan.hits[Number(b.dataset.scDel)];
        renderScanHits();
      })
    );
  }

  function startToneScan() {
    if (state.transport === "OFFLINE") { toast("Connect radio or start Demo first"); return; }
    window.H9Session && window.H9Session.acquire("tonescan");
    stopSpectrum(false);
    stopSmartScan(false);
    resetRev();
    const f10 = Math.round(Number($("tone-freq").value || 145.5) * 100000);
    if (f10 < 1800000 || f10 > 60000000 || isNaN(f10)) { toast("Out of 18-600 MHz range"); return; }
    const spk = $("tone-spk") ? $("tone-spk").checked : true;
    state.toneScan.freq10 = f10;
    state.toneScan.lastTone = "NONE";
    state.toneScan.running = true;
    state.radio.freq10 = f10;
    state.radio.am = false;
    state.radio.spk = spk;
    $("btn-tone-scan").textContent = "STOP TONE";
    $("btn-tone-scan").classList.add("danger");
    $("tone-live").textContent = `Listening ${fmtFreq(f10)} FM... waiting for CTCSS/DCS`;
    Native && Native.tune(f10, false, spk);
    updateTopBar();
    updateRadioView();
  }

  function stopToneScan(mute = false) {
    if (!state.toneScan.running) return;
    state.toneScan.running = false;
    window.H9Session && window.H9Session.release("tonescan");
    $("btn-tone-scan").textContent = "SCAN TONE";
    $("btn-tone-scan").classList.remove("danger");
    if (mute && Native) Native.setAudio(false);
  }

  function renderToneScanHits() {
    const box = $("tone-list");
    if (!box) return;
    box.innerHTML = state.toneScan.hits.length
      ? state.toneScan.hits
          .map(
            (h, i) => `<div class="list-row">
              <div class="list-row-main">
                <div class="list-row-title mono">${fmtFreq(h.freq10)} <span class="badge">${h.toneLabel}</span></div>
                <div class="list-row-sub">${h.rssiDb - 160} dBm &middot; ${h.time}</div>
              </div>
              <button class="mini-btn accent" data-tone-save="${i}" type="button">SAVE</button>
              <button class="mini-btn danger" data-tone-del="${i}" type="button">&times;</button>
            </div>`
          )
          .join("")
      : `<div class="muted small">Set active FM freq & tap SCAN TONE to decode CTCSS/DCS</div>`;
    box.querySelectorAll("[data-tone-save]").forEach((b) =>
      b.addEventListener("click", () => {
        const h = state.toneScan.hits[Number(b.dataset.toneSave)];
        if (!h) return;
        const tr = h.toneRaw != null ? h.toneRaw : 0xFFFF;
        state.channels.push({
          name: `${h.toneLabel} ${fmtFreq(h.freq10).slice(0, 7)}`,
          freq10: h.freq10,
          rxFreq10: h.freq10,
          txFreq10: h.freq10,
          rxToneRaw: tr,
          txToneRaw: tr,
          am: false,
          toneLabel: h.toneLabel,
        });
        persistState();
        renderChannels();
        toast(`Saved ${fmtFreq(h.freq10)} (${h.toneLabel})`);
      })
    );
    box.querySelectorAll("[data-tone-del]").forEach((b) =>
      b.addEventListener("click", () => {
        state.toneScan.hits.splice(Number(b.dataset.toneDel), 1);
        renderToneScanHits();
      })
    );
  }

  function renderSkipList() {
    $("skip-count").textContent = state.skipList.length;
    const box = $("skip-list");
    box.innerHTML = state.skipList.length
      ? state.skipList
          .map((f, i) => `<button class="peer-pill" data-unskip="${i}" type="button">${fmtFreq(f)} &times;</button>`)
          .join("")
      : `<span class="muted small">None</span>`;
    box.querySelectorAll("[data-unskip]").forEach((b) =>
      b.addEventListener("click", () => {
        state.skipList.splice(Number(b.dataset.unskip), 1);
        persistState();
        renderSkipList();
      })
    );
  }

  /* ---------------- EVENT INGRESS FROM KOTLIN ---------------- */
  window.H9 = {
    onEvent(ev) {
      if (!ev || !ev.type) return;
      const d = ev.data || {};
      switch (ev.type) {
        case "transport":
          state.transport = d.transport || "OFFLINE";
          state.statusText = d.status || "";
          if (state.transport === "OFFLINE") {
            state.radio.txOn = false;
            state.radio.phoneAudioOn = false;
            state.radio.audioStat = null;
            state.radio.audioVu = { rx: 0, tx: 0 };
            pttPressed = false;
            stopSpectrumAndScan();
            window.H9Tools && window.H9Tools.stopFoxGeiger && window.H9Tools.stopFoxGeiger();
          } else {
            Native && Native.setTxRegion && Native.setTxRegion(state.settings.txRegion === "r2");
            if (
              state.rfCfg.offsetMode !== "0" ||
              state.rfCfg.rxToneRaw !== 0xFFFF ||
              state.rfCfg.txToneRaw !== 0xFFFF ||
              state.rfCfg.narrow ||
              state.rfCfg.power !== 0
            ) {
              pushRfCfg();
            }
          }
          updateTopBar();
          updateRadioView();
          $("conn-status-info").textContent = state.statusText && state.statusText !== "Offline"
            ? state.statusText
            : "Tap Scan Bluetooth LE to connect TD-H9";
          break;
        case "phone_gps":
          state.phoneGps = {
            valid: !!d.valid,
            lat: d.lat || 0,
            lon: d.lon || 0,
            acc: d.acc ?? null,
            alt: d.alt ?? null,
            speedKmh: d.speedKmh ?? null,
          };
          updateTopBar();
          renderAprsBanner();
          renderComposerUi();
          renderGpsModal();
          updateMeMarker();
          break;
        case "radio_gps":
          state.radioGps = {
            valid: !!d.valid,
            lat: d.valid ? (d.lat || 0) : state.radioGps.lat,
            lon: d.valid ? (d.lon || 0) : state.radioGps.lon,
            sats: d.sats || 0,
            sentence: d.sentence || "",
          };
          if (d.valid) {
            updateTopBar();
            renderAprsBanner();
            updateMeMarker();
          }
          renderComposerUi();
          renderGpsModal();
          break;
        case "aprs_is_result":
          $("aprs-is-status").textContent = d.msg || (d.ok ? "Uploaded to aprs.fi" : "aprs.fi failed");
          {
            const p = d.packetId
              ? state.packets.find((x) => x.id === d.packetId)
              : state.packets.find((x) => x.isState === "WAIT");
            if (p) {
              p.isState = d.ok ? "OK" : "";
              renderPacketFeed();
            }
          }
          toast(d.msg || (d.ok ? "aprs.fi OK" : "aprs.fi error"));
          break;
        case "status":
          state.radio = { ...state.radio, ...d, lastStatusAt: Date.now() };
          updateTopBar();
          updateRadioView();
          if (state.toneScan.running) {
            const tl = d.toneLabel || "NONE";
            $("tone-live").textContent = `TONE: ${tl} | RSSI: ${d.rssiDb - 160} dBm`;
            if (tl !== "NONE" && tl !== state.toneScan.lastTone) {
              state.toneScan.lastTone = tl;
              const hit = { freq10: d.freq10 || state.toneScan.freq10, toneRaw: d.toneRaw ?? 0xFFFF, toneLabel: tl, rssiDb: d.rssiDb, time: new Date().toTimeString().slice(0, 8) };
              if (!state.toneScan.hits.some((x) => x.freq10 === hit.freq10 && x.toneLabel === hit.toneLabel)) {
                state.toneScan.hits.unshift(hit);
                state.toneScan.hits = state.toneScan.hits.slice(0, 20);
                renderToneScanHits();
                toast(`Tone Locked: ${tl}`);
              }
            } else if (tl === "NONE") {
              state.toneScan.lastTone = "NONE";
            }
          }
          window.H9Tools && window.H9Tools.onEvent && window.H9Tools.onEvent(ev);
          window.H9Pro && window.H9Pro.onEvent && window.H9Pro.onEvent(ev);
          break;
        case "tx_ack":
          if (!d.ok) toast(`TX rejected (code ${d.code})`);
          if (!d.ok || d.code === 3) {
            state.radio.txOn = false;
            pttPressed = false;
            updateTopBar();
            updateRadioView();
          }
          break;
        case "audio_stat":
          state.radio.audioStat = d;
          state.radio.phoneAudioOn = !!d.enabled;
          updateRadioView();
          break;
        case "audio_vu":
          state.radio.audioVu = { rx: d.rx || 0, tx: d.tx || 0 };
          updateRadioView();
          break;
        case "radio_channel": {
          const i = state.radioChannels.findIndex((x) => x.number === d.number);
          if (i >= 0) state.radioChannels[i] = d;
          else {
            state.radioChannels.push(d);
            state.radioChannels.sort((a, b) => a.number - b.number);
          }
          if (state.channelBank === "radio") renderChannels();
          if (state.radioUiMode === "ch") updateRadioView();
          break;
        }
        case "ch_sync_state":
          state.chSync = { running: !!d.running, progress: d.progress || 0, total: d.total || 199 };
          if (!state.chSync.running) persistState();
          renderChannels();
          break;
        case "catch_hit": {
          const time = new Date().toTimeString().slice(0, 8);
          state.catchHits.unshift({ freq10: d.freq10, toneRaw: d.toneRaw ?? 0xFFFF, toneLabel: d.toneLabel, rssiDb: d.rssiDb, time });
          state.catchHits = state.catchHits.slice(0, 20);
          renderCatchHits();
          toast(`Caught ${fmtFreq(d.freq10)} (${d.toneLabel})`);
          break;
        }
        case "spec_chunk": {
          const bins = d.bins || [];
          const off = d.offset || 0;
          if (state.spec.running) {
            for (let i = 0; i < bins.length; i++) {
              const idx = off + i;
              if (idx < state.spec.bins) {
                state.spec.cur[idx] = bins[i];
                if (bins[i] > (state.spec.peak[idx] || 0)) state.spec.peak[idx] = bins[i];
              }
            }
            if (off + bins.length >= d.total) {
              const now = performance.now();
              if (state.spec.lastTick) {
                $("spec-fps").textContent = `${Math.round(1000 / Math.max(16, now - state.spec.lastTick))} sw/s`;
              }
              state.spec.lastTick = now;
              window.H9SpecPro && window.H9SpecPro.updateAvg(state.spec.cur);
              drawSpectrumFrame();
            }
          } else if (state.scan.running) {
            const thresh = Number($("scan-thresh").value);
            for (let i = 0; i < bins.length; i++) {
              const idx = off + i;
              if (idx < state.scan.baseline.length) {
                if (state.scan.passes < 2) {
                  state.scan.baseline[idx] = Math.min(state.scan.baseline[idx], bins[i]);
                } else if (bins[i] >= state.scan.baseline[idx] + thresh) {
                  const f10 = d.start10 + idx * d.step10;
                  if (!state.skipList.includes(f10)) {
                    const prev = state.scan.hits[f10] || { freq10: f10, count: 0, peakDb: 0, lastTs: "", am: state.scan.am };
                    prev.count += 1;
                    prev.peakDb = Math.max(prev.peakDb, bins[i]);
                    prev.lastTs = new Date().toTimeString().slice(0, 8);
                    prev.am = state.scan.am;
                    state.scan.hits[f10] = prev;
                  }
                }
              }
            }
            if (off + bins.length >= d.total) {
              state.scan.passes += 1;
              $("scan-status").textContent = `Sweep #${state.scan.passes} | Floor ${Math.round(
                state.scan.baseline.reduce((a, b) => a + b, 0) / Math.max(1, state.scan.baseline.length)
              ) - 160} dBm`;
              renderScanHits();
            }
          }
          window.H9Pro && window.H9Pro.onEvent && window.H9Pro.onEvent(ev);
          break;
        }
        case "iss":
          renderIssOnMap(d);
          break;
        case "sat_passes":
        case "solar_weather":
        case "tile_prefetch":
          window.H9Tools && window.H9Tools.onEvent && window.H9Tools.onEvent(ev);
          window.H9Pro && window.H9Pro.onEvent && window.H9Pro.onEvent(ev);
          break;
        case "aprs_is_rx_state":
          state.aprsIsRx.connected = !!d.connected;
          state.aprsIsRx.status = d.status || "";
          state.aprsIsRx.count = d.count || 0;
          renderAprsIsRxUi();
          break;
        case "aprs": {
          const time = new Date().toTimeString().slice(0, 5);
          const srcType = d.source || "RF";
          const pktObj = { id: "rx" + (++state.pktSeq), ...d, source: srcType, time, isState: "" };
          state.packets.unshift(pktObj);
          state.packets = state.packets.slice(0, 200);
          schedulePacketFeedRender();
          if (state.settings.autoIGate && srcType === "RF" && state.transport !== "DEMO" && state.transport !== "OFFLINE") {
            uploadSinglePacket(pktObj);
          }

          if (d.lat != null && d.lon != null) {
            const st = state.stations[d.src] || { call: d.src, track: [] };
            st.lat = d.lat;
            st.lon = d.lon;
            st.kind = d.kind;
            st.source = srcType;
            st.text = d.text;
            if (d.wxTempC != null) {
              st.wx = { temp: d.wxTempC, wind: d.wxWindKmh, hum: d.wxHumidity, press: d.wxPressureHpa };
            }
            const last = st.track[st.track.length - 1];
            if (!last || Math.abs(last[0] - d.lat) > 0.0001 || Math.abs(last[1] - d.lon) > 0.0001) {
              st.track.push([d.lat, d.lon]);
              if (st.track.length > 40) st.track.shift();
            }
            state.stations[d.src] = st;
            updateStationOnMap(st);
          }

          if (d.kind === "MSG") {
            const peer = d.src;
            const myCall = (state.settings.callsign || "").toUpperCase().trim();
            const myBase = myCall.split("-")[0];
            const addr = (d.addressee || "").toUpperCase().trim();
            const isForMe = myCall && myCall !== "N0CALL" && (addr === myCall || (myBase && addr === myBase));
            if (d.ackForId || d.rejForId) {
              const targetId = d.ackForId || d.rejForId;
              const arr = state.chats[peer] || [];
              const hit = arr.find((m) => m.dir === "out" && m.id === targetId);
              if (hit) {
                hit.status = d.ackForId ? "ACK" : "REJ";
                persistState();
                renderChat();
              }
            } else if (isForMe) {
              state.chats[peer] = state.chats[peer] || [];
              state.chats[peer].push({ dir: "in", text: d.text, time });
              if (!state.activePeer) state.activePeer = peer;
              persistState();
              renderChat();
              window.H9Pro && window.H9Pro.onIncomingMsg && window.H9Pro.onIncomingMsg(d);
            }
          }
          if (state.settings.ttsAprs && Native && Native.speakText && d.source === "RF" && d.text) {
            Native.speakText(`APRS ${d.src}, ${d.text}`);
          }
          window.H9Tools && window.H9Tools.onEvent && window.H9Tools.onEvent(ev);
          window.H9Pro && window.H9Pro.onEvent && window.H9Pro.onEvent(ev);
          break;
        }
        case "ble_device": {
          state.bleFound[d.address] = d;
          const list = Object.values(state.bleFound).sort((a, b) => (b.h9 ? 1 : 0) - (a.h9 ? 1 : 0) || b.rssi - a.rssi);
          $("ble-list").innerHTML = list
            .map(
              (dev) => `<div class="list-row">
                <div class="list-row-main">
                  <div class="list-row-title">${escHtml(dev.name)} ${dev.h9 ? '<span class="badge">TD-H9</span>' : ""}</div>
                  <div class="list-row-sub mono">${escHtml(dev.address)} &middot; ${dev.rssi} dBm</div>
                </div>
                <button class="mini-btn primary" data-ble="${escHtml(dev.address)}" type="button">PAIR</button>
              </div>`
            )
            .join("");
          $("ble-list").querySelectorAll("[data-ble]").forEach((b) =>
            b.addEventListener("click", () => {
              const addr = b.dataset.ble;
              const dev = state.bleFound[addr];
              state.settings.lastBleAddress = addr;
              state.settings.lastBleName = (dev && dev.name) ? dev.name : addr;
              persistState();
              renderReconnectUi();
              Native && Native.connectBle(addr);
              closeAllModals();
            })
          );
          break;
        }
        case "digital_tx": {
          window.H9MorseStudio && window.H9MorseStudio.onDigitalTxEvent && window.H9MorseStudio.onDigitalTxEvent(d);
          window.H9SstvRfTx && window.H9SstvRfTx.onDigitalTxEvent && window.H9SstvRfTx.onDigitalTxEvent(d);
          break;
        }
        case "vol_ptt": {
          if (d && d.blocked) toast("TX blocked outside allowed band / busy");
          else if (d) {
            state.radio.tx = !!d.down;
            updateRadioView();
          }
          break;
        }
      }
    },
  };

  /* ---------------- UI NAVIGATION & MODALS ---------------- */
  function switchTab(name) {
    if (state.activeTab === "spec" && name !== "spec") {
      stopSpectrum(true);
    }
    if (state.activeTab === "scan" && name !== "scan") {
      stopSmartScan(true);
      stopToneScan(false);
    }
    if (state.activeTab === "tool" && name !== "tool") {
      window.H9Tools && window.H9Tools.onLeaveTool && window.H9Tools.onLeaveTool();
    }
    window.H9Session && window.H9Session.onTabChanged && window.H9Session.onTabChanged(name);
    state.activeTab = name;
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll("#tabbar button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    $(`tab-${name}`).classList.add("active");
    if (name === "map") setTimeout(() => map && map.invalidateSize(), 60);
    if (name === "spec") setTimeout(resizeSpectrumCanvases, 60);
  }

  function closeAllModals() {
    document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
  }
  function openPrompt(title, html) {
    $("prompt-title").textContent = title;
    $("prompt-body").innerHTML = html;
    $("modal-prompt").classList.remove("hidden");
  }
  function closePrompt() {
    $("modal-prompt").classList.add("hidden");
  }

  function renderReconnectUi() {
    const btn = $("btn-ble-reconnect");
    const addr = state.settings.lastBleAddress;
    if (btn) {
      btn.classList.toggle("hidden", !addr);
      if (addr) {
        btn.textContent = `Reconnect ${state.settings.lastBleName || addr}`;
      }
    }
    const chk = $("chk-auto-reconn");
    if (chk) chk.checked = !!state.settings.autoReconnect;
  }

  function setupListeners() {
    document.querySelectorAll("#tabbar button").forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));
    document.querySelectorAll(".close-modal").forEach((b) => (b.onclick = closeAllModals));
    document.querySelectorAll(".modal").forEach((m) =>
      m.addEventListener("click", (e) => {
        if (e.target === m) closeAllModals();
      })
    );

    $("btn-conn").onclick = () => {
      renderReconnectUi();
      Native && Native.refreshTransport && Native.refreshTransport();
      $("modal-conn").classList.remove("hidden");
    };
    $("btn-ble-reconnect").onclick = () => {
      if (!state.settings.lastBleAddress || !Native) return;
      Native.connectBle(state.settings.lastBleAddress);
      closeAllModals();
    };
    $("chk-auto-reconn").onchange = () => {
      state.settings.autoReconnect = $("chk-auto-reconn").checked;
      persistState();
    };
    $("btn-ble-scan").onclick = () => {
      state.bleFound = {};
      $("ble-list").innerHTML = `<div class="muted small">Scanning BLE devices...</div>`;
      if (Native && !Native.startBleScan()) toast("Grant Bluetooth permission or enable BT");
    };
    $("btn-demo-start").onclick = () => { Native && Native.startDemo(); closeAllModals(); };
    $("btn-is-rx-conn").onclick = () => { closeAllModals(); startLiveAprsIsRx(); switchTab("map"); };
    $("btn-iss-conn").onclick = () => {
      closeAllModals();
      issData.follow = true;
      Native && Native.startIssTrack();
      switchTab("map");
      toast("Starting Live ISS Tracker...");
    };
    $("btn-disconn").onclick = () => { stopSpectrumAndScan(); Native && Native.disconnect(); closeAllModals(); };

    // Settings
    $("btn-settings").onclick = () => {
      if (window.H9I18n && $("cfg-theme")) {
        const lang = state.settings.lang || "en";
        $("cfg-theme").innerHTML = window.H9I18n.THEMES.map((th) =>
          `<option value="${th.id}">${escHtml(lang === "tr" ? th.labelTr : th.labelEn)}</option>`
        ).join("");
      }
      if ($("cfg-theme")) $("cfg-theme").value = state.settings.theme || "dark";
      if ($("cfg-lang")) $("cfg-lang").value = state.settings.lang || "en";
      $("cfg-tx-region").value = state.settings.txRegion === "r2" ? "r2" : "r1";
      if ($("cfg-vol-ptt")) $("cfg-vol-ptt").checked = !!state.settings.volPtt;
      $("cfg-call").value = state.settings.callsign;
      $("cfg-comment").value = state.settings.comment;
      $("cfg-sym").value = state.settings.sym;
      $("cfg-path").value = state.settings.path;
      $("cfg-aprs-freq").value = (state.settings.aprsFreq10 / 100000).toFixed(3);
      $("cfg-is-host").value = state.settings.aprsIsHost || "euro.aprs2.net";
      $("cfg-is-port").value = String(state.settings.aprsIsPort || 14580);
      $("cfg-is-pass").value = state.settings.passcode || "";
      if (Native) {
        const st = JSON.parse(Native.getTileCacheStats());
        $("cfg-cache-stats").textContent = `Cache: ${st.files} tiles (${(st.bytes / 1048576).toFixed(2)} MB)`;
      }
      $("modal-settings").classList.remove("hidden");
    };
    $("btn-calc-pass").onclick = () => {
      const c = ($("cfg-call").value || state.settings.callsign).trim().toUpperCase();
      if (!c || c === "N0CALL") { toast("Enter valid amateur callsign first"); return; }
      if (Native) $("cfg-is-pass").value = String(Native.calcAprsPasscode(c));
    };
    $("btn-clear-cache").onclick = () => {
      if (!Native) return;
      Native.clearTileCache();
      $("cfg-cache-stats").textContent = "Cache: 0 tiles (0.00 MB)";
      toast("Map tile cache cleared");
    };
    $("btn-save-settings").onclick = () => {
      state.settings.theme = ($("cfg-theme") && $("cfg-theme").value) || "dark";
      state.settings.lang = ($("cfg-lang") && $("cfg-lang").value) || "en";
      if (window.H9I18n) {
        window.H9I18n.applyTheme(state.settings.theme);
        window.H9I18n.setLang(state.settings.lang);
      }
      state.settings.txRegion = $("cfg-tx-region").value === "r2" ? "r2" : "r1";
      Native && Native.setTxRegion && Native.setTxRegion(state.settings.txRegion === "r2");
      state.settings.volPtt = !!($("cfg-vol-ptt") && $("cfg-vol-ptt").checked);
      Native && Native.setVolPtt && Native.setVolPtt(state.settings.volPtt);
      state.settings.callsign = ($("cfg-call").value || "N0CALL").toUpperCase().trim();
      state.settings.comment = $("cfg-comment").value || "H9 Command";
      state.settings.sym = $("cfg-sym").value;
      state.settings.path = $("cfg-path").value;
      state.settings.aprsFreq10 = Math.round(Number($("cfg-aprs-freq").value || 144.8) * 100000);
      state.settings.aprsIsHost = ($("cfg-is-host").value || "euro.aprs2.net").trim();
      state.settings.aprsIsPort = Number($("cfg-is-port").value || 14580);
      state.settings.passcode = ($("cfg-is-pass").value || "").trim();
      persistState();
      updateMeMarker();
      renderAprsBanner();
      updateRadioView();
      closeAllModals();
      toast("Settings saved");
    };

    // GPS Source Menu
    const openGpsModal = () => { renderGpsModal(); $("modal-gps").classList.remove("hidden"); };
    const setGpsMode = (src) => {
      state.gpsSource = src;
      persistState();
      updateTopBar();
      renderAprsBanner();
      renderGpsModal();
      updateMeMarker();
    };
    $("btn-gps").onclick = openGpsModal;
    $("btn-aprs-gps-menu").onclick = openGpsModal;
    $("gps-mode-seg").querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => setGpsMode(b.dataset.gsrc))
    );
    $("btn-use-phone-gps").onclick = () => { setGpsMode("phone"); toast("GPS source: PHONE"); };
    $("btn-use-radio-gps").onclick = () => { setGpsMode("radio"); toast("GPS source: RADIO"); };
    $("btn-gps-center").onclick = () => {
      const g = activeGps();
      closeAllModals();
      switchTab("map");
      if (map && g.lat && g.lon) map.setView([g.lat, g.lon], 13);
    };
    $("btn-gps-perm").onclick = () => Native && Native.requestPermissionsNow();

    // Map
    $("map-layer-seg").querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => {
        $("map-layer-seg").querySelectorAll("button").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        setMapLayer(b.dataset.layer);
      })
    );
    $("btn-map-iss").onclick = () => {
      if (!Native) return;
      if (issData.active) {
        issData.follow = false;
        Native.stopIssTrack();
      } else {
        issData.follow = true;
        Native.startIssTrack();
        toast("Tracking ISS (ZARYA)...");
      }
    };
    $("iss-hud").onclick = showIssSheet;
    $("btn-map-locate").onclick = () => {
      const g = activeGps();
      if (map) map.setView([g.lat, g.lon], 13);
    };
    $("btn-map-beacon").onclick = () => {
      const g = activeGps();
      if (!g.valid) { toast("No GPS fix yet"); return; }
      sendAprsPos(g.lat, g.lon, state.settings.comment);
    };

    // Spectrum
    $("btn-spec-run").onclick = () => (state.spec.running ? stopSpectrum(true) : startSpectrumFromPreset());
    $("spec-preset").onchange = () => {
      const isCustom = $("spec-preset").value === "custom";
      $("spec-custom-bar").classList.toggle("hidden", !isCustom);
      if (state.spec.running && !isCustom) startSpectrumFromPreset();
    };
    $("btn-spec-rng").onclick = () => $("spec-custom-bar").classList.toggle("hidden");
    $("btn-spec-apply").onclick = () => {
      $("spec-preset").value = "custom";
      startSpectrumFromPreset();
    };
    $("spec-cmap").onchange = () => { state.spec.cmap = $("spec-cmap").value; };
    $("btn-spec-am").onclick = () => {
      state.spec.am = !state.spec.am;
      $("btn-spec-am").textContent = state.spec.am ? "AM" : "FM";
      if (state.spec.running) startSpectrumFromPreset();
    };
    $("btn-spec-peak").onclick = () => { state.spec.peak = [...state.spec.cur]; drawSpectrumFrame(false); };
    const applyProSpan = (res) => {
      if (!res) return;
      $("spec-preset").value = "custom";
      $("spec-c-start").value = (res.start10 / 100000).toFixed(3);
      $("spec-c-end").value = (res.end10 / 100000).toFixed(3);
      $("spec-c-bins").value = String(res.bins);
      state.settings.specCustomStartMhz = Number($("spec-c-start").value);
      state.settings.specCustomEndMhz = Number($("spec-c-end").value);
      state.settings.specCustomBins = res.bins;
      persistState();
      $("spec-tap-readout").textContent = `${fmtFreq(res.start10)} - ${fmtFreq(res.end10)} MHz (${res.bins} bins)`;
      if (state.spec.running) {
        state.spec.cur = new Array(res.bins).fill(38);
        state.spec.peak = new Array(res.bins).fill(38);
        Native && Native.specStart(res.start10, res.step10, res.bins, state.spec.am);
      } else {
        drawSpectrumFrame(false);
      }
    };
    const activeSpecBin = () => {
      const s = state.spec;
      const n = Math.max(1, s.cur.length || s.bins || 1);
      const fEnd = s.start10 + (n - 1) * s.step10;
      if (s.tapFreq10 && s.tapFreq10 >= s.start10 && s.tapFreq10 <= fEnd && fEnd > s.start10) {
        return Math.min(n - 1, Math.max(0, Math.round(((s.tapFreq10 - s.start10) / (fEnd - s.start10)) * (n - 1))));
      }
      let best = 0;
      for (let i = 1; i < n; i++) if ((s.cur[i] || 0) > (s.cur[best] || 0)) best = i;
      return best;
    };
    $("btn-spec-panl").onclick = () => applyProSpan(window.H9SpecPro && window.H9SpecPro.panSpan(state.spec, -1));
    $("btn-spec-panr").onclick = () => applyProSpan(window.H9SpecPro && window.H9SpecPro.panSpan(state.spec, 1));
    $("btn-spec-zin").onclick = () => applyProSpan(window.H9SpecPro && window.H9SpecPro.zoomSpan(state.spec, 0.5));
    $("btn-spec-zout").onclick = () => applyProSpan(window.H9SpecPro && window.H9SpecPro.zoomSpan(state.spec, 2.0));
    $("btn-spec-mka").onclick = () => {
      window.H9SpecPro && window.H9SpecPro.toggleMarker("a", activeSpecBin());
      drawSpectrumFrame(false);
    };
    $("btn-spec-mkb").onclick = () => {
      window.H9SpecPro && window.H9SpecPro.toggleMarker("b", activeSpecBin());
      drawSpectrumFrame(false);
    };
    $("btn-spec-save").onclick = () => {
      const cand = window.H9SpecPro && window.H9SpecPro.buildSaveCandidate(state.spec);
      if (!cand) return;
      state.channels.push({
        name: cand.name,
        freq10: cand.freq10,
        rxFreq10: cand.freq10,
        txFreq10: cand.freq10,
        rxToneRaw: 0xFFFF,
        txToneRaw: 0xFFFF,
        am: !!cand.am,
        toneLabel: "",
      });
      persistState();
      renderChannels();
      toast(`Saved ${cand.name} (${fmtFreq(cand.freq10)})`);
    };
    bindSpectrumTap("cv-spec");
    bindSpectrumTap("cv-water");

    // Radio
    document.querySelectorAll(".step-btn").forEach((b) =>
      b.addEventListener("click", () => {
        stopSpectrumAndScan();
        resetRev();
        haptic(0);
        const f10 = Math.max(1800000, Math.min(60000000, state.radio.freq10 + Number(b.dataset.step)));
        state.radio.freq10 = f10;
        Native && Native.tune(f10, state.radio.am, state.radio.spk);
        if (state.rfCfg.offsetMode !== "0") pushRfCfg();
        updateTopBar();
        updateRadioView();
      })
    );
    const openFreqKeypad = () => {
      openPrompt("Set VFO Frequency (18-600 MHz)", `
        <input id="p-vfo" type="number" step="0.005" value="${(state.radio.freq10 / 100000).toFixed(5)}" />
        <button id="p-vfo-ok" class="ctrl-btn primary full" type="button">TUNE FREQUENCY</button>
      `);
      $("p-vfo-ok").onclick = () => {
        const f10 = Math.round(Number($("p-vfo").value) * 100000);
        if (f10 < 1800000 || f10 > 60000000 || isNaN(f10)) { toast("Out of 18-600 MHz range"); return; }
        stopSpectrumAndScan();
        resetRev();
        state.radio.freq10 = f10;
        Native && Native.tune(f10, state.radio.am, state.radio.spk);
        if (state.rfCfg.offsetMode !== "0") pushRfCfg();
        updateTopBar();
        updateRadioView();
        closePrompt();
      };
    };
    $("vfo-freq-btn").onclick = openFreqKeypad;
    $("btn-radio-keypad").onclick = openFreqKeypad;
    $("btn-radio-mod").onclick = () => {
      stopSpectrumAndScan();
      resetRev();
      state.radio.am = !state.radio.am;
      Native && Native.tune(state.radio.freq10, state.radio.am, state.radio.spk);
      if (state.rfCfg.offsetMode !== "0") pushRfCfg();
      updateTopBar();
      updateRadioView();
    };
    $("btn-radio-spk").onclick = () => {
      state.radio.spk = !state.radio.spk;
      Native && Native.setAudio(state.radio.spk);
      updateRadioView();
    };
    const syncAudioLabels = () => {
      $("audio-sq-lbl").textContent = String(state.settings.audioSq);
      $("audio-rx-gain-lbl").textContent = String(state.settings.audioRxGain);
      $("audio-tx-vol-lbl").textContent = String(state.settings.audioTxVol);
    };
    const applyPhoneAudio = (enable) => {
      if (enable && state.transport === "OFFLINE") {
        toast("Connect BLE or Demo first");
        return;
      }
      if (enable) window.H9Session && window.H9Session.acquire("phoneaudio");
      const mask = 0;
      const sq = Number(state.settings.audioSq) || 0;
      const gain = Math.min(14, Math.max(0, Number(state.settings.audioRxGain) || 0));
      const vol = Number(state.settings.audioTxVol);
      const ok = !Native || Native.setPhoneAudio(enable, sq, mask, gain, vol);
      if (ok) {
        state.radio.phoneAudioOn = enable;
        if (enable) state.radio.spk = false;
        else window.H9Session && window.H9Session.release("phoneaudio");
      } else {
        state.radio.phoneAudioOn = false;
        window.H9Session && window.H9Session.release("phoneaudio");
        toast("Phone audio failed to start");
      }
      updateRadioView();
    };
    $("btn-phone-audio").onclick = () => applyPhoneAudio(!state.radio.phoneAudioOn);
    window.H9Session && window.H9Session.register("phoneaudio", () => { if (state.radio.phoneAudioOn) applyPhoneAudio(false); }, { stopOnLeaveTool: false });
    $("btn-audio-reset").onclick = () => {
      state.settings.audioSq = 0;
      state.settings.audioRxGain = 4;
      state.settings.audioTxVol = 24;
      $("audio-sq").value = "0";
      $("audio-rx-gain").value = "4";
      $("audio-tx-vol").value = "24";
      syncAudioLabels();
      persistState();
      if (state.radio.phoneAudioOn) applyPhoneAudio(true);
      toast("Audio settings reset (SQ 0, Gain 4, Vol 24)");
    };
    $("btn-radio-rev").onclick = () => {
      if (state.revActive && state.revSaved) {
        state.radio.freq10 = state.revSaved.freq10;
        state.rfCfg = { ...state.revSaved.rfCfg };
        state.revActive = false;
        state.revSaved = null;
        toast("REV OFF");
      } else {
        const tx10 = effectiveTxFreq10();
        if (tx10 === state.radio.freq10) { toast("Set repeater offset first"); return; }
        state.revSaved = { freq10: state.radio.freq10, rfCfg: { ...state.rfCfg } };
        state.rfCfg.offsetMode = "custom";
        state.rfCfg.customTxFreq10 = state.radio.freq10;
        const oldRxTone = state.rfCfg.rxToneRaw;
        state.rfCfg.rxToneRaw = state.rfCfg.txToneRaw;
        state.rfCfg.txToneRaw = oldRxTone;
        state.radio.freq10 = tx10;
        state.revActive = true;
        toast(`REV ON: RX ${fmtFreq(tx10)}`);
      }
      haptic(0);
      syncRfUi();
      pushRfCfg();
      Native && Native.tune(state.radio.freq10, state.radio.am, state.radio.spk);
      updateTopBar();
      updateRadioView();
    };
    const toggleRfCard = () => {
      state.settings.rfCfgOpen = state.settings.rfCfgOpen === false;
      syncRfUi();
      persistState();
    };
    $("btn-rf-toggle").onclick = toggleRfCard;
    $("vfo-rf-summary").onclick = toggleRfCard;
    $("btn-rf-burst").onclick = () => {
      if (state.transport === "OFFLINE") { toast("Connect radio or start Demo first"); return; }
      const tx10 = effectiveTxFreq10();
      if (!isTxSafe(tx10)) { toast("TX outside Ham band"); return; }
      haptic(1);
      pushRfCfg();
      if (Native && Native.sendToneBurst(tx10, 1750, 600)) {
        toast(`TX 1750 Hz burst on ${fmtFreq(tx10)}`);
      } else {
        toast("Tone burst busy or blocked");
      }
    };
    $("ch-search").oninput = () => {
      state.chQuery = $("ch-search").value || "";
      renderChannels();
    };
    $("radio-mode-seg").querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => {
        state.radioUiMode = b.dataset.rmode;
        if (state.radioUiMode === "ch") stepActiveChannel(0);
        else { syncRfUi(); updateRadioView(); persistState(); }
      })
    );
    $("btn-ch-prev").onclick = () => stepActiveChannel(-1);
    $("btn-ch-next").onclick = () => stepActiveChannel(1);
    $("rf-offset").onchange = () => {
      state.rfCfg.offsetMode = $("rf-offset").value;
      if (state.rfCfg.offsetMode === "custom" && !state.rfCfg.customTxFreq10) {
        state.rfCfg.customTxFreq10 = state.radio.freq10;
      }
      syncRfUi();
      pushRfCfg();
      updateRadioView();
      persistState();
    };
    $("rf-custom-tx").onchange = () => {
      const f10 = Math.round(Number($("rf-custom-tx").value) * 100000);
      if (f10 >= 1800000 && f10 <= 60000000) {
        state.rfCfg.customTxFreq10 = f10;
        pushRfCfg();
        updateRadioView();
        persistState();
      } else toast("TX Freq must be 18-600 MHz");
    };
    $("rf-rx-tone").onchange = () => {
      state.rfCfg.rxToneRaw = Number($("rf-rx-tone").value);
      pushRfCfg();
      updateRadioView();
      persistState();
    };
    $("rf-tx-tone").onchange = () => {
      state.rfCfg.txToneRaw = Number($("rf-tx-tone").value);
      pushRfCfg();
      updateRadioView();
      persistState();
    };
    $("btn-rf-copy-tone").onclick = () => {
      state.rfCfg.txToneRaw = state.rfCfg.rxToneRaw;
      setSelectToneValue($("rf-tx-tone"), state.rfCfg.txToneRaw);
      pushRfCfg();
      updateRadioView();
      persistState();
      toast(`TX Tone = ${formatRfTone(state.rfCfg.txToneRaw)}`);
    };
    $("rf-bw-seg").querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => {
        state.rfCfg.narrow = Number(b.dataset.bw) === 1;
        syncRfUi();
        pushRfCfg();
        updateRadioView();
        persistState();
      })
    );
    $("rf-pwr-seg").querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => {
        state.rfCfg.power = Number(b.dataset.pwr) || 0;
        syncRfUi();
        pushRfCfg();
        updateRadioView();
        persistState();
      })
    );
    $("ch-bank-seg").querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => {
        state.channelBank = b.dataset.bank;
        persistState();
        renderChannels();
        if (state.radioUiMode === "ch") updateRadioView();
      })
    );
    $("btn-ch-sync").onclick = () => {
      if (state.transport === "OFFLINE") { toast("Connect BLE or Demo first"); return; }
      state.radioChannels = [];
      state.chSync = { running: true, progress: 1, total: 199 };
      renderChannels();
      if (Native && !Native.syncRadioChannels()) {
        state.chSync.running = false;
        renderChannels();
      }
    };
    let audioCfgTimer = null;
    const schedulePhoneAudioSync = () => {
      clearTimeout(audioCfgTimer);
      audioCfgTimer = setTimeout(() => {
        if (state.radio.phoneAudioOn) applyPhoneAudio(true);
      }, 120);
    };
    $("audio-sq").oninput = () => {
      state.settings.audioSq = Number($("audio-sq").value) || 0;
      syncAudioLabels();
      persistState();
      schedulePhoneAudioSync();
    };
    $("audio-rx-gain").oninput = () => {
      state.settings.audioRxGain = Number($("audio-rx-gain").value);
      syncAudioLabels();
      persistState();
      schedulePhoneAudioSync();
    };
    $("audio-tx-vol").oninput = () => {
      state.settings.audioTxVol = Number($("audio-tx-vol").value);
      syncAudioLabels();
      persistState();
      schedulePhoneAudioSync();
    };
    syncAudioLabels();
    $("btn-radio-savech").onclick = () => {
      openPrompt("Save Memory Channel", `
        <div class="muted small mono">${fmtFreq(state.radio.freq10)} MHz (${state.radio.am ? "AM" : "FM"})</div>
        <input id="p-ch-name" type="text" maxlength="16" placeholder="Channel Name" value="CH ${state.channels.length + 1}" />
        <button id="p-ch-ok" class="ctrl-btn primary full" type="button">SAVE CHANNEL</button>
      `);
      $("p-ch-ok").onclick = () => {
        const tx10 = effectiveTxFreq10();
        const tl = state.rfCfg.txToneRaw !== 0xFFFF ? formatRfTone(state.rfCfg.txToneRaw)
          : (state.rfCfg.rxToneRaw !== 0xFFFF ? formatRfTone(state.rfCfg.rxToneRaw) : "");
        state.channels.push({
          name: ($("p-ch-name").value || "CH").trim(),
          freq10: state.radio.freq10,
          txFreq10: tx10,
          rxToneRaw: state.rfCfg.rxToneRaw,
          txToneRaw: state.rfCfg.txToneRaw,
          am: state.radio.am,
          narrow: state.rfCfg.narrow,
          power: state.rfCfg.power,
          toneLabel: tl,
        });
        persistState();
        renderChannels();
        closePrompt();
      };
    };

    const pttBtn = $("btn-ptt");
    const startPtt = (e) => {
      e.preventDefault();
      if (!pttBtn.disabled && Native) {
        pttPressed = true;
        haptic(1);
        pushRfCfg();
        Native.voicePtt(true, effectiveTxFreq10());
      }
    };
    const stopPtt = (e) => {
      if (!pttPressed && !state.radio.txOn) return;
      if (e && e.type && e.type.startsWith("touch") && e.preventDefault) e.preventDefault();
      pttPressed = false;
      haptic(0);
      if (Native) Native.voicePtt(false, effectiveTxFreq10());
    };
    pttBtn.addEventListener("touchstart", startPtt, { passive: false });
    pttBtn.addEventListener("touchend", stopPtt);
    pttBtn.addEventListener("touchcancel", stopPtt);
    pttBtn.addEventListener("mousedown", startPtt);
    window.addEventListener("mouseup", stopPtt);
    window.addEventListener("blur", stopPtt);
    document.addEventListener("visibilitychange", () => { if (document.hidden) stopPtt(); });

    $("btn-catch").onclick = () => {
      if (state.transport === "OFFLINE") { toast("Connect radio or start Demo first"); return; }
      stopSpectrumAndScan();
      if (state.radio.mode === 4) {
        window.H9Session && window.H9Session.release("catch");
        Native && Native.tune(state.radio.freq10, state.radio.am, state.radio.spk);
      } else {
        window.H9Session && window.H9Session.acquire("catch");
        Native && Native.catchStart(Number($("catch-band").value));
      }
    };

    // APRS
    $("aprs-route-seg").querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => {
        state.settings.txRoute = b.dataset.route;
        persistState();
        renderRouteUi();
      })
    );
    $("chk-auto-igate").onchange = () => {
      state.settings.autoIGate = $("chk-auto-igate").checked;
      persistState();
    };
    $("btn-is-rx").onclick = () => {
      if (state.aprsIsRx.connected) {
        Native && Native.stopAprsIsRx();
      } else {
        startLiveAprsIsRx();
      }
    };
    $("is-rx-radius").onchange = () => {
      state.aprsIsRx.radiusKm = Number($("is-rx-radius").value);
      persistState();
      if (state.aprsIsRx.connected) startLiveAprsIsRx();
    };
    $("btn-aprs-listen").onclick = () => {
      stopSpectrumAndScan();
      Native && Native.aprsMode(state.settings.aprsFreq10, false);
      toast(`APRS RX set to ${fmtFreq(state.settings.aprsFreq10)}`);
    };
    $("btn-aprs-beacon").onclick = () => {
      const g = activeGps();
      if (!g.valid) { toast("No GPS fix yet"); return; }
      sendAprsPos(g.lat, g.lon, state.settings.comment);
    };
    $("btn-qth-capture").onclick = () => {
      const g = activeGps();
      if (!g.valid) { toast("No GPS fix yet"); return; }
      openPrompt("Save Current GPS QTH", `
        <div class="muted small mono">${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}</div>
        <input id="p-qth-name" type="text" maxlength="12" placeholder="Name (e.g. CAMP)" />
        <button id="p-qth-ok" class="ctrl-btn primary full" type="button">SAVE QTH</button>
      `);
      $("p-qth-ok").onclick = () => {
        state.qthPresets.push({ name: ($("p-qth-name").value || "QTH").trim().toUpperCase(), lat: g.lat, lon: g.lon });
        persistState();
        renderQthPresets();
        closePrompt();
      };
    };
    $("btn-qth-add").onclick = () => {
      openPrompt("Add Custom QTH", `
        <label>Name<input id="p-qn" type="text" maxlength="12" value="QTH" /></label>
        <label>Latitude<input id="p-qlat" type="number" step="0.0001" value="39.9208" /></label>
        <label>Longitude<input id="p-qlon" type="number" step="0.0001" value="32.8541" /></label>
        <button id="p-qok" class="ctrl-btn primary full" type="button">SAVE</button>
      `);
      $("p-qok").onclick = () => {
        const lat = Number($("p-qlat").value);
        const lon = Number($("p-qlon").value);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
          toast("Invalid latitude/longitude (-90..90 / -180..180)");
          return;
        }
        state.qthPresets.push({
          name: ($("p-qn").value || "QTH").trim().toUpperCase(),
          lat,
          lon,
        });
        persistState();
        renderQthPresets();
        closePrompt();
      };
    };
    $("btn-chat-new").onclick = () => {
      openPrompt("New APRS Chat Callsign", `
        <input id="p-peer" type="text" maxlength="9" placeholder="e.g. TA2H9-7" />
        <button id="p-peer-ok" class="ctrl-btn primary full" type="button">START CHAT</button>
      `);
      $("p-peer-ok").onclick = () => {
        const call = ($("p-peer").value || "").toUpperCase().trim();
        if (!call) return;
        state.chats[call] = state.chats[call] || [];
        state.activePeer = call;
        persistState();
        renderChat();
        closePrompt();
      };
    };
    $("btn-chat-send").onclick = sendAprsChatMsg;
    $("aprs-flt-seg").querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => {
        $("aprs-flt-seg").querySelectorAll("button").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        state.aprsFilter = b.dataset.flt;
        renderPacketFeed();
      })
    );

    $("btn-catch-clear").onclick = () => confirmAction("Clear all Freq Catch hits?", () => {
      state.catchHits = [];
      renderCatchHits();
    });
    $("btn-ch-clear").onclick = () => confirmAction(
      state.channelBank === "radio" ? "Clear synced TD-H9 channel list?" : "Clear all app saved channels?",
      () => {
        if (state.channelBank === "radio") {
          state.radioChannels = [];
          toast("Cleared cached radio list");
        } else {
          state.channels = [];
        }
        persistState();
        renderChannels();
      }
    );

    // APRS Composer + Clear buttons
    $("comp-call").onchange = () => {
      const c = ($("comp-call").value || "").toUpperCase().trim();
      if (c) {
        state.settings.callsign = c;
        persistState();
        updateMeMarker();
      }
    };
    $("comp-gps-seg").querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => {
        state.settings.compGpsMode = b.dataset.cgps;
        persistState();
        renderComposerUi();
      })
    );
    $("btn-comp-rf").onclick = () => sendAprsComposite("RF");
    $("btn-comp-net").onclick = () => sendAprsComposite("NET");
    $("btn-comp-both").onclick = () => sendAprsComposite("BOTH");
    $("comp-tpl-strip").querySelectorAll("[data-tpl]").forEach((b) =>
      b.addEventListener("click", () => { $("comp-msg").value = b.dataset.tpl; })
    );
    $("btn-map-grayline").onclick = () => window.H9App.mapApi.toggleGrayline();

    $("btn-qth-clear").onclick = () => confirmAction("Clear all saved QTH presets?", () => {
      state.qthPresets = []; persistState(); renderQthPresets();
    });
    $("btn-chat-clear").onclick = () => confirmAction("Clear all APRS chat threads?", () => {
      state.chats = {}; state.activePeer = ""; persistState(); renderChat();
    });
    $("btn-feed-clear").onclick = () => confirmAction("Clear APRS packet feed?", () => {
      state.packets = []; renderPacketFeed();
    });

    // Scanner + Tone Scan
    $("scan-thresh").oninput = () => { $("scan-thresh-lbl").textContent = $("scan-thresh").value; };
    $("btn-scan-run").onclick = () => (state.scan.running ? stopSmartScan(true) : startSmartScan());
    $("btn-scan-clear").onclick = () => confirmAction("Clear Smart Scan hits?", () => {
      state.scan.hits = {}; renderScanHits();
    });
    $("btn-skip-clear").onclick = () => confirmAction("Clear all skip frequencies?", () => {
      state.skipList = []; persistState(); renderSkipList();
    });
    $("btn-tone-scan").onclick = () => (state.toneScan.running ? stopToneScan(true) : startToneScan());
    $("btn-tone-clear").onclick = () => confirmAction("Clear detected tone hits?", () => {
      state.toneScan.hits = []; renderToneScanHits();
    });
    $("btn-tone-save").onclick = () => {
      const f10 = Math.round(Number($("tone-freq").value || 145.5) * 100000);
      const tr = state.radio.toneRaw != null && state.radio.toneRaw !== 0xFFFF ? state.radio.toneRaw : 0xFFFF;
      const tl = state.radio.toneLabel && state.radio.toneLabel !== "NONE" ? state.radio.toneLabel : "";
      state.channels.push({
        name: `${tl || "FM"} ${fmtFreq(f10).slice(0, 7)}`,
        freq10: f10,
        rxFreq10: f10,
        txFreq10: f10,
        rxToneRaw: tr,
        txToneRaw: tr,
        am: false,
        toneLabel: tl,
      });
      persistState();
      renderChannels();
      toast(`Saved ${fmtFreq(f10)} ${tl ? "(" + tl + ")" : ""}`);
    };
  }

  let graylineLayer = null;
  let foxLayer = null;

  function computeTerminatorLatLon() {
    const now = new Date();
    const start = new Date(Date.UTC(now.getUTCFullYear(), 0, 0));
    const doy = (now - start) / 86400000;
    const decl = 23.44 * Math.sin((2 * Math.PI / 365) * (doy - 81)) * Math.PI / 180;
    const utcHours = now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600;
    const subLon = -15 * (utcHours - 12);
    const pts = [];
    for (let lon = -180; lon <= 180; lon += 4) {
      const ha = (lon - subLon) * Math.PI / 180;
      const lat = Math.atan(-Math.cos(ha) / Math.tan(decl || 0.001)) * 180 / Math.PI;
      pts.push([Math.max(-85, Math.min(85, lat)), lon]);
    }
    const nightPole = decl >= 0 ? -85 : 85;
    return [...pts, [nightPole, 180], [nightPole, -180]];
  }

  function destinationLatLon(lat, lon, brgDeg, distKm) {
    const R = 6371.0;
    const b = brgDeg * Math.PI / 180;
    const f1 = lat * Math.PI / 180;
    const l1 = lon * Math.PI / 180;
    const d = distKm / R;
    const f2 = Math.asin(Math.sin(f1) * Math.cos(d) + Math.cos(f1) * Math.sin(d) * Math.cos(b));
    const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(f1), Math.cos(d) - Math.sin(f1) * Math.sin(f2));
    return [f2 * 180 / Math.PI, ((l2 * 180 / Math.PI + 540) % 360) - 180];
  }

  function intersectRays(r1, r2) {
    // Planar tangent approximation near observer (high accuracy <200km)
    const lat0 = (r1.lat + r2.lat) / 2;
    const kx = 111.32 * Math.cos(lat0 * Math.PI / 180);
    const ky = 111.32;
    const x1 = r1.lon * kx, y1 = r1.lat * ky;
    const x2 = r2.lon * kx, y2 = r2.lat * ky;
    const dx1 = Math.sin(r1.brg * Math.PI / 180), dy1 = Math.cos(r1.brg * Math.PI / 180);
    const dx2 = Math.sin(r2.brg * Math.PI / 180), dy2 = Math.cos(r2.brg * Math.PI / 180);
    const det = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(det) < 0.05) return null;
    const t = ((x2 - x1) * dy2 - (y2 - y1) * dx2) / det;
    const u = ((x2 - x1) * dy1 - (y2 - y1) * dx1) / det;
    if (t <= 0 || u <= 0 || t > 150 || u > 150) return null;
    return { lat: (y1 + t * dy1) / ky, lon: (x1 + t * dx1) / kx };
  }

  function renderFoxRaysOnMap() {
    if (!map) return;
    if (foxLayer) { map.removeLayer(foxLayer); foxLayer = null; }
    const rays = state.foxRays || [];
    if (!rays.length) return;
    const layers = [];
    rays.forEach((r, idx) => {
      const end = destinationLatLon(r.lat, r.lon, r.brg, 25);
      layers.push(L.polyline([[r.lat, r.lon], end], { color: "#ff9900", weight: 2.2, dashArray: "6 4" }));
      layers.push(L.circleMarker([r.lat, r.lon], { radius: 4, color: "#ff9900", fillOpacity: 0.9 }).bindPopup(`Ray #${idx + 1}: ${r.brg}° (${r.rssiDb - 160} dBm)`));
    });
    const hits = [];
    for (let i = 0; i < rays.length; i++) {
      for (let j = i + 1; j < rays.length; j++) {
        const pt = intersectRays(rays[i], rays[j]);
        if (pt) hits.push(pt);
      }
    }
    if (hits.length) {
      const avgLat = hits.reduce((a, b) => a + b.lat, 0) / hits.length;
      const avgLon = hits.reduce((a, b) => a + b.lon, 0) / hits.length;
      const icon = L.divIcon({ className: "", html: `<div class="aprs-pin custom">FOX FIX</div>` });
      layers.push(L.marker([avgLat, avgLon], { icon }).bindPopup(`Triangulated: ${avgLat.toFixed(5)}, ${avgLon.toFixed(5)}`));
    }
    foxLayer = L.layerGroup(layers).addTo(map);
  }

  window.H9App = {
    state,
    $,
    escHtml,
    fmtFreq,
    isTxSafe,
    activeGps,
    haversineKm,
    toast,
    persistState,
    switchTab,
    openPrompt,
    closePrompt,
    stopSpectrumAndScan,
    resetRev,
    confirmAction,
    syncRfUi,
    pushRfCfg,
    effectiveTxFreq10,
    ctcssTenthsToBcd,
    CTCSS_TENTHS,
    DCS_CODES,
    formatRfTone,
    populateToneSelect,
    setSelectToneValue,
    mapApi: {
      toggleGrayline() {
        if (!map) return;
        if (graylineLayer) {
          map.removeLayer(graylineLayer);
          graylineLayer = null;
          $("btn-map-grayline") && $("btn-map-grayline").classList.remove("accent");
          toast("Grayline OFF");
        } else {
          graylineLayer = L.polygon(computeTerminatorLatLon(), {
            color: "#ffd60a", weight: 1.2, fillColor: "#040814", fillOpacity: 0.42, interactive: false,
          }).addTo(map);
          $("btn-map-grayline") && $("btn-map-grayline").classList.add("accent");
          toast("Day/Night Grayline ON");
        }
      },
      renderFoxRays: renderFoxRaysOnMap,
      intersectRays,
      getCenter() {
        if (map) {
          const c = map.getCenter();
          return { lat: c.lat, lon: c.lng };
        }
        const g = activeGps();
        return { lat: g.lat || 39.9208, lon: g.lon || 32.8541 };
      },
      exportGpx() {
        const wpts = Object.values(state.stations).filter((s) => s.lat != null && s.lon != null);
        return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="H9Command">\n` +
          wpts.map((s) => `  <wpt lat="${s.lat.toFixed(5)}" lon="${s.lon.toFixed(5)}"><name>${s.call}</name><desc>${(s.text || "").replace(/[<>&]/g, "")}</desc></wpt>`).join("\n") +
          "\n" +
          wpts.filter((s) => (s.track || []).length > 1).map((s) =>
            `  <trk><name>${s.call}</name><trkseg>` + s.track.map(([la, lo]) => `<trkpt lat="${la.toFixed(5)}" lon="${lo.toFixed(5)}"/>`).join("") + `</trkseg></trk>`
          ).join("\n") +
          `\n</gpx>`;
      },
    },
    renderAll: () => {
      updateTopBar();
      updateRadioView();
      renderChannels();
      renderCatchHits();
      renderAprsBanner();
      renderComposerUi();
      renderRouteUi();
      renderAprsIsRxUi();
      renderGpsModal();
      renderQthPresets();
      renderChat();
      renderPacketFeed();
      renderScanHits();
      renderSkipList();
      renderToneScanHits();
      renderFoxRaysOnMap();
    },
  };

  function boot() {
    let ver = "1.8.0";
    if (Native) {
      try {
        const cfg = JSON.parse(Native.getInitConfig());
        state.tileBaseUrl = cfg.tileBaseUrl || "";
        state.transport = cfg.transport || "OFFLINE";
        state.statusText = cfg.status || "";
        if (cfg.versionName) ver = cfg.versionName;
        loadPersisted(cfg.savedState);
        if ((!cfg.savedState || !cfg.savedState.includes("\"txRegion\"")) && typeof cfg.txRegion2 === "boolean") {
          state.settings.txRegion = cfg.txRegion2 ? "r2" : "r1";
        }
        if ((!cfg.savedState || !cfg.savedState.includes("\"volPtt\"")) && typeof cfg.volPtt === "boolean") {
          state.settings.volPtt = cfg.volPtt;
        }
        Native.setTxRegion && Native.setTxRegion(state.settings.txRegion === "r2");
        Native.setVolPtt && Native.setVolPtt(!!state.settings.volPtt);
      } catch (_) {}
    }
    if (window.H9I18n) {
      window.H9I18n.applyTheme(state.settings.theme || "dark");
      window.H9I18n.setLang(state.settings.lang || "en");
    }
    if ($("cfg-version")) $("cfg-version").textContent = `v${ver}`;
    $("spec-c-start").value = Number(state.settings.specCustomStartMhz || 144.0).toFixed(3);
    $("spec-c-end").value = Number(state.settings.specCustomEndMhz || 146.0).toFixed(3);
    $("spec-c-bins").value = String(state.settings.specCustomBins || 120);
    populateToneSelect($("rf-rx-tone"));
    populateToneSelect($("rf-tx-tone"));
    syncRfUi();
    renderReconnectUi();
    $("audio-sq").value = String(state.settings.audioSq ?? 0);
    $("audio-rx-gain").value = String(state.settings.audioRxGain ?? 4);
    $("audio-tx-vol").value = String(state.settings.audioTxVol ?? 24);
    $("audio-sq-lbl").textContent = String(state.settings.audioSq ?? 0);
    $("audio-rx-gain-lbl").textContent = String(state.settings.audioRxGain ?? 4);
    $("audio-tx-vol-lbl").textContent = String(state.settings.audioTxVol ?? 24);
    setupListeners();
    initMap();
    window.H9App.renderAll();
    window.H9Tools && window.H9Tools.init && window.H9Tools.init();
    if (window.H9Session) {
      window.H9Session.register("spec", () => stopSpectrum(true));
      window.H9Session.register("scan", () => stopSmartScan(true));
      window.H9Session.register("tonescan", () => stopToneScan(false));
      window.H9Session.register("catch", () => { if (state.radio.mode === 4 && Native) Native.specStop(); });
      window.H9Session.register("dualwatch", () => window.H9Tools && window.H9Tools.stopDualWatch && window.H9Tools.stopDualWatch());
      window.H9Session.register("foxhunt", () => window.H9Tools && window.H9Tools.stopFoxGeiger && window.H9Tools.stopFoxGeiger(), { stopOnLeaveTool: true });
      window.H9Session.register("cw", () => window.H9Tools && window.H9Tools.stopCw && window.H9Tools.stopCw(), { stopOnLeaveTool: true });
      window.H9Session.register("webradio", () => window.H9Tools && window.H9Tools.stopWebRadio && window.H9Tools.stopWebRadio(), { stopOnLeaveTool: false });
      window.H9Session.register("bandwatch", () => window.H9Pro && window.H9Pro.stopRf && window.H9Pro.stopRf());
      window.H9Session.register("digital_tx", () => Native && Native.stopDigitalTx && Native.stopDigitalTx(), { stopOnLeaveTool: true });
      window.H9Session.register("sstv", () => {
        window.H9Pro && window.H9Pro.stopMedia && window.H9Pro.stopMedia();
        Native && Native.stopDigitalTx && Native.stopDigitalTx();
      }, { stopOnLeaveTool: true });
      window.H9Session.register("audiowf", () => window.H9Pro && window.H9Pro.stopMedia && window.H9Pro.stopMedia(), { stopOnLeaveTool: true });
      window.H9Session.register("dtmf", () => window.H9Pro && window.H9Pro.stopMedia && window.H9Pro.stopMedia(), { stopOnLeaveTool: true });
      window.H9Session.register("arsky", () => window.H9Pro && window.H9Pro.stopMedia && window.H9Pro.stopMedia(), { stopOnLeaveTool: true });
    }
    window.H9I18n && window.H9I18n.applyDom(document);
    if (state.settings.autoReconnect && state.settings.lastBleAddress && state.transport === "OFFLINE" && Native) {
      setTimeout(() => {
        if (state.transport === "OFFLINE") Native.connectBle(state.settings.lastBleAddress);
      }, 650);
    }
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
