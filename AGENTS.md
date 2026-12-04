# AGENTS.md — Playbook Esecutivo Qeshet per Modelli LLM (Neon-Optimized)

Questo repository (`~/dev/qeshet`) implementa **Qeshet**, una piattaforma modulare open-source per la pianificazione 3D, la guida cognitiva e la simulazione fisica di missioni UAV autonomi, divisa in 3 moduli disaccoppiati:

1. **`drone_ros_ws/` (Modulo Simulazione Fisica — C++17 / ROS 2 Humble / `rosbridge`)**
2. **`cognitive_agent/` (Modulo Agenti & Planning — Python 3.11 / FastAPI / LangGraph Dual-Mode)**
3. **`web_dashboard/` (Modulo Front-end Mission Studio 3D — React 18 / TypeScript / Vite / CesiumJS Token-Free)**

---

## 1. Regole Auree Obbligatorie per l'Agente Esecutore (LEGGI PRIMA DI AGIRE)

Sei progettato per eseguire lo sviluppo in modo **atomico, deterministico e privo di regressioni**. Rispetta rigorosamente queste 6 regole in ogni turno:

1. **Isolamento del Contesto (NON leggere tutte le fasi insieme)**:
   - Ad ogni sessione leggi **SOLO**:
     1. Questo file (`AGENTS.md`) per verificare la tabella **Progress Tracker** in fondo.
     2. Il contratto immutabile `docs/plan/00_ARCHITECTURE_AND_CONTRACTS.md`.
     3. **UN SOLO** file `docs/plan/PHASE_0X_*.md` corrispondente alla prima fase non ancora `DONE`.
   - **VIETATO** leggere in anticipo i file delle fasi successive: risparmia finestra di contesto per il codice e i test della fase attiva.
2. **Contratti Congelati (Zero Invenzione)**:
   - I nomi dei campi JSON, le interfacce TypeScript, i modelli Pydantic, le porte di rete, le formule `WGS84 <-> ENU` e i nomi dei topic ROS 2 definiti in `docs/plan/00_ARCHITECTURE_AND_CONTRACTS.md` sono **immutabili**.
   - Non rinominare mai chiavi (es. usa sempre `alt_agl`, mai `altitude` o `height`; usa sempre `wgs84` ed `enu`, mai `coords`).
3. **Esecuzione Micro-Task (`T_x.y`) & Gate *Stop-on-Red***:
   - Ogni file di fase è diviso in micro-task sequenziali (`T1.1`, `T1.2`, ...).
   - Completa **un micro-task alla volta**, esegui subito il comando di verifica associato e **non procedere al micro-task successivo** finché il comando non restituisce `exit code 0`.
4. **Divieti Tecnici Assoluti (Anti-Allucinazione)**:
   - **C++ (`drone_ros_ws`)**: la classe `DroneDynamics` deve essere C++17 puro **senza** `#include "rclcpp/..."`, così da poter essere testata istantaneamente con `gtest`.
   - **Python (`cognitive_agent`)**: usa esclusivamente sintassi **Pydantic v2** (`model_validate`, `model_dump`, `ConfigDict`). Vietati `.dict()`, `.parse_obj()` e `class Config:`. L'LLM non deve **mai** generare coordinate 3D grezze nel testo: deve solo invocare i tool geometrici deterministici.
   - **TypeScript (`web_dashboard`)**: `strict: true` obbligatorio. **Vietato usare `any`**, `@ts-ignore` o downcast non verificati.
   - **CesiumJS (`>= 1.107`, Token-Free)**:
     - Imposta sempre `Ion.defaultAccessToken = "";` prima di creare il `Viewer`.
     - **VIETATO** passare `imageryProvider` nelle opzioni di `new Viewer(...)` (opzione rimossa nelle versioni moderne di CesiumJS: causa errore di compilazione/runtime!). Usa esclusivamente `baseLayer: new ImageryLayer(new OpenStreetMapImageryProvider({ url: "https://tile.openstreetmap.org/" }))`, `baseLayerPicker: false`, `geocoder: false`.
     - Ricorda che `Cartesian3.fromDegrees(lon, lat, alt)` accetta **prima `lon` e poi `lat`**!
     - Usa `vite-plugin-static-copy` (come specificato in `PHASE_04`), **MAI** il pacchetto obsoleto `vite-plugin-cesium`.
