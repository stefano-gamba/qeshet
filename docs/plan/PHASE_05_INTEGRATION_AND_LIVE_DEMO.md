# PHASE 05 — Integrazione Full-Stack, AI Copilot, Docker & Demo E2E

> **PREREQUISITO**: Leggi `AGENTS.md` e `docs/plan/00_ARCHITECTURE_AND_CONTRACTS.md`. Assicurati che `Fase 1..4` siano tutte `DONE`.
> Aggiorna subito `Fase 5` in `AGENTS.md` a `IN_PROGRESS` prima di iniziare.

---

## Obiettivo della Fase 5
Collegare `web_dashboard` al backend `cognitive_agent` (REST + WebSocket `/ws/telemetry`) e al simulatore ROS 2 `drone_ros`, aggiungere il cassetto **AI Copilot + Generatori Parametrici + Preset Demo 1-Click**, completare `docker-compose.yml` per l'avvio unificato dell'intero sistema e superare lo script di verifica E2E + controllo UX nel browser.

---

## Micro-Task Sequenziali

### T5.1 — Client API/WS, AI Copilot Drawer & Live Flight HUD (`web_dashboard/src/`)
1. **`src/services/agentApi.ts` & `src/hooks/useTelemetrySocket.ts`**:
   - Base URL da `import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8000'` e WS da `import.meta.env.VITE_WS_URL ?? 'ws://localhost:8000/ws/telemetry'`.
   - Wrapper tipizzati per `/api/v1/health`, `/api/v1/plan/primitive`, `/api/v1/plan/chat`, `/api/v1/plan/validate`, `/api/v1/mission/execute`, `/api/v1/mission/command`.
   - Hook WebSocket con auto-reconnect ogni `2s` che espone `{ telemetry: TelemetryFrame | null, wsConnected: boolean }`.
2. **Pannello Sinistro `MissionPlannerSidebar.tsx` (3 Tab)**:
   - **Tab 1 — AI Copilot (Chat)**: campo prompt + storico risposte dell'agente + badge tool usati (`generate_orbit`, `find_safe_path_3d`, ecc.). Invia al backend l'`origin`, eventuale `poi`, eventuale `polygon_wgs84` disegnato sulla mappa, `no_fly_zones` attive e `current_mission`, caricando subito il `MissionPlan` restituito sul globo 3D!
   - **Tab 2 — Parametric Generators**: form rapidi per generare in 1 click **Orbit / Spiral 3D**, **Boustrophedon Grid** o **Corridor** tramite `POST /api/v1/plan/primitive`.
   - **Tab 3 — Demo Scenarios (`src/presets/demoScenarios.ts`)**:
     - **Scenario A — Ispezione Torre Elicoidale + NFZ**: carica un edificio/torre POI alto `28m`, una `NoFlyZone` adiacente tra l'origine e la torre, e un'orbita elicoidale da `18m` a `40m` raccordata automaticamente con A* 3D.
     - **Scenario B — Rilievo Fotogrammetrico Boustrophedon con Evitamento Ostacolo**: carica un poligono di rilievo `90m x 70m` separato dal punto di decollo da un prisma `NoFlyZone` (`0..60m`), pronto per essere raccordato e simulato.
