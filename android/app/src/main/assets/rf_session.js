/* H9 Command v1.7.0 — Mutually-exclusive RF, Audio, Mic, and Camera Session Coordinator */
(function () {
  "use strict";

  // Services that run over Internet/GPS (APRS-IS RX/upload, ISS tracker) must never
  // be torn down or treated as mutually exclusive with RF/Audio/Mic/Camera hardware.
  const NON_INTERFERE_IDS = new Set([
    "aprsis",
    "aprs-is",
    "aprs_is",
    "aprsisrx",
    "iss",
    "isstracker",
    "gps",
  ]);

  // Owners bound to the active tool view (mic, camera, or live tone UI) that should
  // automatically stop when navigating away from the tool tab or switching tools.
  const TOOL_VIEW_OWNERS = new Set(["sstv", "audiowf", "dtmf", "arsky"]);

  const owners = new Map(); // id -> { stopFn, stopOnLeaveTool }
  const stopping = new Set();
  let currentOwner = null;
  let currentTab = "";
  let currentTool = "";

  function normId(id) {
    return id == null ? "" : String(id).trim();
  }

  function invokeStop(id, reason) {
    const key = normId(id);
    if (!key || NON_INTERFERE_IDS.has(key) || stopping.has(key)) return false;
    const entry = owners.get(key);
    if (!entry || typeof entry.stopFn !== "function") return false;

    stopping.add(key);
    try {
      entry.stopFn(reason);
    } catch (_) {
      // Isolate teardown failures so other registered modules still clean up.
    } finally {
      stopping.delete(key);
    }
    if (currentOwner === key) {
      currentOwner = null;
    }
    return true;
  }

  function register(id, stopFn, opts) {
    const key = normId(id);
    if (!key || NON_INTERFERE_IDS.has(key) || typeof stopFn !== "function") {
      return () => {};
    }
    const stopOnLeaveTool = opts && typeof opts.stopOnLeaveTool === "boolean"
      ? opts.stopOnLeaveTool
      : TOOL_VIEW_OWNERS.has(key);
    owners.set(key, { stopFn, stopOnLeaveTool });
    return function unregister() {
      const cur = owners.get(key);
      if (cur && cur.stopFn === stopFn) {
        owners.delete(key);
        if (currentOwner === key) currentOwner = null;
      }
    };
  }

  function stopAllExcept(keepId) {
    const keep = normId(keepId);
    const stopped = [];
    for (const key of Array.from(owners.keys())) {
      if (key === keep) continue;
      if (invokeStop(key, keep)) {
        stopped.push(key);
      }
    }
    if (currentOwner && currentOwner !== keep) {
      currentOwner = null;
    }
    return stopped;
  }

  function acquire(id, opts) {
    const key = normId(id);
    if (!key || NON_INTERFERE_IDS.has(key)) return false;
    if (currentOwner !== key) {
      stopAllExcept(key);
      currentOwner = key;
    }
    if (opts && typeof opts.onAcquire === "function") {
      try {
        opts.onAcquire(key);
      } catch (_) {}
    }
    return true;
  }

  function release(id) {
    const key = normId(id);
    if (!key) {
      currentOwner = null;
      return true;
    }
    if (currentOwner === key) {
      currentOwner = null;
      return true;
    }
    return false;
  }

  function activeOwner() {
    return currentOwner;
  }

  function onTabChanged(tabId) {
    const nextTab = normId(tabId);
    const prevTab = currentTab;
    currentTab = nextTab;

    if (prevTab === "tool" && nextTab !== "tool") {
      for (const [key, entry] of Array.from(owners.entries())) {
        if (entry.stopOnLeaveTool) {
          invokeStop(key, "tab:" + nextTab);
        }
      }
    } else if (nextTab && nextTab !== "tool") {
      for (const [key, entry] of Array.from(owners.entries())) {
        if (entry.stopOnLeaveTool && currentOwner === key) {
          invokeStop(key, "tab:" + nextTab);
        }
      }
    }
  }

  function onToolChanged(toolId) {
    const nextTool = normId(toolId);
    currentTool = nextTool;
    for (const [key, entry] of Array.from(owners.entries())) {
      if (entry.stopOnLeaveTool && key !== nextTool) {
        invokeStop(key, "tool:" + nextTool);
      }
    }
  }

  window.H9Session = {
    register,
    acquire,
    release,
    stopAllExcept,
    activeOwner,
    onTabChanged,
    onToolChanged,
  };
})();
