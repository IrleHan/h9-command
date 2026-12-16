/* H9 Command — SSTV RF TX & PNG Save Module */
(function () {
  "use strict";

  const Native = window.H9Native || null;

  function el(id) {
    return document.getElementById(id);
  }

  function setStatus(text) {
    const s = el("sstv-rf-status");
    if (s) s.textContent = text;
  }

  function setProgress(pct) {
    const p = el("sstv-rf-prog");
    if (!p) return;
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    p.style.width = `${clamped.toFixed(1)}%`;
  }

  function notify(msg) {
    setStatus(msg);
    if (window.H9App && typeof window.H9App.toast === "function") {
      window.H9App.toast(msg);
    }
  }

  function modeDims(mode) {
    const m = String(mode || "robot36").toLowerCase().trim();
    if (m === "pd120") return { w: 640, h: 496 };
    if (m === "martin1") return { w: 320, h: 256 };
    return { w: 320, h: 240 };
  }

  function uint8ToBase64(bytes) {
    const CHUNK = 8192;
    const parts = [];
    for (let i = 0; i < bytes.length; i += CHUNK) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
    }
    return btoa(parts.join(""));
  }

  function extractRgbBytes(canvas, w, h) {
    let srcCanvas = canvas;
    if (canvas.width !== w || canvas.height !== h) {
      const tmp = document.createElement("canvas");
      tmp.width = w;
      tmp.height = h;
      const tctx = tmp.getContext("2d");
      if (!tctx) return null;
      tctx.fillStyle = "#04070b";
      tctx.fillRect(0, 0, w, h);
      tctx.drawImage(canvas, 0, 0, w, h);
      srcCanvas = tmp;
    }
    const ctx = srcCanvas.getContext("2d");
    if (!ctx) return null;
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const pxCount = w * h;
    const rgb = new Uint8Array(pxCount * 3);
    for (let p = 0, i = 0, j = 0; p < pxCount; p++, i += 4, j += 3) {
      rgb[j] = rgba[i];
      rgb[j + 1] = rgba[i + 1];
      rgb[j + 2] = rgba[i + 2];
    }
    return rgb;
  }

  function readRfConfig(panel, host) {
    let raw = null;
    if (panel) {
      if (typeof panel.getConfig === "function") raw = panel.getConfig();
      else if (typeof panel.getRf === "function") raw = panel.getRf();
      else if (typeof panel.getValues === "function") raw = panel.getValues();
      else if (typeof panel.read === "function") raw = panel.read();
      else if (typeof panel.get === "function") raw = panel.get();
      else if (panel.freq10 != null) raw = panel;
    }
    if (!raw && window.H9RfTxPanel) {
      if (typeof window.H9RfTxPanel.read === "function") raw = window.H9RfTxPanel.read(host);
      else if (typeof window.H9RfTxPanel.getConfig === "function") raw = window.H9RfTxPanel.getConfig(host);
    }

    const App = window.H9App;
    const appRf = (App && App.state && App.state.rfCfg) || {};
    const fallbackFreq10 = App && typeof App.effectiveTxFreq10 === "function"
      ? App.effectiveTxFreq10()
      : (App && App.state && App.state.radio ? App.state.radio.freq10 : 14580000);

    const freq10 = Number(raw && raw.freq10 != null ? raw.freq10 : fallbackFreq10) || 14580000;
    const txToneRaw = raw && raw.txToneRaw != null
      ? Number(raw.txToneRaw)
      : (appRf.txToneRaw != null ? Number(appRf.txToneRaw) : 0xFFFF);
    const narrow = raw && raw.narrow != null ? Boolean(raw.narrow) : Boolean(appRf.narrow);
    const power = raw && raw.power != null
      ? Number(raw.power)
      : (appRf.power != null ? Number(appRf.power) : 0);
    const allowed = raw && raw.allowed !== undefined
      ? Boolean(raw.allowed)
      : (App && typeof App.isTxSafe === "function" ? App.isTxSafe(freq10) : true);
    const reason = (raw && (raw.reason || raw.error)) || "TX blocked outside Ham band";

    return { freq10, txToneRaw, narrow, power, allowed, reason };
  }

  function saveCanvasPng(canvas, prefix) {
    if (!canvas || typeof canvas.toDataURL !== "function") {
      notify("Canvas unavailable");
      return;
    }
    const dataUrl = canvas.toDataURL("image/png");
    const fileName = prefix + Date.now() + ".png";
    const b64 = dataUrl.replace(/^data:image\/png;base64,/, "");

    if (Native && typeof Native.saveMediaFile === "function") {
      const res = Native.saveMediaFile(fileName, "image/png", b64);
      notify(res === false ? "Save PNG failed" : `Saved ${fileName}`);
      return;
    }

    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    notify(`Downloaded ${fileName}`);
  }

  function renderCardHtml() {
    return `
      <div class="card">
        <div class="card-head">
          <span>SSTV RF TX &amp; Save</span>
          <span class="badge">RF ADPCM</span>
        </div>
        <div id="sstv-rf-panel-host"></div>
        <div class="row-actions">
          <button id="sstv-rf-tx-btn" class="ctrl-btn primary" style="flex:1;" type="button">TX ON RADIO</button>
          <button id="sstv-rf-stop-btn" class="ctrl-btn danger" type="button">STOP TX</button>
        </div>
        <div class="row-actions">
          <button id="sstv-rf-pause-btn" class="mini-btn" style="flex:1;" type="button">PAUSE</button>
          <button id="sstv-rf-resume-btn" class="mini-btn" style="flex:1;" type="button">RESUME</button>
        </div>
        <div class="meter-track"><div id="sstv-rf-prog" class="meter-fill" style="width:0%;"></div></div>
        <div id="sstv-rf-status" class="mono small muted">RF TX idle</div>
        <div class="row-actions">
          <button id="sstv-save-tx-btn" class="ctrl-btn accent" style="flex:1;" type="button">SAVE TX PNG</button>
          <button id="sstv-save-rx-btn" class="ctrl-btn accent" style="flex:1;" type="button">SAVE RX PNG</button>
        </div>
      </div>
    `;
  }

  function bind(getTxCanvas, getMode, getRxCanvas) {
    const host = el("sstv-rf-panel-host");
    let panel = null;
    if (host && window.H9RfTxPanel) {
      const defFreq10 = window.H9App && typeof window.H9App.effectiveTxFreq10 === "function"
        ? window.H9App.effectiveTxFreq10()
        : 14580000;
      if (typeof window.H9RfTxPanel.mount === "function") {
        panel = window.H9RfTxPanel.mount(host, {
          idPrefix: "sstv-rf",
          defaultFreq10: defFreq10,
        });
      } else if (typeof window.H9RfTxPanel.render === "function") {
        panel = window.H9RfTxPanel.render(host, {
          idPrefix: "sstv-rf",
          defaultFreq10: defFreq10,
        });
      }
    }

    const txBtn = el("sstv-rf-tx-btn");
    if (txBtn) {
      txBtn.onclick = () => {
        const txCanvas = typeof getTxCanvas === "function" ? getTxCanvas() : el("cv-sstv-tx");
        if (!txCanvas || typeof txCanvas.getContext !== "function") {
          notify("SSTV TX canvas unavailable");
          return;
        }
        const modeRaw = typeof getMode === "function"
          ? getMode()
          : (el("sstv-mode") ? el("sstv-mode").value : "robot36");
        const mode = String(modeRaw || "robot36").toLowerCase().trim();
        const { w, h } = modeDims(mode);
        const rf = readRfConfig(panel, host);
        if (!rf.allowed) {
          notify(rf.reason || "TX blocked outside Ham band");
          return;
        }
        if (!Native || typeof Native.startSstvRfTx !== "function") {
          notify("Native RF SSTV TX unavailable");
          return;
        }

        const rgb = extractRgbBytes(txCanvas, w, h);
        if (!rgb) {
          notify("Failed to read TX canvas pixels");
          return;
        }
        const b64 = uint8ToBase64(rgb);
        window.H9Session && window.H9Session.acquire && window.H9Session.acquire("digital_tx");
        const ok = Native.startSstvRfTx(
          rf.freq10,
          rf.txToneRaw,
          rf.narrow,
          rf.power,
          mode,
          w,
          h,
          b64
        );
        if (ok === false) {
          window.H9Session && window.H9Session.release && window.H9Session.release("digital_tx");
          notify("RF TX blocked or radio offline");
        } else {
          setProgress(0);
          setStatus(`Starting ${mode.toUpperCase()} (${w}x${h}) RF TX...`);
        }
      };
    }

    const pauseBtn = el("sstv-rf-pause-btn");
    if (pauseBtn) {
      pauseBtn.onclick = () => {
        if (!Native || typeof Native.pauseDigitalTx !== "function") {
          notify("Native pauseDigitalTx unavailable");
          return;
        }
        const res = Native.pauseDigitalTx();
        setStatus(res === false ? "No active RF TX to pause" : "RF TX paused");
      };
    }

    const resumeBtn = el("sstv-rf-resume-btn");
    if (resumeBtn) {
      resumeBtn.onclick = () => {
        if (!Native || typeof Native.resumeDigitalTx !== "function") {
          notify("Native resumeDigitalTx unavailable");
          return;
        }
        const res = Native.resumeDigitalTx();
        setStatus(res === false ? "No paused RF TX to resume" : "RF TX resumed");
      };
    }

    const stopBtn = el("sstv-rf-stop-btn");
    if (stopBtn) {
      stopBtn.onclick = () => {
        if (!Native || typeof Native.stopDigitalTx !== "function") {
          notify("Native stopDigitalTx unavailable");
          return;
        }
        Native.stopDigitalTx();
        window.H9Session && window.H9Session.release && window.H9Session.release("digital_tx");
        setStatus("RF TX stopped");
      };
    }

    const saveTxBtn = el("sstv-save-tx-btn");
    if (saveTxBtn) {
      saveTxBtn.onclick = () => {
        const txCanvas = typeof getTxCanvas === "function" ? getTxCanvas() : el("cv-sstv-tx");
        saveCanvasPng(txCanvas, "h9_sstv_tx_");
      };
    }

    const saveRxBtn = el("sstv-save-rx-btn");
    if (saveRxBtn) {
      saveRxBtn.onclick = () => {
        const rxCanvas = typeof getRxCanvas === "function" ? getRxCanvas() : el("cv-sstv-rx");
        saveCanvasPng(rxCanvas, "h9_sstv_rx_");
      };
    }
  }

  function onDigitalTxEvent(ev) {
    if (!ev || ev.kind !== "sstv") return;

    let pct = null;
    if (typeof ev.pct === "number") {
      pct = ev.pct;
    } else if (typeof ev.percent === "number") {
      pct = ev.percent;
    } else if (typeof ev.progress === "number") {
      if (typeof ev.total === "number" && ev.total > 0) {
        pct = (ev.progress / ev.total) * 100;
      } else if (ev.progress > 0 && ev.progress <= 1) {
        pct = ev.progress * 100;
      } else {
        pct = ev.progress;
      }
    } else if (typeof ev.done === "number" && typeof ev.total === "number" && ev.total > 0) {
      pct = (ev.done / ev.total) * 100;
    } else if (typeof ev.line === "number" && typeof ev.totalLines === "number" && ev.totalLines > 0) {
      pct = (ev.line / ev.totalLines) * 100;
    }

    if (pct !== null && Number.isFinite(pct)) {
      setProgress(pct);
    }

    let txt = ev.message || ev.status || ev.text || "";
    if (!txt && ev.error) txt = `Error: ${ev.error}`;
    if (!txt && ev.state) txt = String(ev.state).toUpperCase();
    if (!txt && pct !== null && Number.isFinite(pct)) {
      txt = `RF TX ${Math.round(Math.max(0, Math.min(100, pct)))}%`;
    } else if (txt && pct !== null && Number.isFinite(pct) && ev.state && txt === ev.state) {
      txt = `${txt.toUpperCase()} ${Math.round(Math.max(0, Math.min(100, pct)))}%`;
    }
    if (txt) {
      setStatus(txt);
    }
  }

  window.H9SstvRfTx = {
    modeDims,
    renderCardHtml,
    bind,
    onDigitalTxEvent,
  };
})();
