/* H9 Command Side Drawer & Extended Amateur Radio Tools */
(function () {
  "use strict";

  const Native = window.H9Native || null;
  let App = null;
  let activeTool = "";

  const rssiHistory = []; // max 120 samples
  const dualWatch = { running: false, timer: null, leg: 0, locked: false, aMhz: 145.5, bMhz: 433.5, amA: false, amB: false, sqDb: 58, dwellMs: 900 };
  let cwRunning = false;
  let cwTimer = null;
  let cwCtx = null;
  let audioPlayer = null;
  let playingUrl = "";

  const DRAWER_SECTIONS = [
    {
      title: "Digital & Audio Studio (Mic/Spk)",
      items: [
        { id: "sstv", name: "SSTV Studio (TX & Live RX)", sub: "Robot 36 / Martin M1 image radio" },
        { id: "audiowf", name: "Audio Waterfall (0-4 kHz) & Memo", sub: "Live mic FFT + RX voice recorder" },
        { id: "dtmf", name: "DTMF Encoder/Decoder & 1750 Hz", sub: "Tone keypad, Goertzel RX & macros" },
      ],
    },
    {
      title: "RF & Radio Tools",
      items: [
        { id: "repeaters", name: "Repeater Guide (TR + Custom)", sub: "Distance, CTCSS, 1-tap Tune RX" },
        { id: "bandwatch", name: "24h Band Watch & Antenna A/B", sub: "Triggered logger, RFI & Ant bench" },
        { id: "foxhunt", name: "Foxhunt / RDF Triangulation", sub: "Geiger RSSI audio + compass rays" },
        { id: "dualwatch", name: "Dual-Watch & S-Meter Graph", sub: "2-freq monitor + RSSI timeline" },
        { id: "packs", name: "Quick Frequency Packs", sub: "PMR446, Marine VHF, TR Ham, ISS" },
      ],
    },
    {
      title: "Satellites, AR & Propagation",
      items: [
        { id: "arsky", name: "AR Sky-View (Camera + Compass)", sub: "Live satellite & repeater finder HUD" },
        { id: "satellites", name: "AMSAT Passes & Doppler", sub: "ISS, SO-50, AO-91, PO-101, NOAA-19" },
        { id: "solar", name: "Space Weather & Grayline", sub: "NOAA Kp/SFI + HF/VHF conditions" },
      ],
    },
    {
      title: "Map & Internet SDR",
      items: [
        { id: "offlinemap", name: "Offline Map & GPX Export", sub: "Prefetch region tiles + .gpx/.csv" },
        { id: "webradio", name: "Internet Radio & WebSDR", sub: "Live HTTP streams, KiwiSDR, WebSDR" },
      ],
    },
    {
      title: "Field, CW & Calculators",
      items: [
        { id: "grid", name: "Maidenhead Grid & Bearing", sub: "GPS Grid (6/8 char) + distance" },
        { id: "rfcalc", name: "RF Calc, Prefix & Band Plan", sub: "dBm/W, Coax loss, ITU prefix, IARU R1" },
        { id: "morse", name: "Morse CW & Q-Codes", sub: "WebAudio CW sender + NATO phonetic" },
      ],
    },
    {
      title: "Logbook & System",
      items: [
        { id: "logbook", name: "QSO Logbook + ADIF", sub: "Log contacts & export .adi" },
        { id: "backup", name: "TTS, Away-Bot & JSON Backup", sub: "Voice readout, auto-reply & backup" },
      ],
    },
  ];

  const TR_REPEATERS = [
    { call: "YM1KAR / R0", city: "Istanbul (Camlica)", rxMhz: 145.600, shift: "-0.600", tone: "88.5", lat: 41.0277, lon: 29.0676 },
    { call: "YM1KAB / RU", city: "Istanbul (Aydos)", rxMhz: 439.200, shift: "-7.600", tone: "88.5", lat: 40.9290, lon: 29.2550 },
    { call: "YM2KAE / R2", city: "Ankara (Elmadag)", rxMhz: 145.650, shift: "-0.600", tone: "88.5", lat: 39.8050, lon: 32.9900 },
    { call: "YM2KAE / R70", city: "Ankara (Huseyingazi)", rxMhz: 439.325, shift: "-7.600", tone: "88.5", lat: 39.9630, lon: 32.9270 },
    { call: "YM3KIZ / R1", city: "Izmir (Yamanlar)", rxMhz: 145.625, shift: "-0.600", tone: "88.5", lat: 38.5230, lon: 27.1470 },
    { call: "YM3KTU / R7", city: "Izmir (Bayrakli)", rxMhz: 439.400, shift: "-7.600", tone: "88.5", lat: 38.4620, lon: 27.1670 },
    { call: "YM1KBT / R4", city: "Bursa (Uludag)", rxMhz: 145.700, shift: "-0.600", tone: "88.5", lat: 40.1060, lon: 29.1320 },
    { call: "YM2KKT / R5", city: "Kocaeli (Kartepe)", rxMhz: 145.725, shift: "-0.600", tone: "88.5", lat: 40.6530, lon: 30.1040 },
    { call: "YM4KAA / R3", city: "Antalya (Tunektepe)", rxMhz: 145.675, shift: "-0.600", tone: "88.5", lat: 36.8350, lon: 30.5940 },
    { call: "YM5KAD / R6", city: "Adana (Toros)", rxMhz: 145.750, shift: "-0.600", tone: "88.5", lat: 37.1800, lon: 35.3200 },
    { call: "YM2KES / R1", city: "Eskisehir (Bozdag)", rxMhz: 145.625, shift: "-0.600", tone: "88.5", lat: 39.9300, lon: 30.5600 },
    { call: "YM7KTR / R4", city: "Trabzon (Boztepe)", rxMhz: 145.700, shift: "-0.600", tone: "88.5", lat: 40.9960, lon: 39.7260 },
  ];

  let satCache = [];
  let solarCache = null;
  let prefetchStatus = "Idle (cached tiles work 100% offline)";
  const foxState = { geiger: false, timer: null, compassDeg: 0, peakDb: 0, listeningCompass: false, hasAbs: false };
  let foxAudioCtx = null;

  const BAND_PLANS = [
    { band: "2m (144-146 MHz)", items: "144.000-144.150 CW/EME | 144.300 USB Call | 144.800 APRS | 145.500 FM Call | 145.600-145.7875 Rptr TX" },
    { band: "70cm (430-440 MHz)", items: "432.200 USB Call | 433.500 FM Call | 430.025-431.975 Rptr | 435-438 Satellite | 433.920 ISM (RX)" },
    { band: "PMR446 (RX Only)", items: "446.00625 - 446.19375 (12.5 kHz, 16 ch FM)" },
    { band: "Airband (RX Only)", items: "118.000 - 137.000 MHz AM (121.500 Emergency)" },
    { band: "ISS / Space", items: "145.800 FM Downlink/SSTV | 145.825 APRS | 437.800 Crossband Downlink" },
  ];

  const PREFIX_TABLE = [
    ["TA,TB,TC,YM", "Turkey (Türkiye)"], ["4X,4Z", "Israel"], ["5B,C4,H2,P3", "Cyprus"],
    ["SV,J4,SX,SY", "Greece"], ["LZ", "Bulgaria"], ["YO,YP,YQ,YR", "Romania"],
    ["YU,YT,YZ", "Serbia"], ["E7", "Bosnia & Herz."], ["9A", "Croatia"], ["S5", "Slovenia"],
    ["DL,DA,DB,DC,DD,DF,DG,DH,DJ,DK,DM,DO", "Germany"], ["I,IK,IZ,IW,IU", "Italy"], ["F,TM", "France"],
    ["G,M,2E", "England / UK"], ["EA,EB,EC", "Spain"], ["PA,PB,PD,PE,PH,PI", "Netherlands"],
    ["OH", "Finland"], ["SM,SA,SE", "Sweden"], ["LA,LB", "Norway"], ["OE", "Austria"], ["HB9,HB3", "Switzerland"],
    ["SP,SQ,SO,3Z", "Poland"], ["OK,OL", "Czechia"], ["OM", "Slovakia"], ["HA,HG", "Hungary"],
    ["UR,US,UT,UU,UX", "Ukraine"], ["RA,R,UA,RW", "Russia"], ["4L", "Georgia"], ["4J,4K", "Azerbaijan"],
    ["K,N,W,AA-AK", "USA"], ["VE,VA,VO,VY", "Canada"], ["JA-JS,7J-7N", "Japan"], ["BY,BG,BD,BH", "China"],
    ["HL,DS", "South Korea"], ["VK", "Australia"], ["ZL", "New Zealand"], ["PY,PP,PQ,PR,PT,PU", "Brazil"],
  ];

  const Q_CODES = [
    ["QTH", "Konum / İstasyon yeri"], ["QRZ", "Beni kim çağırıyor?"], ["QSL", "Alındı onayı"],
    ["QRM", "Diğer istasyon kaynaklı parazit"], ["QRN", "Doğal/atmosferik gürültü"], ["QRT", "Yayını sonlandırıyorum"],
    ["QRP", "Düşük çıkış gücü (<5W)"], ["QRO", "Yüksek çıkış gücü"], ["QSY", "Frekans değiştir"],
    ["QSO", "İki yönlü görüşme"], ["73", "Saygılar / İyi günler"], ["88", "Sevgiler"],
  ];

  const NATO_PHONETIC = "Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliett Kilo Lima Mike November Oscar Papa Quebec Romeo Sierra Tango Uniform Victor Whiskey X-ray Yankee Zulu".split(" ");

  function toGrid(lat, lon, precision = 6) {
    const cLat = Math.max(-89.9999, Math.min(89.9999, Number(lat) || 0));
    const cLon = Math.max(-179.9999, Math.min(179.9999, Number(lon) || 0));
    let adjLon = cLon + 180;
    let adjLat = cLat + 90;
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const a = "abcdefghijklmnopqrstuvwxyz";
    const f1 = Math.floor(adjLon / 20);
    const f2 = Math.floor(adjLat / 10);
    adjLon -= f1 * 20;
    adjLat -= f2 * 10;
    const s1 = Math.floor(adjLon / 2);
    const s2 = Math.floor(adjLat);
    adjLon -= s1 * 2;
    adjLat -= s2;
    const ss1 = Math.floor(adjLon * 12);
    const ss2 = Math.floor(adjLat * 24);
    let g = `${A[f1] || "A"}${A[f2] || "A"}${s1}${s2}${a[ss1] || "a"}${a[ss2] || "a"}`;
    if (precision >= 8) {
      const e1 = Math.max(0, Math.min(9, Math.floor((adjLon * 12 - ss1) * 10)));
      const e2 = Math.max(0, Math.min(9, Math.floor((adjLat * 24 - ss2) * 10)));
      g += `${e1}${e2}`;
    }
    return g;
  }

  function fromGrid(grid) {
    const s = (grid || "").trim();
    if (s.length < 4) return null;
    const u = s.toUpperCase();
    const c0 = u.charCodeAt(0) - 65, c1 = u.charCodeAt(1) - 65;
    const d0 = Number(u[2]), d1 = Number(u[3]);
    if (c0 < 0 || c0 > 17 || c1 < 0 || c1 > 17 || isNaN(d0) || isNaN(d1)) return null;
    let lon = c0 * 20 - 180 + d0 * 2;
    let lat = c1 * 10 - 90 + d1;
    if (s.length >= 6) {
      const s0 = u.charCodeAt(4) - 65, s1 = u.charCodeAt(5) - 65;
      if (s0 >= 0 && s0 <= 23 && s1 >= 0 && s1 <= 23) {
        lon += s0 / 12;
        lat += s1 / 24;
        if (s.length >= 8) {
          const e0 = Number(u[6]), e1 = Number(u[7]);
          if (!isNaN(e0) && !isNaN(e1)) {
            lon += e0 / 120 + 1 / 240;
            lat += e1 / 240 + 1 / 480;
            return { lat, lon };
          }
        }
        return { lat: lat + 1 / 48, lon: lon + 1 / 24 };
      }
    }
    return { lat: lat + 0.5, lon: lon + 1.0 };
  }

  function openDrawer() {
    const bd = App.$("drawer-backdrop");
    if (bd) bd.classList.remove("hidden");
  }

  function closeDrawer() {
    const bd = App.$("drawer-backdrop");
    if (bd) bd.classList.add("hidden");
  }

  function renderDrawerMenu() {
    const body = App.$("drawer-body");
    if (!body) return;
    body.innerHTML = DRAWER_SECTIONS.map((sec) => `
      <div>
        <div class="drawer-sec-title">${sec.title}</div>
        ${sec.items.map((it) => `
          <button class="drawer-item" data-tool="${it.id}" type="button">
            <div>
              <div class="drawer-item-title">${it.name}</div>
              <div class="drawer-item-sub">${it.sub}</div>
            </div>
            <span class="muted">&rsaquo;</span>
          </button>
        `).join("")}
      </div>
    `).join("");
    body.querySelectorAll("[data-tool]").forEach((b) =>
      b.addEventListener("click", () => openTool(b.dataset.tool))
    );
  }

  function toolShell(title, backTab = "radio", bodyHtml = "") {
    const el = App.$("tab-tool");
    el.innerHTML = `
      <div class="tool-header">
        <button id="btn-tool-back" class="mini-btn" type="button">&larr; Back</button>
        <strong style="flex:1;">${title}</strong>
        <button id="btn-tool-drawer" class="mini-btn accent" type="button">Menu</button>
      </div>
      ${bodyHtml}
    `;
    App.$("btn-tool-back").onclick = () => App.switchTab(backTab);
    App.$("btn-tool-drawer").onclick = openDrawer;
  }

  /* -------- TOOL: DUAL WATCH & S-METER GRAPH -------- */
  function drawRssiTimeline() {
    const cv = App.$("cv-rssi-log");
    if (!cv) return;
    const W = cv.clientWidth || 300;
    const H = 120;
    if (cv.width !== W) cv.width = W;
    cv.height = H;
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "#06090f";
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#172033";
    for (let y = 30; y < H; y += 30) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    if (rssiHistory.length < 2) return;
    ctx.beginPath();
    rssiHistory.forEach((db, i) => {
      const x = (i / Math.max(1, rssiHistory.length - 1)) * W;
      const y = H - 10 - ((Math.max(25, Math.min(125, db)) - 25) / 100) * (H - 20);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = "#00e5ff";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function stopDualWatch() {
    if (dualWatch.timer) clearInterval(dualWatch.timer);
    dualWatch.timer = null;
    dualWatch.running = false;
    dualWatch.locked = false;
    window.H9Session && window.H9Session.release("dualwatch");
  }

  function startDualWatch() {
    if (App.state.transport === "OFFLINE") { App.toast("Connect radio or start Demo first"); return; }
    App.stopSpectrumAndScan();
    stopDualWatch();
    const aMhz = Number(App.$("dw-a").value || 145.5);
    const bMhz = Number(App.$("dw-b").value || 433.5);
    if (!Number.isFinite(aMhz) || !Number.isFinite(bMhz) || aMhz < 18 || aMhz > 600 || bMhz < 18 || bMhz > 600) {
      App.toast("Frequencies must be within 18-600 MHz");
      return;
    }
    dualWatch.aMhz = aMhz;
    dualWatch.bMhz = bMhz;
    dualWatch.amA = App.$("dw-mod-a").value === "1";
    dualWatch.amB = App.$("dw-mod-b").value === "1";
    dualWatch.sqDb = Number(App.$("dw-sq").value || 58);
    dualWatch.dwellMs = Math.max(400, Math.min(5000, Math.round(Number(App.$("dw-dwell").value || 900))));
    dualWatch.running = true;
    dualWatch.leg = 0;
    window.H9Session && window.H9Session.acquire("dualwatch");
    let lastTuneAt = 0;

    const step = () => {
      if (!dualWatch.running) return;
      const statusAge = App.state.radio.lastStatusAt || 0;
      const settled = (Date.now() - lastTuneAt >= 200) && (statusAge > lastTuneAt);
      if (settled && App.state.radio.rssiDb >= dualWatch.sqDb) {
        dualWatch.locked = true;
        if (!App.state.radio.spk) {
          App.state.radio.spk = true;
          Native && Native.setAudio(true);
        }
        if (App.$("dw-status")) App.$("dw-status").textContent = `LOCKED on ${App.fmtFreq(App.state.radio.freq10)} (${App.state.radio.rssiDb - 160} dBm)`;
        return;
      }
      dualWatch.locked = false;
      dualWatch.leg ^= 1;
      const f10 = Math.round((dualWatch.leg ? dualWatch.bMhz : dualWatch.aMhz) * 100000);
      const am = dualWatch.leg ? dualWatch.amB : dualWatch.amA;
      App.resetRev && App.resetRev();
      App.state.radio.freq10 = f10;
      App.state.radio.am = am;
      lastTuneAt = Date.now();
      Native && Native.tune(f10, am, false);
      if (App.$("dw-status")) App.$("dw-status").textContent = `Watching ${dualWatch.leg ? "B" : "A"}: ${App.fmtFreq(f10)} MHz`;
    };
    step();
    dualWatch.timer = setInterval(step, dualWatch.dwellMs);
  }

  function renderDualWatchTool() {
    toolShell("Dual-Watch & S-Meter Graph", "radio", `
      <div class="card">
        <div class="card-head">
          <span>Software Dual-Watch (A / B)</span>
          <button id="btn-dw-toggle" class="mini-btn ${dualWatch.running ? "danger" : "primary"}" type="button">${dualWatch.running ? "STOP" : "START"}</button>
        </div>
        <div class="form-grid">
          <label>Freq A (MHz)<input id="dw-a" type="number" step="0.005" value="${dualWatch.aMhz}" /></label>
          <label>Mode A<select id="dw-mod-a"><option value="0" ${!dualWatch.amA ? "selected" : ""}>FM</option><option value="1" ${dualWatch.amA ? "selected" : ""}>AM</option></select></label>
          <label>Freq B (MHz)<input id="dw-b" type="number" step="0.005" value="${dualWatch.bMhz}" /></label>
          <label>Mode B<select id="dw-mod-b"><option value="0" ${!dualWatch.amB ? "selected" : ""}>FM</option><option value="1" ${dualWatch.amB ? "selected" : ""}>AM</option></select></label>
          <label>Squelch (<span id="dw-sq-lbl">${dualWatch.sqDb - 160}</span> dBm)<input id="dw-sq" type="range" min="35" max="105" value="${dualWatch.sqDb}" /></label>
          <label>Dwell (ms)<input id="dw-dwell" type="number" min="400" max="4000" step="100" value="${dualWatch.dwellMs}" /></label>
        </div>
        <div id="dw-status" class="mono small" style="color:var(--cyan);">${dualWatch.running ? "Running..." : "Idle"}</div>
      </div>
      <div class="card">
        <div class="card-head">
          <span>Live RSSI Timeline</span>
          <button id="btn-rssi-clr" class="mini-btn danger" type="button">CLR</button>
        </div>
        <canvas id="cv-rssi-log" style="width:100%; height:120px; border-radius:8px; border:1px solid var(--border);"></canvas>
      </div>
    `);
    App.$("dw-sq").oninput = () => { App.$("dw-sq-lbl").textContent = Number(App.$("dw-sq").value) - 160; };
    App.$("btn-dw-toggle").onclick = () => {
      if (dualWatch.running) stopDualWatch(); else startDualWatch();
      renderDualWatchTool();
    };
    App.$("btn-rssi-clr").onclick = () => App.confirmAction("Clear RSSI graph history?", () => {
      rssiHistory.length = 0; drawRssiTimeline();
    });
    drawRssiTimeline();
  }

  /* -------- TOOL: QUICK CHANNEL PACKS -------- */
  const CHANNEL_PACKS = [
    {
      id: "tr_ham",
      title: "TR Amateur Simplex & APRS (4 ch)",
      items: [
        { name: "APRS TR", freq10: 14480000, am: false, toneLabel: "" },
        { name: "2m CALL", freq10: 14550000, am: false, toneLabel: "" },
        { name: "70cm CALL", freq10: 43350000, am: false, toneLabel: "" },
        { name: "ISS VOICE", freq10: 14580000, am: false, toneLabel: "" },
      ],
    },
    {
      id: "pmr",
      title: "PMR446 Channels 1-16 (RX Only)",
      items: Array.from({ length: 16 }, (_, i) => ({
        name: `PMR CH${i + 1}`,
        freq10: 44600625 + i * 1250,
        am: false,
        toneLabel: "",
      })),
    },
    {
      id: "marine",
      title: "Marine VHF Safety (RX Only)",
      items: [
        { name: "MAR CH16", freq10: 15680000, am: false, toneLabel: "" },
        { name: "MAR CH09", freq10: 15645000, am: false, toneLabel: "" },
        { name: "MAR CH72", freq10: 15662500, am: false, toneLabel: "" },
      ],
    },
    {
      id: "air",
      title: "Airband Emergency & Common AM (RX)",
      items: [
        { name: "AIR EMERG", freq10: 12150000, am: true, toneLabel: "" },
        { name: "AIR GUARD", freq10: 12345000, am: true, toneLabel: "" },
      ],
    },
  ];

  function renderPacksTool() {
    toolShell("Quick Frequency Packs", "radio", CHANNEL_PACKS.map((p) => `
      <div class="card">
        <div class="card-head">
          <span>${p.title}</span>
          <button class="mini-btn primary" data-pack="${p.id}" type="button">+ ADD PACK</button>
        </div>
        <div class="muted small mono">${p.items.map((c) => `${c.name} (${App.fmtFreq(c.freq10)})`).join(" · ")}</div>
      </div>
    `).join(""));
    App.$("tab-tool").querySelectorAll("[data-pack]").forEach((b) =>
      b.addEventListener("click", () => {
        const pack = CHANNEL_PACKS.find((x) => x.id === b.dataset.pack);
        if (!pack) return;
        let added = 0;
        pack.items.forEach((c) => {
          if (!App.state.channels.some((e) => e.freq10 === c.freq10 && e.am === c.am)) {
            App.state.channels.push({ ...c });
            added++;
          }
        });
        App.persistState();
        App.renderAll();
        App.toast(`Added ${added} channel(s) to Radio Memory`);
      })
    );
  }

  /* -------- TOOL: INTERNET RADIO & WEBSDR -------- */
  const SDR_DIRECTORIES = [
    { name: "KiwiSDR Map (Worldwide HF)", url: "https://rx.linkfanel.net/" },
    { name: "University of Twente WebSDR", url: "http://websdr.ewi.utwente.nl:8901/" },
    { name: "ReceiverBook (OpenWebRX Directory)", url: "https://www.receiverbook.de/" },
    { name: "LiveATC Air Traffic Audio", url: "https://www.liveatc.net/" },
  ];

  const PRESET_STREAMS = [
    { name: "SomaFM Groove Salad (HTTPS)", url: "https://ice1.somafm.com/groovesalad-128-mp3" },
    { name: "SomaFM Space Station (HTTPS)", url: "https://ice1.somafm.com/spacestation-128-mp3" },
    { name: "Radio Paradise Main (HTTPS)", url: "https://stream.radioparadise.com/mp3-128" },
    { name: "Radio Swiss Jazz (HTTPS)", url: "https://stream.srg-ssr.ch/m/rsj/mp3_128" },
  ];

  function stopWebRadio() {
    if (audioPlayer) {
      try { audioPlayer.pause(); audioPlayer.src = ""; } catch (_) {}
    }
    playingUrl = "";
    updateStreamStatus("Stopped");
  }

  function ensurePlayer() {
    if (!audioPlayer) {
      audioPlayer = new Audio();
      audioPlayer.onplaying = () => updateStreamStatus(`Playing: ${playingUrl}`);
      audioPlayer.onpause = () => updateStreamStatus("Paused");
      audioPlayer.onerror = () => updateStreamStatus("Stream playback error (check HTTPS URL/codec)");
    }
    return audioPlayer;
  }

  function updateStreamStatus(msg) {
    const el = App && App.$ && App.$("wr-status");
    if (el) el.textContent = msg;
  }

  function renderWebRadioTool() {
    const streams = (App.state.streams && App.state.streams.length) ? App.state.streams : PRESET_STREAMS;
    if (!App.state.streams || !App.state.streams.length) App.state.streams = PRESET_STREAMS.map((s) => ({ ...s }));
    toolShell("Internet Radio & WebSDR", "map", `
      <div class="card">
        <div class="card-head">
          <span>Live HTTPS Audio Streams (Icecast / MP3 / AAC)</span>
          <div class="row-actions">
            <button id="btn-wr-presets" class="mini-btn accent" type="button">+ PRESETS</button>
            <button id="btn-wr-stop" class="mini-btn danger" type="button">STOP</button>
          </div>
        </div>
        <div id="wr-status" class="mono small" style="color:var(--cyan);">${playingUrl ? "Active: " + playingUrl : "Idle"}</div>
        <div class="form-grid">
          <input id="wr-name" type="text" placeholder="Stream Name (e.g. TR Repeater)" />
          <input id="wr-url" type="url" placeholder="https://.../stream.mp3" />
        </div>
        <button id="btn-wr-add" class="ctrl-btn primary full" type="button">+ ADD STREAM URL</button>
        <div id="wr-list" class="list-box">
          ${streams.length ? streams.map((s, i) => `
            <div class="list-row">
              <div class="list-row-main">
                <div class="list-row-title">${App.escHtml(s.name)}</div>
                <div class="list-row-sub mono">${App.escHtml(s.url)}</div>
              </div>
              <button class="mini-btn primary" data-wr-play="${i}" type="button">PLAY</button>
              <button class="mini-btn danger" data-wr-del="${i}" type="button">&times;</button>
            </div>
          `).join("") : `<div class="muted small">No streams saved</div>`}
        </div>
      </div>

      <div class="card">
        <div class="card-head"><span>Global WebSDR / KiwiSDR Hubs</span></div>
        <div class="muted small">Opens live HF/VHF/UHF SDR receivers safely in your external browser:</div>
        ${SDR_DIRECTORIES.map((s) => `
          <div class="list-row">
            <div class="list-row-main">
              <div class="list-row-title">${s.name}</div>
              <div class="list-row-sub mono">${s.url}</div>
            </div>
            <button class="mini-btn accent" data-sdr-open="${s.url}" type="button">OPEN</button>
          </div>
        `).join("")}
      </div>
    `);

    App.$("btn-wr-stop").onclick = () => stopWebRadio();
    App.$("btn-wr-presets").onclick = () => {
      let added = 0;
      PRESET_STREAMS.forEach((ps) => {
        if (!App.state.streams.some((s) => s.url === ps.url)) {
          App.state.streams.push({ ...ps });
          added++;
        }
      });
      App.persistState();
      renderWebRadioTool();
      App.toast(added ? `Added ${added} HTTPS preset(s)` : "All presets already saved");
    };
    App.$("btn-wr-add").onclick = () => {
      const name = (App.$("wr-name").value || "").trim() || "Radio Stream";
      const url = (App.$("wr-url").value || "").trim();
      if (!url) { App.toast("Enter a stream URL"); return; }
      App.state.streams.push({ name, url });
      App.persistState();
      renderWebRadioTool();
    };
    App.$("wr-list").querySelectorAll("[data-wr-play]").forEach((b) =>
      b.addEventListener("click", () => {
        const s = App.state.streams[Number(b.dataset.wrPlay)];
        if (!s) return;
        window.H9Session && window.H9Session.acquire("webradio");
        const p = ensurePlayer();
        playingUrl = s.name;
        p.src = s.url;
        p.play().catch(() => updateStreamStatus("Tap Play again or check HTTPS/stream format"));
        updateStreamStatus(`Buffering: ${s.name}...`);
      })
    );
    App.$("wr-list").querySelectorAll("[data-wr-del]").forEach((b) =>
      b.addEventListener("click", () => {
        App.state.streams.splice(Number(b.dataset.wrDel), 1);
        App.persistState();
        renderWebRadioTool();
      })
    );
    App.$("tab-tool").querySelectorAll("[data-sdr-open]").forEach((b) =>
      b.addEventListener("click", () => {
        const url = b.dataset.sdrOpen;
        if (Native && Native.openExternalUrl) {
          if (!Native.openExternalUrl(url)) App.toast("Could not open external browser");
        } else {
          window.open(url, "_blank", "noopener");
        }
      })
    );
  }

  /* -------- TOOL: MAIDENHEAD GRID & BEARING -------- */
  function renderGridTool() {
    const g = App.activeGps();
    const myGrid6 = g.valid ? toGrid(g.lat, g.lon, 6) : toGrid(39.9208, 32.8541, 6);
    const myGrid8 = g.valid ? toGrid(g.lat, g.lon, 8) : toGrid(39.9208, 32.8541, 8);
    toolShell("Maidenhead Grid & Distance", "map", `
      <div class="card">
        <div class="card-head"><span>My QTH Locator</span><span class="badge ${g.valid ? "gps-ok" : "gps-wait"}">${g.valid ? g.src : "DEFAULT"}</span></div>
        <div class="mono" style="font-size:26px; font-weight:800; color:var(--cyan);">${myGrid8}</div>
        <div class="muted small mono">6-char: ${myGrid6} · ${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}</div>
      </div>
      <div class="card">
        <div class="card-head"><span>Grid-to-Grid Distance &amp; Bearing</span></div>
        <div class="form-grid">
          <label>From Grid<input id="gr-a" type="text" maxlength="8" value="${myGrid6}" /></label>
          <label>Target Grid<input id="gr-b" type="text" maxlength="8" value="KN40lx" /></label>
        </div>
        <button id="btn-gr-calc" class="ctrl-btn primary full" type="button">CALCULATE</button>
        <div id="gr-out" class="mono small" style="color:var(--green);">Enter two 4/6-char grids (e.g. KN41lb -> JO62qm)</div>
      </div>
    `);
    const calc = () => {
      const p1 = fromGrid(App.$("gr-a").value);
      const p2 = fromGrid(App.$("gr-b").value);
      if (!p1 || !p2) { App.$("gr-out").textContent = "Invalid grid format (e.g. KN41lb)"; return; }
      const d = App.haversineKm(p1.lat, p1.lon, p2.lat, p2.lon);
      App.$("gr-out").textContent = `Distance: ${d.km.toFixed(1)} km (${(d.km * 0.621371).toFixed(1)} mi) | Azimuth: ${d.brg}° (${d.card})`;
    };
    App.$("btn-gr-calc").onclick = calc;
    calc();
  }

  /* -------- TOOL: RF CALCULATORS, PREFIXES & BAND PLAN -------- */
  function renderRfCalcTool() {
    toolShell("RF Calc, Prefixes & Band Plan", "radio", `
      <div class="card">
        <div class="card-head"><span>dBm &harr; Watt + Coax Loss</span></div>
        <div class="form-grid">
          <label>Power (W)<input id="rf-w" type="number" step="0.1" value="5" /></label>
          <label>dBm<input id="rf-dbm" type="number" step="0.1" value="37.0" /></label>
          <label>Cable Type
            <select id="rf-cable">
              <option value="0.18">RG-58 (145/435 avg)</option>
              <option value="0.09">RG-213</option>
              <option value="0.06">LMR-400</option>
            </select>
          </label>
          <label>Length (m)<input id="rf-len" type="number" value="15" /></label>
        </div>
        <div id="rf-loss-out" class="mono small" style="color:var(--cyan);"></div>
      </div>
      <div class="card">
        <div class="card-head"><span>VHF/UHF Line-of-Sight Horizon</span></div>
        <div class="form-grid">
          <label>My Height (m)<input id="rf-h1" type="number" value="12" /></label>
          <label>Other Height (m)<input id="rf-h2" type="number" value="20" /></label>
        </div>
        <div id="rf-los-out" class="mono small" style="color:var(--green);"></div>
      </div>
      <div class="card">
        <div class="card-head"><span>Callsign Prefix Lookup</span></div>
        <input id="rf-pre-in" type="text" placeholder="Type callsign or country (e.g. TA2, JA, Turkey)..." />
        <div id="rf-pre-list" class="list-box compact"></div>
      </div>
      <div class="card">
        <div class="card-head"><span>IARU Region 1 / TR Band Plan</span></div>
        ${BAND_PLANS.map((b) => `<div style="margin-bottom:4px;"><strong>${b.band}</strong><div class="muted small mono">${b.items}</div></div>`).join("")}
      </div>
    `);
    const updPwr = (fromDbm) => {
      if (fromDbm) {
        const dbm = Number(App.$("rf-dbm").value || 0);
        App.$("rf-w").value = (Math.pow(10, (dbm - 30) / 10)).toFixed(3);
      } else {
        const w = Math.max(0.0001, Number(App.$("rf-w").value || 1));
        App.$("rf-dbm").value = (10 * Math.log10(w) + 30).toFixed(2);
      }
      const loss = Number(App.$("rf-cable").value) * Number(App.$("rf-len").value || 0);
      const outW = Number(App.$("rf-w").value) * Math.pow(10, -loss / 10);
      App.$("rf-loss-out").textContent = `Cable loss: -${loss.toFixed(2)} dB -> Ant power: ${outW.toFixed(2)} W`;
    };
    const updLos = () => {
      const h1 = Math.max(0, Number(App.$("rf-h1").value || 0));
      const h2 = Math.max(0, Number(App.$("rf-h2").value || 0));
      const d = 4.12 * (Math.sqrt(h1) + Math.sqrt(h2));
      App.$("rf-los-out").textContent = `Radio horizon: ~${d.toFixed(1)} km (4/3 Earth)`;
    };
    const matchPrefix = (call, tok) => {
      const parts = tok.split("-");
      if (parts.length === 2 && parts[0].length === parts[1].length) {
        const len = parts[0].length;
        const p = call.slice(0, len);
        return p.length === len && p >= parts[0] && p <= parts[1];
      }
      return call.startsWith(tok) || tok.startsWith(call);
    };
    const renderPre = () => {
      const q = (App.$("rf-pre-in").value || "").trim().toUpperCase().replace(/[^A-Z0-9/-]/g, "");
      if (!q) {
        App.$("rf-pre-list").innerHTML = PREFIX_TABLE.map(([p, c]) => `<div class="list-row"><strong>${p}</strong><span class="muted">${c}</span></div>`).join("");
        return;
      }
      const ranked = PREFIX_TABLE.map(([pre, c]) => {
        const toks = pre.split(",").map((x) => x.trim().toUpperCase());
        let bestScore = 0;
        toks.forEach((tok) => {
          if (matchPrefix(q, tok)) bestScore = Math.max(bestScore, tok.includes("-") ? 2 : tok.length + 2);
        });
        if (!bestScore && c.toUpperCase().includes(q)) bestScore = 1;
        return { pre, c, bestScore };
      }).filter((x) => x.bestScore > 0).sort((a, b) => b.bestScore - a.bestScore);
      App.$("rf-pre-list").innerHTML = ranked.length
        ? ranked.map(({ pre, c }) => `<div class="list-row"><strong>${pre}</strong><span class="muted">${c}</span></div>`).join("")
        : `<div class="muted small">No prefix match for "${App.escHtml(q)}"</div>`;
    };
    App.$("rf-w").oninput = () => updPwr(false);
    App.$("rf-dbm").oninput = () => updPwr(true);
    App.$("rf-cable").onchange = () => updPwr(false);
    App.$("rf-len").oninput = () => updPwr(false);
    App.$("rf-h1").oninput = updLos;
    App.$("rf-h2").oninput = updLos;
    App.$("rf-pre-in").oninput = renderPre;
    updPwr(false); updLos(); renderPre();
  }

  /* -------- TOOL: MORSE CW & Q-CODES -------- */
  const MORSE_MAP = {
    A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....", I: "..", J: ".---",
    K: "-.-", L: ".-..", M: "--", N: "-.", O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-",
    U: "..-", V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..",
    "0": "-----", "1": ".----", "2": "..---", "3": "...--", "4": "....-", "5": ".....",
    "6": "-....", "7": "--...", "8": "---..", "9": "----.", "/": "-..-.", "-": "-....-",
  };

  function stopCw() {
    if (cwTimer) { clearTimeout(cwTimer); cwTimer = null; }
    cwRunning = false;
    if (cwCtx) {
      try { cwCtx.close().catch(() => {}); } catch (_) {}
      cwCtx = null;
    }
    const btn = App && App.$("btn-cw-play");
    if (btn) btn.textContent = "PLAY MORSE";
  }

  function playCw(text, wpm, freqHz) {
    stopCw();
    if (!text || !text.trim()) { App.toast("Enter Morse text"); return; }
    cwRunning = true;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) { App.toast("WebAudio unsupported"); cwRunning = false; return; }
    const ctx = new AudioCtx();
    cwCtx = ctx;
    const dit = 1.2 / Math.max(5, wpm);
    let t = ctx.currentTime + 0.05;
    const clean = text.toUpperCase();
    for (const ch of clean) {
      if (ch === " ") { t += dit * 4; continue; }
      const code = MORSE_MAP[ch];
      if (!code) continue;
      for (const sym of code) {
        const dur = sym === "-" ? dit * 3 : dit;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = freqHz;
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.35, t + 0.005);
        gain.gain.setValueAtTime(0.35, t + dur - 0.005);
        gain.gain.linearRampToValueAtTime(0.001, t + dur);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(t); osc.stop(t + dur + 0.01);
        t += dur + dit;
      }
      t += dit * 2;
    }
    const btn = App && App.$("btn-cw-play");
    if (btn) btn.textContent = "PLAYING...";
    const totalMs = Math.max(200, Math.round((t - ctx.currentTime) * 1000));
    cwTimer = setTimeout(() => { stopCw(); }, totalMs);
  }

  function renderMorseTool() {
    const call = App.escHtml(App.state.settings.callsign || "TA2TST");
    toolShell("Morse CW & Q-Codes", "radio", `
      <div class="card">
        <div class="card-head"><span>CW Morse Audio Player</span></div>
        <input id="cw-txt" type="text" value="CQ CQ DE ${call} ${call} K" />
        <div class="form-grid">
          <label>Speed (<span id="cw-wpm-lbl">15</span> WPM)<input id="cw-wpm" type="range" min="8" max="30" value="15" /></label>
          <label>Tone (Hz)<input id="cw-hz" type="number" value="700" min="400" max="1200" /></label>
        </div>
        <div class="row-actions">
          <button id="btn-cw-play" class="ctrl-btn primary" style="flex:1;" type="button">PLAY MORSE</button>
          <button id="btn-cw-stop" class="ctrl-btn danger" type="button">STOP</button>
          <button id="btn-cw-sos" class="ctrl-btn" type="button">SOS</button>
        </div>
        <div id="cw-dots" class="mono small muted"></div>
      </div>
      <div class="card">
        <div class="card-head"><span>Common Q-Codes &amp; NATO Phonetic</span></div>
        <div class="list-box compact">
          ${Q_CODES.map(([q, d]) => `<div class="list-row"><strong>${q}</strong><span class="muted small">${d}</span></div>`).join("")}
        </div>
        <div class="muted small mono">${NATO_PHONETIC.join(" · ")}</div>
      </div>
    `);
    const preview = () => {
      const s = (App.$("cw-txt").value || "").toUpperCase();
      App.$("cw-dots").textContent = s.split("").map((c) => MORSE_MAP[c] || (c === " " ? "/" : "")).join(" ");
    };
    App.$("cw-wpm").oninput = () => { App.$("cw-wpm-lbl").textContent = App.$("cw-wpm").value; };
    App.$("cw-txt").oninput = preview;
    App.$("btn-cw-play").onclick = () => playCw(App.$("cw-txt").value, Number(App.$("cw-wpm").value), Number(App.$("cw-hz").value || 700));
    App.$("btn-cw-stop").onclick = () => { stopCw(); App.toast("Morse stopped"); };
    App.$("btn-cw-sos").onclick = () => { App.$("cw-txt").value = "SOS SOS SOS"; preview(); playCw("SOS SOS SOS", 14, 750); };
    preview();
  }

  /* -------- TOOL: QSO LOGBOOK + ADIF -------- */
  function toAdif(list) {
    const fld = (name, val) => (val ? `<${name}:${val.length}>${val} ` : "");
    const g = App.activeGps();
    const myGrid = g && g.valid ? toGrid(g.lat, g.lon, 6) : "";
    return "H9 Command ADIF Export\n<ADIF_VER:5>3.1.4\n<EOH>\n" +
      list.map((q) => {
        const freqNum = Number(q.freqMhz);
        const freqStr = Number.isFinite(freqNum) && freqNum > 0 ? freqNum.toFixed(5) : (q.freqMhz || "");
        return fld("CALL", q.call) +
          fld("QSO_DATE", q.date) +
          fld("TIME_ON", q.time) +
          fld("FREQ", freqStr) +
          fld("MODE", q.mode) +
          fld("RST_SENT", q.rstS) +
          fld("RST_RCVD", q.rstR) +
          fld("GRIDSQUARE", q.grid) +
          fld("MY_GRIDSQUARE", myGrid) +
          fld("COMMENT", q.note) + "<EOR>";
      }).join("\n");
  }

  function renderLogbookTool() {
    const logs = App.state.qsoLog || [];
    const now = new Date();
    const defDate = now.toISOString().slice(0, 10).replace(/-/g, "");
    const defTime = now.toISOString().slice(11, 16).replace(":", "");
    toolShell("QSO Logbook + ADIF", "radio", `
      <div class="card">
        <div class="card-head">
          <span>New QSO Entry</span>
          <span class="muted small">${logs.length} QSOs</span>
        </div>
        <div class="form-grid">
          <label>Callsign<input id="qso-call" type="text" placeholder="TB2ABC" /></label>
          <label>Freq (MHz)<input id="qso-freq" type="text" value="${(App.state.radio.freq10 / 100000).toFixed(5)}" /></label>
          <label>Mode<select id="qso-mode"><option>FM</option><option>AM</option><option>USB</option><option>LSB</option><option>CW</option><option>APRS</option></select></label>
          <label>RST (S/R)<input id="qso-rst" type="text" value="59/59" /></label>
          <label>Grid<input id="qso-grid" type="text" placeholder="KN41lb" /></label>
          <label>Note<input id="qso-note" type="text" placeholder="QTH / Repeater" /></label>
        </div>
        <button id="btn-qso-add" class="ctrl-btn primary full" type="button">+ LOG QSO (${defDate} ${defTime}Z)</button>
      </div>
      <div class="card">
        <div class="card-head">
          <span>Logged QSOs</span>
          <div class="row-actions">
            <button id="btn-qso-adif" class="mini-btn accent" type="button">ADIF</button>
            <button id="btn-qso-adif-save" class="mini-btn primary" type="button">SAVE</button>
            <button id="btn-qso-clr" class="mini-btn danger" type="button">CLR</button>
          </div>
        </div>
        <div id="qso-list" class="list-box">
          ${logs.length ? logs.map((q, i) => `
            <div class="list-row">
              <div class="list-row-main">
                <div class="list-row-title">${App.escHtml(q.call)} <span class="badge">${App.escHtml(q.mode)}</span> <span class="mono small">${App.escHtml(q.freqMhz)}</span></div>
                <div class="list-row-sub">${App.escHtml(q.date)} ${App.escHtml(q.time)}Z &middot; RST ${App.escHtml(q.rstS)}/${App.escHtml(q.rstR)} ${App.escHtml(q.grid)} ${App.escHtml(q.note)}</div>
              </div>
              <button class="mini-btn danger" data-qso-del="${i}" type="button">&times;</button>
            </div>
          `).join("") : `<div class="muted small">No QSOs logged yet</div>`}
        </div>
        <textarea id="qso-adif-out" class="hidden mono" rows="5"></textarea>
      </div>
    `);
    App.$("btn-qso-add").onclick = () => {
      const call = (App.$("qso-call").value || "").toUpperCase().trim();
      if (!call) { App.toast("Enter worked callsign"); return; }
      const nowAdd = new Date();
      const qDate = nowAdd.toISOString().slice(0, 10).replace(/-/g, "");
      const qTime = nowAdd.toISOString().slice(11, 16).replace(":", "");
      const rstParts = (App.$("qso-rst").value || "59/59").split("/");
      App.state.qsoLog.unshift({
        call,
        date: qDate,
        time: qTime,
        freqMhz: (App.$("qso-freq").value || "145.500").trim(),
        mode: App.$("qso-mode").value,
        rstS: (rstParts[0] || "59").trim(),
        rstR: (rstParts[1] || rstParts[0] || "59").trim(),
        grid: (App.$("qso-grid").value || "").trim(),
        note: (App.$("qso-note").value || "").trim(),
      });
      App.persistState();
      renderLogbookTool();
    };
    App.$("btn-qso-adif").onclick = () => {
      const out = App.$("qso-adif-out");
      out.value = toAdif(App.state.qsoLog);
      out.classList.remove("hidden");
      if (navigator.clipboard) navigator.clipboard.writeText(out.value).catch(() => {});
      App.toast("ADIF generated (& copied if supported)");
    };
    App.$("btn-qso-adif-save").onclick = () => {
      const txt = toAdif(App.state.qsoLog);
      const fname = `h9_qso_${new Date().toISOString().slice(0, 10)}.adi`;
      if (Native && Native.saveMediaFile) {
        const b64 = btoa(unescape(encodeURIComponent(txt)));
        const ok = Native.saveMediaFile(fname, "text/plain", b64);
        App.toast(ok ? `Saved Downloads/H9Command/${fname}` : "Save failed");
      } else {
        App.toast("File save unavailable in browser");
      }
    };
    App.$("btn-qso-clr").onclick = () => App.confirmAction("Clear entire QSO Logbook?", () => {
      App.state.qsoLog = []; App.persistState(); renderLogbookTool();
    });
    App.$("qso-list").querySelectorAll("[data-qso-del]").forEach((b) =>
      b.addEventListener("click", () => {
        App.state.qsoLog.splice(Number(b.dataset.qsoDel), 1);
        App.persistState();
        renderLogbookTool();
      })
    );
  }

  /* -------- TOOL: TTS & JSON BACKUP -------- */
  function renderBackupTool() {
    toolShell("TTS, Away-Bot & JSON Backup", "radio", `
      <div class="card">
        <div class="card-head"><span>Hands-Free Audio Readout (TTS)</span></div>
        <label class="inline-chk"><input id="chk-tts-aprs" type="checkbox" ${App.state.settings.ttsAprs ? "checked" : ""} /> Speak incoming RF APRS packets aloud</label>
        <button id="btn-tts-test" class="mini-btn accent" type="button">TEST ANDROID VOICE</button>
      </div>
      <div class="card">
        <div class="card-head"><span>APRS Away-Bot (Auto-Reply)</span></div>
        <label class="inline-chk"><input id="chk-away-bot" type="checkbox" ${App.state.settings.awayBot ? "checked" : ""} /> Auto-reply to incoming APRS direct messages</label>
        <input id="cfg-away-txt" type="text" maxlength="55" value="${App.escHtml(App.state.settings.awayText || "Mobil QRT, mesaj alindi 73")}" />
      </div>
      <div class="card">
        <div class="card-head"><span>Full State Backup / Restore (JSON)</span></div>
        <div class="row-actions">
          <button id="btn-bk-export" class="ctrl-btn primary" style="flex:1;" type="button">EXPORT JSON</button>
          <button id="btn-bk-import" class="ctrl-btn accent" style="flex:1;" type="button">IMPORT JSON</button>
        </div>
        <textarea id="bk-json" class="mono" rows="8" placeholder="Tap EXPORT JSON to copy backup or paste JSON here to restore..."></textarea>
      </div>
    `);
    App.$("chk-tts-aprs").onchange = () => {
      App.state.settings.ttsAprs = App.$("chk-tts-aprs").checked;
      App.persistState();
    };
    App.$("chk-away-bot").onchange = () => {
      App.state.settings.awayBot = App.$("chk-away-bot").checked;
      App.persistState();
    };
    App.$("cfg-away-txt").onchange = () => {
      App.state.settings.awayText = (App.$("cfg-away-txt").value || "QRT 73").trim();
      App.persistState();
    };
    App.$("btn-tts-test").onclick = () => {
      Native && Native.speakText && Native.speakText(`H9 Command ready, callsign ${App.state.settings.callsign}`);
    };
    App.$("btn-bk-export").onclick = () => {
      const snap = {
        settings: App.state.settings,
        rfCfg: App.state.rfCfg,
        channels: App.state.channels,
        radioChannels: App.state.radioChannels,
        qthPresets: App.state.qthPresets,
        skipList: App.state.skipList,
        chats: App.state.chats,
        streams: App.state.streams,
        customRepeaters: App.state.customRepeaters,
        foxRays: App.state.foxRays,
        qsoLog: App.state.qsoLog,
      };
      const txt = JSON.stringify(snap, null, 2);
      App.$("bk-json").value = txt;
      if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
      App.toast("Backup JSON generated");
    };
    App.$("btn-bk-import").onclick = () => {
      try {
        const d = JSON.parse(App.$("bk-json").value || "{}");
        if (d.settings) Object.assign(App.state.settings, d.settings);
        if (d.txRegion === "r1" || d.txRegion === "r2") App.state.settings.txRegion = d.txRegion;
        if (d.rfCfg) Object.assign(App.state.rfCfg, d.rfCfg);
        if (Array.isArray(d.channels)) App.state.channels = d.channels;
        if (Array.isArray(d.radioChannels)) App.state.radioChannels = d.radioChannels;
        if (Array.isArray(d.qthPresets)) App.state.qthPresets = d.qthPresets;
        if (Array.isArray(d.skipList)) App.state.skipList = d.skipList;
        if (d.chats && typeof d.chats === "object") App.state.chats = d.chats;
        if (Array.isArray(d.streams)) App.state.streams = d.streams;
        if (Array.isArray(d.customRepeaters)) App.state.customRepeaters = d.customRepeaters;
        if (Array.isArray(d.foxRays)) App.state.foxRays = d.foxRays;
        if (Array.isArray(d.qsoLog)) App.state.qsoLog = d.qsoLog;
        Native && Native.setTxRegion && Native.setTxRegion(App.state.settings.txRegion === "r2");
        App.syncRfUi && App.syncRfUi();
        App.pushRfCfg && App.pushRfCfg();
        App.persistState();
        App.renderAll();
        App.toast("Backup restored!");
      } catch (_) {
        App.toast("Invalid JSON backup");
      }
    };
  }

  /* -------- TOOL: REPEATERS GUIDE -------- */
  function renderRepeatersTool() {
    const g = App.activeGps();
    const myLat = g.valid ? g.lat : 39.9208;
    const myLon = g.valid ? g.lon : 32.8541;
    const all = [
      ...(App.state.customRepeaters || []).map((r, idx) => ({ ...r, customIdx: idx })),
      ...TR_REPEATERS.map((r) => ({ ...r, customIdx: -1 })),
    ].map((r) => {
      const dist = (r.lat != null && r.lon != null) ? App.haversineKm(myLat, myLon, r.lat, r.lon) : null;
      return { ...r, km: dist ? dist.km : 99999, brg: dist ? `${dist.brg}° ${dist.card}` : "" };
    }).sort((a, b) => a.km - b.km);

    toolShell("Repeater Guide (TR + Custom)", "radio", `
      <div class="card">
        <div class="card-head">
          <span>Add Custom Repeater</span>
          <span class="muted small">${all.length} total</span>
        </div>
        <div class="form-grid">
          <input id="rp-call" type="text" placeholder="Call / Name" />
          <input id="rp-city" type="text" placeholder="City / Hill" />
          <input id="rp-rx" type="number" step="0.005" value="145.600" placeholder="RX MHz" />
          <input id="rp-tone" type="text" value="88.5" placeholder="CTCSS (e.g. 88.5)" />
        </div>
        <button id="btn-rp-add" class="ctrl-btn accent full" type="button">+ ADD CUSTOM REPEATER</button>
      </div>
      <div class="card">
        <div class="card-head"><span>Nearest Repeaters (${g.valid ? g.src + " GPS" : "Default QTH"})</span></div>
        <input id="rp-filter" type="text" placeholder="Filter by city, callsign, or MHz..." />
        <div id="rp-list" class="list-box" style="max-height:360px;"></div>
      </div>
    `);

    const drawList = () => {
      const q = (App.$("rp-filter").value || "").trim().toUpperCase();
      const rows = all.filter((r) => !q || `${r.call} ${r.city} ${r.rxMhz}`.toUpperCase().includes(q));
      App.$("rp-list").innerHTML = rows.map((r, i) => `
        <div class="list-row">
          <div class="list-row-main">
            <div class="list-row-title">${App.escHtml(r.call)} <span class="badge">${App.escHtml(r.tone)} Hz</span></div>
            <div class="list-row-sub mono">${r.rxMhz.toFixed(3)} (${App.escHtml(r.shift || "-0.600")}) &middot; ${App.escHtml(r.city)}${r.km < 9999 ? ` &middot; ${r.km.toFixed(1)}km ${r.brg}` : ""}</div>
          </div>
          <button class="mini-btn primary" data-rp-tune="${i}" type="button">TUNE</button>
          <button class="mini-btn accent" data-rp-save="${i}" type="button">SAVE</button>
          ${r.customIdx >= 0 ? `<button class="mini-btn danger" data-rp-del="${r.customIdx}" type="button">&times;</button>` : ""}
        </div>
      `).join("");
      const parseRpToneRaw = (toneStr) => {
        const t = Math.round(parseFloat(toneStr || "0") * 10);
        return (t >= 600 && t <= 2600 && App.ctcssTenthsToBcd) ? App.ctcssTenthsToBcd(t) : 0xFFFF;
      };
      const rpTx10 = (cur) => {
        const rx10 = Math.round(Number(cur.rxMhz) * 100000);
        const shift10 = Math.round(Number(cur.shift || 0) * 100000);
        return { rx10, tx10: Math.max(1800000, Math.min(60000000, rx10 + shift10)), shift10 };
      };
      App.$("rp-list").querySelectorAll("[data-rp-tune]").forEach((b) =>
        b.addEventListener("click", () => {
          const cur = rows[Number(b.dataset.rpTune)];
          if (!cur) return;
          const { rx10, tx10, shift10 } = rpTx10(cur);
          const toneRaw = parseRpToneRaw(cur.tone);
          App.stopSpectrumAndScan();
          App.resetRev && App.resetRev();
          App.state.rfCfg.offsetMode = [-60000, 60000, -760000, 760000, -160000, 160000, -500000, 500000, 0].includes(shift10)
            ? String(shift10) : "custom";
          App.state.rfCfg.customTxFreq10 = tx10;
          App.state.rfCfg.rxToneRaw = toneRaw;
          App.state.rfCfg.txToneRaw = toneRaw;
          App.state.radio.freq10 = rx10;
          App.state.radio.am = false;
          App.state.radio.spk = true;
          App.syncRfUi && App.syncRfUi();
          App.pushRfCfg && App.pushRfCfg();
          Native && Native.tune(rx10, false, true);
          App.renderAll();
          App.toast(`Repeater: ${App.fmtFreq(rx10)} / TX ${App.fmtFreq(tx10)} (${cur.tone || "OFF"})`);
        })
      );
      App.$("rp-list").querySelectorAll("[data-rp-save]").forEach((b) =>
        b.addEventListener("click", () => {
          const cur = rows[Number(b.dataset.rpSave)];
          if (!cur) return;
          const { rx10, tx10 } = rpTx10(cur);
          const toneRaw = parseRpToneRaw(cur.tone);
          App.state.channels.push({
            name: cur.call.slice(0, 14),
            freq10: rx10,
            rxFreq10: rx10,
            txFreq10: tx10,
            rxToneRaw: toneRaw,
            txToneRaw: toneRaw,
            am: false,
            toneLabel: cur.tone ? `${cur.tone} Hz` : "",
          });
          App.persistState();
          App.renderAll();
          App.toast(`Saved ${cur.call}`);
        })
      );
      App.$("rp-list").querySelectorAll("[data-rp-del]").forEach((b) =>
        b.addEventListener("click", () => {
          App.state.customRepeaters.splice(Number(b.dataset.rpDel), 1);
          App.persistState();
          renderRepeatersTool();
        })
      );
    };
    App.$("rp-filter").oninput = drawList;
    App.$("btn-rp-add").onclick = () => {
      const call = (App.$("rp-call").value || "MY RPTR").trim();
      const city = (App.$("rp-city").value || "Local").trim();
      const rxMhz = Number(App.$("rp-rx").value || 145.6);
      const tone = (App.$("rp-tone").value || "88.5").trim();
      const shift = rxMhz > 300 ? "-7.600" : "-0.600";
      App.state.customRepeaters.unshift({ call, city, rxMhz, shift, tone, lat: myLat, lon: myLon });
      App.persistState();
      renderRepeatersTool();
    };
    drawList();
  }

  /* -------- TOOL: AMSAT SATELLITES & DOPPLER -------- */
  function renderSatellitesTool() {
    const g = App.activeGps();
    const lat = g.valid ? g.lat : 39.9208;
    const lon = g.valid ? g.lon : 32.8541;
    toolShell("AMSAT Passes & Live Doppler", "map", `
      <div class="card">
        <div class="card-head">
          <span>Observer: ${lat.toFixed(3)}, ${lon.toFixed(3)}</span>
          <div class="row-actions">
            <button id="btn-sat-calc" class="mini-btn primary" type="button">UPDATE</button>
            <button id="btn-sat-tle" class="mini-btn accent" type="button">ONLINE TLE</button>
          </div>
        </div>
        <div class="muted small">Calculates real-time Az/El, Doppler shift &amp; next 24h passes (&ge;5° Max El).</div>
      </div>
      <div id="sat-cards" class="form-stack">${satCache.length ? "" : `<div class="card muted small">Computing orbital passes...</div>`}</div>
    `);
    const drawSatCards = () => {
      const box = App.$("sat-cards");
      if (!box) return;
      if (!satCache.length) {
        box.innerHTML = `<div class="card muted small">Tap UPDATE to calculate passes</div>`;
        return;
      }
      box.innerHTML = satCache.map((s) => {
        const passes = (s.passes || []).slice(0, 3).map((p) => {
          const t0 = new Date(p.aosUtc * 1000).toTimeString().slice(0, 5);
          const t1 = new Date(p.losUtc * 1000).toTimeString().slice(0, 5);
          return `${t0}&rarr;${t1} (${p.maxEl}° · Az ${p.aosAz}&rarr;${p.losAz}°)`;
        }).join("<br/>") || "No >5° passes in next 24h";
        const isUp = s.elDeg >= 0;
        return `<div class="card">
          <div class="card-head">
            <span>${s.name}</span>
            <span class="badge ${isUp ? "gps-ok" : ""}">AZ ${s.azDeg}° · EL ${s.elDeg}°</span>
          </div>
          <div class="muted small">${s.mode} · Tone ${s.tone} · Range ${s.slantKm} km</div>
          <div class="mono small" style="color:var(--cyan);">RX Doppler: ${s.rxDopplerMhz.toFixed(4)} MHz${s.txDopplerMhz > 0 ? ` | TX: ${s.txDopplerMhz.toFixed(4)} MHz` : ""}</div>
          <div class="small muted mono">${passes}</div>
          <button class="mini-btn primary" data-sat-tune="${s.rxDopplerMhz}" type="button">TUNE RX DOPPLER (${s.rxDopplerMhz.toFixed(4)})</button>
        </div>`;
      }).join("");
      box.querySelectorAll("[data-sat-tune]").forEach((b) =>
        b.addEventListener("click", () => {
          const f10 = Math.round(Number(b.dataset.satTune) * 100000);
          App.stopSpectrumAndScan();
          App.resetRev && App.resetRev();
          App.state.radio.freq10 = f10;
          App.state.radio.am = false;
          App.state.radio.spk = true;
          Native && Native.tune(f10, false, true);
          App.renderAll();
          App.toast(`Satellite Doppler RX: ${App.fmtFreq(f10)}`);
        })
      );
    };
    App.$("btn-sat-calc").onclick = () => Native && Native.loadSatPasses(lat, lon, false);
    App.$("btn-sat-tle").onclick = () => {
      App.toast("Fetching latest CelesTrak TLEs...");
      Native && Native.loadSatPasses(lat, lon, true);
    };
    drawSatCards();
    if (!satCache.length && Native && Native.loadSatPasses) Native.loadSatPasses(lat, lon, false);
  }

  /* -------- TOOL: FOXHUNT / RDF + MAP TRIANGULATION -------- */
  function stopFoxGeiger() {
    foxState.geiger = false;
    if (foxState.timer) { clearTimeout(foxState.timer); foxState.timer = null; }
    if (foxAudioCtx) {
      try { foxAudioCtx.close().catch(() => {}); } catch (_) {}
      foxAudioCtx = null;
    }
  }

  function tickFoxGeiger() {
    if (!foxState.geiger) return;
    const db = App.state.radio.rssiDb || 35;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      try {
        if (!foxAudioCtx || foxAudioCtx.state === "closed") foxAudioCtx = new AudioCtx();
        if (foxAudioCtx.state === "suspended") foxAudioCtx.resume().catch(() => {});
        const osc = foxAudioCtx.createOscillator();
        const gain = foxAudioCtx.createGain();
        const nowT = foxAudioCtx.currentTime;
        osc.frequency.value = 500 + Math.max(0, db - 30) * 14;
        gain.gain.value = 0.25;
        osc.connect(gain); gain.connect(foxAudioCtx.destination);
        osc.start(nowT); osc.stop(nowT + 0.025);
      } catch (_) {}
    }
    const interval = Math.max(85, Math.round(950 - Math.max(0, db - 35) * 12));
    foxState.timer = setTimeout(tickFoxGeiger, interval);
  }

  function renderFoxhuntTool() {
    if (!foxState.listeningCompass && window.DeviceOrientationEvent) {
      foxState.listeningCompass = true;
      const onCompass = (e, isAbs) => {
        if (!isAbs && foxState.hasAbs) return;
        if (isAbs && (e.alpha != null || e.webkitCompassHeading != null)) foxState.hasAbs = true;
        const hdg = e.webkitCompassHeading != null ? e.webkitCompassHeading : (e.alpha != null ? (360 - e.alpha) % 360 : null);
        if (hdg != null) {
          foxState.compassDeg = Math.round((hdg + 360) % 360);
          const el = App.$("fox-hdg");
          if (el && document.activeElement !== el) el.value = String(foxState.compassDeg);
        }
      };
      window.addEventListener("deviceorientationabsolute", (e) => onCompass(e, true));
      window.addEventListener("deviceorientation", (e) => onCompass(e, Boolean(e.absolute)));
    }
    const db = App.state.radio.rssiDb || 35;
    if (db > foxState.peakDb) foxState.peakDb = db;
    const rays = App.state.foxRays || [];
    toolShell("Foxhunt / RDF Triangulation", "map", `
      <div class="card">
        <div class="card-head">
          <span>Signal Hunter (S-Meter + Geiger Audio)</span>
          <button id="btn-fox-geiger" class="mini-btn ${foxState.geiger ? "danger" : "primary"}" type="button">${foxState.geiger ? "MUTE GEIGER" : "GEIGER CLICK"}</button>
        </div>
        <div id="fox-dbm" class="mono" style="font-size:28px; font-weight:800; color:var(--cyan);">${db - 160} dBm</div>
        <div id="fox-peak" class="muted small mono">Peak Hold: ${foxState.peakDb - 160} dBm &middot; Freq ${App.fmtFreq(App.state.radio.freq10)}</div>
        <div class="meter-track"><div id="fox-bar" class="meter-fill" style="width:${Math.min(100, Math.max(4, (db - 30)))}%;"></div></div>
      </div>
      <div class="card">
        <div class="card-head">
          <span>Lock Compass Bearing on Map</span>
          <div class="row-actions">
            <button id="btn-fox-map" class="mini-btn accent" type="button">SHOW MAP</button>
            <button id="btn-fox-clr" class="mini-btn danger" type="button">CLR</button>
          </div>
        </div>
        <div class="form-grid">
          <label>Heading (Deg 0-359)<input id="fox-hdg" type="number" min="0" max="359" value="${foxState.compassDeg}" /></label>
          <button id="btn-fox-lock" class="ctrl-btn primary" style="align-self:end;" type="button">+ LOCK BEARING</button>
        </div>
        <div id="fox-rays-list" class="list-box compact">
          ${rays.length ? rays.map((r, i) => `
            <div class="list-row">
              <div class="list-row-main mono small">#${i + 1}: ${r.brg}° (${r.rssiDb - 160} dBm) @ ${r.lat.toFixed(4)},${r.lon.toFixed(4)}</div>
              <button class="mini-btn danger" data-fox-del="${i}" type="button">&times;</button>
            </div>
          `).join("") : `<div class="muted small">Lock 2+ bearings from different spots to triangulate FOX FIX on map</div>`}
        </div>
      </div>
    `);
    App.$("btn-fox-geiger").onclick = () => {
      if (foxState.geiger) stopFoxGeiger(); else { foxState.geiger = true; tickFoxGeiger(); }
      renderFoxhuntTool();
    };
    App.$("btn-fox-lock").onclick = () => {
      const g = App.activeGps();
      const c = App.mapApi.getCenter();
      const lat = g.valid ? g.lat : c.lat;
      const lon = g.valid ? g.lon : c.lon;
      const brg = Math.max(0, Math.min(359, Math.round(Number(App.$("fox-hdg").value || 0))));
      App.state.foxRays.push({ lat, lon, brg, rssiDb: App.state.radio.rssiDb || 50 });
      App.persistState();
      App.mapApi.renderFoxRays();
      renderFoxhuntTool();
      App.toast(`Locked ${brg}° bearing`);
    };
    App.$("btn-fox-clr").onclick = () => App.confirmAction("Clear all locked Foxhunt bearings?", () => {
      App.state.foxRays = [];
      foxState.peakDb = 0;
      App.persistState();
      App.mapApi.renderFoxRays();
      renderFoxhuntTool();
    });
    App.$("btn-fox-map").onclick = () => App.switchTab("map");
    App.$("fox-rays-list").querySelectorAll("[data-fox-del]").forEach((b) =>
      b.addEventListener("click", () => {
        App.state.foxRays.splice(Number(b.dataset.foxDel), 1);
        App.persistState();
        App.mapApi.renderFoxRays();
        renderFoxhuntTool();
      })
    );
  }

  /* -------- TOOL: SOLAR / PROPAGATION & GRAYLINE -------- */
  function renderSolarTool() {
    const s = solarCache || { ok: false, kp: -1, sfi: -1, obsTime: "" };
    const kpTxt = s.kp >= 0 ? s.kp.toFixed(1) : "--";
    const sfiTxt = s.sfi >= 0 ? Math.round(s.sfi) : "--";
    const hfCond = s.kp < 0 ? "Tap FETCH NOAA" : s.kp >= 5 ? "Storm / Poor HF (Aurora VHF chance!)" : s.sfi >= 120 ? "Good Upper HF (20m-10m Open)" : "Fair HF (40m-20m Good)";
    toolShell("Space Weather & Grayline", "map", `
      <div class="card">
        <div class="card-head">
          <span>NOAA SWPC Solar Telemetry</span>
          <button id="btn-sol-fetch" class="mini-btn primary" type="button">FETCH NOAA</button>
        </div>
        <div class="form-grid">
          <div class="gps-card"><div class="muted small">Planetary Kp</div><div class="mono" style="font-size:24px;font-weight:800;color:${s.kp >= 5 ? "var(--red)" : "var(--green)"};">${kpTxt}</div></div>
          <div class="gps-card"><div class="muted small">Solar Flux (SFI)</div><div class="mono" style="font-size:24px;font-weight:800;color:var(--cyan);">${sfiTxt}</div></div>
        </div>
        <div class="small" style="color:var(--amber);">${hfCond}</div>
        <div class="muted small mono">${s.obsTime || "Live Kp & F10.7 cm flux via NOAA SWPC"}</div>
      </div>
      <div class="card">
        <div class="card-head"><span>Day / Night Grayline Map Overlay</span></div>
        <div class="muted small">Shows Earth's real-time sunrise/sunset terminator curve on the Map (best DX propagation corridor).</div>
        <button id="btn-sol-gray" class="ctrl-btn accent full" type="button">TOGGLE GRAYLINE ON MAP</button>
      </div>
    `);
    App.$("btn-sol-fetch").onclick = () => {
      App.toast("Fetching NOAA SWPC...");
      Native && Native.fetchSolarWeather && Native.fetchSolarWeather();
    };
    App.$("btn-sol-gray").onclick = () => {
      App.switchTab("map");
      App.mapApi.toggleGrayline();
    };
    if (!solarCache && Native && Native.fetchSolarWeather) Native.fetchSolarWeather();
  }

  /* -------- TOOL: OFFLINE MAP TILES & GPX/CSV EXPORT -------- */
  function renderOfflineMapTool() {
    const g = App.activeGps();
    const c = App.mapApi.getCenter();
    const lat = g.valid ? g.lat : c.lat;
    const lon = g.valid ? g.lon : c.lon;
    toolShell("Offline Map & GPX/CSV Export", "map", `
      <div class="card">
        <div class="card-head"><span>Offline Map Tile Downloader</span></div>
        <div class="muted small mono">Center: ${lat.toFixed(4)}, ${lon.toFixed(4)}</div>
        <div class="form-grid">
          <label>Layer<select id="om-layer"><option value="osm">OSM / Dark</option><option value="topo">Topo</option><option value="sat">Satellite</option></select></label>
          <label>Radius (km)<select id="om-rad"><option value="5">5 km</option><option value="12" selected>12 km</option><option value="25">25 km</option></select></label>
          <label>Min Zoom<input id="om-zmin" type="number" min="6" max="14" value="9" /></label>
          <label>Max Zoom<input id="om-zmax" type="number" min="8" max="14" value="13" /></label>
        </div>
        <div class="row-actions">
          <button id="btn-om-dl" class="ctrl-btn primary" style="flex:1;" type="button">DOWNLOAD TILES</button>
          <button id="btn-om-cancel" class="ctrl-btn danger" type="button">STOP</button>
        </div>
        <div id="om-status" class="mono small" style="color:var(--cyan);">${prefetchStatus}</div>
      </div>
      <div class="card">
        <div class="card-head"><span>Export Map Tracks (.GPX) &amp; Packets (.CSV)</span></div>
        <div class="row-actions">
          <button id="btn-exp-gpx" class="ctrl-btn accent" style="flex:1;" type="button">EXPORT GPX</button>
          <button id="btn-exp-csv" class="ctrl-btn accent" style="flex:1;" type="button">EXPORT CSV</button>
          <button id="btn-om-save" class="ctrl-btn primary" type="button">SAVE</button>
        </div>
        <textarea id="om-export-out" class="hidden mono" rows="7"></textarea>
      </div>
    `);
    App.$("btn-om-dl").onclick = () => {
      if (!Native || !Native.prefetchMapRegion) return;
      const layer = App.$("om-layer").value;
      const rad = Number(App.$("om-rad").value || 12);
      const zMin = Number(App.$("om-zmin").value || 9);
      const zMax = Number(App.$("om-zmax").value || 13);
      prefetchStatus = "Starting prefetch...";
      App.$("om-status").textContent = prefetchStatus;
      Native.prefetchMapRegion(layer, lat, lon, rad, zMin, zMax);
    };
    App.$("btn-om-cancel").onclick = () => { Native && Native.cancelMapPrefetch && Native.cancelMapPrefetch(); };
    App.$("btn-exp-gpx").onclick = () => {
      const txt = App.mapApi.exportGpx();
      const box = App.$("om-export-out");
      box.value = txt; box.classList.remove("hidden");
      if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
      App.toast("GPX tracks generated");
    };
    App.$("btn-exp-csv").onclick = () => {
      const rows = ["time,src,kind,source,lat,lon,text"];
      App.state.packets.forEach((p) => {
        const clean = (p.text || "").replace(/"/g, "'").replace(/[\r\n]+/g, " ");
        rows.push(`${p.time},${p.src},${p.kind},${p.source || "RF"},${p.lat ?? ""},${p.lon ?? ""},"${clean}"`);
      });
      const txt = rows.join("\n");
      const box = App.$("om-export-out");
      box.value = txt; box.classList.remove("hidden");
      if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
      App.toast("CSV packet export generated");
    };
    App.$("btn-om-save").onclick = () => {
      const txt = (App.$("om-export-out").value || "").trim();
      if (!txt) { App.toast("Tap EXPORT GPX or EXPORT CSV first"); return; }
      const isGpx = txt.startsWith("<?xml") || txt.includes("<gpx");
      const ext = isGpx ? "gpx" : "csv";
      const fname = `h9_export_${Date.now()}.${ext}`;
      if (Native && Native.saveMediaFile) {
        const b64 = btoa(unescape(encodeURIComponent(txt)));
        const ok = Native.saveMediaFile(fname, isGpx ? "application/gpx+xml" : "text/csv", b64);
        App.toast(ok ? `Saved Downloads/H9Command/${fname}` : "Save failed");
      } else {
        App.toast("File save unavailable");
      }
    };
  }

  function onLeaveTool() {
    activeTool = "";
    stopCw();
    window.H9Pro && window.H9Pro.stopMedia && window.H9Pro.stopMedia();
  }

  function openTool(id) {
    closeDrawer();
    onLeaveTool();
    window.H9Session && window.H9Session.onToolChanged && window.H9Session.onToolChanged(id);
    activeTool = id;
    App.switchTab("tool");
    switch (id) {
      case "repeaters": renderRepeatersTool(); break;
      case "foxhunt": renderFoxhuntTool(); break;
      case "satellites": renderSatellitesTool(); break;
      case "solar": renderSolarTool(); break;
      case "offlinemap": renderOfflineMapTool(); break;
      case "dualwatch": renderDualWatchTool(); break;
      case "packs": renderPacksTool(); break;
      case "webradio": renderWebRadioTool(); break;
      case "grid": renderGridTool(); break;
      case "rfcalc": renderRfCalcTool(); break;
      case "morse":
        if (window.H9MorseStudio) window.H9MorseStudio.render();
        else renderMorseTool();
        break;
      case "logbook": renderLogbookTool(); break;
      case "backup": renderBackupTool(); break;
      default:
        window.H9Pro && window.H9Pro.openTool && window.H9Pro.openTool(id);
        break;
    }
  }

  window.H9Tools = {
    toolShell,
    stopCw,
    stopDualWatch,
    stopFoxGeiger,
    stopWebRadio,
    onLeaveTool,
    getActiveTool: () => activeTool,
    getSatellites: () => satCache,
    getRepeaters: () => [...(App ? (App.state.customRepeaters || []) : []), ...TR_REPEATERS],
    init() {
      App = window.H9App;
      if (!App) return;
      renderDrawerMenu();
      App.$("btn-drawer").onclick = openDrawer;
      App.$("btn-drawer-close").onclick = closeDrawer;
      App.$("drawer-backdrop").onclick = (e) => {
        if (e.target === App.$("drawer-backdrop")) closeDrawer();
      };
      window.H9Pro && window.H9Pro.init && window.H9Pro.init();
    },
    onEvent(ev) {
      if (!App || !ev) return;
      if (ev.type === "status") {
        const db = ev.data.rssiDb || 30;
        rssiHistory.push(db);
        if (rssiHistory.length > 120) rssiHistory.shift();
        if (App.state.activeTab === "tool" && activeTool === "dualwatch") {
          drawRssiTimeline();
        }
        if (App.state.activeTab === "tool" && activeTool === "foxhunt") {
          if (db > foxState.peakDb) foxState.peakDb = db;
          if (App.$("fox-dbm")) App.$("fox-dbm").textContent = `${db - 160} dBm`;
          if (App.$("fox-peak")) App.$("fox-peak").textContent = `Peak Hold: ${foxState.peakDb - 160} dBm · Freq ${App.fmtFreq(App.state.radio.freq10)}`;
          if (App.$("fox-bar")) App.$("fox-bar").style.width = `${Math.min(100, Math.max(4, db - 30))}%`;
        }
      } else if (ev.type === "sat_passes") {
        satCache = ev.data.items || [];
        if (App.state.activeTab === "tool" && activeTool === "satellites") renderSatellitesTool();
      } else if (ev.type === "solar_weather") {
        solarCache = ev.data;
        if (App.state.activeTab === "tool" && activeTool === "solar") renderSolarTool();
      } else if (ev.type === "tile_prefetch") {
        const p = ev.data;
        prefetchStatus = p.finished
          ? `Done! ${p.done}/${p.total} tiles checked (${p.downloaded} new saved)`
          : `Downloading tiles: ${p.done}/${p.total} (${p.downloaded} new)...`;
        if (App.$("om-status")) App.$("om-status").textContent = prefetchStatus;
        if (p.finished) App.toast(`Offline map ready (${p.downloaded} tiles saved)`);
      }
    },
  };
})();
