# 00 — Architettura & Contratti Dati Congelati (Immutabili)

> **ATTENZIONE AGENTE**: Questo file definisce la "Single Source of Truth" tra C++ (`drone_ros_ws`), Python (`cognitive_agent`) e TypeScript (`web_dashboard`). **Non modificare nomi di campi, unità di misura, porte o topic**.

---

## 1. Convenzioni Spaziali & Conversione `WGS84 <-> ENU`

### 1.1 Origine Predefinita (`DEFAULT_ORIGIN`)
Tutte le missioni possiedono un punto di riferimento locale `origin` (default area Torino/Collegno):
```json
{
  "lat": 45.0766,
  "lon": 7.5750,
  "alt_msl": 290.0
}
```

### 1.2 Sistemi di Coordinate
- **`WGS84` (`GeoPoint3D`)**: usato dal front-end CesiumJS e per la persistenza geografica.
  - `lat`: latitudine in gradi decimali (`[-90, 90]`)
  - `lon`: longitudine in gradi decimali (`[-180, 180]`)
  - `alt_agl`: quota sopra il livello del suolo d'origine in **metri** (`>= 0`)
- **`ENU` (`EnuPoint3D`)**: piano tangente locale usato dal simulatore fisico C++ e dal pathfinder 3D.
  - `x`: **East** (Est) in metri rispetto a `origin`
  - `y`: **North** (Nord) in metri rispetto a `origin`
  - `z`: **Up** (Quota AGL) in metri (`z == alt_agl`)

### 1.3 Formule Esatte di Conversione (Identiche in Python, TypeScript e C++)
Costanti:
- `EARTH_RADIUS_M = 6378137.0`
- `DEG_TO_RAD = pi / 180.0`
- `RAD_TO_DEG = 180.0 / pi`

**Da `WGS84 (lat, lon, alt_agl)` a `ENU (x, y, z)` dato `origin (lat0, lon0)`**:
```text
d_lat_rad = (lat - lat0) * DEG_TO_RAD
d_lon_rad = (lon - lon0) * DEG_TO_RAD
cos_lat0  = cos(lat0 * DEG_TO_RAD)

x = d_lon_rad * EARTH_RADIUS_M * cos_lat0
y = d_lat_rad * EARTH_RADIUS_M
z = alt_agl
```

**Da `ENU (x, y, z)` a `WGS84 (lat, lon, alt_agl)` dato `origin (lat0, lon0)`**:
```text
cos_lat0 = cos(lat0 * DEG_TO_RAD)

lat     = lat0 + (y / EARTH_RADIUS_M) * RAD_TO_DEG
lon     = lon0 + (x / (EARTH_RADIUS_M * cos_lat0)) * RAD_TO_DEG
alt_agl = z
```

### 1.4 Vettori di Test Obbligatori (Unit Test Python & TypeScript)
Con `origin = { lat: 45.0766, lon: 7.5750, alt_msl: 290.0 }`:
1. **Origine**: `ENU (0.0, 0.0, 30.0)` $\leftrightarrow$ `WGS84 (45.0766000, 7.5750000, 30.0)` (errore `< 1e-9`).
2. **100m Nord**: `ENU (0.0, 100.0, 45.0)` $\rightarrow$ `lat = 45.0774983` (`atol = 1e-6`), `lon = 7.5750000` (`atol = 1e-7`), `alt_agl = 45.0`.
3. **100m Est, -50m Nord**: `ENU (100.0, -50.0, 25.0)` $\rightarrow$ `lat = 45.0761508` (`atol = 1e-6`), `lon = 7.5762721` (`atol = 1e-6`), `alt_agl = 25.0`.
4. **Round-Trip**: `wgs84_to_enu(enu_to_wgs84(p))` deve coincidere con `p` entro `1e-4` metri.