5. **Gestione Ambiente & Docker**:
   - Prima di lanciare server o container in background, verifica sempre se le porte (`5173`, `8000`, `9090`, `8080`) sono già attive.
   - Non lanciare mai comandi distruttivi globali (`docker system prune`, `rm -rf` fuori dalle cartelle di build).
6. **Checkpoint di Fine Fase**:
   - Quando tutti i gate automatici della fase attiva passano (`exit code 0`), aggiorna lo stato della fase in `AGENTS.md` da `PENDING` / `IN_PROGRESS` a `DONE`, riassumi in 5 righe i file creati e i test superati, riporta i **2–3 comandi esatti per il test manuale interattivo dell'utente** (dalla sezione corrispondente di `docs/DEV_AND_TESTING_GUIDE.md`), e **fermati** consigliando all'utente di eseguire `/compact` prima di avviare la fase successiva.

---

## 2. Mappa Topologica del Progetto e Porte

| Modulo | Cartella | Stack Principale | Porte Esposte | Responsabilità |
| :--- | :--- | :--- | :--- | :--- |
| **Physics Sim** | `drone_ros_ws/` | ROS 2 Humble, C++17, GTest, `rosbridge_server`, Gazebo Fortress | `:9090` (WS rosbridge), `:8080` (noVNC opz.) | Dinamica 3D ENU del drone, consumo batteria, telemetria 20 Hz, sync opzionale Gazebo Headless |
| **Cognitive Agent** | `cognitive_agent/` | Python 3.11, FastAPI, Pydantic v2, LangGraph, Pytest | `:8000` (REST + WS `/ws/telemetry`) | Generatori deterministici (Orbit, Grid, Corridor, A* 3D), validazione NFZ, LangGraph Dual-Mode, bridge ROS |
| **Mission Studio 3D** | `web_dashboard/` | React 18, TypeScript, Vite, CesiumJS, Vitest | `:5173` (Dev / Preview Web) | Globo 3D token-free, editor waypoint/NFZ, *Mission Preview* animata su timeline, AI Copilot, HUD volo live |

---

## 3. Progress Tracker delle Fasi di Sviluppo

> **Istruzione per Neon**: aggiorna la colonna `Stato` (`PENDING` $\to$ `IN_PROGRESS` $\to$ `DONE`) man mano che completi e verifichi ciascuna fase.

| Fase | Documento di Istruzioni | Modulo Target | Gate Finale Obbligatorio | Stato |
| :--- | :--- | :--- | :--- | :--- |
| **Contratti** | `docs/plan/00_ARCHITECTURE_AND_CONTRACTS.md` | Cross-Modulo | Documento di riferimento (sola lettura) | `LOCKED` |
| **Fase 1** | `docs/plan/PHASE_01_ROS2_PHYSICS_SIM.md` | `drone_ros_ws/` | `colcon build && colcon test` + echo `/qeshet/telemetry_json` | `DONE` |
| **Fase 2** | `docs/plan/PHASE_02_DETERMINISTIC_PLANNERS.md` | `cognitive_agent/` | `pytest tests/test_geo_and_planners.py -v` | `PENDING` |
| **Fase 3** | `docs/plan/PHASE_03_LANGGRAPH_AND_API.md` | `cognitive_agent/` | `pytest tests/ -v` (Graph Dual-Mode + FastAPI + Mock ROS) | `PENDING` |
| **Fase 4** | `docs/plan/PHASE_04_CESIUM_FRONTEND_STUDIO.md` | `web_dashboard/` | `npx tsc --noEmit && npm run test -- --run && npm run build` | `PENDING` |
| **Fase 5** | `docs/plan/PHASE_05_INTEGRATION_AND_LIVE_DEMO.md` | Full-Stack & Docker | `./scripts/verify_e2e.sh` + Live Browser Check `:5173` | `PENDING` |
