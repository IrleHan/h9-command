/* H9 Command — Reusable RF Transmit Parameter Panel */
(function () {
  "use strict";

  const Native = window.H9Native || window.Native || null;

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

  function escHtml(s) {
    const App = window.H9App;
    if (App && typeof App.escHtml === "function") return App.escHtml(s);
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function ctcssTenthsToBcd(t) {
    const App = window.H9App;
    if (App && typeof App.ctcssTenthsToBcd === "function") return App.ctcssTenthsToBcd(t);
    return (
      ((Math.floor(t / 1000) % 10) << 12) |
      ((Math.floor(t / 100) % 10) << 8) |
      ((Math.floor(t / 10) % 10) << 4) |
      (t % 10)
    );
  }

  function formatRfTone(raw) {
    const App = window.H9App;
    if (App && typeof App.formatRfTone === "function") return App.formatRfTone(raw);
    const t = Number(raw) & 0xffff;
    if (!t || t === 0xffff) return "OFF";
    if (t & 0x8000) {
      const inv = t & 0x4000 ? "I" : "N";
      return `D${(t >> 8) & 7}${(t >> 4) & 7}${t & 7}${inv}`;
    }
    const n3 = (t >> 12) & 0xf;
    const n2 = (t >> 8) & 0xf;
    const n1 = (t >> 4) & 0xf;
    const n0 = t & 0xf;
    if (n3 > 9 || n2 > 9 || n1 > 9 || n0 > 9) return "OFF";
    const tenths = n3 * 1000 + n2 * 100 + n1 * 10 + n0;
    return tenths ? `${(tenths / 10).toFixed(1)} Hz` : "OFF";
  }

  function fillToneSelect(sel) {
    if (!sel) return;
    const App = window.H9App;
    if (App && typeof App.populateToneSelect === "function") {
      App.populateToneSelect(sel);
      return;
    }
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
      const v = 0xc000 | c;
      html += `<option value="${v}">${formatRfTone(v)}</option>`;
    });
    sel.innerHTML = html;
  }

  function applyToneValue(sel, raw) {
    if (!sel) return;
    const App = window.H9App;
    if (App && typeof App.setSelectToneValue === "function") {
      App.setSelectToneValue(sel, raw);
      return;
    }
    const v = String(raw == null || raw === 0 ? 0xffff : Number(raw) & 0xffff);
    if (![...sel.options].some((o) => o.value === v)) {
      const opt = document.createElement("option");
      opt.value = v;
      opt.textContent = formatRfTone(Number(v));
      sel.appendChild(opt);
    }
    sel.value = v;
  }

  function getRadioDefaults() {
    const App = window.H9App;
    const rf = (App && App.state && App.state.rfCfg) || {};
    let freq10 = 14550000;
    if (App && typeof App.effectiveTxFreq10 === "function") {
      freq10 = Number(App.effectiveTxFreq10()) || freq10;
    } else if (App && App.state && App.state.radio && App.state.radio.freq10) {
      freq10 = Number(App.state.radio.freq10) || freq10;
    }
    return {
      freq10,
      power: Math.max(0, Math.min(2, Number(rf.power) || 0)),
      narrow: Boolean(rf.narrow),
      txToneRaw: rf.txToneRaw == null ? 0xffff : Number(rf.txToneRaw) & 0xffff,
    };
  }

  function checkBandAllowed(freq10) {
    if (!Number.isFinite(freq10) || freq10 <= 0) return false;
    if (Native && typeof Native.isTxBandAllowed === "function") {
      try {
        return Boolean(Native.isTxBandAllowed(freq10));
      } catch (_) {}
    }
    const App = window.H9App;
    if (App && typeof App.isTxSafe === "function") {
      return Boolean(App.isTxSafe(freq10));
    }
    const r2 = App && App.state && App.state.settings && App.state.settings.txRegion === "r2";
    const max2m = r2 ? 14800000 : 14600000;
    return (freq10 >= 14400000 && freq10 <= max2m) || (freq10 >= 43000000 && freq10 <= 44000000);
  }

  function q(container, key) {
    return container ? container.querySelector(`[data-rf="${key}"]`) : null;
  }

  function updateBandBadge(container) {
    if (!container) return false;
    const freqEl = q(container, "freq");
    const badgeEl = q(container, "band-msg");
    const mhz = Number(freqEl ? freqEl.value : 0);
    const freq10 = Number.isFinite(mhz) && mhz > 0 ? Math.round(mhz * 100000) : 0;
    const allowed = checkBandAllowed(freq10);
    if (badgeEl) {
      if (freq10 <= 0) {
        badgeEl.textContent = "INVALID FREQ";
        badgeEl.className = "badge gps-wait";
      } else if (allowed) {
        badgeEl.textContent = "HAM TX OK";
        badgeEl.className = "badge gps-ok";
      } else {
        badgeEl.textContent = "TX BLOCKED (RX ONLY)";
        badgeEl.className = "badge tx-badge";
      }
    }
    return allowed;
  }

  function renderHtml(opts) {
    const o = opts || {};
    const def = getRadioDefaults();
    const freq10 = Number.isFinite(Number(o.freq10))
      ? Number(o.freq10)
      : Number.isFinite(Number(o.freqMhz))
        ? Math.round(Number(o.freqMhz) * 100000)
        : def.freq10;
    const power = o.power != null ? Math.max(0, Math.min(2, Number(o.power) || 0)) : def.power;
    const narrow = o.narrow != null ? Boolean(o.narrow) : def.narrow;
    const title = escHtml(o.title || "RF Transmit Parameters");
    const allowed = checkBandAllowed(freq10);
    const badgeClass = allowed ? "badge gps-ok" : "badge tx-badge";
    const badgeText = allowed ? "HAM TX OK" : "TX BLOCKED (RX ONLY)";

    return `
      <div class="card" data-rf="panel">
        <div class="card-head">
          <span>${title}</span>
          <div class="row-actions">
            <span class="${badgeClass}" data-rf="band-msg">${badgeText}</span>
            <button class="mini-btn accent" data-rf="sync" type="button">SYNC VFO</button>
          </div>
        </div>
        <div class="form-grid">
          <label>TX Freq (MHz)
            <input data-rf="freq" type="number" step="0.005" min="18" max="600" value="${(freq10 / 100000).toFixed(5)}" />
          </label>
          <label>TX Tone
            <select data-rf="tone"></select>
          </label>
          <label>Power
            <select data-rf="power">
              <option value="0"${power === 0 ? " selected" : ""}>LOW</option>
              <option value="1"${power === 1 ? " selected" : ""}>MID</option>
              <option value="2"${power === 2 ? " selected" : ""}>HIGH</option>
            </select>
          </label>
          <label>Bandwidth
            <select data-rf="bw">
              <option value="0"${!narrow ? " selected" : ""}>WIDE (25k)</option>
              <option value="1"${narrow ? " selected" : ""}>NARROW (12.5k)</option>
            </select>
          </label>
        </div>
      </div>
    `;
  }

  function read(container) {
    if (!container) {
      return { freq10: 0, freqMhz: 0, power: 0, narrow: false, txToneRaw: 0xffff, allowed: false };
    }
    const freqEl = q(container, "freq");
    const pwrEl = q(container, "power");
    const bwEl = q(container, "bw");
    const toneEl = q(container, "tone");

    const rawMhz = Number(freqEl ? freqEl.value : 0);
    const freqMhz = Number.isFinite(rawMhz) && rawMhz > 0 ? rawMhz : 0;
    const freq10 = freqMhz > 0 ? Math.round(freqMhz * 100000) : 0;
    const power = pwrEl ? Math.max(0, Math.min(2, Number(pwrEl.value) || 0)) : 0;
    const narrow = bwEl ? Number(bwEl.value) === 1 : false;
    const toneVal = toneEl ? Number(toneEl.value) : 0xffff;
    const txToneRaw = Number.isFinite(toneVal) ? toneVal & 0xffff : 0xffff;
    const allowed = checkBandAllowed(freq10);

    return { freq10, freqMhz, power, narrow, txToneRaw, allowed };
  }

  function syncFromRadio(container) {
    if (!container) return read(container);
    const def = getRadioDefaults();
    const freqEl = q(container, "freq");
    const pwrEl = q(container, "power");
    const bwEl = q(container, "bw");
    const toneEl = q(container, "tone");

    if (freqEl) freqEl.value = (def.freq10 / 100000).toFixed(5);
    if (pwrEl) pwrEl.value = String(def.power);
    if (bwEl) bwEl.value = def.narrow ? "1" : "0";
    if (toneEl) applyToneValue(toneEl, def.txToneRaw);
    updateBandBadge(container);
    return read(container);
  }

  function mount(container, opts) {
    if (!container) return read(container);
    const o = opts || {};
    if (!q(container, "freq")) {
      container.innerHTML = renderHtml(o);
    }

    const toneEl = q(container, "tone");
    fillToneSelect(toneEl);

    const def = getRadioDefaults();
    const initFreq10 = Number.isFinite(Number(o.freq10))
      ? Number(o.freq10)
      : Number.isFinite(Number(o.freqMhz))
        ? Math.round(Number(o.freqMhz) * 100000)
        : def.freq10;
    const initPower = o.power != null ? Math.max(0, Math.min(2, Number(o.power) || 0)) : def.power;
    const initNarrow = o.narrow != null ? Boolean(o.narrow) : def.narrow;
    const initTone = o.txToneRaw != null ? Number(o.txToneRaw) & 0xffff : def.txToneRaw;

    const freqEl = q(container, "freq");
    const pwrEl = q(container, "power");
    const bwEl = q(container, "bw");
    const syncBtn = q(container, "sync");

    if (freqEl) freqEl.value = (initFreq10 / 100000).toFixed(5);
    if (pwrEl) pwrEl.value = String(initPower);
    if (bwEl) bwEl.value = initNarrow ? "1" : "0";
    if (toneEl) applyToneValue(toneEl, initTone);

    const emitChange = () => {
      updateBandBadge(container);
      if (typeof o.onChange === "function") {
        o.onChange(read(container));
      }
    };

    if (freqEl) {
      freqEl.oninput = emitChange;
      freqEl.onchange = emitChange;
    }
    if (pwrEl) pwrEl.onchange = emitChange;
    if (bwEl) bwEl.onchange = emitChange;
    if (toneEl) toneEl.onchange = emitChange;
    if (syncBtn) {
      syncBtn.onclick = () => {
        const snap = syncFromRadio(container);
        const App = window.H9App;
        if (App && typeof App.toast === "function" && typeof App.fmtFreq === "function") {
          App.toast(`Synced VFO TX: ${App.fmtFreq(snap.freq10)} MHz`);
        }
        if (typeof o.onChange === "function") {
          o.onChange(snap);
        }
      };
    }

    updateBandBadge(container);
    return read(container);
  }

  window.H9RfTxPanel = {
    renderHtml,
    mount,
    read,
    syncFromRadio,
  };
})();