3. **Top HUD & Controlli Esecuzione Reale (`LiveFlightHud.tsx`)**:
   - Indicatori stato connessione: badge `Agent API` (`online/offline`), badge `ROS 2 Bridge` (`telemetry.ros_connected`), `Flight State` (`IDLE`, `FLYING`, `PAUSED`, `RTL`, `LANDED`), `Battery %`, `Ground Speed m/s`, `Altitude AGL m`, `Active WP (k/N)` e warning di sicurezza (`mission.stats.validation_warnings`).
   - Pulsanti operativi:
     - **Validate Plan** (`POST /api/v1/plan/validate` quando l'utente modifica waypoint a mano).
     - **Execute in ROS 2** (`POST /api/v1/mission/execute`, disabilitato se `!mission.stats.is_safe`, commuta automaticamente la vista da `PREVIEW` a `LIVE`).
     - **Pause**, **Resume**, **RTL**, **Abort** (`POST /api/v1/mission/command`).

---

### T5.2 — Containerizzazione Front-end & `docker-compose.yml` Unificato
1. **Crea `web_dashboard/Dockerfile`** ( leggero basato su `node:20-alpine` con Vite server su `:5173` per una demo agile, oppure multi-stage `nginx:alpine` mappato su `:5173`):
   ```dockerfile
   FROM node:20-alpine
   WORKDIR /app
   COPY package*.json ./
   RUN npm install
   COPY . .
   EXPOSE 5173
   CMD ["npm", "run", "dev"]
   ```
2. **Aggiorna `docker-compose.yml` nella root**:
   - Configura i 3 servizi sulla stessa bridge network:
     - `drone_ros`: build `./drone_ros_ws`, porte `9090:9090` e `8080:8080`, volume `./drone_ros_ws/src:/ros2_ws/src`.
     - `cognitive_agent`: build `./cognitive_agent`, porta `8000:8000`, env `ROSBRIDGE_URL=ws://drone_ros:9090`, `LLM_PROVIDER=${LLM_PROVIDER:-deterministic}`, `depends_on: [drone_ros]`.
     - `web_dashboard`: build `./web_dashboard`, porta `5173:5173`, env `VITE_API_BASE_URL=http://localhost:8000`, `VITE_WS_URL=ws://localhost:8000/ws/telemetry`, `depends_on: [cognitive_agent]`.

---

### T5.3 — Script di Smoke Test E2E (`scripts/verify_e2e.sh`) & Aggiornamento `README.md`
1. **Crea `scripts/verify_e2e.sh`** (`chmod +x`):
   1. Attende `GET http://localhost:8000/api/v1/health` fino a `"ros_connected": true` (timeout `30s`).
   2. Chiama `POST http://localhost:8000/api/v1/plan/chat` con prompt `"Pianifica un'orbita raggio 20m quota 30m"` e una `NoFlyZone` lungo la tratta, verificando che la risposta contenga `"is_safe": true` e almeno `6` waypoint.
   3. Chiama `POST http://localhost:8000/api/v1/mission/execute` passando la missione generata e verifica `HTTP 200`.
   4. Legge un frame da `/qeshet/telemetry_json` (o via script Python one-liner su `ws://localhost:8000/ws/telemetry` dopo `2.5s`) e verifica che `flight_state == "FLYING"` e `position_enu.z > 0.5`.
   5. Invia `POST http://localhost:8000/api/v1/mission/command` con `{"command": "RTL"}` e verifica `HTTP 200`.
   6. Verifica `curl -s -o /dev/null -w "%{http_code}" http://localhost:5173` == `200`.
2. **Aggiorna `README.md`**:
   - Documenta l'architettura a 3 moduli (Simulazione Fisica ROS 2 C++, Agente Cognitivo LangGraph Dual-Mode, Mission Studio 3D CesiumJS token-free), i comandi di avvio rapido (`docker compose up -d --build`), gli URL (`http://localhost:5173`, `http://localhost:8000/docs`, opzionale `http://localhost:8080/vnc.html` con `ENABLE_NOVNC=true`) e la configurazione opzionale `LLM_PROVIDER`.

---

## Gate Finale Obbligatorio Fase 5
1. Build statico & test unitari completi:
   ```bash
   (cd web_dashboard && npx tsc --noEmit && npm run test -- --run && npm run build)
   cognitive_agent/.venv/bin/pytest cognitive_agent/tests/ -v
   ```
2. Verifica E2E live dei 3 container:
   ```bash
   docker compose up -d --build
   ./scripts/verify_e2e.sh
   ```
3. **Live Browser Check (`http://localhost:5173`)**:
   - Verifica assenza di errori nella console DevTools (nessun errore 401 Cesium Ion, nessun errore CORS).
   - Carica lo *Scenario A*, avvia la *Mission Preview* con vista `Gimbal POV`, poi clicca **Execute in ROS 2** e verifica il movimento reale del drone 3D a 20 Hz.

Quando tutti i check sono superati: aggiorna `Fase 5` a `DONE` in `AGENTS.md` e riepiloga il completamento del progetto all'utente.
