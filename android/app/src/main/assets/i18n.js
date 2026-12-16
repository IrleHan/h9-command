/* H9 Command v1.7.0 — Internationalization (EN / TR) & Theme Registry */
(function () {
  "use strict";

  const STORAGE_LANG_KEY = "h9_lang";
  const STORAGE_THEME_KEY = "h9_theme";

  const THEMES = [
    { id: "dark", labelEn: "Classic Dark Slate", labelTr: "Klasik Koyu", barHex: "#080b10", lightBars: false },
    { id: "amoled-cyan", labelEn: "AMOLED Black + Cyan", labelTr: "AMOLED Siyah + Camgöbeği", barHex: "#000000", lightBars: false },
    { id: "amoled-blue", labelEn: "AMOLED Black + Blue", labelTr: "AMOLED Siyah + Mavi", barHex: "#000000", lightBars: false },
    { id: "amoled-red", labelEn: "AMOLED Tactical Red", labelTr: "AMOLED Taktik Kırmızı", barHex: "#000000", lightBars: false },
    { id: "amoled-yellow", labelEn: "AMOLED High-Vis Yellow", labelTr: "AMOLED Yüksek Kontrast Sarı", barHex: "#000000", lightBars: false },
    { id: "light", labelEn: "Daylight High-Contrast", labelTr: "Gündüz Yüksek Kontrast", barHex: "#f3f6fb", lightBars: true },
  ];

  const DICT = {
    en: {
      "nav.map": "MAP",
      "nav.spec": "SPECTRUM",
      "nav.radio": "RADIO",
      "nav.aprs": "APRS",
      "nav.scan": "SCAN",
      "top.tools": "Tools Menu",
      "top.settings": "Settings",
      "top.offline": "OFFLINE",
      "top.gps": "GPS",
      "map.dark": "Dark",
      "map.osm": "OSM",
      "map.topo": "Topo",
      "map.sat": "Sat",
      "map.hint": "Long-press map to drop & TX custom APRS pin",
      "map.iss_title": "Toggle Live ISS Tracker",
      "map.grayline_title": "Toggle Day/Night Grayline",
      "map.locate_title": "Center on My GPS",
      "map.beacon_title": "Send GPS Beacon",
      "spec.start": "START",
      "spec.stop": "STOP",
      "spec.clr_pk": "CLR PK",
      "spec.apply": "APPLY",
      "spec.tap_hint": "Tap spectrum or waterfall to tune",
      "spec.custom": "Custom Range (MHz)",
      "radio.vfo": "VFO",
      "radio.channel": "CHANNEL",
      "radio.keypad": "KEYPAD",
      "radio.save_ch": "+ SAVE CH",
      "radio.ptt_idle": "HOLD TO PTT (BAND SAFE)",
      "radio.rf_cfg": "RF Config",
      "radio.copy_tone": "TX=RX TONE",
      "radio.hide": "HIDE",
      "radio.show": "SHOW",
      "radio.phone_audio": "Phone Voice Audio (Silent Radio)",
      "radio.reset": "RESET",
      "radio.close_call": "Close Call (Near-Field RF Counter)",
      "radio.catch": "CATCH",
      "radio.clr": "CLR",
      "radio.sync": "SYNC RADIO",
      "radio.ch_search": "Search channel name, number or MHz...",
      "aprs.gps_menu": "GPS MENU",
      "aprs.rx": "RX APRS",
      "aprs.send_gps": "SEND GPS",
      "aprs.tx_route": "APRS TX Route & aprs.fi Upload",
      "aprs.live_rx_title": "Live aprs.fi RX Feed",
      "aprs.live_rx": "LIVE RX",
      "aprs.composer": "APRS Quick Composer (3-Way Send)",
      "aprs.send_rf": "SEND RF",
      "aprs.msg_ph": "Message or status text...",
      "aprs.qth_presets": "Saved QTH Presets",
      "aprs.capture_gps": "+ CAPTURE GPS",
      "aprs.custom": "+ CUSTOM",
      "aprs.chat": "APRS Chat (WhatsApp Style)",
      "aprs.add_call": "+ CALLSIGN",
      "aprs.chat_ph": "Message APRS station...",
      "aprs.send": "SEND",
      "aprs.feed": "Live Packet Feed",
      "scan.title": "Smart Activity Scanner",
      "scan.start": "START SCAN",
      "scan.stop": "STOP SCAN",
      "scan.clear_hits": "CLEAR HITS",
      "scan.tone_title": "CTCSS / DCS Tone Scan",
      "scan.tone_start": "SCAN TONE",
      "scan.ranked": "Ranked Active Frequencies",
      "scan.skip": "Scanner Skip List",
      "conn.title": "Radio Connection",
      "conn.ble_reconnect": "Reconnect Last TD-H9",
      "conn.ble_scan": "Scan Bluetooth LE (TD-H9 KISS)",
      "conn.is_rx": "Live aprs.fi RX Feed (Internet)",
      "conn.iss": "Track ISS Live (Space Station)",
      "conn.demo": "Start Live Demo Simulator (Turkey)",
      "conn.disconnect": "Disconnect",
      "conn.auto_reconn": "Auto-reconnect last TD-H9 on launch",
      "conn.nearby": "Nearby BLE Devices",
      "settings.title": "Settings",
      "settings.tx_region": "TX Amateur Band Region",
      "settings.callsign": "My Callsign-SSID",
      "settings.comment": "Fixed Comment",
      "settings.symbol": "APRS Symbol",
      "settings.path": "APRS Path",
      "settings.aprs_freq": "APRS Frequency (MHz)",
      "settings.is_host": "APRS-IS Host",
      "settings.is_port": "Port",
      "settings.is_pass": "APRS-IS Passcode (Licensed Callsign Required)",
      "settings.clear_cache": "CLEAR CACHE",
      "settings.save": "SAVE SETTINGS",
      "settings.theme": "Appearance Theme",
      "settings.language": "Language",
      "gps.title": "GPS Source Menu",
      "gps.auto": "AUTO",
      "gps.phone": "PHONE GPS",
      "gps.radio": "RADIO GPS",
      "gps.sel_phone": "SELECT PHONE GPS",
      "gps.sel_radio": "SELECT RADIO GPS",
      "gps.center": "Center Map",
      "gps.perm": "Request GPS Perm",
      "drawer.subtitle": "Toolbox & Amateur Radio Suite",
    },
    tr: {
      "nav.map": "HARİTA",
      "nav.spec": "SPEKTRUM",
      "nav.radio": "TELSİZ",
      "nav.aprs": "APRS",
      "nav.scan": "TARAMA",
      "top.tools": "Araçlar Menüsü",
      "top.settings": "Ayarlar",
      "top.offline": "ÇEVRİMDIŞI",
      "top.gps": "GPS",
      "map.dark": "Koyu",
      "map.osm": "OSM",
      "map.topo": "Topo",
      "map.sat": "Uydu",
      "map.hint": "Özel APRS pini bırakıp TX yapmak için haritaya uzun basın",
      "map.iss_title": "Canlı ISS Takibi",
      "map.grayline_title": "Gece/Gündüz Sınırı",
      "map.locate_title": "GPS Konumuma Odaklan",
      "map.beacon_title": "GPS Beacon Gönder",
      "spec.start": "BAŞLAT",
      "spec.stop": "DURDUR",
      "spec.clr_pk": "PİK SİL",
      "spec.apply": "UYGULA",
      "spec.tap_hint": "Ayarlamak için spektrum veya şelaleye dokunun",
      "spec.custom": "Özel Aralık (MHz)",
      "radio.vfo": "VFO",
      "radio.channel": "KANAL",
      "radio.keypad": "TUŞ TAKIMI",
      "radio.save_ch": "+ KANAL KAYDET",
      "radio.ptt_idle": "BAS KONUŞ (BAND KORUMALI)",
      "radio.rf_cfg": "RF Ayarları",
      "radio.copy_tone": "TX=RX TON",
      "radio.hide": "GİZLE",
      "radio.show": "GÖSTER",
      "radio.phone_audio": "Telefon Ses Yönlendirme (Sessiz Telsiz)",
      "radio.reset": "SIFIRLA",
      "radio.close_call": "Yakın Alan RF Yakalama (Close Call)",
      "radio.catch": "YAKALA",
      "radio.clr": "TEMİZLE",
      "radio.sync": "TELSİZ SENKRON",
      "radio.ch_search": "Kanal adı, numara veya MHz ara...",
      "aprs.gps_menu": "GPS MENÜ",
      "aprs.rx": "APRS DİNLE",
      "aprs.send_gps": "GPS GÖNDER",
      "aprs.tx_route": "APRS TX Rotası & aprs.fi Yükleme",
      "aprs.live_rx_title": "Canlı aprs.fi RX Akışı",
      "aprs.live_rx": "CANLI RX",
      "aprs.composer": "Hızlı APRS Oluşturucu (3 Yönlü)",
      "aprs.send_rf": "RF GÖNDER",
      "aprs.msg_ph": "Mesaj veya durum metni...",
      "aprs.qth_presets": "Kayıtlı QTH Noktaları",
      "aprs.capture_gps": "+ GPS KAYDET",
      "aprs.custom": "+ ÖZEL",
      "aprs.chat": "APRS Sohbet",
      "aprs.add_call": "+ ÇAĞRI İŞARETİ",
      "aprs.chat_ph": "APRS istasyonuna mesaj...",
      "aprs.send": "GÖNDER",
      "aprs.feed": "Canlı Paket Akışı",
      "scan.title": "Akıllı Aktivite Tarayıcı",
      "scan.start": "TARAMAYI BAŞLAT",
      "scan.stop": "TARAMAYI DURDUR",
      "scan.clear_hits": "BULGULARI SİL",
      "scan.tone_title": "CTCSS / DCS Ton Tarama",
      "scan.tone_start": "TON TARA",
      "scan.ranked": "Aktif Frekans Sıralaması",
      "scan.skip": "Tarama Atlama Listesi",
      "conn.title": "Telsiz Bağlantısı",
      "conn.ble_reconnect": "Son TD-H9'a Yeniden Bağlan",
      "conn.ble_scan": "Bluetooth LE Tara (TD-H9 KISS)",
      "conn.is_rx": "Canlı aprs.fi RX Akışı (İnternet)",
      "conn.iss": "ISS Canlı Takip (Uzay İstasyonu)",
      "conn.demo": "Canlı Demo Simülatörü Başlat (Türkiye)",
      "conn.disconnect": "Bağlantıyı Kes",
      "conn.auto_reconn": "Açılışta son TD-H9'a otomatik bağlan",
      "conn.nearby": "Yakındaki BLE Cihazları",
      "settings.title": "Ayarlar",
      "settings.tx_region": "TX Amatör Bant Bölgesi",
      "settings.callsign": "Çağrı İşaretim-SSID",
      "settings.comment": "Sabit Yorum",
      "settings.symbol": "APRS Sembolü",
      "settings.path": "APRS Yolu (Path)",
      "settings.aprs_freq": "APRS Frekansı (MHz)",
      "settings.is_host": "APRS-IS Sunucusu",
      "settings.is_port": "Port",
      "settings.is_pass": "APRS-IS Şifre (Lisanslı Çağrı İşareti Gerekir)",
      "settings.clear_cache": "ÖNBELLEK SİL",
      "settings.save": "AYARLARI KAYDET",
      "settings.theme": "Görünüm Teması",
      "settings.language": "Dil / Language",
      "gps.title": "GPS Kaynak Menüsü",
      "gps.auto": "OTO",
      "gps.phone": "TELEFON GPS",
      "gps.radio": "TELSİZ GPS",
      "gps.sel_phone": "TELEFON GPS SEÇ",
      "gps.sel_radio": "TELSİZ GPS SEÇ",
      "gps.center": "Haritayı Ortala",
      "gps.perm": "GPS İzni İste",
      "drawer.subtitle": "Amatör Telsiz Araç Paketi",
    },
  };

  function safeStorageGet(key) {
    try {
      return window.localStorage ? window.localStorage.getItem(key) : null;
    } catch (_) {
      return null;
    }
  }

  function safeStorageSet(key, val) {
    try {
      if (window.localStorage) window.localStorage.setItem(key, String(val));
    } catch (_) {}
  }

  function normalizeLang(lang) {
    return String(lang || "").toLowerCase().startsWith("tr") ? "tr" : "en";
  }

  function getLang() {
    return normalizeLang(safeStorageGet(STORAGE_LANG_KEY) || "en");
  }

  function t(key, fallback) {
    const lang = getLang();
    const pack = DICT[lang] || DICT.en;
    if (Object.prototype.hasOwnProperty.call(pack, key)) return pack[key];
    if (Object.prototype.hasOwnProperty.call(DICT.en, key)) return DICT.en[key];
    return fallback !== undefined ? fallback : key;
  }

  function findTheme(themeId) {
    for (let i = 0; i < THEMES.length; i++) {
      if (THEMES[i].id === themeId) return THEMES[i];
    }
    return THEMES[0];
  }

  function getTheme() {
    const saved = safeStorageGet(STORAGE_THEME_KEY);
    return findTheme(saved).id;
  }

  function applyTheme(themeId) {
    const meta = findTheme(themeId);
    safeStorageSet(STORAGE_THEME_KEY, meta.id);
    if (document.documentElement) {
      document.documentElement.dataset.theme = meta.id;
    }
    try {
      if (window.H9Native && typeof window.H9Native.setSystemBars === "function") {
        window.H9Native.setSystemBars(meta.barHex, !!meta.lightBars);
      }
    } catch (_) {}
    return meta.id;
  }

  function qs(root, selector) {
    try {
      return (root || document).querySelector(selector);
    } catch (_) {
      return null;
    }
  }

  function setFirstTextNode(el, text) {
    if (!el) return;
    for (let i = 0; i < el.childNodes.length; i++) {
      const n = el.childNodes[i];
      if (n.nodeType === 3 && n.nodeValue.trim().length > 0) {
        n.nodeValue = text + " ";
        return;
      }
    }
    if (el.childNodes.length === 0) {
      el.textContent = text;
    }
  }

  function swapExactText(root, selector, key) {
    const el = qs(root, selector);
    if (!el) return;
    const target = t(key);
    const enVal = DICT.en[key];
    const trVal = DICT.tr[key];
    const cur = (el.textContent || "").trim();
    if (cur === enVal || cur === trVal) {
      el.textContent = target;
    }
  }

  function setSelectorText(root, selector, key) {
    const el = qs(root, selector);
    if (!el) return;
    if (el.children && el.children.length > 0) {
      setFirstTextNode(el, t(key));
    } else {
      el.textContent = t(key);
    }
  }

  function setSelectorAttr(root, selector, attr, key) {
    const el = qs(root, selector);
    if (el) el.setAttribute(attr, t(key));
  }

  function applyDom(root) {
    const scope = root || document;
    if (!scope || !scope.querySelectorAll) return;

    // 1. Explicit [data-i18n], [data-i18n-placeholder], [data-i18n-title]
    scope.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (!key) return;
      if (!el.dataset.i18nFallback) {
        el.dataset.i18nFallback = (el.textContent || "").trim();
      }
      const val = t(key, el.dataset.i18nFallback);
      if (el.children && el.children.length > 0) {
        setFirstTextNode(el, val);
      } else {
        el.textContent = val;
      }
    });

    scope.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      const key = el.getAttribute("data-i18n-placeholder");
      if (!key) return;
      if (!el.dataset.i18nPhFallback) {
        el.dataset.i18nPhFallback = el.getAttribute("placeholder") || "";
      }
      el.setAttribute("placeholder", t(key, el.dataset.i18nPhFallback));
    });

    scope.querySelectorAll("[data-i18n-title]").forEach((el) => {
      const key = el.getAttribute("data-i18n-title");
      if (!key) return;
      if (!el.dataset.i18nTitleFallback) {
        el.dataset.i18nTitleFallback = el.getAttribute("title") || "";
      }
      el.setAttribute("title", t(key, el.dataset.i18nTitleFallback));
    });

    // 2. Navigation tabs (#tabbar button[data-tab="..."] .lbl or span:last-child)
    const tabMap = {
      map: "nav.map",
      spec: "nav.spec",
      radio: "nav.radio",
      aprs: "nav.aprs",
      scan: "nav.scan",
    };
    Object.keys(tabMap).forEach((tabId) => {
      const btn = qs(scope, '#tabbar button[data-tab="' + tabId + '"]');
      if (!btn) return;
      const lbl = btn.querySelector(".lbl") || btn.querySelector("span:last-child");
      if (lbl) lbl.textContent = t(tabMap[tabId]);
    });

    // 3. Topbar & Map controls
    setSelectorAttr(scope, "#btn-drawer", "title", "top.tools");
    setSelectorAttr(scope, "#btn-settings", "title", "top.settings");
    swapExactText(scope, "#conn-label", "top.offline");

    setSelectorText(scope, '#map-layer-seg button[data-layer="dark"]', "map.dark");
    setSelectorText(scope, '#map-layer-seg button[data-layer="osm"]', "map.osm");
    setSelectorText(scope, '#map-layer-seg button[data-layer="topo"]', "map.topo");
    setSelectorText(scope, '#map-layer-seg button[data-layer="sat"]', "map.sat");
    setSelectorText(scope, ".map-hint", "map.hint");
    setSelectorAttr(scope, "#btn-map-iss", "title", "map.iss_title");
    setSelectorAttr(scope, "#btn-map-grayline", "title", "map.grayline_title");
    setSelectorAttr(scope, "#btn-map-locate", "title", "map.locate_title");
    setSelectorAttr(scope, "#btn-map-beacon", "title", "map.beacon_title");

    // 4. Spectrum tab
    setSelectorText(scope, "#btn-spec-peak", "spec.clr_pk");
    setSelectorText(scope, "#btn-spec-apply", "spec.apply");
    swapExactText(scope, "#btn-spec-run", "spec.start");
    swapExactText(scope, "#btn-spec-run", "spec.stop");
    swapExactText(scope, "#spec-tap-readout", "spec.tap_hint");
    setSelectorText(scope, '#spec-preset option[value="custom"]', "spec.custom");

    // 5. Radio tab
    setSelectorText(scope, '#radio-mode-seg button[data-rmode="vfo"]', "radio.vfo");
    setSelectorText(scope, '#radio-mode-seg button[data-rmode="ch"]', "radio.channel");
    setSelectorText(scope, "#btn-radio-keypad", "radio.keypad");
    setSelectorText(scope, "#btn-radio-savech", "radio.save_ch");
    swapExactText(scope, "#btn-ptt", "radio.ptt_idle");
    swapExactText(scope, "#btn-radio-ptt", "radio.ptt_idle");
    setSelectorText(scope, "#btn-rf-copy-tone", "radio.copy_tone");
    swapExactText(scope, "#btn-rf-toggle", "radio.hide");
    swapExactText(scope, "#btn-rf-toggle", "radio.show");
    setSelectorText(scope, "#btn-audio-reset", "radio.reset");
    setSelectorText(scope, "#btn-catch", "radio.catch");
    setSelectorText(scope, "#btn-catch-clear", "radio.clr");
    setSelectorText(scope, "#btn-ch-sync", "radio.sync");
    setSelectorText(scope, "#btn-ch-clear", "radio.clr");
    setSelectorAttr(scope, "#ch-search", "placeholder", "radio.ch_search");

    // 6. APRS tab
    setSelectorText(scope, "#btn-aprs-gps-menu", "aprs.gps_menu");
    setSelectorText(scope, "#btn-aprs-listen", "aprs.rx");
    setSelectorText(scope, "#btn-aprs-beacon", "aprs.send_gps");
    setSelectorText(scope, "#btn-is-rx", "aprs.live_rx");
    setSelectorText(scope, "#btn-comp-rf", "aprs.send_rf");
    setSelectorAttr(scope, "#comp-msg", "placeholder", "aprs.msg_ph");
    setSelectorText(scope, "#btn-qth-capture", "aprs.capture_gps");
    setSelectorText(scope, "#btn-qth-add", "aprs.custom");
    setSelectorText(scope, "#btn-qth-clear", "radio.clr");
    setSelectorText(scope, "#btn-chat-new", "aprs.add_call");
    setSelectorText(scope, "#btn-chat-clear", "radio.clr");
    setSelectorAttr(scope, "#chat-input", "placeholder", "aprs.chat_ph");
    setSelectorText(scope, "#btn-chat-send", "aprs.send");
    setSelectorText(scope, "#btn-feed-clear", "radio.clr");

    // 7. Scan tab
    swapExactText(scope, "#btn-scan-run", "scan.start");
    swapExactText(scope, "#btn-scan-run", "scan.stop");
    setSelectorText(scope, "#btn-scan-clear", "scan.clear_hits");
    setSelectorText(scope, "#btn-tone-scan", "scan.tone_start");
    setSelectorText(scope, "#btn-tone-clear", "radio.clr");
    setSelectorText(scope, "#btn-tone-save", "radio.save_ch");
    setSelectorText(scope, "#btn-skip-clear", "radio.clr");

    // 8. Modals & Drawer
    setSelectorText(scope, "#modal-conn .modal-head h3", "conn.title");
    setSelectorText(scope, "#btn-ble-reconnect", "conn.ble_reconnect");
    setSelectorText(scope, "#btn-ble-scan", "conn.ble_scan");
    setSelectorText(scope, "#btn-is-rx-conn", "conn.is_rx");
    setSelectorText(scope, "#btn-iss-conn", "conn.iss");
    setSelectorText(scope, "#btn-demo-start", "conn.demo");
    setSelectorText(scope, "#btn-disconn", "conn.disconnect");

    setSelectorText(scope, "#modal-settings .modal-head h3", "settings.title");
    setSelectorText(scope, "#btn-clear-cache", "settings.clear_cache");
    setSelectorText(scope, "#btn-save-settings", "settings.save");

    setSelectorText(scope, "#modal-gps .modal-head h3", "gps.title");
    setSelectorText(scope, '#gps-mode-seg button[data-gsrc="auto"]', "gps.auto");
    setSelectorText(scope, '#gps-mode-seg button[data-gsrc="phone"]', "gps.phone");
    setSelectorText(scope, '#gps-mode-seg button[data-gsrc="radio"]', "gps.radio");
    setSelectorText(scope, "#btn-use-phone-gps", "gps.sel_phone");
    setSelectorText(scope, "#btn-use-radio-gps", "gps.sel_radio");
    setSelectorText(scope, "#btn-gps-center", "gps.center");
    setSelectorText(scope, "#btn-gps-perm", "gps.perm");

    setSelectorText(scope, "#side-drawer .drawer-head .muted.small", "drawer.subtitle");
  }

  function setLang(lang) {
    const norm = normalizeLang(lang);
    safeStorageSet(STORAGE_LANG_KEY, norm);
    if (document.documentElement) {
      document.documentElement.lang = norm;
    }
    applyDom(document);
    return norm;
  }

  // Initialize persisted theme & language safely
  applyTheme(getTheme());
  if (document.documentElement) {
    document.documentElement.lang = getLang();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      applyDom(document);
    });
  }

  window.H9I18n = {
    THEMES: THEMES,
    getLang: getLang,
    setLang: setLang,
    t: t,
    getTheme: getTheme,
    applyTheme: applyTheme,
    applyDom: applyDom,
  };
})();
