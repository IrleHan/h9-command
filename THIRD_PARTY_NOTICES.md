# Third-Party Notices & Attributions

## Leaflet 1.9.4
- **Path:** `android/app/src/main/assets/vendor/leaflet.js`, `leaflet.css`
- **License:** BSD 2-Clause License (Copyright (c) 2010–2023 Volodymyr Agafonkin)

## Map Tile Providers (Runtime Optional Online Tiles)
When online, `TileCacheServer.kt` caches map tiles locally on disk from:
- **OpenStreetMap** (`Dark` CSS-filtered & `OSM`): © OpenStreetMap contributors (ODbL)
- **OpenTopoMap** (`Topo`): © OpenTopoMap (CC-BY-SA), SRTM, © OpenStreetMap contributors
- **Esri World Imagery** (`Sat`): Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community

## Live ISS Telemetry & Orbital Elements
When live ISS tracking is enabled in `IssTracker.kt`:
- **Open-Notify (`api.open-notify.org`):** Public real-time ISS position endpoint.
- **CelesTrak (`celestrak.org`):** NORAD CATNR `25544` TLE orbital elements for ground-track prediction and offline fallback.

## H9 Toolbox Module ABI & Radio Headers
The firmware modules under `radio-modules/` target the Tidradio TD-H9 Toolbox API 5 flash helpers and H9 KISS stream interface (`h9mod.h`, `app_theme.h`, `ble-kiss/stream.h`) from the H9 Toolbox open-source firmware research project.
