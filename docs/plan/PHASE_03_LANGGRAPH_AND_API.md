# PHASE 03 — Orchestratore LangGraph Dual-Mode & Backend FastAPI (`cognitive_agent`)

> **PREREQUISITO**: Leggi `AGENTS.md` e `docs/plan/00_ARCHITECTURE_AND_CONTRACTS.md`. Assicurati che `Fase 2` sia `DONE`. **NON** leggere i file `PHASE_04..05`.
> Aggiorna subito `Fase 3` in `AGENTS.md` a `IN_PROGRESS` prima di iniziare.

---

## Obiettivo della Fase 3
Implementare in `cognitive_agent/` il grafo decisionale **LangGraph Dual-Mode** (`src/graph.py`), il client WebSocket asincrono verso `rosbridge` (`src/ros_client.py`), il server REST + WebSocket **FastAPI** (`src/api_server.py`) e il `Dockerfile` leggero `python:3.11-slim`, verificando l'intero flusso con `pytest`.

---

## Trappole da Evitare (Anti-Allucinazione)
- **NON usare `roslibpy`**: `roslibpy` dipende da Twisted/Autobahn e va in conflitto con l'event loop `asyncio` di FastAPI/Uvicorn. Usa **esclusivamente la libreria `websockets` nativa `asyncio`** parlando il protocollo JSON `rosbridge v2` (3 messaggi standard riportati qui sotto in `T3.2`).
- **Import Pigri (Lazy Imports) per Provider LLM**: non rendere obbligatori `langchain-google-genai`, `langchain-openai` o `langchain-ollama` all'avvio. Importali dentro una funzione factory con `try/except ImportError`, mantenendo `LLM_PROVIDER=deterministic` come default a zero chiavi API.
- **Divieto di Coordinate Generate da LLM**: anche quando `LLM_PROVIDER` usa un modello reale, il modello può invocare **solo** i tool strutturati della Fase 2 (`orbit`, `grid`, `corridor`, `modify_altitude_or_speed`); il nodo `validate_and_repair` esegue sempre `validate_and_finalize_mission(..., auto_reroute_nfz=True)`.

---

## Micro-Task Sequenziali

### T3.1 — Grafo LangGraph Dual-Mode (`cognitive_agent/src/graph.py`)
Cita nel docstring *Royce et al. (2024) — ROSA: Robot Operating System Agent*.

1. Definisci lo stato `PlannerGraphState(TypedDict)`:
   - `prompt: str`
   - `origin: ReferenceOrigin`
   - `poi: Optional[GeoPoint3D]`
   - `polygon_wgs84: list[dict[str, float]]`
   - `no_fly_zones: list[NoFlyZone]`
   - `current_mission: Optional[MissionPlan]`
   - `selected_tool: str`
   - `tool_args: dict[str, Any]`
   - `mission: Optional[MissionPlan]`
   - `used_tools: list[str]`
   - `assistant_reply: str`
   - `mode: str`
