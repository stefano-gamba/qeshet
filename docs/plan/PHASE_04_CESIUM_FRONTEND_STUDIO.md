# PHASE 04 — Front-end 3D Mission Studio con CesiumJS Token-Free (`web_dashboard`)

> **PREREQUISITO**: Leggi `AGENTS.md` e `docs/plan/00_ARCHITECTURE_AND_CONTRACTS.md`. **NON** leggere `PHASE_05` prima di aver completato questa fase.
> Aggiorna subito `Fase 4` in `AGENTS.md` a `IN_PROGRESS` prima di iniziare.

---

## Obiettivo della Fase 4
Costruire in `web_dashboard/` un applicativo **React 18 + TypeScript (Strict) + Vite + CesiumJS** 100% open-source e privo di API key, ispirato a **Dronelink**: globo 3D con cartografia OpenStreetMap, rilievo/contesto 3D locale, editor interattivo di waypoint 3D (con aste verticali *drop-lines*), poligoni survey, POI, prismi 3D `NoFlyZone`, piramide 3D del frustum camera e motore di **Mission Preview** animato lato client con timeline e vista Gimbal POV.

---

## Trappole Critiche da Evitare (CesiumJS Moderno & Vite)
1. **ZERO Cesium Ion Token**: esegui `Ion.defaultAccessToken = "";` prima di istanziare `Viewer`.
2. **Costruttore `Viewer` in CesiumJS >= 1.107**:
   - **VIETATO** usare `imageryProvider: ...` dentro `new Viewer(el, { ... })` (è stato rimosso!).
   - Usa **esattamente**:
     ```typescript
     const osmProvider = new OpenStreetMapImageryProvider({
       url: 'https://tile.openstreetmap.org/',
     });
     const viewer = new Viewer(container, {
       baseLayer: new ImageryLayer(osmProvider),
       baseLayerPicker: false,
       geocoder: false,
       homeButton: false,
       sceneModePicker: false,
       navigationHelpButton: false,
       animation: false,
       timeline: false,
       infoBox: false,
       selectionIndicator: false,
       shouldAnimate: true,
     });
     ```
3. **Ordine `(lon, lat, alt)` in Cesium**: `Cartesian3.fromDegrees(wp.wgs84.lon, wp.wgs84.lat, wp.wgs84.alt_agl)` — **longitudine SEMPRE per prima**!
4. **Vite + Cesium**: usa **`vite-plugin-static-copy`** per copiare `Workers`, `ThirdParty`, `Assets`, `Widgets` in `cesiumStatic`. **NON installare mai `vite-plugin-cesium`** (incompatibile con Vite 5).
5. **Testabilità Senza WebGL**: tutta la matematica (`coordinates.ts`, interpolatore temporale `previewEngine.ts`, calcolo footprint camera `frustumMath.ts`) deve stare in moduli TypeScript puri senza importare `Viewer` di Cesium, così da essere testata velocemente con `vitest`!

---

## Micro-Task Sequenziali

### T4.1 — Configurazione Progetto (`package.json`, `vite.config.ts`, `tsconfig.json`)
1. **Popola `web_dashboard/package.json`**:
   ```json
   {
     "name": "qeshet-web-dashboard",
     "private": true,
     "version": "0.1.0",
     "type": "module",
     "scripts": {
       "dev": "vite --host 0.0.0.0 --port 5173",
       "build": "tsc --noEmit && vite build",
       "preview": "vite preview --host 0.0.0.0 --port 5173",
       "test": "vitest"
     },
     "dependencies": {
       "cesium": "^1.120.0",
       "lucide-react": "^0.446.0",
       "react": "^18.3.1",
       "react-dom": "^18.3.1"
     },
     "devDependencies": {
       "@types/react": "^18.3.5",
       "@types/react-dom": "^18.3.0",
       "@vitejs/plugin-react": "^4.3.1",
       "jsdom": "^25.0.0",
       "typescript": "^5.5.4",
       "vite": "^5.4.6",
       "vite-plugin-static-copy": "^1.0.6",
       "vitest": "^2.1.1"
     }
   }
   ```
2. **Crea `web_dashboard/vite.config.ts`**:
   ```typescript
   import { defineConfig } from 'vite';
   import react from '@vitejs/plugin-react';
   import { viteStaticCopy } from 'vite-plugin-static-copy';

   const cesiumSource = 'node_modules/cesium/Build/Cesium';
   const cesiumBaseUrl = 'cesiumStatic';

   export default defineConfig({
     define: {
       CESIUM_BASE_URL: JSON.stringify(`/${cesiumBaseUrl}`),
     },
     plugins: [
       react(),
       viteStaticCopy({
         targets: [
           { src: `${cesiumSource}/ThirdParty`, dest: cesiumBaseUrl },
           { src: `${cesiumSource}/Workers`, dest: cesiumBaseUrl },
           { src: `${cesiumSource}/Assets`, dest: cesiumBaseUrl },
           { src: `${cesiumSource}/Widgets`, dest: cesiumBaseUrl },
         ],
       }),
     ],
     test: {
       environment: 'jsdom',
     },
   });
   ```
