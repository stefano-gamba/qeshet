# Guida Avvio Ambiente di Sviluppo & Test Manuale Fase-per-Fase (Qeshet)

Questa guida spiega come avviare i servizi e testare **personalmente e interattivamente** ogni modulo di **Qeshet** man mano che l'agente esecutore completa le 5 fasi del piano.

---

## 0. Prerequisiti & Mappa Porte

- **macOS (Apple Silicon / Intel) o Linux** con:
  - **Docker Desktop** avviato (almeno 8 GB RAM / 40 GB disco virtuale per `drone_ros`).
  - **Python 3.11+** (per esecuzione nativa/hot-reload di `cognitive_agent`).
  - **Node.js 20+** & `npm` (per esecuzione nativa/hot-reload di `web_dashboard`).

| Servizio | Porta | URL Principale | Modalità Avvio |
| :--- | :--- | :--- | :--- |
| **ROS 2 Physics Sim (`rosbridge`)** | `9090` | `ws://localhost:9090` | Docker (`drone_ros`) |
| **ROS 2 GUI opzionale (`noVNC`)** | `8080` | `http://localhost:8080/vnc.html` | Docker (`ENABLE_NOVNC=true`) |
| **Cognitive Agent (`FastAPI`)** | `8000` | `http://localhost:8000/docs` (Swagger UI) | Locale (`uvicorn --reload`) o Docker |
| **Mission Studio 3D (`CesiumJS`)** | `5173` | `http://localhost:5173` | Locale (`npm run dev`) o Docker |

---

## 1. Dopo la Fase 1 — Test Interattivo del Simulatore Fisico ROS 2 (`drone_ros_ws`)

### 1.1 Avvio Headless (Leggero, Consigliato su Apple Silicon)
```bash
docker compose up -d --build drone_ros
```

### 1.2 Osserva la Telemetria Live a 20 Hz
In un terminale, verifica che il drone pubblichi lo stato `IDLE` con batteria `100%`:
```bash
docker compose exec drone_ros bash -c \
  "source /opt/ros/humble/setup.bash && source /ros2_ws/install/setup.bash && ros2 topic echo /qeshet/telemetry_json"
```

### 1.3 Invia una Mini-Missione Manuale dal Terminale
Apri un secondo terminale e invia una missione di test a 2 waypoint (decollo a 20m $\to$ 30m Est, 20m Nord):
```bash
docker compose exec drone_ros bash -c '
source /opt/ros/humble/setup.bash && source /ros2_ws/install/setup.bash &&
ros2 topic pub --once /qeshet/mission_cmd std_msgs/msg/String "{data: \"{\\\"command\\\":\\\"LOAD_AND_START\\\",\\\"mission\\\":{\\\"mission_id\\\":\\\"manual-test-1\\\",\\\"name\\\":\\\"Test CLI\\\",\\\"origin\\\":{\\\"lat\\\":45.0766,\\\"lon\\\":7.5750,\\\"alt_msl\\\":290.0},\\\"poi\\\":null,\\\"no_fly_zones\\\":[],\\\"waypoints\\\":[{\\\"id\\\":\\\"wp0\\\",\\\"index\\\":0,\\\"wgs84\\\":{\\\"lat\\\":45.0766,\\\"lon\\\":7.5750,\\\"alt_agl\\\":20.0},\\\"enu\\\":{\\\"x\\\":0.0,\\\"y\\\":0.0,\\\"z\\\":20.0},\\\"speed_mps\\\":5.0,\\\"heading_mode\\\":\\\"auto_course\\\",\\\"fixed_heading_deg\\\":0.0,\\\"gimbal_pitch_deg\\\":-45.0,\\\"action\\\":\\\"fly_through\\\",\\\"hover_sec\\\":0.0,\\\"acceptance_radius_m\\\":1.5},{\\\"id\\\":\\\"wp1\\\",\\\"index\\\":1,\\\"wgs84\\\":{\\\"lat\\\":45.07678,\\\"lon\\\":7.57538,\\\"alt_agl\\\":20.0},\\\"enu\\\":{\\\"x\\\":30.0,\\\"y\\\":20.0,\\\"z\\\":20.0},\\\"speed_mps\\\":6.0,\\\"heading_mode\\\":\\\"auto_course\\\",\\\"fixed_heading_deg\\\":0.0,\\\"gimbal_pitch_deg\\\":-45.0,\\\"action\\\":\\\"hover\\\",\\\"hover_sec\\\":2.0,\\\"acceptance_radius_m\\\":1.5}]}}\"}"
'
```
Nel primo terminale vedrai `flight_state` passare da `"IDLE"` a `"FLYING"`, `position_enu` salire verso `(30, 20, 20)` e `battery_pct` scendere gradualmente.

