/* H9 Command v1.7.0 — Spectrum Pro Enhancements (Avg Trace, Dual Markers, Span Zoom/Pan) */
(function () {
  "use strict";

  const RX_MIN_10 = 1800000;  // 18.00000 MHz
  const RX_MAX_10 = 60000000; // 600.00000 MHz
  const MIN_STEP_10 = 100;    // 1.0 kHz per bin
  const DB_OFFSET = 160;      // raw bin value - 160 = dBm

  const state = {
    alpha: 0.28,
    showAvg: true,
    avg: [],
    markers: { a: null, b: null },
  };

  function defaultFmtFreq(f10) {
    const n = Math.max(0, Math.round(Number(f10) || 0));
    const mhz = Math.floor(n / 100000);
    const rem = String(Math.floor(n % 100000)).padStart(5, "0");
    return `${mhz}.${rem}`;
  }

  function clampRx(f10) {
    const v = Math.round(Number(f10) || 14400000);
    return Math.max(RX_MIN_10, Math.min(RX_MAX_10, v));
  }

  function resetAvg() {
    state.avg = [];
  }

  function updateAvg(curBins) {
    if (!Array.isArray(curBins) || curBins.length === 0) {
      return state.avg;
    }
    const n = curBins.length;
    const a = Math.max(0.01, Math.min(1, Number(state.alpha) || 0.28));
    if (state.avg.length !== n) {
      state.avg = new Array(n);
      for (let i = 0; i < n; i++) {
        state.avg[i] = Number(curBins[i]) || 30;
      }
      return state.avg;
    }
    for (let i = 0; i < n; i++) {
      const v = Number(curBins[i]);
      if (Number.isFinite(v)) {
        state.avg[i] = a * v + (1 - a) * state.avg[i];
      }
    }
    return state.avg;
  }

  function normSlot(slot) {
    const s = String(slot || "").toLowerCase();
    return s === "b" || s === "m2" || s === "2" ? "b" : "a";
  }

  function normIdx(idx) {
    if (idx === null || idx === undefined || idx === "") return null;
    const n = Number(idx);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.round(n));
  }

  function setMarker(slot, idx) {
    const key = normSlot(slot);
    state.markers[key] = normIdx(idx);
    return state.markers[key];
  }

  function toggleMarker(slot, idx) {
    const key = normSlot(slot);
    const next = normIdx(idx);
    if (next === null || state.markers[key] === next) {
      state.markers[key] = null;
    } else {
      state.markers[key] = next;
    }
    return state.markers[key];
  }

  function clearMarkers() {
    state.markers.a = null;
    state.markers.b = null;
  }

  function resolveBinsCount(stateSpec) {
    if (!stateSpec) return 120;
    if (Array.isArray(stateSpec.cur) && stateSpec.cur.length > 0) return stateSpec.cur.length;
    return Math.max(24, Math.round(Number(stateSpec.bins) || 120));
  }

  function markerMetrics(stateSpec, slot) {
    if (!stateSpec) return null;
    const rawIdx = state.markers[normSlot(slot)];
    if (rawIdx === null || rawIdx === undefined) return null;
    const n = resolveBinsCount(stateSpec);
    if (n <= 0) return null;
    const idx = Math.min(n - 1, Math.max(0, rawIdx));
    const start10 = Number(stateSpec.start10) || 14440000;
    const step10 = Number(stateSpec.step10) || 6666;
    const freq10 = Math.round(start10 + idx * step10);
    const rawVal = Array.isArray(stateSpec.cur) && stateSpec.cur[idx] !== undefined
      ? Number(stateSpec.cur[idx])
      : 30;
    const dbm = rawVal - DB_OFFSET;
    return { idx, freq10, rawVal, dbm };
  }

  function fmtDbm(dbm) {
    return Number.isInteger(dbm) ? String(dbm) : dbm.toFixed(1);
  }

  function getReadoutText(stateSpec, fmtFreq) {
    const fmt = typeof fmtFreq === "function" ? fmtFreq : defaultFmtFreq;
    const m1 = markerMetrics(stateSpec, "a");
    const m2 = markerMetrics(stateSpec, "b");
    if (!m1 && !m2) return "";

    const parts = [];
    if (m1) parts.push(`M1 ${fmt(m1.freq10)} (${fmtDbm(m1.dbm)}dBm)`);
    if (m2) parts.push(`M2 ${fmt(m2.freq10)} (${fmtDbm(m2.dbm)}dBm)`);
    if (m1 && m2) {
      const dfKhz = (m2.freq10 - m1.freq10) / 100;
      const dDb = m2.dbm - m1.dbm;
      const dfStr = `${dfKhz >= 0 ? "+" : ""}${dfKhz.toFixed(1)}`;
      const dDbStr = `${dDb >= 0 ? "+" : ""}${fmtDbm(dDb)}`;
      parts.push(`Δf ${dfStr} kHz / ${dDbStr} dB`);
    }
    return parts.join(" · ");
  }

  function zoomSpan(stateSpec, factor) {
    if (!stateSpec) return null;
    const f = Number(factor);
    if (!Number.isFinite(f) || f <= 0) return null;

    const bins = Math.max(24, Math.round(Number(stateSpec.bins) || resolveBinsCount(stateSpec)));
    const oldStart = Number(stateSpec.start10) || 14440000;
    const oldStep = Math.max(MIN_STEP_10, Number(stateSpec.step10) || 6666);
    const oldSpan = (bins - 1) * oldStep;
    const center = oldStart + oldSpan / 2;

    const maxStep = Math.floor((RX_MAX_10 - RX_MIN_10) / Math.max(1, bins - 1));
    const targetSpan = oldSpan * f;
    const newStep = Math.max(
      MIN_STEP_10,
      Math.min(maxStep, Math.round(targetSpan / Math.max(1, bins - 1)))
    );
    const newSpan = (bins - 1) * newStep;

    let newStart = clampRx(center - newSpan / 2);
    if (newStart + newSpan > RX_MAX_10) {
      newStart = clampRx(RX_MAX_10 - newSpan);
    }

    stateSpec.start10 = newStart;
    stateSpec.step10 = newStep;
    resetAvg();

    return {
      start10: newStart,
      end10: newStart + newSpan,
      step10: newStep,
      bins,
    };
  }

  function panSpan(stateSpec, dir, clampFn) {
    if (!stateSpec) return null;
    const clamp = typeof clampFn === "function" ? clampFn : clampRx;
    const d = Number(dir) || 0;
    const bins = Math.max(24, Math.round(Number(stateSpec.bins) || resolveBinsCount(stateSpec)));
    const oldStart = Number(stateSpec.start10) || 14440000;
    const step10 = Math.max(MIN_STEP_10, Number(stateSpec.step10) || 6666);
    const span = (bins - 1) * step10;

    const delta = Math.round(span * 0.25 * d);
    let newStart = clamp(oldStart + delta);
    if (newStart + span > RX_MAX_10) {
      newStart = clamp(RX_MAX_10 - span);
    }

    if (newStart !== oldStart) {
      stateSpec.start10 = newStart;
      resetAvg();
    }

    return {
      start10: newStart,
      end10: newStart + span,
      step10,
      bins,
    };
  }

  function drawRoundedPill(ctx, x, y, w, h, r, bg, border) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
    ctx.fillStyle = bg;
    ctx.fill();
    if (border) {
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  function drawOverlay(ctx, W, H, stateSpec, toY, fmtFreq) {
    if (!ctx || !stateSpec || !W || !H) return;
    const n = Array.isArray(stateSpec.cur) ? stateSpec.cur.length : 0;
    if (n < 2) return;

    const minDb = 30;
    const maxDb = 125;
    const yOf = typeof toY === "function"
      ? toY
      : (db) => H - 18 - ((Math.max(minDb, Math.min(maxDb, db)) - minDb) / (maxDb - minDb)) * (H - 26);

    ctx.save();

    // 1. Exponential average trace (smooth violet-cyan)
    if (state.showAvg && Array.isArray(state.avg) && state.avg.length === n) {
      ctx.beginPath();
      let prevX = 0;
      let prevY = yOf(state.avg[0] ?? minDb);
      ctx.moveTo(prevX, prevY);
      for (let i = 1; i < n; i++) {
        const x = (i / (n - 1)) * W;
        const y = yOf(state.avg[i] ?? minDb);
        const mx = (prevX + x) * 0.5;
        const my = (prevY + y) * 0.5;
        ctx.quadraticCurveTo(prevX, prevY, mx, my);
        prevX = x;
        prevY = y;
      }
      ctx.lineTo(prevX, prevY);
      ctx.strokeStyle = "rgba(179, 136, 255, 0.92)";
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // 2. Marker A (M1) & Marker B (M2) crosshairs + readout pills
    const fmt = typeof fmtFreq === "function" ? fmtFreq : defaultFmtFreq;
    const m1 = markerMetrics(stateSpec, "a");
    const m2 = markerMetrics(stateSpec, "b");
    const specs = [];
    if (m1) specs.push({ label: "M1", m: m1, color: "#4ade80", bg: "rgba(10, 26, 20, 0.88)" });
    if (m2) specs.push({ label: "M2", m: m2, color: "#ff9f43", bg: "rgba(32, 18, 10, 0.88)" });

    const placedPills = [];
    ctx.font = "10px monospace";

    for (let i = 0; i < specs.length; i++) {
      const item = specs[i];
      const { m, label, color, bg } = item;
      const mx = (m.idx / Math.max(1, n - 1)) * W;
      const my = yOf(m.rawVal);

      // Vertical dashed crosshair
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(mx, 4);
      ctx.lineTo(mx, H - 16);
      ctx.stroke();
      ctx.restore();

      // Marker diamond on trace
      ctx.fillStyle = color;
      ctx.strokeStyle = "#06090f";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(mx, my - 5);
      ctx.lineTo(mx + 4.5, my);
      ctx.lineTo(mx, my + 5);
      ctx.lineTo(mx - 4.5, my);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Readout pill
      const txt = `${label} ${fmt(m.freq10)} (${fmtDbm(m.dbm)}dBm)`;
      const tw = ctx.measureText(txt).width;
      const pw = Math.ceil(tw + 10);
      const ph = 15;
      let px = Math.round(mx - pw / 2);
      px = Math.max(4, Math.min(W - pw - 4, px));

      let py = 6;
      for (let j = 0; j < placedPills.length; j++) {
        const prev = placedPills[j];
        const overlapX = px < prev.x + prev.w + 4 && px + pw + 4 > prev.x;
        const overlapY = Math.abs(py - prev.y) < ph + 3;
        if (overlapX && overlapY) {
          py = prev.y + ph + 3;
        }
      }
      py = Math.min(H - 34, py);
      placedPills.push({ x: px, y: py, w: pw });

      drawRoundedPill(ctx, px, py, pw, ph, 4, bg, color);
      ctx.fillStyle = color;
      ctx.fillText(txt, px + 5, py + 11);
    }

    ctx.restore();
  }

  function buildSaveCandidate(stateSpec) {
    const s = stateSpec || {};
    const bins = resolveBinsCount(s);
    const start10 = Number(s.start10) || 14440000;
    const step10 = Math.max(MIN_STEP_10, Number(s.step10) || 6666);
    const am = !!s.am;

    let freq10 = 0;
    let prefix = "SPEC";

    const m1 = markerMetrics(s, "a");
    if (m1) {
      freq10 = clampRx(m1.freq10);
      prefix = "M1";
    } else if (s.tapFreq10 && s.tapFreq10 >= RX_MIN_10 && s.tapFreq10 <= RX_MAX_10) {
      freq10 = clampRx(s.tapFreq10);
    } else {
      freq10 = clampRx(start10 + ((bins - 1) * step10) / 2);
    }

    const name = `${prefix} ${defaultFmtFreq(freq10).slice(0, 7)}`;
    return { freq10, am, name };
  }

  window.H9SpecPro = {
    state,
    get alpha() { return state.alpha; },
    set alpha(v) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0 && n <= 1) state.alpha = n;
    },
    get showAvg() { return state.showAvg; },
    set showAvg(v) { state.showAvg = !!v; },
    get avg() { return state.avg; },
    get markers() { return state.markers; },
    resetAvg,
    updateAvg,
    setMarker,
    toggleMarker,
    clearMarkers,
    getReadoutText,
    zoomSpan,
    panSpan,
    clampRx,
    drawOverlay,
    buildSaveCandidate,
  };
})();