3. **Crea `web_dashboard/tsconfig.json`** con `"strict": true`, `"noImplicitAny": true`, `"noUnusedLocals": true`, `"moduleResolution": "bundler"`, `"jsx": "react-jsx"` e `index.html` + CSS dark theme pulito e moderno (stile avionico/Dronelink scuro `#0b1020`, pannelli semitrasparenti `backdrop-filter: blur(10px)`).
4. Aggiorna `.gitignore` nella root aggiungendo `web_dashboard/node_modules/`, `web_dashboard/dist/`.

---

### T4.2 — Tipi, Coordinate & Motore Matematico Preview (`src/types/` & `src/utils/`)
1. **`src/types/mission.ts`**: copia letteralmente tutte le interfacce di `00_ARCHITECTURE_AND_CONTRACTS.md` Sezioni 2.1 e 3.3.
2. **`src/utils/coordinates.ts`**: implementa `wgs84ToEnu`, `enuToWgs84`, `DEFAULT_ORIGIN` identici al contratto.
3. **`src/utils/previewEngine.ts`** (Motore puro di **Mission Preview** stile Dronelink):
   - `buildMissionTimeline(mission: MissionPlan)`: calcola per ogni segmento i tempi cumulativi di arrivo e fine sosta (`hover_sec`), restituendo `totalDurationSec`.
   - `sampleMissionAtTime(mission: MissionPlan, timeSec: number)`: restituisce `{ positionWgs84, positionEnu, headingDeg, gimbalPitchDeg, activeWaypointIndex, progressPct }` interpolando linearmente la posizione ENU lungo i segmenti, mantenendo la posa durante `hover_sec`, e calcolando `headingDeg` (`auto_course`, `poi` o `fixed`) e `gimbalPitchDeg`.
   - `computeCameraFootprintEnu(droneEnu: EnuPoint3D, headingDeg: number, gimbalPitchDeg: number, hFovDeg = 60, vFovDeg = 42)`: calcola i 4 raggi degli angoli del sensore e la loro intersezione col piano suolo `z = 0` (clamped a distanza massima `180m` quando il pitch guarda vicino all'orizzonte) per disegnare in 3D la **piramide del frustum camera**!
4. **`src/utils/__tests__/previewEngine.test.ts`**: unit test Vitest che verificano i 4 vettori `WGS84 <-> ENU`, l'interpolazione a metà segmento, la pausa durante `hover_sec` e i 4 vertici del frustum nadirale (`gimbalPitchDeg = -90`).

---

### T4.3 — Scena 3D CesiumJS & Editor Visuale (`src/components/`)
1. **`CesiumViewport.tsx`** (importa `'cesium/Build/Cesium/Widgets/widgets.css'`):
   - Inizializza `Viewer` token-free centrando la camera in prospettiva inclinata (`pitch: -38°`) a `220m` dall'`origin`.
   - Renderizza un **contesto 3D di riferimento** attorno a `origin` (3 edifici 3D estrusi grigio-ardesia con `PolygonGraphics` + `extrudedHeight` e pad di decollo `"H"` in `(0,0,0)`) così la profondità 3D è immediatamente leggibile da ogni angolazione.
   - Renderizza tutti gli elementi della missione corrente:
     - **Traiettoria 3D**: polilinea ciano brillante in quota + ombra proiettata a terra.
     - **Waypoints + Vertical Drop-Lines**: punto numerato cliccabile in quota + linea verticale tratteggiata da `(lon, lat, 0)` a `(lon, lat, alt_agl)` (fondamentale in 3D!).
     - **No-Fly Zones 3D**: prismi estrusi rosso traslucido (`min_alt_agl` $\to$ `max_alt_agl`) con bordo rosso acceso.
     - **Poligono Survey & POI**: area verde acqua semitrasparente per i rilievi e marker ambra per il POI.
     - **Drone 3D + Camera Frustum Pyramid**: posizionato dalla *Preview* (in modalità `PREVIEW`) o dalla telemetria live (in modalità `LIVE`), con i 4 spigoli del frustum e il quadrilatero di impronta al suolo.
   - Supporta **3 modalità camera**: `FREE_3D`, `CHASE_DRONE` (segue il drone dall'alto-dietro) e `GIMBAL_POV` (vista soggettiva dalla camera del drone con `viewer.camera.setView` orientata secondo `headingDeg` e `gimbalPitchDeg`!).
2. **Modalità di Disegno Interattivo su Mappa (`DrawMode`)**:
   - Barra strumenti in alto: `Select/Pan`, `Add Waypoint`, `Set POI`, `Draw Survey Polygon`, `Draw No-Fly Zone`.
   - Pannello ispettore laterale del Waypoint selezionato per modificare `alt_agl`, `speed_mps`, `heading_mode`, `gimbal_pitch_deg`, `action`, `hover_sec` con ricalcolo istantaneo della Preview!
3. **Barra Inferiore `TimelinePreviewBar.tsx`**:
   - Pulsanti `Play / Pause`, reset, selettore velocità `1x | 2x | 5x`, slider temporale scrubbabile `0s .. totalDurationSec`, selettore camera (`Free 3D | Chase | Gimbal POV`).

---

## Gate Finale Obbligatorio Fase 4
```bash
cd web_dashboard
npm install
npx tsc --noEmit
npm run test -- --run
npm run build
```
Tutti e 3 i comandi devono terminare con `exit code 0` e zero errori TypeScript. Quando passa: aggiorna `Fase 4` a `DONE` in `AGENTS.md` e fermati.
