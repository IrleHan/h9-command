/* H9 Command Phase 3 Pro Tools: SSTV, Audio Waterfall, DTMF, Band Watch, Antenna A/B, AR Sky-View, Away-Bot */
(function () {
  "use strict";

  const Native = window.H9Native || null;
  let App = null;
  let Tools = null;

  // Shared audio/mic state
  let micStream = null;
  let micCtx = null;
  let micSrc = null;
  let micAnalyser = null;
  let sstvProc = null;
  let sstvMute = null;
  let micRaf = 0;

  // Voice memo recordings
  let mediaRec = null;
  let recChunks = [];
  let recStartMs = 0;
  const voiceMemos = []; // { name, url, durSec, time }

  // SSTV state
  let sstvTxSrc = null;
  let sstvTxCtx = null;
  let sstvWavUrl = "";
  let sstvDecodeToken = 0;
  const sstvRx = { running: false, xShiftPx: 0, mode: "auto", engine: null };

  // DTMF Goertzel state
  const DTMF_ROWS = [697, 770, 852, 941];
  const DTMF_COLS = [1209, 1336, 1477, 1633];
  const DTMF_KEYS = [
    ["1", "2", "3", "A"],
    ["4", "5", "6", "B"],
    ["7", "8", "9", "C"],
    ["*", "0", "#", "D"],
  ];
  let dtmfRxRunning = false;
  let dtmfLog = [];
  let dtmfLastKey = "";
  let dtmfLastAt = 0;
  let dtmfToneCtx = null;
  let dtmfSeqTimers = [];

  // Band Watch + Antenna Bench + RFI state
  const bwState = { running: false, startMhz: 144.0, endMhz: 146.0, am: false, thresh: 12, passes: 0, floor: [], log: {} };
  const antState = { step: "IDLE", freqMhz: 145.6, samplesA: [], samplesB: [], tickEndMs: 0, avgA: null, avgB: null };
  let rfiScanRunning = false;
  let rfiBins = [];
  let rfiAcc = [];
  let rfiMeta = null;

  // AR Sky-View state
  let arStream = null;
  let arRaf = 0;
  const arOrient = { hdg: 0, pitch: 15, offsetDeg: 0, bound: false, held: false, hasAbs: false, sSin: 0, sCos: 1 };

  // Away-bot cooldown tracker
  const awayCooldown = {};

  function stopSstvTx() {
    if (sstvTxSrc) { try { sstvTxSrc.stop(); } catch (_) {} sstvTxSrc = null; }
    if (sstvTxCtx) { sstvTxCtx.close().catch(() => {}); sstvTxCtx = null; }
  }

  function stopDtmfSeq() {
    dtmfSeqTimers.forEach((id) => clearTimeout(id));
    dtmfSeqTimers = [];
  }

  function stopMicLoops() {
    if (micRaf) { cancelAnimationFrame(micRaf); micRaf = 0; }
    sstvRx.running = false;
    sstvRx.engine = null;
    dtmfRxRunning = false;
    if (mediaRec && mediaRec.state === "recording") {
      try { mediaRec.stop(); } catch (_) {}
    }
    if (sstvProc) { try { sstvProc.disconnect(); sstvProc.onaudioprocess = null; } catch (_) {} sstvProc = null; }
    if (sstvMute) { try { sstvMute.disconnect(); } catch (_) {} sstvMute = null; }
    if (micSrc) { try { micSrc.disconnect(); } catch (_) {} micSrc = null; }
    if (micStream) {
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
    }
    if (micCtx) {
      micCtx.close().catch(() => {});
      micCtx = null;
    }
    micAnalyser = null;
  }

  function stopArCamera() {
    if (arRaf) { cancelAnimationFrame(arRaf); arRaf = 0; }
    if (arStream) {
      arStream.getTracks().forEach((t) => t.stop());
      arStream = null;
    }
  }

  async function ensureMic() {
    if (micStream && micCtx && micAnalyser && micSrc) {
      if (micCtx.state === "suspended") await micCtx.resume().catch(() => {});
      return true;
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      micCtx = new AudioCtx();
      if (micCtx.state === "suspended") await micCtx.resume().catch(() => {});
      micSrc = micCtx.createMediaStreamSource(micStream);
      micAnalyser = micCtx.createAnalyser();
      micAnalyser.fftSize = 4096;
      micAnalyser.smoothingTimeConstant = 0.25;
      micSrc.connect(micAnalyser);
      return true;
    } catch (err) {
      App.toast("Mic permission/hardware error");
      return false;
    }
  }

  function dominantFreqHz(minHz, maxHz) {
    if (!micAnalyser || !micCtx) return 0;
    const bins = new Float32Array(micAnalyser.frequencyBinCount);
    micAnalyser.getFloatFrequencyData(bins);
    const binHz = micCtx.sampleRate / micAnalyser.fftSize;
    const iStart = Math.max(1, Math.floor(minHz / binHz));
    const iEnd = Math.min(bins.length - 2, Math.ceil(maxHz / binHz));
    let bestI = iStart;
    let bestV = -999;
    for (let i = iStart; i <= iEnd; i++) {
      if (bins[i] > bestV) { bestV = bins[i]; bestI = i; }
    }
    if (bestV < -80) return 0;
    // Quadratic parabolic interpolation
    const a = bins[bestI - 1], b = bins[bestI], c = bins[bestI + 1];
    const denom = 2 * (a - 2 * b + c);
    const shift = Math.abs(denom) > 1e-4 ? (a - c) / denom : 0;
    return (bestI + Math.max(-0.5, Math.min(0.5, shift))) * binHz;
  }

  /* ================== 1. SSTV STUDIO (TX & LIVE RX) ================== */
  function drawDefaultSstvCard(canvas) {
    const ctx = canvas.getContext("2d");
    const W = canvas.width, H = canvas.height;
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, "#0b1a30");
    grad.addColorStop(1, "#183354");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // SMPTE style color bars at bottom
    const cols = ["#ffffff", "#ffd60a", "#00e5ff", "#00e676", "#ff4dff", "#ff3b5c", "#3b82f6"];
    cols.forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.fillRect((i * W) / cols.length, H - 36, W / cols.length + 1, 36);
    });

    ctx.fillStyle = "#00e5ff";
    ctx.font = "bold 28px monospace";
    ctx.fillText(App.state.settings.callsign || "H9 COMMAND", 18, 52);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 18px sans-serif";
    ctx.fillText("TD-H9 + H9 COMMAND SSTV", 18, 86);
    const g = App.activeGps();
    ctx.fillStyle = "#ffd60a";
    ctx.font = "15px monospace";
    ctx.fillText(g.valid ? `GPS: ${g.lat.toFixed(4)}, ${g.lon.toFixed(4)}` : "QTH: ANKARA / MOBIL", 18, 122);
    ctx.fillStyle = "#00e676";
    ctx.fillText("73 DE H9 COMMAND", 18, 156);
  }

  function buildSstvPcm(canvas, mode) {
    const sr = 22050;
    const W = canvas.width, H = canvas.height;
    const img = canvas.getContext("2d").getImageData(0, 0, W, H).data;
    const samples = [];
    let phase = 0;
    let curMs = 0;
    const targetCount = (ms) => {
      curMs += ms;
      return Math.max(0, Math.round((curMs * sr) / 1000) - samples.length);
    };
    const pushTone = (hz, ms) => {
      const n = targetCount(ms);
      const inc = (2 * Math.PI * hz) / sr;
      for (let i = 0; i < n; i++) {
        phase += inc;
        if (phase > Math.PI * 2) phase -= Math.PI * 2;
        samples.push(Math.sin(phase) * 0.72);
      }
    };
    const pushVis = (visCode) => {
      pushTone(1900, 300);
      pushTone(1200, 10);
      pushTone(1900, 300);
      pushTone(1200, 30); // VIS start
      let parity = 0;
      for (let b = 0; b < 7; b++) {
        const bit = (visCode >> b) & 1;
        parity ^= bit;
        pushTone(bit ? 1100 : 1300, 30);
      }
      pushTone(parity ? 1100 : 1300, 30);
      pushTone(1200, 30);
    };

    const valToHz = (v) => 1500 + (Math.max(0, Math.min(255, v)) / 255) * 800;

    if (mode === "robot36") {
      pushVis(8);
      for (let y = 0; y < H; y++) {
        pushTone(1200, 9.0);
        pushTone(1500, 3.0); // Standard Robot 36 sync porch = 3.0 ms
        const ySamples = targetCount(88.0);
        for (let i = 0; i < ySamples; i++) {
          const x = Math.min(W - 1, Math.floor((i / ySamples) * W));
          const p = (y * W + x) * 4;
          const Y = 16 + (65.738 * img[p] + 129.057 * img[p + 1] + 25.064 * img[p + 2]) / 256;
          phase += (2 * Math.PI * valToHz(Y)) / sr;
          if (phase > Math.PI * 2) phase -= Math.PI * 2;
          samples.push(Math.sin(phase) * 0.72);
        }
        pushTone(y % 2 === 0 ? 1500 : 2300, 4.5);
        pushTone(1900, 1.5);
        const cSamples = targetCount(44.0);
        for (let i = 0; i < cSamples; i++) {
          const x = Math.min(W - 1, Math.floor((i / cSamples) * W));
          const p = (y * W + x) * 4;
          const r = img[p], g = img[p + 1], b = img[p + 2];
          const C = y % 2 === 0
            ? 128 + (112.439 * r - 94.154 * g - 18.285 * b) / 256
            : 128 + (-37.945 * r - 74.494 * g + 112.439 * b) / 256;
          phase += (2 * Math.PI * valToHz(C)) / sr;
          if (phase > Math.PI * 2) phase -= Math.PI * 2;
          samples.push(Math.sin(phase) * 0.72);
        }
      }
    } else {
      // Martin M1 (VIS 44)
      pushVis(44);
      for (let y = 0; y < H; y++) {
        pushTone(1200, 4.862);
        pushTone(1500, 0.572);
        [1, 2, 0].forEach((chan) => {
          const chSamples = targetCount(146.432);
          for (let i = 0; i < chSamples; i++) {
            const x = Math.min(W - 1, Math.floor((i / chSamples) * W));
            const v = img[(y * W + x) * 4 + chan];
            phase += (2 * Math.PI * valToHz(v)) / sr;
            if (phase > Math.PI * 2) phase -= Math.PI * 2;
            samples.push(Math.sin(phase) * 0.72);
          }
          pushTone(1500, 0.572);
        });
      }
    }
    return { sr, pcm: new Float32Array(samples) };
  }

  /* Quadrature I/Q FM Discriminator + VIS & Sync-Locked SSTV Decoder */
  function createSstvDecoder(sr, canvas, onUiUpdate) {
    const ctx = canvas.getContext("2d");
    const W = 320;
    const makeBiquad = (kind, fc, q) => {
      const w0 = (2 * Math.PI * fc) / sr;
      const c = Math.cos(w0), s = Math.sin(w0), a = s / (2 * q), a0 = 1 + a;
      const b0 = kind === "hp" ? (1 + c) / 2 / a0 : (1 - c) / 2 / a0;
      const b1 = kind === "hp" ? -(1 + c) / a0 : (1 - c) / a0;
      return { b0, b1, b2: b0, a1: (-2 * c) / a0, a2: (1 - a) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
    };
    const stepBq = (st, x) => {
      const y = st.b0 * x + st.b1 * st.x1 + st.b2 * st.x2 - st.a1 * st.y1 - st.a2 * st.y2;
      st.x2 = st.x1; st.x1 = x; st.y2 = st.y1; st.y1 = y;
      return y;
    };

    const hpSig = makeBiquad("hp", 950, 0.7071);
    const lpSig = makeBiquad("lp", 2550, 0.7071);
    const lpI = makeBiquad("lp", 1100, 0.7071);
    const lpQ = makeBiquad("lp", 1100, 0.7071);
    const wMix = (2 * Math.PI * 1750) / sr;
    const alphaHz = 1 - Math.exp(-1 / (0.00035 * sr));
    const decim = Math.max(1, Math.floor(sr / 8000));
    const dspRate = sr / decim;
    const dtMs = 1000 / dspRate;

    let mixPhase = 0;
    let prevI = 1, prevQ = 0;
    let smoothHz = 1500;
    let envRms = 0;
    let sampleN = 0;

    // Decoder state
    const MODES = {
      robot36: { name: "Robot 36", h: 240, syncMs: 9.0, syncMin: 6.2, syncMax: 13.0, activeMs: 141.0 },
      martin1: { name: "Martin M1", h: 256, syncMs: 4.862, syncMin: 3.3, syncMax: 6.2, activeMs: 441.584 },
    };
    let activeMode = sstvRx.mode === "martin1" ? "martin1" : "robot36";
    let y = 0;
    let inLine = false;
    let awaitVisFirstSync = false;
    let lineBuf = [];
    let syncSamples = 0;
    let syncMiss = 0;
    let syncPeakLen = 0;
    let lastSyncKind = "";
    let syncKindStreak = 0;

    // VIS tracker
    let leaderMs = 0;
    let visArmedAt = -9999;
    let visCapturing = false;
    let visBuf = [];
    let dspMs = 0;
    let lastUiMs = 0;

    // Robot 36 chroma memory
    let lastCr = new Uint8Array(W).fill(128);
    let lastCb = new Uint8Array(W).fill(128);
    let prevY = null;
    let prevWasCr = false;

    const resetImage = (newMode, resizeCanvas) => {
      if (newMode && MODES[newMode]) activeMode = newMode;
      const H = MODES[activeMode].h;
      if (resizeCanvas && canvas.height !== H) canvas.height = H;
      ctx.fillStyle = "#04070b";
      ctx.fillRect(0, 0, W, canvas.height);
      y = 0;
      prevY = null;
      prevWasCr = false;
      lastCr.fill(128);
      lastCb.fill(128);
    };

    const hzToByte = (hz) => Math.max(0, Math.min(255, Math.round(((hz - 1500) / 800) * 255)));

    const edgeLag = 1.2;
    const sampleSeg = (buf, scale, startMs, durMs) => {
      const out = new Uint8Array(W);
      const shiftMs = (sstvRx.xShiftPx / W) * durMs;
      const n = buf.length;
      if (!n) return out;
      for (let x = 0; x < W; x++) {
        const msA = Math.max(0, startMs - edgeLag + shiftMs + (x / W) * durMs) * scale;
        const msB = Math.max(0, startMs - edgeLag + shiftMs + ((x + 1) / W) * durMs) * scale;
        const iA = Math.max(0, Math.min(n - 1, Math.floor(msA / dtMs)));
        const iB = Math.max(iA, Math.min(n - 1, Math.floor(msB / dtMs)));
        let sum = 0;
        for (let i = iA; i <= iB; i++) sum += buf[i];
        out[x] = hzToByte(sum / (iB - iA + 1));
      }
      return out;
    };

    const paintRowYCrCb = (rowY, Yarr, CrArr, CbArr) => {
      if (rowY < 0 || rowY >= canvas.height) return;
      const imgData = ctx.createImageData(W, 1);
      const d = imgData.data;
      for (let x = 0; x < W; x++) {
        const yy = (Yarr[x] - 16) * 1.164383;
        const cr = CrArr[x] - 128;
        const cb = CbArr[x] - 128;
        const idx = x * 4;
        d[idx] = Math.max(0, Math.min(255, Math.round(yy + 1.596027 * cr)));
        d[idx + 1] = Math.max(0, Math.min(255, Math.round(yy - 0.391762 * cb - 0.812968 * cr)));
        d[idx + 2] = Math.max(0, Math.min(255, Math.round(yy + 2.017232 * cb)));
        d[idx + 3] = 255;
      }
      ctx.putImageData(imgData, 0, rowY);
    };

    const flushLine = (buf) => {
      const m = MODES[activeMode];
      const capMs = buf.length * dtMs;
      const ratio = capMs / m.activeMs;
      const scale = ratio >= 0.94 && ratio <= 1.06 ? ratio : 1.0;

      if (activeMode === "robot36") {
        const Yarr = sampleSeg(buf, scale, 3.0, 88.0);
        // Check 4.5 ms separator (91.0..95.5 ms): ~1500Hz -> Cr, ~2300Hz -> Cb
        const i0 = Math.max(0, Math.floor(((91.0 - edgeLag) * scale) / dtMs));
        const i1 = Math.max(i0, Math.min(buf.length - 1, Math.floor(((95.5 - edgeLag) * scale) / dtMs)));
        let sSum = 0;
        for (let i = i0; i <= i1; i++) sSum += buf[i];
        const sepHz = sSum / (i1 - i0 + 1);
        const isCr = sepHz < 1900;
        const Carr = sampleSeg(buf, scale, 97.0, 44.0);
        if (isCr) {
          lastCr = Carr;
          paintRowYCrCb(y, Yarr, lastCr, lastCb);
          prevY = Yarr;
          prevWasCr = true;
        } else {
          lastCb = Carr;
          if (prevWasCr && prevY && y > 0) paintRowYCrCb(y - 1, prevY, lastCr, lastCb);
          paintRowYCrCb(y, Yarr, lastCr, lastCb);
          prevWasCr = false;
        }
      } else {
        const Garr = sampleSeg(buf, scale, 0.572, 146.432);
        const Barr = sampleSeg(buf, scale, 147.576, 146.432);
        const Rarr = sampleSeg(buf, scale, 294.580, 146.432);
        const imgData = ctx.createImageData(W, 1);
        const d = imgData.data;
        for (let x = 0; x < W; x++) {
          const idx = x * 4;
          d[idx] = Rarr[x];
          d[idx + 1] = Garr[x];
          d[idx + 2] = Barr[x];
          d[idx + 3] = 255;
        }
        ctx.putImageData(imgData, 0, y);
      }
      y = (y + 1) % MODES[activeMode].h;
    };

    const tryDecodeVis = (buf) => {
      // buf starts 20ms into 30ms VIS start bit: bits 0..6 + parity at +25 + 30*k ms
      const avgAt = (ms) => {
        const c = Math.floor(ms / dtMs);
        const half = Math.max(2, Math.floor(6 / dtMs));
        const a = Math.max(0, c - half), b = Math.min(buf.length - 1, c + half);
        let s = 0;
        for (let i = a; i <= b; i++) s += buf[i];
        return s / (b - a + 1);
      };
      let vis = 0, parity = 0;
      for (let k = 0; k < 7; k++) {
        const f = avgAt(25 + k * 30);
        const bit = f < 1200 ? 1 : 0;
        vis |= bit << k;
        parity ^= bit;
      }
      const pBit = avgAt(25 + 7 * 30) < 1200 ? 1 : 0;
      if (parity !== pBit) return;
      if (vis === 8) {
        resetImage("robot36", true);
        awaitVisFirstSync = true;
        inLine = false;
        onUiUpdate && onUiUpdate(smoothHz, "VIS 8 (Robot 36) LOCKED", y, activeMode);
      } else if (vis === 44) {
        resetImage("martin1", true);
        awaitVisFirstSync = true;
        inLine = false;
        onUiUpdate && onUiUpdate(smoothHz, "VIS 44 (Martin M1) LOCKED", y, activeMode);
      }
    };

    return {
      resetLineZero() {
        resetImage(sstvRx.mode === "auto" ? activeMode : sstvRx.mode, true);
        inLine = false;
      },
      setManualMode(mode) {
        sstvRx.mode = mode;
        if (mode !== "auto") resetImage(mode, true);
        inLine = false;
      },
      feed(pcm) {
        for (let i = 0; i < pcm.length; i++) {
          const x = pcm[i];
          const bp = stepBq(lpSig, stepBq(hpSig, x));
          envRms = envRms * 0.995 + bp * bp * 0.005;
          const c = Math.cos(mixPhase), s = Math.sin(mixPhase);
          mixPhase += wMix;
          if (mixPhase > Math.PI * 2) mixPhase -= Math.PI * 2;
          const ii = stepBq(lpI, bp * c);
          const qq = stepBq(lpQ, -bp * s);
          const dPhi = Math.atan2(prevI * qq - prevQ * ii, prevI * ii + prevQ * qq);
          prevI = ii; prevQ = qq;
          let hz = 1750 + (dPhi * sr) / (2 * Math.PI);
          if (hz < 900) hz = 900; else if (hz > 2600) hz = 2600;
          smoothHz += (hz - smoothHz) * alphaHz;

          sampleN++;
          if (sampleN % decim !== 0) continue;

          dspMs += dtMs;
          const hasSig = envRms > 1e-6;

          // 1. VIS leader + start bit detection
          if (hasSig && smoothHz >= 1780 && smoothHz <= 2020) {
            leaderMs += dtMs;
            if (leaderMs >= 160) visArmedAt = dspMs;
          } else {
            leaderMs = 0;
          }

          if (visCapturing) {
            visBuf.push(smoothHz);
            if (visBuf.length * dtMs >= 255) {
              visCapturing = false;
              tryDecodeVis(visBuf);
            }
          }

          // 2. Sync pulse & rising edge tracker
          const isSyncTone = hasSig && smoothHz >= 1060 && smoothHz <= 1335;
          if (isSyncTone) {
            syncSamples++;
            syncMiss = 0;
            syncPeakLen = syncSamples;
            if (!visCapturing && dspMs - visArmedAt < 120 && Math.abs(syncSamples * dtMs - 20) < dtMs) {
              visCapturing = true;
              visBuf = [];
              visArmedAt = -9999;
            }
          } else {
            syncMiss++;
            if (syncMiss * dtMs > 1.2 && syncPeakLen > 0) {
              // Trailing (rising) edge of sync pulse!
              const pulseMs = syncPeakLen * dtMs;
              syncPeakLen = 0;
              syncSamples = 0;

              if (awaitVisFirstSync && pulseMs >= 3.2) {
                awaitVisFirstSync = false;
                inLine = true;
                lineBuf = [];
              } else if (pulseMs >= 3.3 && pulseMs <= 13.5) {
                // In Auto mode without VIS, detect pulse width signature
                if (sstvRx.mode === "auto") {
                  const gKind = pulseMs >= 6.4 ? "robot36" : "martin1";
                  if (gKind === lastSyncKind) syncKindStreak++; else { lastSyncKind = gKind; syncKindStreak = 1; }
                  if (syncKindStreak >= 2 && activeMode !== gKind) {
                    resetImage(gKind, true);
                    inLine = true;
                    lineBuf = [];
                    syncSamples = 0;
                    continue;
                  }
                }
                const m = MODES[activeMode];
                if (pulseMs >= m.syncMin && pulseMs <= m.syncMax) {
                  if (inLine && lineBuf.length * dtMs >= m.activeMs * 0.88) {
                    const trimSync = Math.min(lineBuf.length, Math.round(pulseMs / dtMs));
                    flushLine(lineBuf.slice(0, lineBuf.length - trimSync));
                  }
                  inLine = true;
                  lineBuf = [];
                  continue;
                }
              }
            }
            if (syncMiss * dtMs > 1.2) syncSamples = 0;
          }

          // 3. Collect scanline & freewheel safety if a sync pulse faded
          if (inLine) {
            lineBuf.push(smoothHz);
            const m = MODES[activeMode];
            const elapsedMs = lineBuf.length * dtMs;
            if (elapsedMs >= m.activeMs + m.syncMs + 10) {
              const keepFrom = Math.round((m.activeMs + m.syncMs) / dtMs);
              flushLine(lineBuf.slice(0, Math.round(m.activeMs / dtMs)));
              lineBuf = lineBuf.slice(keepFrom);
            }
          }
        }
        const now = performance.now();
        if (now - lastUiMs > 120) {
          lastUiMs = now;
          const st = envRms <= 1e-6 ? "NO SIGNAL" : (inLine ? `${MODES[activeMode].name} · L${y}` : "LISTENING SYNC/VIS");
          onUiUpdate && onUiUpdate(smoothHz, st, y, activeMode);
        }
      },
    };
  }

  function pcmToWavBlob(sr, pcm) {
    const buf = new ArrayBuffer(44 + pcm.length * 2);
    const v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, "RIFF"); v.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVE");
    str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, "data"); v.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) {
      v.setInt16(44 + i * 2, Math.max(-32767, Math.min(32767, Math.round(pcm[i] * 32767))), true);
    }
    return new Blob([buf], { type: "audio/wav" });
  }

  function renderSstvTool() {
    Tools.toolShell("SSTV Studio (TX & Live RX)", "radio", `
      <div class="card">
        <div class="card-head">
          <span>SSTV Transmit (Image &rarr; Audio)</span>
          <select id="sstv-mode" style="width:140px;">
            <option value="robot36">Robot 36 (36s)</option>
            <option value="martin1">Martin M1 (114s)</option>
            <option value="pd120">PD120 (126s)</option>
          </select>
        </div>
        <canvas id="cv-sstv-tx" width="320" height="240" style="width:100%; border-radius:8px; border:1px solid var(--border);"></canvas>
        <div class="row-actions">
          <label class="ctrl-btn accent" style="flex:1; text-align:center;">PICK PHOTO<input id="sstv-file" type="file" accept="image/*" class="hidden" /></label>
          <button id="btn-sstv-card" class="ctrl-btn" type="button">TEST CARD</button>
        </div>
        <div class="row-actions">
          <button id="btn-sstv-tx" class="ctrl-btn primary" style="flex:1;" type="button">PLAY SSTV AUDIO</button>
          <button id="btn-sstv-stop" class="ctrl-btn danger" type="button">STOP</button>
          <a id="sstv-wav-dl" class="ctrl-btn accent hidden" download="h9-sstv.wav">WAV</a>
        </div>
        <div id="sstv-tx-status" class="mono small muted">Ready</div>
      </div>

      ${window.H9SstvRfTx ? window.H9SstvRfTx.renderCardHtml() : ""}

      <div class="card">
        <div class="card-head">
          <span>Live Mic / WAV SSTV Decoder (RX)</span>
          <select id="sstv-rx-mode" style="width:120px;">
            <option value="auto" selected>AUTO (VIS)</option>
            <option value="robot36">Robot 36</option>
            <option value="martin1">Martin M1</option>
          </select>
        </div>
        <canvas id="cv-sstv-rx" width="320" height="240" style="width:100%; background:#04070b; border-radius:8px; border:1px solid var(--border);"></canvas>
        <div class="row-actions">
          <button id="btn-sstv-rx" class="ctrl-btn primary" style="flex:1;" type="button">START MIC RX</button>
          <label class="ctrl-btn accent" style="text-align:center;">WAV<input id="sstv-rx-wav" type="file" accept="audio/*" class="hidden" /></label>
          <button id="btn-sstv-loop" class="ctrl-btn" type="button">TEST</button>
        </div>
        <div class="row-actions">
          <button id="btn-sstv-resync" class="mini-btn" type="button">LINE 0</button>
          <button id="btn-sstv-nudge-l" class="mini-btn" type="button">SHIFT -</button>
          <button id="btn-sstv-nudge-r" class="mini-btn" type="button">SHIFT +</button>
          <span id="sstv-rx-hz" class="mono small" style="color:var(--cyan); margin-left:auto;">Idle</span>
        </div>
      </div>
    `);

    const txCv = App.$("cv-sstv-tx");
    let txImgLoaded = null;
    const drawFitImage = (img, cv) => {
      const c = cv.getContext("2d");
      c.fillStyle = "#04070b";
      c.fillRect(0, 0, cv.width, cv.height);
      const scale = Math.min(cv.width / Math.max(1, img.width), cv.height / Math.max(1, img.height));
      const dw = img.width * scale;
      const dh = img.height * scale;
      c.drawImage(img, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
    };
    drawDefaultSstvCard(txCv);

    App.$("sstv-mode").onchange = () => {
      const m = App.$("sstv-mode").value;
      const dims = window.H9SstvRfTx ? window.H9SstvRfTx.modeDims(m) : { w: 320, h: m === "martin1" ? 256 : 240 };
      txCv.width = dims.w;
      txCv.height = dims.h;
      if (txImgLoaded) drawFitImage(txImgLoaded, txCv);
      else drawDefaultSstvCard(txCv);
    };
    window.H9SstvRfTx && window.H9SstvRfTx.bind(
      () => App.$("cv-sstv-tx"),
      () => App.$("sstv-mode").value,
      () => App.$("cv-sstv-rx")
    );
    App.$("btn-sstv-card").onclick = () => {
      txImgLoaded = null;
      drawDefaultSstvCard(txCv);
    };
    App.$("sstv-file").onchange = (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const imgUrl = URL.createObjectURL(f);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(imgUrl);
        txImgLoaded = img;
        drawFitImage(img, txCv);
        App.toast("Image loaded into SSTV TX canvas");
      };
      img.onerror = () => URL.revokeObjectURL(imgUrl);
      img.src = imgUrl;
    };
    App.$("btn-sstv-stop").onclick = () => {
      stopSstvTx();
      if (App.$("sstv-tx-status")) App.$("sstv-tx-status").textContent = "Stopped";
    };
    App.$("btn-sstv-tx").onclick = () => {
      App.$("btn-sstv-stop").click();
      const mode = App.$("sstv-mode").value;
      App.$("sstv-tx-status").textContent = "Synthesizing FM SSTV audio...";
      setTimeout(() => {
        if (Tools.getActiveTool() !== "sstv") return;
        const { sr, pcm } = buildSstvPcm(txCv, mode);
        const blob = pcmToWavBlob(sr, pcm);
        const dl = App.$("sstv-wav-dl");
        if (dl) {
          if (sstvWavUrl) URL.revokeObjectURL(sstvWavUrl);
          sstvWavUrl = URL.createObjectURL(blob);
          dl.href = sstvWavUrl;
          dl.classList.remove("hidden");
        }

        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        try {
          sstvTxCtx = new AudioCtx({ sampleRate: sr });
        } catch (_) {
          sstvTxCtx = new AudioCtx();
        }
        const buf = sstvTxCtx.createBuffer(1, pcm.length, sr);
        buf.copyToChannel(pcm, 0);
        sstvTxSrc = sstvTxCtx.createBufferSource();
        sstvTxSrc.buffer = buf;
        sstvTxSrc.connect(sstvTxCtx.destination);
        sstvTxSrc.onended = () => {
          if (App.$("sstv-tx-status")) App.$("sstv-tx-status").textContent = "TX Audio finished";
        };
        sstvTxSrc.start();
        if (App.$("sstv-tx-status")) {
          App.$("sstv-tx-status").textContent = `Playing ${mode.toUpperCase()} (${(pcm.length / sr).toFixed(1)}s) — hold radio PTT near speaker`;
        }
      }, 20);
    };

    const rxCv = App.$("cv-sstv-rx");
    const updateRxLabel = (hz, st) => {
      if (App.$("sstv-rx-hz")) App.$("sstv-rx-hz").textContent = `${st} · ${Math.round(hz)} Hz`;
    };
    const decodePcmAsync = (pcm, sr, decMode, doneStatus, doneToast) => {
      const token = ++sstvDecodeToken;
      const dec = createSstvDecoder(sr, rxCv, updateRxLabel);
      dec.setManualMode(decMode);
      dec.resetLineZero();
      const chunk = 8192;
      const batchSize = chunk * 3;
      let off = 0;
      const pump = () => {
        if (token !== sstvDecodeToken || Tools.getActiveTool() !== "sstv") return;
        const endBatch = Math.min(pcm.length, off + batchSize);
        while (off < endBatch) {
          const end = Math.min(pcm.length, off + chunk);
          dec.feed(pcm.subarray(off, end));
          off = end;
        }
        if (off < pcm.length) {
          if (App.$("sstv-rx-hz")) {
            App.$("sstv-rx-hz").textContent = `Decoding ${Math.round((off / pcm.length) * 100)}%...`;
          }
          setTimeout(pump, 0);
        } else {
          if (App.$("sstv-rx-hz")) App.$("sstv-rx-hz").textContent = doneStatus;
          App.toast(doneToast);
        }
      };
      setTimeout(pump, 0);
    };

    App.$("sstv-rx-mode").onchange = () => {
      sstvRx.mode = App.$("sstv-rx-mode").value;
      if (sstvRx.engine) sstvRx.engine.setManualMode(sstvRx.mode);
    };
    App.$("btn-sstv-resync").onclick = () => {
      sstvRx.xShiftPx = 0;
      if (sstvRx.engine) sstvRx.engine.resetLineZero();
      else {
        const c = rxCv.getContext("2d");
        c.fillStyle = "#04070b"; c.fillRect(0, 0, rxCv.width, rxCv.height);
      }
    };
    App.$("btn-sstv-nudge-l").onclick = () => { sstvRx.xShiftPx -= 6; App.toast(`Shift: ${sstvRx.xShiftPx}px`); };
    App.$("btn-sstv-nudge-r").onclick = () => { sstvRx.xShiftPx += 6; App.toast(`Shift: ${sstvRx.xShiftPx}px`); };

    App.$("btn-sstv-loop").onclick = () => {
      const mode = App.$("sstv-mode").value;
      sstvRx.xShiftPx = 0;
      const { sr, pcm } = buildSstvPcm(txCv, mode);
      App.$("sstv-rx-mode").value = "auto";
      decodePcmAsync(pcm, sr, "auto", `Loopback ${mode.toUpperCase()} OK`, `Loopback decoded ${mode.toUpperCase()}`);
    };

    App.$("sstv-rx-wav").onchange = async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const ab = await f.arrayBuffer();
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const tmpCtx = new AudioCtx();
        const audioBuf = await tmpCtx.decodeAudioData(ab);
        const pcm = audioBuf.getChannelData(0).slice();
        const sr = audioBuf.sampleRate;
        await tmpCtx.close().catch(() => {});
        if (Tools.getActiveTool() !== "sstv") return;
        decodePcmAsync(pcm, sr, App.$("sstv-rx-mode").value, `WAV decoded (${(pcm.length / sr).toFixed(1)}s)`, "SSTV audio file decoded");
      } catch (err) {
        App.toast("Failed to decode audio file");
      }
      e.target.value = "";
    };

    App.$("btn-sstv-rx").onclick = async () => {
      if (sstvRx.running) {
        stopMicLoops();
        App.$("btn-sstv-rx").textContent = "START MIC RX";
        App.$("btn-sstv-rx").classList.remove("danger");
        if (App.$("sstv-rx-hz")) App.$("sstv-rx-hz").textContent = "Stopped";
        return;
      }
      if (!(await ensureMic())) return;
      if (Tools.getActiveTool() !== "sstv") { stopMicLoops(); return; }
      sstvRx.running = true;
      sstvRx.xShiftPx = 0;
      const dec = createSstvDecoder(micCtx.sampleRate, rxCv, updateRxLabel);
      dec.setManualMode(App.$("sstv-rx-mode").value);
      dec.resetLineZero();
      sstvRx.engine = dec;
      App.$("btn-sstv-rx").textContent = "STOP RX";
      App.$("btn-sstv-rx").classList.add("danger");

      sstvProc = micCtx.createScriptProcessor(2048, 1, 1);
      sstvMute = micCtx.createGain();
      sstvMute.gain.value = 0;
      sstvProc.onaudioprocess = (ev) => {
        if (!sstvRx.running || Tools.getActiveTool() !== "sstv" || !sstvRx.engine) {
          stopMicLoops();
          return;
        }
        sstvRx.engine.feed(ev.inputBuffer.getChannelData(0));
      };
      micSrc.connect(sstvProc);
      sstvProc.connect(sstvMute);
      sstvMute.connect(micCtx.destination);
    };
  }

  /* ================== 2. AUDIO WATERFALL (0-4 KHZ) & RX RECORDER ================== */
  function renderAudioWfTool() {
    let wfRunning = false;
    Tools.toolShell("Audio Waterfall (0-4 kHz) & Memo", "radio", `
      <div class="card">
        <div class="card-head">
          <span>Live Acoustic Spectrogram (0 - 4 kHz)</span>
          <button id="btn-awf-toggle" class="mini-btn primary" type="button">START MIC</button>
        </div>
        <div id="awf-peak" class="mono small" style="color:var(--cyan);">Peak Audio: -- Hz (AFSK 1200/2200, CW 700, Burst 1750)</div>
        <canvas id="cv-awf-spec" width="320" height="110" style="width:100%; background:#06090f; border-radius:6px;"></canvas>
        <canvas id="cv-awf-water" width="320" height="130" style="width:100%; background:#04070b; border-radius:6px; border:1px solid var(--border);"></canvas>
      </div>

      <div class="card">
        <div class="card-head">
          <span>RX Voice Memo Recorder</span>
          <button id="btn-rec-toggle" class="mini-btn primary" type="button">RECORD</button>
        </div>
        <div id="rec-status" class="mono small muted">Record radio speaker or QSO audio (${voiceMemos.length} saved)</div>
        <div id="rec-list" class="list-box compact"></div>
      </div>
    `);

    const drawMemos = () => {
      const box = App.$("rec-list");
      if (!box) return;
      box.innerHTML = voiceMemos.length ? voiceMemos.map((m, i) => `
        <div class="list-row" style="flex-direction:column; align-items:stretch;">
          <div class="row-between">
            <strong class="small">${m.name} (${m.durSec}s)</strong>
            <div class="row-actions">
              <a class="mini-btn accent" href="${m.url}" download="${m.name}.webm">SAVE</a>
              <button class="mini-btn danger" data-rec-del="${i}" type="button">&times;</button>
            </div>
          </div>
          <audio controls src="${m.url}" style="width:100%; height:32px;"></audio>
        </div>
      `).join("") : `<div class="muted small">No audio memos recorded yet</div>`;
      box.querySelectorAll("[data-rec-del]").forEach((b) =>
        b.addEventListener("click", () => {
          const [removed] = voiceMemos.splice(Number(b.dataset.recDel), 1);
          if (removed && removed.url) URL.revokeObjectURL(removed.url);
          drawMemos();
        })
      );
    };
    drawMemos();

    App.$("btn-awf-toggle").onclick = async () => {
      if (wfRunning) {
        wfRunning = false;
        if (micRaf) { cancelAnimationFrame(micRaf); micRaf = 0; }
        if (!mediaRec || mediaRec.state !== "recording") stopMicLoops();
        App.$("btn-awf-toggle").textContent = "START MIC";
        App.$("btn-awf-toggle").classList.remove("danger");
        return;
      }
      if (!(await ensureMic())) return;
      if (Tools.getActiveTool() !== "audiowf") { stopMicLoops(); return; }
      wfRunning = true;
      App.$("btn-awf-toggle").textContent = "STOP MIC";
      App.$("btn-awf-toggle").classList.add("danger");

      const scv = App.$("cv-awf-spec"), wcv = App.$("cv-awf-water");
      const sctx = scv.getContext("2d"), wctx = wcv.getContext("2d");
      const bins = new Float32Array(micAnalyser.frequencyBinCount);
      const loop = () => {
        if (!wfRunning || Tools.getActiveTool() !== "audiowf") { stopMicLoops(); return; }
        micAnalyser.getFloatFrequencyData(bins);
        const binHz = micCtx.sampleRate / micAnalyser.fftSize;
        const maxBin = Math.min(bins.length - 1, Math.floor(4000 / binHz));

        const W = scv.width, H = scv.height;
        sctx.fillStyle = "#06090f";
        sctx.fillRect(0, 0, W, H);
        // Reference markers: 700, 1200, 1750, 2200 Hz
        [700, 1200, 1750, 2200].forEach((f) => {
          const mx = (f / 4000) * W;
          sctx.strokeStyle = "rgba(255,214,10,0.28)";
          sctx.beginPath(); sctx.moveTo(mx, 0); sctx.lineTo(mx, H); sctx.stroke();
        });
        sctx.beginPath();
        let pkHz = 0, pkVal = -999;
        for (let i = 1; i <= maxBin; i++) {
          const x = (i / maxBin) * W;
          const norm = Math.max(0, Math.min(1, (bins[i] + 100) / 70));
          const y = H - 14 - norm * (H - 20);
          if (bins[i] > pkVal) { pkVal = bins[i]; pkHz = Math.round(i * binHz); }
          if (i === 1) sctx.moveTo(x, y); else sctx.lineTo(x, y);
        }
        sctx.strokeStyle = "#00e5ff";
        sctx.lineWidth = 1.6;
        sctx.stroke();
        sctx.fillStyle = "#8b9bb5";
        sctx.font = "9px monospace";
        sctx.fillText("700   1200  1750  2200      4000 Hz", 18, H - 3);
        if (App.$("awf-peak")) App.$("awf-peak").textContent = `Peak Audio: ${pkVal > -80 ? pkHz + " Hz" : "--"}`;

        wctx.drawImage(wcv, 0, 0, W, wcv.height - 2, 0, 2, W, wcv.height - 2);
        const row = wctx.createImageData(W, 2);
        for (let x = 0; x < W; x++) {
          const idx = Math.min(maxBin, Math.max(1, Math.round((x / W) * maxBin)));
          const n = Math.max(0, Math.min(1, (bins[idx] + 95) / 65));
          const r = Math.round(n > 0.5 ? (n - 0.5) * 510 : 0);
          const g = Math.round(n * 240);
          const b = Math.round(n < 0.6 ? 60 + n * 250 : 210 - n * 180);
          for (let py = 0; py < 2; py++) {
            const p = (py * W + x) * 4;
            row.data[p] = r; row.data[p + 1] = g; row.data[p + 2] = b; row.data[p + 3] = 255;
          }
        }
        wctx.putImageData(row, 0, 0);
        micRaf = requestAnimationFrame(loop);
      };
      micRaf = requestAnimationFrame(loop);
    };

    App.$("btn-rec-toggle").onclick = async () => {
      if (mediaRec && mediaRec.state === "recording") {
        mediaRec.stop();
        App.$("btn-rec-toggle").textContent = "RECORD";
        App.$("btn-rec-toggle").classList.remove("danger");
        return;
      }
      if (!(await ensureMic())) return;
      if (Tools.getActiveTool() !== "audiowf") { stopMicLoops(); return; }
      recChunks = [];
      recStartMs = Date.now();
      try {
        mediaRec = new MediaRecorder(micStream);
        mediaRec.ondataavailable = (e) => e.data && e.data.size && recChunks.push(e.data);
        mediaRec.onstop = () => {
          const blob = new Blob(recChunks, { type: mediaRec.mimeType || "audio/webm" });
          const durSec = Math.max(1, Math.round((Date.now() - recStartMs) / 1000));
          const time = new Date().toTimeString().slice(0, 8);
          voiceMemos.unshift({ name: `RX_${App.fmtFreq(App.state.radio.freq10).slice(0, 7)}_${time.replace(/:/g, "")}`, url: URL.createObjectURL(blob), durSec, time });
          drawMemos();
          if (App.$("rec-status")) App.$("rec-status").textContent = `Saved ${durSec}s audio memo`;
          if (!wfRunning && Tools.getActiveTool() === "audiowf") stopMicLoops();
        };
        mediaRec.start();
        App.$("btn-rec-toggle").textContent = "STOP REC";
        App.$("btn-rec-toggle").classList.add("danger");
        App.$("rec-status").textContent = "Recording mic audio...";
      } catch (_) {
        App.toast("MediaRecorder unsupported on this WebView");
      }
    };
  }

  /* ================== 3. DTMF ENCODER / GOERTZEL DECODER & 1750 HZ ================== */
  function playDualTone(f1, f2, ms) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!dtmfToneCtx || dtmfToneCtx.state === "closed") dtmfToneCtx = new AudioCtx();
    if (dtmfToneCtx.state === "suspended") dtmfToneCtx.resume().catch(() => {});
    const ctx = dtmfToneCtx;
    const nowT = ctx.currentTime;
    const durS = Math.max(0.04, ms / 1000);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.28, nowT);
    g.gain.setValueAtTime(0.28, nowT + durS - 0.008);
    g.gain.linearRampToValueAtTime(0.0001, nowT + durS);
    g.connect(ctx.destination);
    const o1 = ctx.createOscillator();
    o1.frequency.value = f1; o1.connect(g); o1.start(nowT); o1.stop(nowT + durS + 0.01);
    if (f2 > 0) {
      const o2 = ctx.createOscillator();
      o2.frequency.value = f2; o2.connect(g); o2.start(nowT); o2.stop(nowT + durS + 0.01);
    }
  }

  function dtmfFreqPair(ch) {
    const u = ch.toUpperCase();
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (DTMF_KEYS[r][c] === u) return [DTMF_ROWS[r], DTMF_COLS[c]];
      }
    }
    return null;
  }

  function goertzelMag(buf, sr, targetHz) {
    const N = buf.length;
    const k = Math.round((N * targetHz) / sr);
    const w = (2 * Math.PI * k) / N;
    const coeff = 2 * Math.cos(w);
    let q1 = 0, q2 = 0;
    for (let i = 0; i < N; i++) {
      const q0 = coeff * q1 - q2 + buf[i];
      q2 = q1; q1 = q0;
    }
    return q1 * q1 + q2 * q2 - q1 * q2 * coeff;
  }

  function renderDtmfTool() {
    Tools.toolShell("DTMF & 1750 Hz Burst", "radio", `
      <div class="card">
        <div class="card-head">
          <span>DTMF Keypad &amp; 1750 Hz Repeater Burst</span>
          <button id="btn-1750" class="mini-btn primary" type="button">1750 Hz</button>
        </div>
        <div style="display:grid; grid-template-columns:repeat(4,1fr); gap:6px;" id="dtmf-pad">
          ${DTMF_KEYS.flat().map((k) => `<button class="ctrl-btn" data-dk="${k}" type="button">${k}</button>`).join("")}
        </div>
        <div class="row-actions">
          <input id="dtmf-seq" type="text" value="*73#" style="flex:1;" placeholder="Macro e.g. *73#" />
          <button id="btn-dtmf-seq" class="mini-btn accent" type="button">PLAY SEQ</button>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <span>Live Mic DTMF Goertzel Decoder</span>
          <div class="row-actions">
            <button id="btn-dtmf-rx" class="mini-btn primary" type="button">DECODE RX</button>
            <button id="btn-dtmf-clr" class="mini-btn danger" type="button">CLR</button>
          </div>
        </div>
        <div id="dtmf-rx-out" class="mono" style="font-size:20px; font-weight:800; color:var(--cyan); min-height:28px;">${dtmfLog.join(" ") || "--"}</div>
      </div>
    `);

    App.$("btn-1750").onclick = () => {
      if (App.state.transport !== "OFFLINE" && Native && Native.sendToneBurst) {
        const tx10 = App.effectiveTxFreq10 ? App.effectiveTxFreq10() : App.state.radio.freq10;
        if (!App.isTxSafe(tx10)) { App.toast("TX outside Ham band"); return; }
        App.pushRfCfg && App.pushRfCfg();
        if (Native.sendToneBurst(tx10, 1750, 800)) App.toast(`RF 1750 Hz burst on ${App.fmtFreq(tx10)}`);
        else App.toast("Tone burst busy or blocked");
      } else {
        playDualTone(1750, 0, 800);
      }
    };
    App.$("dtmf-pad").querySelectorAll("[data-dk]").forEach((b) =>
      b.addEventListener("click", () => {
        const pair = dtmfFreqPair(b.dataset.dk);
        if (pair) playDualTone(pair[0], pair[1], 180);
      })
    );
    App.$("btn-dtmf-seq").onclick = () => {
      stopDtmfSeq();
      const seq = (App.$("dtmf-seq").value || "").split("");
      let step = 0;
      seq.forEach((ch) => {
        const pair = dtmfFreqPair(ch);
        if (pair) {
          dtmfSeqTimers.push(setTimeout(() => playDualTone(pair[0], pair[1], 140), step * 210));
          step++;
        }
      });
    };
    App.$("btn-dtmf-clr").onclick = () => App.confirmAction("Clear decoded DTMF log?", () => {
      dtmfLog = []; App.$("dtmf-rx-out").textContent = "--";
    });
    App.$("btn-dtmf-rx").onclick = async () => {
      if (dtmfRxRunning) {
        stopMicLoops();
        App.$("btn-dtmf-rx").textContent = "DECODE RX";
        App.$("btn-dtmf-rx").classList.remove("danger");
        return;
      }
      if (!(await ensureMic())) return;
      if (Tools.getActiveTool() !== "dtmf") { stopMicLoops(); return; }
      dtmfRxRunning = true;
      App.$("btn-dtmf-rx").textContent = "STOP RX";
      App.$("btn-dtmf-rx").classList.add("danger");
      const timeBuf = new Float32Array(1024);
      const loop = () => {
        if (!dtmfRxRunning || Tools.getActiveTool() !== "dtmf") { stopMicLoops(); return; }
        micAnalyser.getFloatTimeDomainData(timeBuf);
        let energy = 0;
        for (let i = 0; i < timeBuf.length; i++) energy += timeBuf[i] * timeBuf[i];
        if (energy > 0.015) {
          const rM = DTMF_ROWS.map((f) => goertzelMag(timeBuf, micCtx.sampleRate, f));
          const cM = DTMF_COLS.map((f) => goertzelMag(timeBuf, micCtx.sampleRate, f));
          const rSorted = [...rM].sort((a, b) => b - a);
          const cSorted = [...cM].sort((a, b) => b - a);
          const maxR = rSorted[0], secR = rSorted[1] || 0;
          const maxC = cSorted[0], secC = cSorted[1] || 0;
          const ri = rM.indexOf(maxR), ci = cM.indexOf(maxC);
          const twistOk = maxR > maxC * 0.2 && maxR < maxC * 5.0;
          if (maxR > 12 && maxC > 12 && maxR > secR * 2.5 && maxC > secC * 2.5 && twistOk) {
            const key = DTMF_KEYS[ri][ci];
            const now = performance.now();
            if (key !== dtmfLastKey || now - dtmfLastAt > 260) {
              dtmfLastKey = key; dtmfLastAt = now;
              dtmfLog.push(key);
              if (dtmfLog.length > 40) dtmfLog.shift();
              if (App.$("dtmf-rx-out")) App.$("dtmf-rx-out").textContent = dtmfLog.join(" ");
            }
          }
        }
        micRaf = requestAnimationFrame(loop);
      };
      micRaf = requestAnimationFrame(loop);
    };
  }

  /* ================== 4. BAND WATCH + ANTENNA A/B BENCHMARK + RFI ================== */
  function bindBandWatchListClicks() {
    const listEl = App.$("bw-list");
    if (!listEl) return;
    listEl.querySelectorAll("[data-bw-tune]").forEach((b) =>
      b.addEventListener("click", () => {
        bwState.running = false;
        const f10 = Number(b.dataset.bwTune);
        Native && Native.tune(f10, bwState.am, true);
        App.switchTab("radio");
      })
    );
  }

  function updateBandWatchUi() {
    const stEl = App.$("bw-status");
    const listEl = App.$("bw-list");
    const entries = Object.values(bwState.log).sort((a, b) => b.hits - a.hits || b.peakDb - a.peakDb);
    if (stEl) stEl.textContent = bwState.running ? `Watching... Pass #${bwState.passes}` : "Idle";
    if (listEl) {
      listEl.innerHTML = entries.length ? entries.map((e) => `
        <div class="list-row">
          <div class="list-row-main">
            <div class="list-row-title mono">${App.fmtFreq(e.freq10)} <span class="badge">${e.hits}x</span></div>
            <div class="list-row-sub">Peak ${e.peakDb - 160} dBm &middot; First ${e.firstTs} &middot; Last ${e.lastTs}</div>
          </div>
          <button class="mini-btn primary" data-bw-tune="${e.freq10}" type="button">TUNE</button>
        </div>
      `).join("") : `<div class="muted small">No triggered signals logged yet</div>`;
      bindBandWatchListClicks();
    }
  }

  function updateAntUi() {
    const abEl = App.$("ant-ab-readout");
    const resEl = App.$("ant-res");
    if (abEl) {
      abEl.textContent = `A: ${antState.avgA != null ? (antState.avgA - 160).toFixed(1) + "dBm" : "--"} | B: ${antState.avgB != null ? (antState.avgB - 160).toFixed(1) + "dBm" : "--"}`;
    }
    if (resEl && antState.step === "IDLE") {
      resEl.textContent = (antState.avgA != null && antState.avgB != null)
        ? `Delta (B - A): ${(antState.avgB - antState.avgA) >= 0 ? "+" : ""}${(antState.avgB - antState.avgA).toFixed(1)} dB (${antState.avgB >= antState.avgA ? "Antenna B Wins" : "Antenna A Wins"})`
        : "Sample steady signal on A then B for 5 seconds";
    }
  }

  function updateRfiUi() {
    const rfiEl = App.$("rfi-out");
    if (!rfiEl) return;
    rfiEl.innerHTML = rfiBins.length
      ? rfiBins.map((r) => `<div class="list-row"><span class="mono small">${App.escHtml(r.label)}</span><span class="badge">${r.avgDb} dBm</span></div>`).join("")
      : `<div class="muted small">Ranks sub-bands from cleanest to noisiest RFI</div>`;
  }

  function renderBandWatchTool() {
    const entries = Object.values(bwState.log).sort((a, b) => b.hits - a.hits || b.peakDb - a.peakDb);
    const diffStr = (antState.avgA != null && antState.avgB != null)
      ? `Delta (B - A): ${(antState.avgB - antState.avgA) >= 0 ? "+" : ""}${(antState.avgB - antState.avgA).toFixed(1)} dB (${antState.avgB >= antState.avgA ? "Antenna B Wins" : "Antenna A Wins"})`
      : "Sample steady signal on A then B for 5 seconds";

    Tools.toolShell("24h Band Watch & Antenna Bench", "scan", `
      <div class="card">
        <div class="card-head">
          <span>24h Triggered Band Watch</span>
          <div class="row-actions">
            <button id="btn-bw-run" class="mini-btn ${bwState.running ? "danger" : "primary"}" type="button">${bwState.running ? "STOP" : "WATCH"}</button>
            <button id="btn-bw-clr" class="mini-btn danger" type="button">CLR</button>
          </div>
        </div>
        <div class="form-grid">
          <label>Start MHz<input id="bw-start" type="number" step="0.025" value="${bwState.startMhz}" /></label>
          <label>End MHz<input id="bw-end" type="number" step="0.025" value="${bwState.endMhz}" /></label>
          <label>Mode<select id="bw-am"><option value="0" ${!bwState.am ? "selected" : ""}>FM</option><option value="1" ${bwState.am ? "selected" : ""}>AM</option></select></label>
          <label>Thresh +dB<input id="bw-thr" type="number" min="4" max="30" value="${bwState.thresh}" /></label>
        </div>
        <div id="bw-status" class="mono small muted">${bwState.running ? `Watching... Pass #${bwState.passes}` : "Idle"}</div>
        <div id="bw-list" class="list-box compact">
          ${entries.length ? entries.map((e) => `
            <div class="list-row">
              <div class="list-row-main">
                <div class="list-row-title mono">${App.fmtFreq(e.freq10)} <span class="badge">${e.hits}x</span></div>
                <div class="list-row-sub">Peak ${e.peakDb - 160} dBm &middot; First ${e.firstTs} &middot; Last ${e.lastTs}</div>
              </div>
              <button class="mini-btn primary" data-bw-tune="${e.freq10}" type="button">TUNE</button>
            </div>
          `).join("") : `<div class="muted small">No triggered signals logged yet</div>`}
        </div>
      </div>

      <div class="card">
        <div class="card-head"><span>Antenna A / B Gain Benchmark (5s avg)</span></div>
        <div class="form-grid">
          <label>Ref Freq (MHz)<input id="ant-freq" type="number" step="0.005" value="${antState.freqMhz}" /></label>
          <div id="ant-ab-readout" class="mono small" style="align-self:end; color:var(--cyan);">A: ${antState.avgA != null ? (antState.avgA - 160).toFixed(1) + "dBm" : "--"} | B: ${antState.avgB != null ? (antState.avgB - 160).toFixed(1) + "dBm" : "--"}</div>
        </div>
        <div class="row-actions">
          <button id="btn-ant-a" class="ctrl-btn primary" style="flex:1;" type="button">SAMPLE ANT A (5s)</button>
          <button id="btn-ant-b" class="ctrl-btn accent" style="flex:1;" type="button">SAMPLE ANT B (5s)</button>
        </div>
        <div id="ant-res" class="mono small" style="color:var(--green);">${diffStr}</div>
      </div>

      <div class="card">
        <div class="card-head">
          <span>RFI Noise Floor Profiler</span>
          <button id="btn-rfi-run" class="mini-btn accent" type="button">PROFILE BAND</button>
        </div>
        <div id="rfi-out" class="list-box compact">${rfiBins.length ? rfiBins.map((r) => `<div class="list-row"><span class="mono small">${App.escHtml(r.label)}</span><span class="badge">${r.avgDb} dBm</span></div>`).join("") : `<div class="muted small">Ranks sub-bands from cleanest to noisiest RFI</div>`}</div>
      </div>
    `);

    App.$("btn-bw-run").onclick = () => {
      if (bwState.running) {
        bwState.running = false;
        Native && Native.specStop();
        renderBandWatchTool();
        return;
      }
      if (App.state.transport === "OFFLINE") { App.toast("Connect radio or start Demo first"); return; }
      const sMhz = Number(App.$("bw-start").value || 144.0);
      const eMhz = Number(App.$("bw-end").value || 146.0);
      const s10 = Math.round(sMhz * 100000);
      const e10 = Math.round(eMhz * 100000);
      if (!Number.isFinite(s10) || !Number.isFinite(e10) || s10 < 1800000 || e10 > 60000000 || e10 <= s10) {
        App.toast("Invalid Band Watch range (18-600 MHz, Start < End)");
        return;
      }
      App.stopSpectrumAndScan();
      rfiScanRunning = false;
      bwState.startMhz = sMhz;
      bwState.endMhz = eMhz;
      bwState.am = App.$("bw-am").value === "1";
      bwState.thresh = Math.max(4, Math.min(30, Number(App.$("bw-thr").value || 12)));
      const step10 = Math.max(1250, Math.round((e10 - s10) / 119));
      const bins = Math.min(240, Math.max(12, Math.floor((e10 - s10) / step10) + 1));
      bwState.passes = 0;
      bwState.floor = new Array(bins).fill(120);
      bwState.running = true;
      Native && Native.specStart(s10, step10, bins, bwState.am);
      renderBandWatchTool();
    };
    App.$("btn-bw-clr").onclick = () => { bwState.log = {}; updateBandWatchUi(); };
    bindBandWatchListClicks();

    const startAntBench = (which) => {
      if (App.state.transport === "OFFLINE") { App.toast("Connect radio or start Demo first"); return; }
      const fMhz = Number(App.$("ant-freq").value || 145.6);
      const f10 = Math.round(fMhz * 100000);
      if (!Number.isFinite(f10) || f10 < 1800000 || f10 > 60000000) {
        App.toast("Invalid ref freq (18-600 MHz)");
        return;
      }
      App.stopSpectrumAndScan();
      antState.freqMhz = fMhz;
      Native && Native.tune(f10, false, false);
      if (which === "A") antState.samplesA = []; else antState.samplesB = [];
      antState.step = which;
      antState.tickEndMs = Date.now() + 5000;
      App.$("ant-res").textContent = `Sampling Antenna ${which} for 5 seconds...`;
    };
    App.$("btn-ant-a").onclick = () => startAntBench("A");
    App.$("btn-ant-b").onclick = () => startAntBench("B");

    App.$("btn-rfi-run").onclick = () => {
      if (App.state.transport === "OFFLINE") { App.toast("Connect radio or start Demo first"); return; }
      App.stopSpectrumAndScan();
      bwState.running = false;
      rfiScanRunning = true;
      rfiBins = [];
      rfiAcc = [];
      rfiMeta = null;
      App.$("rfi-out").innerHTML = `<div class="muted small">Sweeping 140-170 MHz VHF band...</div>`;
      Native && Native.specStart(14000000, 30000, 100, false);
    };
  }

  /* ================== 5. AR SKY-VIEW (CAMERA + COMPASS + SAT/REPEATER HUD) ================== */
  function renderArSkyTool() {
    Tools.toolShell("AR Sky-View (Sat & Repeater HUD)", "map", `
      <div style="position:relative; width:100%; height:430px; border-radius:10px; overflow:hidden; border:1px solid var(--border); background:#040812;">
        <video id="ar-video" autoplay playsinline muted style="width:100%; height:100%; object-fit:cover;"></video>
        <canvas id="cv-ar-hud" width="360" height="430" style="position:absolute; inset:0; width:100%; height:100%; pointer-events:none;"></canvas>
      </div>
      <div class="row-actions">
        <button id="btn-ar-cam" class="ctrl-btn primary" style="flex:1;" type="button">START CAMERA</button>
        <button id="btn-ar-hold" class="ctrl-btn" type="button">${arOrient.held ? "RESUME" : "HOLD"}</button>
        <button id="btn-ar-stop" class="ctrl-btn danger" type="button">STOP</button>
      </div>
      <div class="row-actions">
        <button id="btn-ar-az-l" class="mini-btn" style="flex:1;" type="button">AZ -5&deg;</button>
        <button id="btn-ar-az-z" class="mini-btn" type="button">CAL 0&deg;</button>
        <button id="btn-ar-az-r" class="mini-btn" style="flex:1;" type="button">AZ +5&deg;</button>
      </div>
      <div class="muted small">Point rear camera toward sky/horizon. Use HOLD to freeze overlay or AZ trim if magnetic interference shifts heading.</div>
    `);

    const applyOrientation = (e, isAbs) => {
      if (arOrient.held) return;
      if (!isAbs && arOrient.hasAbs) return;
      if (isAbs && e.alpha != null) arOrient.hasAbs = true;

      let rawAz = null;
      let rawEl = arOrient.pitch;
      if (e.webkitCompassHeading != null) {
        arOrient.hasAbs = true;
        rawAz = e.webkitCompassHeading;
        if (e.beta != null) rawEl = Math.max(-25, Math.min(90, e.beta - 90));
      } else if (e.alpha != null && e.beta != null && e.gamma != null) {
        const d2r = Math.PI / 180;
        const a = e.alpha * d2r, b = e.beta * d2r, g = e.gamma * d2r;
        const cA = Math.cos(a), sA = Math.sin(a);
        const cB = Math.cos(b), sB = Math.sin(b);
        const cG = Math.cos(g), sG = Math.sin(g);
        // Rear camera look vector (0, 0, -1) in ENU world frame (Z-X'-Y'')
        const wx = -(cA * sG + sA * sB * cG);
        const wy = -sA * sG + cA * sB * cG;
        const wz = -cB * cG;
        rawAz = ((Math.atan2(wx, wy) * 180) / Math.PI + 360) % 360;
        rawEl = Math.max(-35, Math.min(90, (Math.asin(Math.max(-1, Math.min(1, wz))) * 180) / Math.PI));
      }

      if (rawAz != null && Number.isFinite(rawAz)) {
        const rad = (rawAz * Math.PI) / 180;
        arOrient.sSin = arOrient.sSin * 0.78 + Math.sin(rad) * 0.22;
        arOrient.sCos = arOrient.sCos * 0.78 + Math.cos(rad) * 0.22;
        const smoothAz = ((Math.atan2(arOrient.sSin, arOrient.sCos) * 180) / Math.PI + 360) % 360;
        arOrient.hdg = (smoothAz + arOrient.offsetDeg + 360) % 360;
      }
      if (Number.isFinite(rawEl)) {
        arOrient.pitch = arOrient.pitch * 0.78 + rawEl * 0.22;
      }
    };

    if (!arOrient.bound && window.DeviceOrientationEvent) {
      arOrient.bound = true;
      window.addEventListener("deviceorientationabsolute", (e) => applyOrientation(e, true));
      window.addEventListener("deviceorientation", (e) => applyOrientation(e, Boolean(e.absolute)));
    }

    const drawHud = () => {
      if (Tools.getActiveTool() !== "arsky") { stopArCamera(); return; }
      const cv = App.$("cv-ar-hud");
      if (!cv) return;
      const ctx = cv.getContext("2d");
      const W = cv.width, H = cv.height;
      ctx.clearRect(0, 0, W, H);

      // Center crosshair + inclinometer
      ctx.strokeStyle = "rgba(0,229,255,0.65)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, 24, 0, Math.PI * 2);
      ctx.moveTo(W / 2 - 34, H / 2); ctx.lineTo(W / 2 - 10, H / 2);
      ctx.moveTo(W / 2 + 10, H / 2); ctx.lineTo(W / 2 + 34, H / 2);
      ctx.moveTo(W / 2, H / 2 - 34); ctx.lineTo(W / 2, H / 2 - 10);
      ctx.moveTo(W / 2, H / 2 + 10); ctx.lineTo(W / 2, H / 2 + 34);
      ctx.stroke();

      ctx.fillStyle = "rgba(8,11,16,0.72)";
      ctx.fillRect(0, 0, W, 28);
      ctx.fillStyle = arOrient.held ? "#ffb300" : "#00e5ff";
      ctx.font = "bold 11px monospace";
      const srcTag = arOrient.held ? "HELD" : (arOrient.hasAbs ? "COMPASS" : "GYRO");
      const offStr = arOrient.offsetDeg ? ` ${arOrient.offsetDeg >= 0 ? "+" : ""}${arOrient.offsetDeg}°` : "";
      ctx.fillText(`AZ: ${Math.round(arOrient.hdg)}°${offStr}  EL: ${Math.round(arOrient.pitch)}°  [${srcTag}]`, 10, 18);

      const wrapDiff = (a, b) => ((a - b + 540) % 360) - 180;
      const fovAz = 70, fovEl = 70;

      // Plot Satellites
      const sats = Tools.getSatellites ? Tools.getSatellites() : [];
      sats.forEach((s) => {
        const dx = wrapDiff(s.azDeg, arOrient.hdg);
        const dy = s.elDeg - arOrient.pitch;
        if (Math.abs(dx) <= fovAz / 2 && Math.abs(dy) <= fovEl / 2) {
          const px = W / 2 + (dx / (fovAz / 2)) * (W / 2);
          const py = H / 2 - (dy / (fovEl / 2)) * (H / 2);
          ctx.fillStyle = s.elDeg >= 0 ? "#e879f9" : "#8b9bb5";
          ctx.beginPath(); ctx.arc(px, py, 7, 0, Math.PI * 2); ctx.fill();
          ctx.font = "bold 11px sans-serif";
          ctx.fillText(`${s.name} (${s.elDeg}°)`, px + 10, py + 4);
        }
      });

      // Plot Repeaters on Horizon (el=2°)
      const g = App.activeGps();
      const myLat = g.valid ? g.lat : 39.9208, myLon = g.valid ? g.lon : 32.8541;
      const reps = Tools.getRepeaters ? Tools.getRepeaters() : [];
      reps.forEach((r) => {
        if (r.lat == null || r.lon == null) return;
        const d = App.haversineKm(myLat, myLon, r.lat, r.lon);
        if (d.km > 150) return;
        const dx = wrapDiff(d.brg, arOrient.hdg);
        const dy = 2 - arOrient.pitch;
        if (Math.abs(dx) <= fovAz / 2 && Math.abs(dy) <= fovEl / 2) {
          const px = W / 2 + (dx / (fovAz / 2)) * (W / 2);
          const py = H / 2 - (dy / (fovEl / 2)) * (H / 2);
          ctx.fillStyle = "#00e676";
          ctx.fillRect(px - 4, py - 4, 8, 8);
          ctx.font = "10px monospace";
          ctx.fillText(`${r.call} (${d.km.toFixed(0)}km)`, px + 8, py + 3);
        }
      });

      arRaf = requestAnimationFrame(drawHud);
    };

    App.$("btn-ar-hold").onclick = () => {
      arOrient.held = !arOrient.held;
      App.$("btn-ar-hold").textContent = arOrient.held ? "RESUME" : "HOLD";
      App.toast(arOrient.held ? "HUD heading frozen" : "HUD tracking live");
    };
    App.$("btn-ar-az-l").onclick = () => {
      arOrient.offsetDeg = ((arOrient.offsetDeg - 5 + 540) % 360) - 180;
      arOrient.hdg = (arOrient.hdg - 5 + 360) % 360;
    };
    App.$("btn-ar-az-r").onclick = () => {
      arOrient.offsetDeg = ((arOrient.offsetDeg + 5 + 540) % 360) - 180;
      arOrient.hdg = (arOrient.hdg + 5) % 360;
    };
    App.$("btn-ar-az-z").onclick = () => {
      arOrient.hdg = (arOrient.hdg - arOrient.offsetDeg + 360) % 360;
      arOrient.offsetDeg = 0;
      App.toast("Azimuth trim reset to 0°");
    };
    App.$("btn-ar-stop").onclick = stopArCamera;
    App.$("btn-ar-cam").onclick = async () => {
      stopArCamera();
      try {
        arStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (Tools.getActiveTool() !== "arsky") { stopArCamera(); return; }
        App.$("ar-video").srcObject = arStream;
      } catch (_) {
        if (Tools.getActiveTool() !== "arsky") return;
        App.toast("Camera unavailable — using Dark Sky Radar HUD");
      }
      if (!Tools.getSatellites().length && Native && Native.loadSatPasses) {
        const g = App.activeGps();
        Native.loadSatPasses(g.lat || 39.9208, g.lon || 32.8541, false);
      }
      arRaf = requestAnimationFrame(drawHud);
    };
    arRaf = requestAnimationFrame(drawHud);
  }

  /* ================== PUBLIC DISPATCH & HOOKS ================== */
  window.H9Pro = {
    init() {
      App = window.H9App;
      Tools = window.H9Tools;
    },
    stopMedia() {
      sstvDecodeToken++;
      stopSstvTx();
      stopDtmfSeq();
      stopMicLoops();
      stopArCamera();
    },
    stopRf() {
      bwState.running = false;
      rfiScanRunning = false;
      antState.step = "IDLE";
    },
    openTool(id) {
      window.H9Pro.stopMedia();
      switch (id) {
        case "sstv": renderSstvTool(); break;
        case "audiowf": renderAudioWfTool(); break;
        case "dtmf": renderDtmfTool(); break;
        case "bandwatch": renderBandWatchTool(); break;
        case "arsky": renderArSkyTool(); break;
      }
    },
    onIncomingMsg(d) {
      if (!App || !App.state.settings.awayBot || d.ackForId || d.rejForId) return;
      const src = (d.src || "").toUpperCase().trim();
      const me = (App.state.settings.callsign || "").toUpperCase().trim();
      const myBase = me.split("-")[0];
      const addr = (d.addressee || "").toUpperCase().trim();
      if (!src || src === me || src === "N0CALL" || !me || me === "N0CALL") return;
      if (addr !== me && (!myBase || addr !== myBase)) return;
      const now = Date.now();
      if (awayCooldown[src] && now - awayCooldown[src] < 120000) return;
      const reply = App.state.settings.awayText || "Mobil QRT, mesaj alindi 73";
      const route = App.state.transport !== "OFFLINE" ? "RF" : "NET";
      if (route === "RF" && !App.isTxSafe(App.state.settings.aprsFreq10)) return;
      awayCooldown[src] = now;
      const id = String((App.state.msgSeq++ % 99) + 1);
      Native && Native.sendAprsMessage(
        App.state.settings.aprsFreq10, me, App.state.settings.path, src, reply, id, route,
        App.state.settings.aprsIsHost || "euro.aprs2.net",
        Number(App.state.settings.aprsIsPort || 14580),
        App.state.settings.passcode || ""
      );
    },
    onEvent(ev) {
      if (!App || !ev) return;
      if (ev.type === "status" && antState.step !== "IDLE") {
        const db = ev.data.rssiDb || 30;
        if (antState.step === "A") antState.samplesA.push(db);
        else if (antState.step === "B") antState.samplesB.push(db);
        if (Date.now() >= antState.tickEndMs) {
          const which = antState.step;
          const arr = which === "A" ? antState.samplesA : antState.samplesB;
          const avg = arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : db;
          if (which === "A") antState.avgA = avg; else antState.avgB = avg;
          antState.step = "IDLE";
          App.toast(`Antenna ${which} Avg: ${(avg - 160).toFixed(1)} dBm`);
          if (Tools.getActiveTool() === "bandwatch") updateAntUi();
        }
      } else if (ev.type === "spec_chunk") {
        const d = ev.data;
        const bins = d.bins || [];
        const off = d.offset || 0;
        if (bwState.running) {
          for (let i = 0; i < bins.length; i++) {
            const idx = off + i;
            if (idx < bwState.floor.length) {
              if (bwState.passes < 2) bwState.floor[idx] = Math.min(bwState.floor[idx], bins[i]);
              else if (bins[i] >= bwState.floor[idx] + bwState.thresh) {
                const f10 = d.start10 + idx * d.step10;
                const ts = new Date().toTimeString().slice(0, 8);
                const prev = bwState.log[f10] || { freq10: f10, hits: 0, peakDb: 0, firstTs: ts, lastTs: ts };
                prev.hits += 1;
                prev.peakDb = Math.max(prev.peakDb, bins[i]);
                prev.lastTs = ts;
                bwState.log[f10] = prev;
              }
            }
          }
          if (off + bins.length >= d.total) {
            bwState.passes += 1;
            if (Tools.getActiveTool() === "bandwatch") updateBandWatchUi();
          }
        } else if (rfiScanRunning) {
          for (let i = 0; i < bins.length; i++) {
            rfiAcc[off + i] = bins[i];
          }
          rfiMeta = { start10: d.start10, step10: d.step10, total: d.total };
          if (off + bins.length >= d.total) {
            rfiScanRunning = false;
            Native && Native.specStop();
            const full = rfiAcc.slice(0, rfiMeta.total);
            const groups = 5;
            const size = Math.max(1, Math.floor(full.length / groups));
            rfiBins = [];
            for (let g = 0; g < groups; g++) {
              const sIdx = g * size;
              const eIdx = g === groups - 1 ? full.length : Math.min(full.length, (g + 1) * size);
              const slice = full.slice(sIdx, eIdx);
              if (!slice.length) continue;
              const avg = Math.round(slice.reduce((a, b) => a + b, 0) / slice.length) - 160;
              const fA = App.fmtFreq(rfiMeta.start10 + sIdx * rfiMeta.step10).slice(0, 7);
              const fB = App.fmtFreq(rfiMeta.start10 + Math.max(sIdx, eIdx - 1) * rfiMeta.step10).slice(0, 7);
              rfiBins.push({ label: `${fA}-${fB} MHz`, avgDb: avg });
            }
            rfiBins.sort((a, b) => a.avgDb - b.avgDb);
            if (Tools.getActiveTool() === "bandwatch") updateRfiUi();
          }
        }
      }
    },
  };
})();
