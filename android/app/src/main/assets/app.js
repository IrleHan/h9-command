/* H9 Command WebView Controller */
(function () {
  "use strict";

  const Native = window.H9Native || null;
  const $ = (id) => document.getElementById(id);

  const state = {
    tileBaseUrl: "",
    transport: "OFFLINE",
    statusText: "Offline",
    usbPresent: false,
    usbName: "Tidradio TD-H9",
    activeTab: "map",
    radio: { mode: 1, freq10: 14480000, am: false, spk: false, rssiDb: 35, noise: 30, toneLabel: "NONE", txOn: false },
    phoneGps: { valid: false, lat: 39.9208, lon: 32.8541, acc: null, alt: null, speedKmh: null },
    radioGps: { valid: false, lat: 0, lon: 0, sats: 0, sentence: "" },
    gpsSource: "auto", // auto | phone | radio
    settings: {
      callsign: "TA2TST-7",
      comment: "TD-H9 H9 Command",
      sym: "/>",
      path: "WIDE1-1",
      aprsFreq10: 14480000,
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
    },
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

  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), 2500);
  }

  function persistState() {
    if (!Native) return;
    try {
      const payload = {
        settings: state.settings,
        channels: state.channels,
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
    return (f10 >= 14400000 && f10 <= 14800000) || (f10 >= 43000000 && f10 <= 44000000);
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

    const g = activeGps();
    const gEl = $("btn-gps");
    gEl.textContent = g.valid ? `GPS ${g.src[0]}` : "NO GPS";
    gEl.className = "badge " + (g.valid ? "gps-ok" : "gps-wait");
  }

  function updateRadioView() {
    const f10 = state.radio.freq10;
    $("vfo-freq-btn").textContent = fmtFreq(f10);
    const txOk = isTxSafe(f10);
    const tag = $("vfo-band-tag");
    tag.textContent = txOk ? "HAM TX OK" : "RX ONLY";
    tag.style.color = txOk ? "var(--green)" : "var(--amber)";

    $("btn-radio-mod").textContent = `MODE: ${state.radio.am ? "AM" : "FM"}`;
    $("btn-radio-spk").textContent = `SPK: ${state.radio.spk ? "ON" : "MUTE"}`;
    $("btn-radio-spk").classList.toggle("primary", state.radio.spk);

    const sm = rssiToS(state.radio.rssiDb);
    $("meter-s-text").textContent = `${sm.s} (${sm.dbm} dBm)`;
    $("meter-fill").style.width = `${sm.pct}%`;
    $("meter-tone-badge").textContent = `TONE: ${state.radio.toneLabel || "NONE"}`;
    $("meter-noise-text").textContent = `NOISE: ${state.radio.noise}`;

    const ptt = $("btn-ptt");
    ptt.disabled = !txOk || state.transport === "OFFLINE";
    ptt.classList.toggle("active", state.radio.txOn);
    ptt.textContent = state.radio.txOn
      ? "TRANSMITTING (RELEASE TO STOP)"
      : txOk
        ? "HOLD TO PTT (144-148 / 430-440)"
        : "PTT LOCKED (RX-ONLY BAND)";

    const catchBtn = $("btn-catch");
    const catching = state.radio.mode === 4;
    catchBtn.textContent = catching ? "STOP" : "CATCH";
    catchBtn.classList.toggle("danger", catching);
  }

  function renderChannels() {
    $("ch-count").textContent = state.channels.length;
    const box = $("channel-list");
    if (!state.channels.length) {
      box.innerHTML = `<div class="muted small">No saved channels</div>`;
      return;
    }
    box.innerHTML = state.channels
      .map(
        (c, idx) => `<div class="list-row">
          <div class="list-row-main" data-ch-tune="${idx}">
            <div class="list-row-title">${c.name} <span class="badge">${c.am ? "AM" : "FM"}</span>${c.toneLabel && c.toneLabel !== "NONE" ? `<span class="badge">${c.toneLabel}</span>` : ""}</div>
            <div class="list-row-sub mono">${fmtFreq(c.freq10)} MHz</div>
          </div>
          <button class="mini-btn primary" data-ch-tune="${idx}" type="button">TUNE</button>
          <button class="mini-btn danger" data-ch-del="${idx}" type="button">&times;</button>
        </div>`
      )
      .join("");
    box.querySelectorAll("[data-ch-tune]").forEach((el) =>
      el.addEventListener("click", () => {
        const ch = state.channels[Number(el.dataset.chTune)];
        if (!ch) return;
        stopSpectrumAndScan();
        state.radio.freq10 = ch.freq10;
        state.radio.am = ch.am;
        Native && Native.tune(ch.freq10, ch.am, state.radio.spk);
        updateTopBar();
        updateRadioView();
        toast(`Tuned ${ch.name} (${fmtFreq(ch.freq10)})`);
      })
    );
    box.querySelectorAll("[data-ch-del]").forEach((el) =>
      el.addEventListener("click", () => {
        state.channels.splice(Number(el.dataset.chDel), 1);
        persistState();
        renderChannels();
      })
    );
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
        state.radio.freq10 = h.freq10;
        state.radio.am = false;
        state.radio.spk = true;
        Native && Native.tune(h.freq10, false, true);
        updateTopBar();
        updateRadioView();
      })
    );
    box.querySelectorAll("[data-catch-save]").forEach((b) =>
      b.addEventListener("click", () => {
        const h = state.catchHits[Number(b.dataset.catchSave)];
        if (!h) return;
        state.channels.push({
          name: `CATCH ${fmtFreq(h.freq10).slice(0, 7)}`,
          freq10: h.freq10,
          am: false,
          toneLabel: h.toneLabel || "",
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
    const icon = L.divIcon({ className: "", html: `<div class="aprs-pin me">${state.settings.callsign}</div>` });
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
    const icon = L.divIcon({ className: "", html: `<div class="aprs-pin ${cls}">${st.call}</div>` });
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
        <div><strong>${st.call}</strong> <span class="badge">${st.kind}</span> <span class="badge">${st.source || "RF"}</span></div>
        <button class="icon-btn" id="btn-sheet-close" type="button">&times;</button>
      </div>
      <div class="small muted">${dist}</div>
      <div class="small" style="margin:4px 0;">${st.text || "(No comment)"}</div>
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
      state.activePeer = st.call;
      switchTab("aprs");
      renderChat();
    };
  }

  function openCustomPinPrompt(lat, lon) {
    openPrompt("Send Custom APRS Map Pin", `
      <div class="muted small mono">${lat.toFixed(5)}, ${lon.toFixed(5)}</div>
      <label>Pin Comment<input id="p-pin-txt" type="text" maxlength="36" value="${state.settings.comment}" /></label>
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

    // Freq axis labels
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
    stopSmartScan(true);
    stopToneScan(false);
    const [a, b, bins] = resolveSpectrumRange();
    const step10 = Math.max(100, Math.round((b - a) / (bins - 1)));
    state.spec.start10 = a;
    state.spec.step10 = step10;
    state.spec.bins = bins;
    state.spec.cur = new Array(bins).fill(38);
    state.spec.peak = new Array(bins).fill(38);
    state.spec.running = true;
    $("btn-spec-run").textContent = "STOP";
    $("btn-spec-run").classList.add("danger");
    $("spec-tap-readout").textContent = `${fmtFreq(a)} - ${fmtFreq(a + (bins - 1) * step10)} MHz (${bins} bins)`;
    Native && Native.specStart(a, step10, bins, state.spec.am);
  }

  function stopSpectrum(sendCmd = true) {
    if (!state.spec.running) return;
    state.spec.running = false;
    $("btn-spec-run").textContent = "START";
    $("btn-spec-run").classList.remove("danger");
    if (sendCmd && Native) Native.specStop();
  }

  function stopSpectrumAndScan() {
    stopSpectrum(false);
    stopSmartScan(false);
    stopToneScan(false);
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
      : "Waiting for Xiaomi phone GPS fix...";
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
            <div class="list-row-title">${q.name}</div>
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
              <button class="peer-chip-name" data-peer="${p}" type="button">${p}</button>
              <button class="peer-chip-del" data-peer-del="${p}" type="button" title="Delete ${p}">&times;</button>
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
              <div>${m.text}</div>
              <div class="bubble-meta">
                <span>${m.time}</span>
                ${m.dir === "out" ? `<span class="badge">${m.status}</span>` : ""}
                <button class="bubble-del" data-msg-del="${i}" type="button">&times;</button>
              </div>
            </div>`
          )
          .join("")
      : `<div class="muted small">No messages with ${state.activePeer || "..."} yet</div>`;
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
            const srcBadge = `<span class="badge" style="color:${p.source === "IS" ? "var(--blue)" : "var(--green)"}">${p.source || "RF"}</span>`;
            const upCls = p.isState === "OK" ? "pkt-upload-ok" : "";
            const upLbl = p.isState === "OK" ? "aprs.fi &#10003;" : p.isState === "WAIT" ? "..." : "aprs.fi &uarr;";
            const upBtn = p.source === "IS" ? "" : `<button class="mini-btn ${upCls}" data-pkt-up="${p.id}" type="button">${upLbl}</button>`;
            return `<div class="list-row">
              <div class="list-row-main">
                <div class="list-row-title">${p.src} <span class="badge">${p.kind}</span>${srcBadge}<span class="muted small">${d}</span></div>
                <div class="list-row-sub">${p.text || p.raw}</div>
              </div>
              <span class="muted small mono">${p.time}</span>
              ${upBtn}
              <button class="mini-btn danger" data-pkt-del="${p.id}" type="button">&times;</button>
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

    if (toCall) {
      if (!txt) { toast("Enter message text for DM"); return; }
      const id = String((state.msgSeq++ % 99) + 1);
      resStr = Native.sendAprsMessage(
        state.settings.aprsFreq10,
        callVal,
        state.settings.path,
        toCall,
        txt,
        id,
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
    stopSpectrum(false);
    stopToneScan(false);
    const s10 = Math.round(Number($("scan-start").value) * 100000);
    const e10 = Math.round(Number($("scan-end").value) * 100000);
    const step10 = Number($("scan-step").value);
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
    stopSpectrum(false);
    stopSmartScan(false);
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
        state.channels.push({
          name: `${h.toneLabel} ${fmtFreq(h.freq10).slice(0, 7)}`,
          freq10: h.freq10,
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
          state.usbPresent = !!d.usbPresent;
          state.usbName = d.usbName || "TD-H9";
          updateTopBar();
          updateRadioView();
          $("conn-usb-info").textContent = state.usbPresent
            ? `USB Ready: ${state.usbName}${state.statusText ? " · " + state.statusText : ""}`
            : (state.statusText && state.statusText !== "Offline" ? state.statusText : "USB-C OTG not detected");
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
          if (d.packetId) {
            const p = state.packets.find((x) => x.id === d.packetId);
            if (p) {
              p.isState = d.ok ? "OK" : "";
              renderPacketFeed();
            }
          }
          toast(d.msg || (d.ok ? "aprs.fi OK" : "aprs.fi error"));
          break;
        case "status":
          state.radio = { ...state.radio, ...d };
          updateTopBar();
          updateRadioView();
          if (state.toneScan.running) {
            const tl = d.toneLabel || "NONE";
            $("tone-live").textContent = `TONE: ${tl} | RSSI: ${d.rssiDb - 160} dBm`;
            if (tl !== "NONE" && tl !== state.toneScan.lastTone) {
              state.toneScan.lastTone = tl;
              const hit = { freq10: d.freq10 || state.toneScan.freq10, toneLabel: tl, rssiDb: d.rssiDb, time: new Date().toTimeString().slice(0, 8) };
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
          break;
        case "catch_hit": {
          const time = new Date().toTimeString().slice(0, 8);
          state.catchHits.unshift({ freq10: d.freq10, toneLabel: d.toneLabel, rssiDb: d.rssiDb, time });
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
            if (d.ackForId || d.rejForId) {
              const targetId = d.ackForId || d.rejForId;
              const arr = state.chats[peer] || [];
              const hit = arr.find((m) => m.dir === "out" && m.id === targetId);
              if (hit) hit.status = d.ackForId ? "ACK" : "REJ";
            } else {
              state.chats[peer] = state.chats[peer] || [];
              state.chats[peer].push({ dir: "in", text: d.text, time });
              if (!state.activePeer) state.activePeer = peer;
            }
            persistState();
            renderChat();
            window.H9Pro && window.H9Pro.onIncomingMsg && window.H9Pro.onIncomingMsg(d);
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
                  <div class="list-row-title">${dev.name} ${dev.h9 ? '<span class="badge">TD-H9</span>' : ""}</div>
                  <div class="list-row-sub mono">${dev.address} &middot; ${dev.rssi} dBm</div>
                </div>
                <button class="mini-btn primary" data-ble="${dev.address}" type="button">PAIR</button>
              </div>`
            )
            .join("");
          $("ble-list").querySelectorAll("[data-ble]").forEach((b) =>
            b.addEventListener("click", () => {
              Native && Native.connectBle(b.dataset.ble);
              closeAllModals();
            })
          );
          break;
        }
      }
    },
  };

  /* ---------------- UI NAVIGATION & MODALS ---------------- */
  function switchTab(name) {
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

  function setupListeners() {
    document.querySelectorAll("#tabbar button").forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));
    document.querySelectorAll(".close-modal").forEach((b) => (b.onclick = closeAllModals));

    $("btn-conn").onclick = () => { Native && Native.refreshTransport && Native.refreshTransport(); $("modal-conn").classList.remove("hidden"); };
    $("btn-usb-conn").onclick = () => {
      Native && Native.connectUsb();
      setTimeout(() => state.statusText && toast(state.statusText), 150);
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
    $("btn-spec-peak").onclick = () => { state.spec.peak = [...state.spec.cur]; };
    bindSpectrumTap("cv-spec");
    bindSpectrumTap("cv-water");

    // Radio
    document.querySelectorAll(".step-btn").forEach((b) =>
      b.addEventListener("click", () => {
        stopSpectrumAndScan();
        const f10 = Math.max(1800000, Math.min(60000000, state.radio.freq10 + Number(b.dataset.step)));
        state.radio.freq10 = f10;
        Native && Native.tune(f10, state.radio.am, state.radio.spk);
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
        state.radio.freq10 = f10;
        Native && Native.tune(f10, state.radio.am, state.radio.spk);
        updateTopBar();
        updateRadioView();
        closePrompt();
      };
    };
    $("vfo-freq-btn").onclick = openFreqKeypad;
    $("btn-radio-keypad").onclick = openFreqKeypad;
    $("btn-radio-mod").onclick = () => {
      stopSpectrumAndScan();
      state.radio.am = !state.radio.am;
      Native && Native.tune(state.radio.freq10, state.radio.am, state.radio.spk);
      updateTopBar();
      updateRadioView();
    };
    $("btn-radio-spk").onclick = () => {
      state.radio.spk = !state.radio.spk;
      Native && Native.setAudio(state.radio.spk);
      updateRadioView();
    };
    $("btn-radio-savech").onclick = () => {
      openPrompt("Save Memory Channel", `
        <div class="muted small mono">${fmtFreq(state.radio.freq10)} MHz (${state.radio.am ? "AM" : "FM"})</div>
        <input id="p-ch-name" type="text" maxlength="16" placeholder="Channel Name" value="CH ${state.channels.length + 1}" />
        <button id="p-ch-ok" class="ctrl-btn primary full" type="button">SAVE CHANNEL</button>
      `);
      $("p-ch-ok").onclick = () => {
        state.channels.push({ name: ($("p-ch-name").value || "CH").trim(), freq10: state.radio.freq10, am: state.radio.am });
        persistState();
        renderChannels();
        closePrompt();
      };
    };

    const pttBtn = $("btn-ptt");
    const startPtt = (e) => { e.preventDefault(); if (!pttBtn.disabled && Native) Native.voicePtt(true, state.radio.freq10); };
    const stopPtt = (e) => { e.preventDefault(); if (Native && state.radio.txOn) Native.voicePtt(false, state.radio.freq10); };
    pttBtn.addEventListener("touchstart", startPtt, { passive: false });
    pttBtn.addEventListener("touchend", stopPtt);
    pttBtn.addEventListener("touchcancel", stopPtt);
    pttBtn.addEventListener("mousedown", startPtt);
    window.addEventListener("mouseup", stopPtt);

    $("btn-catch").onclick = () => {
      if (state.transport === "OFFLINE") { toast("Connect radio or start Demo first"); return; }
      stopSpectrumAndScan();
      if (state.radio.mode === 4) {
        Native && Native.tune(state.radio.freq10, state.radio.am, state.radio.spk);
      } else {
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
        state.qthPresets.push({
          name: ($("p-qn").value || "QTH").trim().toUpperCase(),
          lat: Number($("p-qlat").value),
          lon: Number($("p-qlon").value),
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

    $("btn-catch-clear").onclick = () => { state.catchHits = []; renderCatchHits(); };
    $("btn-ch-clear").onclick = () => { state.channels = []; persistState(); renderChannels(); };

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

    $("btn-qth-clear").onclick = () => { state.qthPresets = []; persistState(); renderQthPresets(); };
    $("btn-chat-clear").onclick = () => { state.chats = {}; state.activePeer = ""; persistState(); renderChat(); };
    $("btn-feed-clear").onclick = () => { state.packets = []; renderPacketFeed(); };

    // Scanner + Tone Scan
    $("scan-thresh").oninput = () => { $("scan-thresh-lbl").textContent = $("scan-thresh").value; };
    $("btn-scan-run").onclick = () => (state.scan.running ? stopSmartScan(true) : startSmartScan());
    $("btn-scan-clear").onclick = () => { state.scan.hits = {}; renderScanHits(); };
    $("btn-skip-clear").onclick = () => { state.skipList = []; persistState(); renderSkipList(); };
    $("btn-tone-scan").onclick = () => (state.toneScan.running ? stopToneScan(true) : startToneScan());
    $("btn-tone-clear").onclick = () => { state.toneScan.hits = []; renderToneScanHits(); };
    $("btn-tone-save").onclick = () => {
      const f10 = Math.round(Number($("tone-freq").value || 145.5) * 100000);
      const tl = state.radio.toneLabel && state.radio.toneLabel !== "NONE" ? state.radio.toneLabel : "";
      state.channels.push({ name: `${tl || "FM"} ${fmtFreq(f10).slice(0, 7)}`, freq10: f10, am: false, toneLabel: tl });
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
    if (Native) {
      try {
        const cfg = JSON.parse(Native.getInitConfig());
        state.tileBaseUrl = cfg.tileBaseUrl || "";
        state.transport = cfg.transport || "OFFLINE";
        state.statusText = cfg.status || "";
        state.usbPresent = !!cfg.usbPresent;
        state.usbName = cfg.usbName || "Tidradio TD-H9";
        loadPersisted(cfg.savedState);
      } catch (_) {}
    }
    $("spec-c-start").value = Number(state.settings.specCustomStartMhz || 144.0).toFixed(3);
    $("spec-c-end").value = Number(state.settings.specCustomEndMhz || 146.0).toFixed(3);
    $("spec-c-bins").value = String(state.settings.specCustomBins || 120);
    setupListeners();
    initMap();
    window.H9App.renderAll();
    window.H9Tools && window.H9Tools.init && window.H9Tools.init();
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
