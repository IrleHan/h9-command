# H9 Command — Tidradio TD-H9 Android Controller & Custom Radio Suite

> **Status: Experimental / Alpha** — Android APK unit tests, offline Demo Simulator, APRS-IS client, and firmware module bundle builds are verified. Live RF/USB/BLE hardware testing on physical TD-H9 units is ongoing — please verify on low power in a dummy load or authorized band and report feedback via Issues.

**H9 Command** turns your **Tidradio TD-H9** (running H9 Toolbox firmware `v0.1.10-rc.10+`) into an Android-controlled VHF/UHF transceiver head over **USB-C OTG** or **Bluetooth LE**, alongside standalone custom `.h9mod` tools directly on the radio.

---

## What's Inside This Repository

| Folder | Contents |
|---|---|
| [`android/`](android/) | Native Kotlin + WebView Android app (`H9 Command v1.3.2`, minSdk 26 / targetSdk 34) |
| [`radio-modules/`](radio-modules/) | C & Pi32v2 assembly sources for `PHONE LINK`, `BAND SCOPE`, `SMART SCAN`, `FREQ CATCH`, and `APRS Hub` |
| [`tools/`](tools/) | Standalone cross-platform USB-C `.h9mod` flasher (`h9_usb_modules.py`) + unit tests |
| [`releases/`](releases/) | Prebuilt APK, 8 ready-to-flash `.h9mod` files, and `SHA256SUMS.txt` |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | `H9LINK` over KISS binary protocol & BLE/USB transport reference |

---

## Android App Features (`H9 Command`)

- **Dual Transports + Demo + APRS-IS Internet:**
  - **USB-C OTG (`115200 8N1` CDC)** and **Bluetooth LE GATT KISS**
  - **Live Demo Simulator:** Test Map, Spectrum/Waterfall, Close Call, and interactive APRS Chat without the radio connected
  - **Live `aprs.fi` (APRS-IS) RX Feed:** Stream real nearby stations (`10–2500 km` or `ALL WORLD` filter) straight from `euro.aprs2.net:14580` (works read-only even without a passcode)
  - **Live ISS (ARISS) Tracker:** Real-time International Space Station telemetry, 90-minute orbital ground track, RF horizon footprint, live Azimuth/Elevation/Slant Range look angles, and 1-tap `145.825` APRS / `145.800` Voice tuning
  - **5 Main Tabs + `☰` Ham Pro Side Drawer (20+ Tools):**
  1. **`MAP` (Local `aprs.fi` + ISS + Grayline):** Bundled offline-first Leaflet 1.9.4 with local disk PNG tile cache (`Dark` / `OSM` / `Topo` / `Sat`), live station markers & tracks, **ISS + AMSAT** orbital ground tracks, Solar Grayline Terminator overlay, Foxhunt RDF triangulation rays, distance/bearing, station sheet, long-press to send custom APRS map pin.
  2. **`SPECTRUM`:** Real-time Spectrum Analyzer + Peak Hold + scrolling Color Waterfall (`Turbo` / `Viridis` / `Thermal`), custom start/end MHz range, interactive tap/drag crosshair frequency cursor, band presets.
  3. **`RADIO`:** `18–600 MHz` VFO + numeric keypad, `FM/AM`, `SPK MON/MUTE`, animated S-meter (`S0..S9+40 / dBm`), live CTCSS/DCS decoder, Near-Field **Close Call**, band-locked **Hold-to-PTT**, unlimited Memory Channels.
  4. **`APRS`:** Dedicated **Phone / Radio GPS Source Menu** (`AUTO` / `PHONE` / `RADIO` / `NO GPS`), quick Check-In / SOS templates, 3-way TX route (**`RF`** | **`aprs.fi`** | **`RF + aprs.fi`**), Auto-IGate, Auto-Reply Away Bot, TTS voice announcements, Saved QTH presets, deletable WhatsApp-style chat & packet history.
  5. **`SCAN`:** Multi-pass auto-floor Smart Activity Scanner with **FM / AM** selection, CTCSS/DCS tone scan toggle, ranked hits & unlimited Skip List.
  6. **`☰` Side Drawer Pro Suite:** **SSTV Studio** (Robot 36 / Martin M1 TX + Quadrature I/Q DSP RX + WAV/Loopback), **AR Sky-View** (camera + absolute compass Euler HUD + azimuth trim & `HOLD`), **0–4 kHz Audio Waterfall & Memo Recorder**, **DTMF Encoder/Goertzel Decoder & 1750 Hz Burst**, **24h Band Watch + Antenna A/B Benchmark + RFI Profiler**, **AMSAT Satellite Passes + Doppler**, **Foxhunt RDF + Geiger**, **Repeaters Guide (TR + Custom)**, **NOAA Solar Weather**, **Offline Map Prefetcher + GPX/CSV Export**, **Dual-Watch + RSSI Timeline**, **Quick Channel Packs**, **WebSDR / Internet Radio**, **Maidenhead Grid**, **Morse CW (+ STOP)**, **RF Calc/Band Plan**, **QSO Logbook + ADIF**, and **JSON Backup/Restore**.

