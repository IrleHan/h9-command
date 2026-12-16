/* H9 Command — Morse CW Studio (RF TX, Audio Preview, Live Mic Goertzel RX, Q-Codes) */
(function () {
  "use strict";

  const Native = window.H9Native || window.Native || null;

  const MORSE_MAP = {
    A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....", I: "..", J: ".---",
    K: "-.-", L: ".-..", M: "--", N: "-.", O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-",
    U: "..-", V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..",
    "0": "-----", "1": ".----", "2": "..---", "3": "...--", "4": "....-", "5": ".....",
    "6": "-....", "7": "--...", "8": "---..", "9": "----.",
    "/": "-..-.", "-": "-....-", ".": ".-.-.-", ",": "--..--", "?": "..--..", "=": "-...-", "+": ".-.-.",
  };

  const REVERSE_MORSE_MAP = Object.keys(MORSE_MAP).reduce((acc, ch) => {
    acc[MORSE_MAP[ch]] = ch;
    return acc;
  }, {});

  const Q_CODES = [
    ["QTH", "Station location / position"],
    ["QRZ", "Who is calling me?"],
    ["QSL", "Acknowledge receipt"],
    ["QRM", "Man-made interference"],
    ["QRN", "Atmospheric noise / static"],
    ["QRT", "Stop transmitting / closing"],
    ["QRP", "Low transmit power (<5W)"],
    ["QRO", "High transmit power"],
    ["QSY", "Change frequency"],
    ["QSO", "Two-way radio contact"],
    ["73", "Best regards"],
    ["88", "Love and kisses"],
  ];

  const NATO_PHONETIC = [
    "Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel",
    "India", "Juliett", "Kilo", "Lima", "Mike", "November", "Oscar", "Papa",
    "Quebec", "Romeo", "Sierra", "Tango", "Uniform", "Victor", "Whiskey",
    "X-ray", "Yankee", "Zulu",
  ];

  const MACROS = ["CQ CQ DE", "73", "QTH", "K"];

  const previewState = {
    running: false,
    timer: null,
    ctx: null,
  };

  const txState = {
    active: false,
    paused: false,
    pct: 0,
    statusText: "Idle",
  };

  const uiDraft = {
    msg: "",
    wpm: 15,
    toneHz: 700,
    rxToneHz: 700,
  };

  const rxState = {
    running: false,
    ctx: null,
    stream: null,
    src: null,
    proc: null,
    mute: null,
    targetHz: 700,
    text: "",
    curSymbols: "",
    wpm: 0,
    ditMs: 80,
    toneOn: false,
    lastEdgeMs: 0,
    nowMs: 0,
    noiseFloor: 1e-5,
    peakEnv: 1e-4,
    smoothEnv: 0,
    charFlushed: true,
    wordSpaced: true,
    sigPct: 0,
    lastUiAt: 0,
  };

  let sessionRegistered = false;

  function $(id) {
    const App = window.H9App;
    if (App && typeof App.$ === "function") return App.$(id);
    return document.getElementById(id);
  }

  function escHtml(s) {
    const App = window.H9App;
    if (App && typeof App.escHtml === "function") return App.escHtml(s);
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toast(msg) {
    const App = window.H9App;
    if (App && typeof App.toast === "function") App.toast(msg);
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function ensureSessionsRegistered() {
    if (sessionRegistered || !window.H9Session || typeof window.H9Session.register !== "function") return;
    sessionRegistered = true;
    window.H9Session.register("morse_rx", stopMicDecoder, { stopOnLeaveTool: true });
    window.H9Session.register("morse_preview", stopPreview, { stopOnLeaveTool: true });
  }

  function encodeDots(text) {
    const clean = String(text || "").toUpperCase();
    return clean
      .split("")
      .map((c) => MORSE_MAP[c] || (c === " " ? "/" : ""))
      .filter(Boolean)
      .join(" ");
  }

  function updateDotsPreview() {
    const msgEl = $("morse-msg");
    const dotsEl = $("morse-dots");
    if (!msgEl || !dotsEl) return;
    uiDraft.msg = msgEl.value;
    dotsEl.textContent = encodeDots(msgEl.value) || "--";
  }

  function updatePreviewButton() {
    const btn = $("morse-btn-preview");
    if (!btn) return;
    btn.textContent = previewState.running ? "STOP PREVIEW" : "PREVIEW";
    btn.classList.toggle("danger", previewState.running);
    btn.classList.toggle("accent", !previewState.running);
  }

  function stopPreview() {
    if (previewState.timer) {
      clearTimeout(previewState.timer);
      previewState.timer = null;
    }
    previewState.running = false;
    if (previewState.ctx) {
      try {
        previewState.ctx.close().catch(() => {});
      } catch (_) {}
      previewState.ctx = null;
    }
    window.H9Session && window.H9Session.release && window.H9Session.release("morse_preview");
    updatePreviewButton();
  }

  function startPreview(text, wpm, freqHz) {
    stopPreview();
    if (!text || !text.trim()) {
      toast("Enter Morse text");
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      toast("WebAudio unsupported");
      return;
    }
    if (rxState.running) stopMicDecoder();
    ensureSessionsRegistered();
    window.H9Session && window.H9Session.acquire && window.H9Session.acquire("morse_preview");

    const ctx = new AudioCtx();
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    previewState.ctx = ctx;
    previewState.running = true;

    const dit = 1.2 / clamp(Number(wpm) || 15, 5, 35);
    const hz = clamp(Number(freqHz) || 700, 450, 1000);
    let t = ctx.currentTime + 0.05;
    const clean = text.toUpperCase();

    for (const ch of clean) {
      if (ch === " " || ch === "\n") {
        t += dit * 4;
        continue;
      }
      const code = MORSE_MAP[ch];
      if (!code) continue;
      for (const sym of code) {
        const dur = sym === "-" ? dit * 3 : dit;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = hz;
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.32, t + 0.005);
        gain.gain.setValueAtTime(0.32, t + Math.max(0.006, dur - 0.005));
        gain.gain.linearRampToValueAtTime(0.001, t + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + dur + 0.01);
        t += dur + dit;
      }
      t += dit * 2;
    }

    updatePreviewButton();
    const totalMs = Math.max(150, Math.round((t - ctx.currentTime) * 1000));
    previewState.timer = setTimeout(() => {
      stopPreview();
    }, totalMs);
  }

  function updateTxUi() {
    const progEl = $("morse-tx-prog");
    const statusEl = $("morse-tx-status");
    const btnTx = $("morse-btn-tx");
    const btnPause = $("morse-btn-pause");
    const btnResume = $("morse-btn-resume");
    const btnStop = $("morse-btn-stop");

    if (progEl) progEl.style.width = `${clamp(txState.pct, 0, 100)}%`;
    if (statusEl) statusEl.textContent = txState.statusText || "Idle";
    if (btnTx) btnTx.disabled = txState.active;
    if (btnPause) btnPause.disabled = !txState.active || txState.paused;
    if (btnResume) btnResume.disabled = !txState.active || !txState.paused;
    if (btnStop) btnStop.disabled = !txState.active && !previewState.running;
  }

  function updateRxUi() {
    const btn = $("morse-rx-toggle");
    const outEl = $("morse-rx-out");
    const wpmEl = $("morse-rx-wpm");
    const sigEl = $("morse-rx-sig");

    if (btn) {
      btn.textContent = rxState.running ? "STOP MIC RX" : "START MIC RX";
      btn.classList.toggle("danger", rxState.running);
      btn.classList.toggle("primary", !rxState.running);
    }
    if (outEl) {
      const display = (rxState.text + (rxState.curSymbols ? ` [${rxState.curSymbols}]` : "")).trim();
      outEl.textContent = display || (rxState.running ? "Listening for CW tone..." : "--");
    }
    if (wpmEl) {
      wpmEl.textContent = rxState.wpm > 0 ? `${rxState.wpm} WPM` : "-- WPM";
    }
    if (sigEl) {
      sigEl.textContent = rxState.running ? `SIG ${rxState.sigPct}%` : "MIC OFF";
      sigEl.className = "badge " + (rxState.toneOn ? "gps-ok" : "");
    }
  }

  function flushCurrentMorseChar() {
    if (!rxState.curSymbols) return;
    const ch = REVERSE_MORSE_MAP[rxState.curSymbols] || "?";
    rxState.text = (rxState.text + ch).slice(-600);
    rxState.curSymbols = "";
    rxState.charFlushed = true;
    rxState.wordSpaced = false;
  }

  function stopMicDecoder() {
    rxState.running = false;
    rxState.toneOn = false;
    rxState.sigPct = 0;

    if (rxState.proc) {
      try {
        rxState.proc.onaudioprocess = null;
        rxState.proc.disconnect();
      } catch (_) {}
      rxState.proc = null;
    }
    if (rxState.mute) {
      try {
        rxState.mute.disconnect();
      } catch (_) {}
      rxState.mute = null;
    }
    if (rxState.src) {
      try {
        rxState.src.disconnect();
      } catch (_) {}
      rxState.src = null;
    }
    if (rxState.stream) {
      try {
        rxState.stream.getTracks().forEach((tr) => tr.stop());
      } catch (_) {}
      rxState.stream = null;
    }
    if (rxState.ctx) {
      try {
        rxState.ctx.close().catch(() => {});
      } catch (_) {}
      rxState.ctx = null;
    }

    window.H9Session && window.H9Session.release && window.H9Session.release("morse_rx");
    updateRxUi();
  }

  async function startMicDecoder() {
    if (rxState.running) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast("Microphone API unavailable");
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      toast("WebAudio unsupported");
      return;
    }

    stopPreview();
    ensureSessionsRegistered();
    window.H9Session && window.H9Session.acquire && window.H9Session.acquire("morse_rx");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      const ctx = new AudioCtx();
      if (ctx.state === "suspended") await ctx.resume().catch(() => {});

      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(1024, 1, 1);
      const mute = ctx.createGain();
      mute.gain.value = 0;

      rxState.stream = stream;
      rxState.ctx = ctx;
      rxState.src = src;
      rxState.proc = proc;
      rxState.mute = mute;
      rxState.running = true;
      rxState.curSymbols = "";
      rxState.toneOn = false;
      rxState.nowMs = 0;
      rxState.lastEdgeMs = 0;
      rxState.noiseFloor = 1e-5;
      rxState.peakEnv = 1e-4;
      rxState.smoothEnv = 0;
      rxState.charFlushed = true;
      rxState.wordSpaced = true;

      const sr = ctx.sampleRate || 48000;
      const winN = 512;
      const stepN = 256;
      const ring = new Float32Array(winN);
      let ringPos = 0;
      let stepCounter = 0;
      const stepMs = (stepN / sr) * 1000;

      const processWindow = () => {
        const hz = clamp(Number(rxState.targetHz) || 700, 300, 1500);
        const omega = (2 * Math.PI * hz) / sr;
        const coeff = 2 * Math.cos(omega);
        let q1 = 0;
        let q2 = 0;
        let totalEnergy = 0;

        for (let i = 0; i < winN; i++) {
          const x = ring[(ringPos + i) % winN];
          totalEnergy += x * x;
          const q0 = coeff * q1 - q2 + x;
          q2 = q1;
          q1 = q0;
        }

        const power = Math.max(0, q1 * q1 + q2 * q2 - q1 * q2 * coeff);
        const toneNorm = power / (winN * winN * 0.25);
        const avgEnergy = totalEnergy / winN;
        const snr = toneNorm / (avgEnergy + 1e-9);
        const env = Math.sqrt(toneNorm);

        rxState.smoothEnv = rxState.smoothEnv * 0.58 + env * 0.42;
        if (!rxState.toneOn) {
          rxState.noiseFloor = Math.max(
            1e-5,
            rxState.noiseFloor * 0.985 + Math.min(rxState.smoothEnv, rxState.noiseFloor * 3) * 0.015
          );
        }
        rxState.peakEnv = Math.max(
          rxState.noiseFloor * 4,
          Math.max(rxState.smoothEnv, rxState.peakEnv * 0.996)
        );

        const threshHigh = Math.max(rxState.noiseFloor * 3.2, rxState.peakEnv * 0.35, 0.0025);
        const threshLow = threshHigh * 0.55;
        const isTone = rxState.toneOn
          ? rxState.smoothEnv > threshLow && snr > 0.1
          : rxState.smoothEnv > threshHigh && snr > 0.22;

        rxState.sigPct = clamp(Math.round((rxState.smoothEnv / Math.max(threshHigh * 1.4, 1e-4)) * 100), 0, 100);
        rxState.nowMs += stepMs;
        const nowMs = rxState.nowMs;
        let changed = false;

        if (!rxState.toneOn && isTone) {
          const gapMs = nowMs - rxState.lastEdgeMs;
          if (rxState.curSymbols && gapMs > rxState.ditMs * 2.2) {
            flushCurrentMorseChar();
            changed = true;
          }
          if (rxState.text && !rxState.wordSpaced && gapMs > rxState.ditMs * 5.2) {
            rxState.text = (rxState.text + " ").slice(-600);
            rxState.wordSpaced = true;
            changed = true;
          }
          rxState.toneOn = true;
          rxState.lastEdgeMs = nowMs;
        } else if (rxState.toneOn && !isTone) {
          const markMs = nowMs - rxState.lastEdgeMs;
          if (markMs >= 18) {
            if (markMs < rxState.ditMs * 2.0) {
              rxState.curSymbols += ".";
              rxState.ditMs = clamp(rxState.ditMs * 0.78 + markMs * 0.22, 32, 240);
            } else {
              rxState.curSymbols += "-";
              rxState.ditMs = clamp(rxState.ditMs * 0.82 + (markMs / 3) * 0.18, 32, 240);
            }
            rxState.wpm = Math.round(1200 / rxState.ditMs);
            rxState.charFlushed = false;
            rxState.wordSpaced = false;
            changed = true;
          }
          rxState.toneOn = false;
          rxState.lastEdgeMs = nowMs;
        } else if (!rxState.toneOn) {
          const idleMs = nowMs - rxState.lastEdgeMs;
          if (rxState.curSymbols && !rxState.charFlushed && idleMs > rxState.ditMs * 2.5) {
            flushCurrentMorseChar();
            changed = true;
          }
          if (rxState.text && !rxState.wordSpaced && idleMs > rxState.ditMs * 5.8) {
            rxState.text = (rxState.text + " ").slice(-600);
            rxState.wordSpaced = true;
            changed = true;
          }
        }

        const wallNow = performance.now();
        if (changed || wallNow - rxState.lastUiAt > 110) {
          rxState.lastUiAt = wallNow;
          updateRxUi();
        }
      };

      proc.onaudioprocess = (ev) => {
        if (!rxState.running) return;
        const ch = ev.inputBuffer.getChannelData(0);
        for (let i = 0; i < ch.length; i++) {
          ring[ringPos] = ch[i];
          ringPos = (ringPos + 1) % winN;
          stepCounter++;
          if (stepCounter >= stepN) {
            stepCounter = 0;
            processWindow();
          }
        }
      };

      src.connect(proc);
      proc.connect(mute);
      mute.connect(ctx.destination);
      updateRxUi();
    } catch (_) {
      stopMicDecoder();
      toast("Mic permission/hardware error");
    }
  }

  function insertMacro(macro) {
    const el = $("morse-msg");
    if (!el) return;
    const App = window.H9App;
    const call = ((App && App.state && App.state.settings && App.state.settings.callsign) || "N0CALL").toUpperCase();
    const snippet = macro === "CQ CQ DE" ? `CQ CQ DE ${call} ` : macro;
    const cur = el.value || "";
    const start = typeof el.selectionStart === "number" ? el.selectionStart : cur.length;
    const end = typeof el.selectionEnd === "number" ? el.selectionEnd : cur.length;
    const before = cur.slice(0, start);
    const after = cur.slice(end);
    const needLead = before.length > 0 && !/\s$/.test(before);
    const needTrail = after.length > 0 && !/^\s/.test(after) && !/\s$/.test(snippet);
    const inserted = (needLead ? " " : "") + snippet + (needTrail ? " " : "");
    el.value = before + inserted + after;
    const caret = before.length + inserted.length;
    try {
      el.setSelectionRange(caret, caret);
    } catch (_) {}
    el.focus();
    updateDotsPreview();
  }

  function render() {
    ensureSessionsRegistered();
    const App = window.H9App;
    const Tools = window.H9Tools;
    const call = escHtml((App && App.state && App.state.settings && App.state.settings.callsign) || "TA2TST");
    const initMsg = uiDraft.msg || `CQ CQ DE ${call} ${call} K`;

    const rfPanelHtml =
      window.H9RfTxPanel && typeof window.H9RfTxPanel.renderHtml === "function"
        ? window.H9RfTxPanel.renderHtml({ title: "RF TX Target" })
        : `<div class="card muted small">RF TX Panel unavailable</div>`;

    const macroButtons = MACROS.map(
      (m) => `<button class="mini-btn" data-morse-macro="${escHtml(m)}" type="button">${escHtml(m)}</button>`
    ).join("");

    const qRows = Q_CODES.map(
      ([code, desc]) =>
        `<div class="list-row"><strong>${escHtml(code)}</strong><span class="muted small">${escHtml(desc)}</span></div>`
    ).join("");

    const natoRows = NATO_PHONETIC.map(
      (word) => `<span class="badge" style="color:var(--text);"><strong>${escHtml(word[0])}</strong> ${escHtml(word)}</span>`
    ).join("");

    const bodyHtml = `
      <div class="card">
        <div class="card-head">
          <span>CW RF Transmit &amp; Audio Preview</span>
          <span class="muted small mono">${call}</span>
        </div>
        <textarea id="morse-msg" class="mono" rows="3" placeholder="Enter CW message...">${escHtml(initMsg)}</textarea>
        <div id="morse-macros" class="row-actions" style="flex-wrap:wrap;">${macroButtons}</div>
        <div class="form-grid">
          <label>Speed (<span id="morse-wpm-lbl">${uiDraft.wpm}</span> WPM)
            <input id="morse-wpm" type="range" min="5" max="35" step="1" value="${uiDraft.wpm}" />
          </label>
          <label>Sidetone (Hz)
            <input id="morse-tone" type="number" min="450" max="1000" step="10" value="${uiDraft.toneHz}" />
          </label>
        </div>
        <div id="morse-dots" class="mono small muted" style="word-break:break-word;"></div>
        <div id="morse-rf-host">${rfPanelHtml}</div>
        <div class="row-actions" style="flex-wrap:wrap;">
          <button id="morse-btn-preview" class="ctrl-btn accent" type="button">PREVIEW</button>
          <button id="morse-btn-tx" class="ctrl-btn primary" style="flex:1;" type="button">TX ON RADIO</button>
        </div>
        <div class="row-actions">
          <button id="morse-btn-pause" class="mini-btn" style="flex:1;" type="button">PAUSE</button>
          <button id="morse-btn-resume" class="mini-btn" style="flex:1;" type="button">RESUME</button>
          <button id="morse-btn-stop" class="mini-btn danger" style="flex:1;" type="button">STOP</button>
        </div>
        <div class="meter-box">
          <div class="meter-track"><div id="morse-tx-prog" class="meter-fill" style="width:${clamp(txState.pct, 0, 100)}%;"></div></div>
          <div id="morse-tx-status" class="mono small muted">${escHtml(txState.statusText)}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <span>Live Mic CW Decoder (RX)</span>
          <div class="row-actions">
            <span id="morse-rx-sig" class="badge">MIC OFF</span>
            <span id="morse-rx-wpm" class="badge">-- WPM</span>
          </div>
        </div>
        <div class="form-grid">
          <label>Target Tone (Hz)
            <input id="morse-rx-tone" type="number" min="300" max="1500" step="10" value="${uiDraft.rxToneHz}" />
          </label>
          <div class="row-actions" style="align-self:end;">
            <button id="morse-rx-toggle" class="ctrl-btn primary" style="flex:1;" type="button">START MIC RX</button>
            <button id="morse-rx-clear" class="ctrl-btn danger" type="button">CLR</button>
          </div>
        </div>
        <div id="morse-rx-out" class="mono" style="min-height:48px; padding:8px; border-radius:8px; background:#06090f; border:1px solid var(--border); color:var(--cyan); word-break:break-word; user-select:text;">--</div>
      </div>

      <div class="card">
        <div class="card-head"><span>Reference: Q-Codes &amp; NATO Phonetic</span></div>
        <div class="list-box compact">${qRows}</div>
        <div style="display:flex; flex-wrap:wrap; gap:4px;">${natoRows}</div>
      </div>
    `;

    if (Tools && typeof Tools.toolShell === "function") {
      Tools.toolShell("Morse CW & Q-Codes", "radio", bodyHtml);
    } else {
      const host = $("tab-tool");
      if (host) host.innerHTML = bodyHtml;
    }

    const rfHost = $("morse-rf-host");
    if (rfHost && window.H9RfTxPanel && typeof window.H9RfTxPanel.mount === "function") {
      window.H9RfTxPanel.mount(rfHost, { title: "RF TX Target" });
    }

    const msgEl = $("morse-msg");
    const wpmEl = $("morse-wpm");
    const wpmLbl = $("morse-wpm-lbl");
    const toneEl = $("morse-tone");
    const rxToneEl = $("morse-rx-tone");

    if (msgEl) msgEl.oninput = updateDotsPreview;
    if (wpmEl) {
      wpmEl.oninput = () => {
        uiDraft.wpm = clamp(Number(wpmEl.value) || 15, 5, 35);
        if (wpmLbl) wpmLbl.textContent = String(uiDraft.wpm);
      };
    }
    if (toneEl) {
      toneEl.onchange = () => {
        uiDraft.toneHz = clamp(Number(toneEl.value) || 700, 450, 1000);
        toneEl.value = String(uiDraft.toneHz);
      };
    }
    if (rxToneEl) {
      rxToneEl.oninput = () => {
        const hz = clamp(Number(rxToneEl.value) || 700, 300, 1500);
        uiDraft.rxToneHz = hz;
        rxState.targetHz = hz;
      };
    }

    const macrosEl = $("morse-macros");
    if (macrosEl) {
      macrosEl.querySelectorAll("[data-morse-macro]").forEach((btn) => {
        btn.addEventListener("click", () => insertMacro(btn.dataset.morseMacro || ""));
      });
    }

    const btnPreview = $("morse-btn-preview");
    if (btnPreview) {
      btnPreview.onclick = () => {
        if (previewState.running) {
          stopPreview();
          return;
        }
        const txt = msgEl ? msgEl.value : "";
        const wpm = wpmEl ? Number(wpmEl.value) : uiDraft.wpm;
        const hz = toneEl ? Number(toneEl.value) : uiDraft.toneHz;
        startPreview(txt, wpm, hz);
      };
    }

    const btnTx = $("morse-btn-tx");
    if (btnTx) {
      btnTx.onclick = () => {
        const text = (msgEl ? msgEl.value : "").trim();
        if (!text) {
          toast("Enter Morse text");
          return;
        }
        if (App && App.state && App.state.transport === "OFFLINE") {
          toast("Connect radio or start Demo first");
          return;
        }
        const rf =
          rfHost && window.H9RfTxPanel && typeof window.H9RfTxPanel.read === "function"
            ? window.H9RfTxPanel.read(rfHost)
            : { freq10: 14550000, txToneRaw: 0xffff, narrow: false, power: 0, allowed: false };
        if (!rf.allowed) {
          toast("TX blocked outside Ham band");
          return;
        }
        const wpm = clamp(Number(wpmEl ? wpmEl.value : uiDraft.wpm) || 15, 5, 35);
        const toneHz = clamp(Number(toneEl ? toneEl.value : uiDraft.toneHz) || 700, 450, 1000);

        stopPreview();
        if (rxState.running) stopMicDecoder();

        if (!Native || typeof Native.startMorseRfTx !== "function") {
          toast("Native Morse RF TX bridge unavailable");
          return;
        }

        window.H9Session && window.H9Session.acquire && window.H9Session.acquire("digital_tx");
        const ok = Native.startMorseRfTx(rf.freq10, rf.txToneRaw, rf.narrow, rf.power, text, wpm, toneHz);
        if (ok === false) {
          window.H9Session && window.H9Session.release && window.H9Session.release("digital_tx");
          txState.active = false;
          txState.paused = false;
          txState.statusText = "TX rejected (busy, offline, or blocked)";
          updateTxUi();
          toast("Morse RF TX rejected");
        } else {
          txState.active = true;
          txState.paused = false;
          txState.pct = 0;
          const mhzStr = App && typeof App.fmtFreq === "function" ? App.fmtFreq(rf.freq10) : (rf.freq10 / 100000).toFixed(5);
          txState.statusText = `TX starting on ${mhzStr} MHz @ ${wpm} WPM`;
          updateTxUi();
        }
      };
    }

    const btnPause = $("morse-btn-pause");
    if (btnPause) {
      btnPause.onclick = () => {
        if (Native && typeof Native.pauseDigitalTx === "function") {
          Native.pauseDigitalTx();
        }
      };
    }

    const btnResume = $("morse-btn-resume");
    if (btnResume) {
      btnResume.onclick = () => {
        if (Native && typeof Native.resumeDigitalTx === "function") {
          Native.resumeDigitalTx();
        }
      };
    }

    const btnStop = $("morse-btn-stop");
    if (btnStop) {
      btnStop.onclick = () => {
        stopPreview();
        if (Native && typeof Native.stopDigitalTx === "function") {
          Native.stopDigitalTx();
        }
        window.H9Session && window.H9Session.release && window.H9Session.release("digital_tx");
        if (txState.active) {
          txState.active = false;
          txState.paused = false;
          txState.statusText = "Stopped";
          updateTxUi();
        }
      };
    }

    const btnRxToggle = $("morse-rx-toggle");
    if (btnRxToggle) {
      btnRxToggle.onclick = () => {
        if (rxState.running) stopMicDecoder();
        else {
          rxState.targetHz = clamp(Number(rxToneEl ? rxToneEl.value : uiDraft.rxToneHz) || 700, 300, 1500);
          startMicDecoder();
        }
      };
    }

    const btnRxClear = $("morse-rx-clear");
    if (btnRxClear) {
      btnRxClear.onclick = () => {
        rxState.text = "";
        rxState.curSymbols = "";
        rxState.wpm = 0;
        rxState.charFlushed = true;
        rxState.wordSpaced = true;
        updateRxUi();
      };
    }

    updateDotsPreview();
    updatePreviewButton();
    updateTxUi();
    updateRxUi();
  }

  function onDigitalTxEvent(rawEv) {
    const ev = rawEv && rawEv.data && !rawEv.kind ? rawEv.data : rawEv;
    if (!ev || ev.kind !== "morse") return;

    const st = String(ev.state || ev.status || "").toLowerCase();
    let pct = txState.pct;

    if (typeof ev.progress === "number" && Number.isFinite(ev.progress)) {
      pct = ev.progress > 0 && ev.progress <= 1 && ev.percent == null && ev.pct == null && ev.total == null
        ? Math.round(ev.progress * 100)
        : Math.round(ev.progress);
    } else if (typeof ev.percent === "number" && Number.isFinite(ev.percent)) {
      pct = Math.round(ev.percent);
    } else if (typeof ev.pct === "number" && Number.isFinite(ev.pct)) {
      pct = Math.round(ev.pct);
    } else {
      const done = Number(ev.sentChars ?? ev.sent ?? ev.done ?? ev.charIndex);
      const total = Number(ev.totalChars ?? ev.total ?? ev.length);
      if (Number.isFinite(done) && Number.isFinite(total) && total > 0) {
        pct = Math.round((done / total) * 100);
      }
    }

    if (st === "done" || st === "completed" || st === "finished" || ev.finished === true) {
      txState.active = false;
      txState.paused = false;
      pct = 100;
      txState.statusText = ev.message || ev.msg || "Morse TX complete";
    } else if (st === "stopped" || st === "cancelled" || st === "canceled" || st === "aborted" || st === "idle") {
      txState.active = false;
      txState.paused = false;
      txState.statusText = ev.message || ev.msg || "TX stopped";
    } else if (st === "error" || st === "failed") {
      txState.active = false;
      txState.paused = false;
      txState.statusText = ev.error || ev.message || ev.msg || "TX error";
    } else if (st === "paused") {
      txState.active = true;
      txState.paused = true;
      txState.statusText = ev.message || ev.msg || `Paused (${clamp(pct, 0, 100)}%)`;
    } else {
      txState.active = true;
      txState.paused = false;
      txState.statusText = ev.message || ev.msg || `Transmitting CW... ${clamp(pct, 0, 100)}%`;
    }

    txState.pct = clamp(pct, 0, 100);
    updateTxUi();
  }

  function stopAll() {
    stopPreview();
    stopMicDecoder();
  }

  window.H9MorseStudio = {
    render,
    onDigitalTxEvent,
    stopPreview,
    stopMicDecoder,
    stopAll,
  };
})();