### 1.4 Visualizzazione 3D Opzionale in RViz2 via Browser (`noVNC`)
Se vuoi vedere `/qeshet/odom` e `/qeshet/active_path` dentro RViz2:
```bash
ENABLE_NOVNC=true docker compose up -d drone_ros
```
Apri `http://localhost:8080/vnc.html` $\to$ **Connect** $\to$ tasto destro $\to$ `Applications > Shells > Bash` $\to$ lancia `rviz2` (Fixed Frame: `map`, aggiungi display `Odometry` su `/qeshet/odom` e `Path` su `/qeshet/active_path`).

---

## 2. Dopo la Fase 2 — Test dei Generatori Geometrici & 3D A* (`cognitive_agent`)

1. Esegui la suite matematica completa:
   ```bash
   cognitive_agent/.venv/bin/pytest cognitive_agent/tests/test_geo_and_planners.py -v
   ```
2. Ispezione rapida a terminale di un'orbita 3D generata (eseguito dalla cartella `cognitive_agent/`):
   ```bash
   cd cognitive_agent
   .venv/bin/python -c "
   from src.models.schemas import ReferenceOrigin, GeoPoint3D
   from src.planners.orbit import generate_orbit_waypoints
   origin = ReferenceOrigin(lat=45.0766, lon=7.5750, alt_msl=290.0)
   poi = GeoPoint3D(lat=45.0770, lon=7.5755, alt_agl=15.0)
   wps = generate_orbit_waypoints(origin=origin, center_wgs84=poi, radius_m=25.0, alt_agl=35.0, num_waypoints=8)
   for w in wps:
       print(f'WP {w.index}: ENU=({w.enu.x:.1f}, {w.enu.y:.1f}, {w.enu.z:.1f}) gimbal={w.gimbal_pitch_deg:.1f}°')
   "
   ```

---

## 3. Dopo la Fase 3 — Test Interattivo di LangGraph & FastAPI (Swagger UI)