> **Audio Note:** The TD-H9 USB-C port exposes USB CDC Serial data only (not USB Audio). Frequency, modulation, spectrum, APRS, GPS, scanning, and PTT triggers flow over USB-C/BLE `H9LINK`, while voice audio uses the radio's own speaker/mic (or Bluetooth audio pairing).

---

## Radio Modules Included (`releases/*.h9mod`)

| Module | Menu Name | Size | Purpose |
|---|---|---|---|
| `phone_link.h9mod` | `PHONE LINK` | 5,712 B | Live USB-C / BLE transceiver bridge for `H9 Command` |
| `band_scope.h9mod` | `BAND SCOPE` | 4,181 B | On-radio fast RSSI spectrum scanner & peak listener |
| `smart_scan.h9mod` | `SMART SCAN` | 6,012 B | On-radio auto-floor activity scanner & hit tracker |
| `freq_catch.h9mod` | `FREQ CATCH` | 5,591 B | On-radio near-field frequency counter & CTCSS/DCS decoder |
| `aprs*.h9mod` | `APRS` (+`.APRS RAD/TX/CFG`) | 4 modules | Popup-free English APRS Hub with compass radar, QTH presets & chat |

---

## Quick Start

### 1. Install Android App
Download [`releases/h9-command-v1.3.2-debug.apk`](releases/h9-command-v1.3.2-debug.apk) on your phone and install, or via ADB:
```bash
adb install -r releases/h9-command-v1.3.2-debug.apk
```
To try immediately without hardware: tap **`OFFLINE` -> `Start Live Demo Simulator`**, **`Live aprs.fi RX Feed`**, or **`Track ISS Live`**.

### 2. Flash Modules to Tidradio TD-H9 (via USB-C)
Ensure your TD-H9 runs H9 Toolbox firmware (`v0.1.10-rc.10+`, USB KISS disabled while flashing) and connect it over USB-C:
```bash
pip install -r tools/requirements.txt

# Probe & save a backup first (writes ./backups/original-h9_modules.bin)
python tools/h9_usb_modules.py probe

# Install PHONE LINK (or add band_scope / smart_scan / freq_catch / aprs*.h9mod)
python tools/h9_usb_modules.py install releases/phone_link.h9mod
```
Then on the radio open **Toolbox (`Hold BACK`) -> Tools -> `PHONE LINK`**.

---

## Building From Source

### Android APK
```bash
cd android
# Ensure local.properties or ANDROID_HOME points to Android SDK 34 & JDK 17
gradle :app:testDebugUnitTest :app:assembleDebug
```

### Radio `.h9mod` Modules
Requires a clone of `h9toolbox` (`H9_TOOLBOX`) and the JieLi `pi32v2` Clang toolchain (`H9_CLANG`):
```bash
export H9_TOOLBOX=/path/to/h9toolbox
export H9_CLANG=/path/to/pi32/bin/clang
python radio-modules/phone_link/build_phone_link.py
```

---

## Hızlı Türkçe Başlangıç

1. Telefonunuza `releases/h9-command-v1.3.2-debug.apk` dosyasını kurun.
2. Telsiz yanınızda değilken denemek için uygulamada **`OFFLINE` -> `Start Live Demo Simulator`** veya **`Live aprs.fi RX Feed`** seçeneğine dokunun.
3. Telsize modül yüklemek için TD-H9'u USB-C ile PC'ye bağlayıp `python tools/h9_usb_modules.py install releases/phone_link.h9mod` komutunu çalıştırın; ardından telsizde `Tools -> PHONE LINK` menüsünü açıp telefonla Type-C OTG veya Bluetooth LE üzerinden bağlanın.

---

## Amateur Radio & Safety Disclaimer

RF transmission (voice PTT, APRS packets) and APRS-IS uploading require a valid amateur radio license in your jurisdiction and must only be used on authorized frequencies (`144–148 MHz` / `430–440 MHz` per local band plan). Use at your own risk; always verify SWR, power level, and local regulations before transmitting.

## License

MIT License — see [`LICENSE`](LICENSE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