### 1.5 Convenzione Angoli (Assetto e Camera)
- **`heading_deg` (Yaw geografico/navigazione nell'IR e nella UI)**: gradi `[0, 360)`, dove `0° = Nord (+Y ENU)`, `90° = Est (+X ENU)`, senso orario.
  - Conversione da vettore velocità ENU `(vx, vy)`: `heading_deg = fmod(atan2(vx, vy) * RAD_TO_DEG + 360.0, 360.0)`.
- **`gimbal_pitch_deg`**: gradi `[-90, +15]`, dove `-90° = Nadir (verticale verso il basso)` e `0° = Orizzonte`.

---

## 2. Schema Dati `MissionPlan` (JSON / TypeScript / Pydantic v2)

### 2.1 Interfacce TypeScript (`web_dashboard/src/types/mission.ts`)
```typescript
export type HeadingMode = 'auto_course' | 'poi' | 'fixed';
export type WaypointAction = 'fly_through' | 'hover' | 'take_photo';
export type DroneFlightState = 'IDLE' | 'FLYING' | 'PAUSED' | 'RTL' | 'LANDED' | 'ABORTED';
export type SimulationCommandType = 'LOAD_AND_START' | 'PAUSE' | 'RESUME' | 'ABORT' | 'RTL';

export interface ReferenceOrigin {
  lat: number;
  lon: number;
  alt_msl: number;
}

export interface GeoPoint3D {
  lat: number;
  lon: number;
  alt_agl: number;
}

export interface EnuPoint3D {
  x: number;
  y: number;
  z: number;
}

export interface MissionWaypoint {
  id: string;
  index: number;
  wgs84: GeoPoint3D;
  enu: EnuPoint3D;
  speed_mps: number;            // Range valido: [0.5, 20.0]
  heading_mode: HeadingMode;
  fixed_heading_deg: number;    // Usato se heading_mode === 'fixed', altrimenti calcolato [0, 360)
  gimbal_pitch_deg: number;     // Range valido: [-90.0, 15.0]
  action: WaypointAction;
  hover_sec: number;            // >= 0.0
  acceptance_radius_m: number;  // Default: 1.5
}

export interface NoFlyZone {
  id: string;
  name: string;
  vertices_wgs84: Array<{ lat: number; lon: number }>; // Minimo 3 vertici
  min_alt_agl: number;          // Default: 0.0
  max_alt_agl: number;          // es. 120.0
}

export interface MissionStats {
  total_distance_m: number;
  estimated_duration_sec: number;
  estimated_battery_pct: number; // Consumo stimato in % [0, 100]
  max_alt_agl: number;
  is_safe: boolean;
  validation_warnings: string[];
}

export interface MissionPlan {
  mission_id: string;
  name: string;
  origin: ReferenceOrigin;
  poi: GeoPoint3D | null;
  waypoints: MissionWaypoint[];
  no_fly_zones: NoFlyZone[];
  stats: MissionStats;
}
```

---

## 3. Contratti Topic ROS 2 & `TelemetryFrame`

Il container `drone_ros` espone **`rosbridge_websocket` sulla porta `9090`** (`ws://localhost:9090` dall'host, `ws://drone_ros:9090` nella rete Docker).

### 3.1 Tabella Topic ROS 2 (`drone_sim_node`)

| Topic ROS 2 | Tipo Messaggio ROS 2 | Direzione | Freq. | Scopo |
| :--- | :--- | :--- | :--- | :--- |
| `/qeshet/mission_cmd` | `std_msgs/msg/String` | Sub (`drone_sim_node`) | Event | Envelope JSON con comando (`LOAD_AND_START`, `PAUSE`, `RESUME`, `ABORT`, `RTL`) e `mission` opzionale |
| `/qeshet/telemetry_json` | `std_msgs/msg/String` | Pub (`drone_sim_node`) | `20 Hz` | Stato completo serializzato JSON (`TelemetryFrame`) per `cognitive_agent` e Web UI |
| `/qeshet/odom` | `nav_msgs/msg/Odometry` | Pub (`drone_sim_node`) | `20 Hz` | Posa e twist in frame `map` (ENU) per RViz2 e Gazebo |
| `/qeshet/active_path` | `nav_msgs/msg/Path` | Pub (`drone_sim_node`) | `1 Hz` / Event | Rotta corrente in frame `map` (ENU) per visualizzazione nativa RViz2 |
| `/qeshet/battery` | `sensor_msgs/msg/BatteryState` | Pub (`drone_sim_node`) | `5 Hz` | Percentuale batteria standard ROS 2 |

### 3.2 Payload JSON su `/qeshet/mission_cmd`
```json
{
  "command": "LOAD_AND_START",
  "mission": { "...oggetto MissionPlan completo..." }
}
```
Per i comandi `PAUSE`, `RESUME`, `ABORT`, `RTL`, il campo `"mission"` può essere `null` o omesso.

### 3.3 Payload JSON su `/qeshet/telemetry_json` (e inoltrato su WS `/ws/telemetry`)
```typescript
export interface TelemetryFrame {
  timestamp_sec: number;
  flight_state: DroneFlightState;
  mission_id: string | null;
  active_waypoint_index: number; // -1 se nessuna missione attiva
  total_waypoints: number;
  position_enu: EnuPoint3D;
  position_wgs84: GeoPoint3D;
  velocity_enu: EnuPoint3D;
  ground_speed_mps: number;
  heading_deg: number;           // [0, 360), 0 = Nord
  gimbal_pitch_deg: number;      // [-90, 15]
  battery_pct: number;           // [0.0, 100.0]
  ros_connected: boolean;        // Valorizzato da cognitive_agent
}
```

---

## 4. Contratti REST & WebSocket (`cognitive_agent` `:8000`)

Base URL: `http://localhost:8000` (CORS abilitato per `http://localhost:5173` e `http://127.0.0.1:5173`).

1. **`GET /api/v1/health`**
   - Risposta `200`: `{ "status": "ok", "llm_mode": "deterministic" | "gemini" | "openai" | "ollama", "ros_connected": boolean }`
2. **`POST /api/v1/plan/primitive`**
   - Input:
     ```json
     {
       "primitive_type": "orbit" | "grid" | "corridor",
       "origin": { "lat": 45.0766, "lon": 7.5750, "alt_msl": 290.0 },
       "no_fly_zones": [],
       "params": { "...parametri specifici della primitiva..." }
     }
     ```
   - Risposta `200`: `MissionPlan` validato (con eventuale raccordo sicuro 3D A* attorno alle NFZ).
3. **`POST /api/v1/plan/chat`**
   - Input:
     ```json
     {
       "prompt": "Pianifica un'orbita a 35m di quota con raggio 25m attorno al POI evitando le no-fly zones",
       "origin": { "lat": 45.0766, "lon": 7.5750, "alt_msl": 290.0 },
       "poi": { "lat": 45.0772, "lon": 7.5758, "alt_agl": 15.0 },
       "polygon_wgs84": [],
       "no_fly_zones": [],
       "current_mission": null
     }
     ```
   - Risposta `200`: `{ "assistant_reply": string, "mission": MissionPlan, "used_tools": string[], "mode": string }`
4. **`POST /api/v1/plan/validate`**
   - Input: `MissionPlan` (es. modificato a mano dall'utente sulla mappa 3D).
   - Risposta `200`: `MissionPlan` con coordinate `enu`/`wgs84` riallineate e `stats` ricalcolate.
5. **`POST /api/v1/mission/execute`**
   - Input: `MissionPlan` $\rightarrow$ invia `LOAD_AND_START` a `drone_ros` (rifiuta con `400` se `!mission.stats.is_safe` a meno di `"force": true`).
6. **`POST /api/v1/mission/command`**
   - Input: `{ "command": "PAUSE" | "RESUME" | "ABORT" | "RTL" }` $\rightarrow$ inoltra comando a `drone_ros`.
7. **`WS /ws/telemetry`**
   - Stream push JSON continuo (`TelemetryFrame`) a `20 Hz` verso il browser.

---

## 5. Grounding Scientifico (Metodologia `literature-driven`)

Cita questi riferimenti nei docstring dei moduli corrispondenti:
- **Boustrophedon Grid Survey (`grid.py`)**: H. Choset (2000), *"Coverage of Known Spaces: The Boustrophedon Cellular Decomposition"*, Autonomous Robots, 9(3), 247–253.
- **3D Obstacle Avoidance (`pathfinder_3d.py`)**: P. E. Hart, N. J. Nilsson, B. Raphael (1968), *"A Formal Basis for the Heuristic Determination of Minimum Cost Paths"*, IEEE Trans. SSC — applicato su grafo voxel 3D 26-connesso con distanza euclidea e safety buffer attorno ai prismi NFZ.
- **Agent-Tool Separation in ROS 2 (`graph.py`)**: R. Royce et al. (2024), *"ROSA: Robot Operating System Agent"*, NASA JPL (arXiv:2410.06472) — disaccoppiamento tra ragionamento linguistico e primitive robotiche verificate.