### 3.1 Avvio Locale con Hot-Reload (`:8000`)
Assicurati che `drone_ros` sia attivo in Docker (opzionale: l'API funziona anche senza `drone_ros`, riportando `"ros_connected": false`):
```bash
cd cognitive_agent
ROSBRIDGE_URL=ws://localhost:9090 LLM_PROVIDER=deterministic \
  .venv/bin/uvicorn src.api_server:app --reload --host 0.0.0.0 --port 8000
```
*(Opzionale: per provare un LLM reale, imposta `LLM_PROVIDER=gemini` con `GOOGLE_API_KEY=...`, oppure `LLM_PROVIDER=ollama` se hai Ollama attivo in locale.)*

### 3.2 Test da Browser su Swagger UI
Apri **[http://localhost:8000/docs](http://localhost:8000/docs)**:
1. **`GET /api/v1/health`** $\to$ controlla `"status": "ok"` e `"ros_connected": true` (se `drone_ros` è acceso).
2. **`POST /api/v1/plan/chat`** $\to$ clicca **Try it out** e incolla:
   ```json
   {
     "prompt": "Pianifica un'orbita elicoidale raggio 25m da quota 20m fino a 40m evitando le no-fly zones",
     "origin": { "lat": 45.0766, "lon": 7.5750, "alt_msl": 290.0 },
     "poi": { "lat": 45.0774, "lon": 7.5750, "alt_agl": 15.0 },
     "polygon_wgs84": [],
     "no_fly_zones": [
       {
         "id": "nfz-1",
         "name": "Zona Interdetta Centrale",
         "vertices_wgs84": [
           { "lat": 45.07685, "lon": 7.57480 },
           { "lat": 45.07685, "lon": 7.57520 },
           { "lat": 45.07710, "lon": 7.57520 },
           { "lat": 45.07710, "lon": 7.57480 }
         ],
         "min_alt_agl": 0.0,
         "max_alt_agl": 60.0
       }
     ],
     "current_mission": null
   }
   ```
   Verifica nella risposta che `mission.stats.is_safe` sia `true` e che `used_tools` includa sia `generate_orbit` sia `find_safe_path_3d`.
3. **`POST /api/v1/mission/execute`** $\to$ incolla l'oggetto `mission` ottenuto sopra per farlo volare davvero in `drone_ros`!

---

## 4. Dopo la Fase 4 — Test Interattivo del Mission Studio 3D (`web_dashboard`)

Anche prima di collegare il backend, puoi avviare il globo 3D CesiumJS in locale:
```bash
cd web_dashboard
npm run dev
```
Apri **[http://localhost:5173](http://localhost:5173)** e verifica manualmente:
1. **Console DevTools pulita**: nessun errore 401 Cesium Ion né errori WebGL.
2. **Navigazione 3D**: ruota/inclina il globo OSM attorno all'origine Torino/Collegno (`45.0766, 7.5750`) e verifica la presenza degli edifici 3D estrusi di riferimento e del pad `"H"`.
3. **Editing Interattivo**:
   - Seleziona `Add Waypoint`, clicca 3–4 punti sulla mappa e controlla le **aste verticali (*drop-lines*)** dal suolo alla quota AGL.
   - Seleziona un waypoint e modifica `alt_agl` o `gimbal_pitch_deg` dall'ispettore laterale.
   - Disegna una `No-Fly Zone` e verifica il prisma rosso 3D estruso.
4. **Mission Preview stile Dronelink**:
   - Premi **Play** nella timeline inferiore, testa `1x / 2x / 5x` e trascina lo slider.
   - Cambia vista camera tra **`Free 3D`**, **`Chase`** e **`Gimbal POV`** osservando la piramide 3D del frustum camera proiettata sul suolo.

---

## 5. Dopo la Fase 5 — Demo Full-Stack Completa (2 Modalità)

### Opzione A — Modalità Full-Docker (1 Solo Comando)
Avvia tutti e 3 i container insieme (`drone_ros`, `cognitive_agent`, `web_dashboard`):
```bash
docker compose up -d --build
./scripts/verify_e2e.sh
```
Poi apri **[http://localhost:5173](http://localhost:5173)**.

### Opzione B — Modalità Ibrida Hot-Reload (Consigliata se Sviluppi su macOS)
Mantiene `drone_ros` in Docker ed esegue Python e React nativamente con ricaricamento istantaneo ad ogni salvataggio:
- **Terminale 1 (Physics Sim in Docker)**:
  ```bash
  docker compose up -d drone_ros
  ```
- **Terminale 2 (Cognitive Agent Hot-Reload)**:
  ```bash
  cd cognitive_agent && ROSBRIDGE_URL=ws://localhost:9090 .venv/bin/uvicorn src.api_server:app --reload --port 8000
  ```
- **Terminale 3 (Frontend 3D Hot-Reload)**:
  ```bash
  cd web_dashboard && npm run dev
  ```

### Flusso Demo Consigliato su `http://localhost:5173`
1. Controlla in alto i badge verdi **`Agent API: Online`** e **`ROS 2 Bridge: Connected`**.
2. Apri il tab **Demo Scenarios** e carica **Scenario A (Torre Elicoidale + NFZ)** oppure **Scenario B (Survey Boustrophedon + A* 3D)**.
3. Prova prima la **Mission Preview** in modalità `Gimbal POV`.
4. Scrivi nell'**AI Copilot**: *"Alza la quota a 45m e imposta velocità 7 m/s"* e osserva l'aggiornamento immediato della traiettoria 3D.
5. Premi **Execute in ROS 2**: osserva il drone reale muoversi a 20 Hz sul globo 3D con telemetria live (batteria, velocità, quota AGL, waypoint attivo), poi testa **`Pause`**, **`Resume`** e **`RTL`**.