2. Costruisci `StateGraph(PlannerGraphState)` (`from langgraph.graph import StateGraph, START, END`) con 3 nodi:
   - **`intent_router`**:
     - Legge `LLM_PROVIDER = os.getenv("LLM_PROVIDER", "deterministic").lower()`.
     - **Modalità `deterministic`** (e fallback automatico se l'LLM fallisce): analizza `prompt` (IT/EN, case-insensitive) con estrazione regex dei numeri associati a parole chiave:
       - Riconosce `"orbit" | "orbita" | "cerchio" | "ispezion" | "spiral" | "elic"` $\rightarrow$ `selected_tool = "generate_orbit"` (estrae `radius_m` da `raggio|radius`, `alt_agl` da `quota|alt|altezza`, `end_alt_agl` se menziona `spirale|elica|fino a`, `num_waypoints`, `speed_mps`; se `poi` è `None`, usa un punto 40m a Nord dell'`origin`).
       - Riconosce `"grid" | "griglia" | "fotogrammetr" | "area" | "poligono" | "survey" | "serpentina"` $\rightarrow$ `selected_tool = "generate_grid"` (estrae `alt_agl`, `spacing_m` da `passo|step|spacing`, `angle_deg` da `angolo|angle`, `speed_mps`; se `polygon_wgs84` è vuoto, genera un rettangolo di default `80m x 60m` a Nord-Est dell'`origin`).
       - Riconosce `"corridor" | "corridoio" | "linea" | "strada" | "fiume"` $\rightarrow$ `selected_tool = "generate_corridor"`.
       - Se `current_mission` esiste e il prompt chiede una modifica (es. `"quota 50"`, `"velocità 8"`, `"speed 8"`), imposta `selected_tool = "modify_mission"`.
       - Default se nessun match esplicito: se `polygon_wgs84` ha `>= 3` vertici usa `"generate_grid"`, altrimenti `"generate_orbit"`.
     - **Modalità LLM (`gemini` | `openai` | `ollama`)**: usa `.bind_tools(...)` per produrre esattamente `selected_tool` e `tool_args`, ricadendo sul parser deterministico in caso di eccezione o assenza chiave.
   - **`execute_planner_tool`**:
     - Invoca le funzioni pure della Fase 2 (`generate_orbit_waypoints`, `generate_grid_waypoints`, `generate_corridor_waypoints` o modifica parametri su `current_mission`).
     - Prepone sempre un waypoint iniziale di decollo/salita verticale `(0, 0, first_wp.enu.z)` se il primo waypoint dista più di `5m` dall'origine, così che eventuali `NoFlyZone` tra il punto di decollo e l'area missione vengano rilevate e aggirate!
   - **`validate_and_repair`**:
     - Esegue `validate_and_finalize_mission(mission, auto_reroute_nfz=True)`.
     - Se il numero di waypoint è aumentato grazie al rerouting, aggiunge `"find_safe_path_3d"` a `used_tools`.
     - Compone `assistant_reply` sintetico in italiano con riepilogo waypoint, distanza, durata, batteria stimata ed eventuale aggiramento NFZ effettuato.

---

### T3.2 — Client WebSocket Asincrono `rosbridge` (`cognitive_agent/src/ros_client.py`)
Implementa la classe `RosBridgeClient`:
- URL configurabile da `ROSBRIDGE_URL = os.getenv("ROSBRIDGE_URL", "ws://localhost:9090")`.
- Protocollo JSON `rosbridge v2` su libreria `websockets`:
  1. All'apertura della connessione invia:
     - `{"op": "advertise", "topic": "/qeshet/mission_cmd", "type": "std_msgs/msg/String"}`
     - `{"op": "subscribe", "topic": "/qeshet/telemetry_json", "type": "std_msgs/msg/String", "throttle_rate": 50}`
  2. Loop di ricezione in background (con auto-reconnect ogni `2.0s` se `drone_ros` non è raggiungibile, senza mai far crashare FastAPI!):
     - Ogni messaggio ricevuto ha formato `{"op": "publish", "topic": "/qeshet/telemetry_json", "msg": {"data": "{...}"}}`.
     - Deserializza `msg["data"]` in `TelemetryFrame`, imposta `ros_connected = True`, salva `latest_telemetry` e notifica tutti i subscriber WebSocket frontend collegati.
     - Se disconnesso, mantiene `ros_connected = False` nel frame di fallback (`IDLE` all'origine) inviato a `2 Hz` ai client UI così il frontend sa sempre lo stato della connessione ROS!
  3. Metodo `async def send_mission_command(self, command: str, mission: Optional[MissionPlan] = None) -> bool`:
     - Costruisce `payload_str = json.dumps({"command": command, "mission": mission.model_dump() if mission else None})`.
     - Invia `{"op": "publish", "topic": "/qeshet/mission_cmd", "msg": {"data": payload_str}}`.
- Prevedi anche una sottoclasse/modalità `MockRosBridgeClient` usata nei test unitari FastAPI quando non c'è un server WS esterno attivo.

---

### T3.3 — Server FastAPI (`cognitive_agent/src/api_server.py`) & `Dockerfile`
1. **Implementa `src/api_server.py`** usando `lifespan` (`@asynccontextmanager`) per avviare/fermare `RosBridgeClient`:
   - Configura `CORSMiddleware` (`allow_origins=["*"]`, `allow_methods=["*"]`, `allow_headers=["*"]`).
   - Implementa **tutti e 7 gli endpoint** di `00_ARCHITECTURE_AND_CONTRACTS.md` Sezione 4:
     - `GET /api/v1/health`
     - `POST /api/v1/plan/primitive`
     - `POST /api/v1/plan/chat`
     - `POST /api/v1/plan/validate`
     - `POST /api/v1/mission/execute` (restituisce `HTTPException(400)` se `not mission.stats.is_safe` e `force != True`; restituisce `503` se `not ros_client.connected`)
     - `POST /api/v1/mission/command`
     - `WS /ws/telemetry`
2. **Crea `cognitive_agent/Dockerfile`**:
   ```dockerfile
   FROM python:3.11-slim
   WORKDIR /app
   COPY requirements.txt .
   RUN pip install --no-cache-dir -r requirements.txt
   COPY . .
   EXPOSE 8000
   CMD ["uvicorn", "src.api_server:app", "--host", "0.0.0.0", "--port", "8000"]
   ```

---

### T3.4 — Test Suite Grafo & API (`cognitive_agent/tests/test_graph_and_api.py`)
Scrivi test con `pytest` e `fastapi.testclient.TestClient` (iniettando `MockRosBridgeClient`):
1. `GET /api/v1/health` restituisce `200` e `"llm_mode": "deterministic"`.
2. `POST /api/v1/plan/chat` con prompt `"Pianifica un'orbita a quota 40m con raggio 30m"` e una `NoFlyZone` posta lungo il transito dall'origine al POI: verifica che `mission.stats.is_safe == True`, `"generate_orbit"` e `"find_safe_path_3d"` siano in `used_tools`, e la quota dei waypoint orbitali sia `40.0`.
3. `POST /api/v1/plan/primitive` con `primitive_type="grid"` restituisce una serpentina valida.
4. `POST /api/v1/mission/execute` rifiuta con `400` una missione marcata `is_safe=False` e accetta con `200` una missione valida inoltrandola al mock ROS client.
5. Test connessione `client.websocket_connect("/ws/telemetry")` riceve un `TelemetryFrame` valido.

---

## Gate Finale Obbligatorio Fase 3
```bash
cognitive_agent/.venv/bin/pytest cognitive_agent/tests/ -v
```
Quando tutti i test (Fase 2 + Fase 3) sono `PASSED` con `exit code 0`: aggiorna `Fase 3` a `DONE` in `AGENTS.md` e fermati.
