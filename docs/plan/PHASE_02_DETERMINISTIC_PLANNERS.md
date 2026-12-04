# PHASE 02 — Primitive Geometriche 3D Deterministiche & Pathfinding (`cognitive_agent`)

> **PREREQUISITO**: Leggi `AGENTS.md` e `docs/plan/00_ARCHITECTURE_AND_CONTRACTS.md`. **NON** leggere i file `PHASE_03..05`.
> Aggiorna subito `Fase 2` in `AGENTS.md` a `IN_PROGRESS` prima di iniziare.

---

## Obiettivo della Fase 2
Costruire il nucleo matematico e geometrico deterministico dentro `cognitive_agent/`: schemi Pydantic v2 congelati, conversioni `WGS84 <-> ENU`, generatori parametrici (*Orbit 3D*, *Boustrophedon Grid*, *Corridor*), pathfinder **3D A*** per l'evitamento dei prismi `NoFlyZone` e validatore di sicurezza (`MissionStats`), verificati al 100% con `pytest` senza alcuna dipendenza da LLM o Docker.

---

## Trappole da Evitare (Anti-Allucinazione)
- **Pydantic v2**: usa esclusivamente `BaseModel`, `Field`, `ConfigDict`, `.model_validate(...)`, `.model_dump()`. **VIETATO** usare `.dict()` o `.parse_obj()`.
- **Ordine Coordinate in Shapely**: in `shapely.geometry` (`Point(x, y)`, `Polygon([(x, y), ...])`) lavora **sempre nel piano metrico ENU `(x=East, y=North)`** in metri, mai direttamente in gradi `(lat, lon)` (altrimenti distanze e buffer in metri sono distorti!). Converti `NoFlyZone.vertices_wgs84` in vertici ENU prima di usare Shapely.
- **Import Path per Pytest**: crea `cognitive_agent/pytest.ini` con `pythonpath = .` così che `from src.models.schemas import ...` funzioni sempre.

---

## Micro-Task Sequenziali

### T2.1 — Ambiente Python, Schemi Pydantic v2 & Coordinate (`geo/coordinates.py`)
1. **Popola `cognitive_agent/requirements.txt`**:
   ```text
   pydantic>=2.7.0,<3.0.0
   shapely>=2.0.4,<3.0.0
   numpy>=1.26.0,<3.0.0
   fastapi>=0.111.0,<1.0.0
   uvicorn[standard]>=0.30.0,<1.0.0
   websockets>=12.0,<14.0
   httpx>=0.27.0,<1.0.0
   langgraph>=0.2.0,<1.0.0
   langchain-core>=0.2.0,<1.0.0
   pytest>=8.2.0,<9.0.0
   pytest-asyncio>=0.23.0,<1.0.0
   ```
2. **Crea `cognitive_agent/pytest.ini`**:
   ```ini
   [pytest]
   pythonpath = .
   testpaths = tests
   asyncio_mode = auto
   ```
3. **Crea `cognitive_agent/src/models/schemas.py`** (con `__init__.py` in `src/` e sottopacchetti):
   - Implementa in Pydantic v2 **tutti** i tipi definiti in `00_ARCHITECTURE_AND_CONTRACTS.md` Sezione 2.1 e Sezione 3.3 (`ReferenceOrigin`, `GeoPoint3D`, `EnuPoint3D`, `MissionWaypoint`, `NoFlyZone`, `MissionStats`, `MissionPlan`, `TelemetryFrame`, più i request/response DTO della Sezione 4).
4. **Crea `cognitive_agent/src/geo/coordinates.py`**:
   - Implementa `wgs84_to_enu(point: GeoPoint3D, origin: ReferenceOrigin) -> EnuPoint3D` e `enu_to_wgs84(point: EnuPoint3D, origin: ReferenceOrigin) -> GeoPoint3D` seguendo le formule esatte della Sezione 1.3 del contratto.
   - Implementa `heading_deg_between(src: EnuPoint3D, dst: EnuPoint3D) -> float` (`[0, 360)`, `0° = Nord +Y`) e `gimbal_pitch_to_target(src: EnuPoint3D, target: EnuPoint3D) -> float` (`clamp` in `[-90.0, 15.0]`, dove `-90°` è verticale verso il basso).

---

### T2.2 — Generatori Parametrici (`src/planners/{orbit,grid,corridor}.py`)
Tutti i generatori devono restituire una lista di `MissionWaypoint` con sia `wgs84` sia `enu` popolati e coerenti:

1. **`src/planners/orbit.py` (`generate_orbit_waypoints`)**:
   - Parametri: `origin`, `center_wgs84` (il POI), `radius_m` (default `25.0`), `alt_agl` (default `35.0`), `end_alt_agl` (opzionale: se diverso da `alt_agl` genera un'orbita elicoidale/spirale!), `num_waypoints` (default `12`, min `6`), `speed_mps` (default `4.0`), `clockwise` (default `True`).
   - Imposta `heading_mode = "poi"`, calcola `fixed_heading_deg` puntato verso il centro e `gimbal_pitch_deg` puntato trigonometricamente verso `(center_enu.x, center_enu.y, center_wgs84.alt_agl)`.
2. **`src/planners/grid.py` (`generate_grid_waypoints`)**:
   - Cita nel docstring *Choset (2000) — Boustrophedon Cellular Decomposition*.
   - Parametri: `origin`, `polygon_wgs84` (lista `>= 3` vertici `{lat, lon}`), `alt_agl` (default `40.0`), `spacing_m` (default `15.0`, min `3.0`), `angle_deg` (default `0.0`), `speed_mps` (default `5.0`), `gimbal_pitch_deg` (default `-90.0`).
   - Algoritmo:
     1. Converti il poligono in `shapely.geometry.Polygon` nel frame ENU.
     2. Ruota il poligono di `-angle_deg` attorno al suo centroide (`shapely.affinity.rotate`).
     3. Genera linee di scansione parallele lungo X separate da `spacing_m` tra `min_y` e `max_y`, intersecale col poligono (`poly.intersection(line)`), ordina i segmenti alternando il verso (serpentina Boustrophedon: pari `left->right`, dispari `right->left`) e ruota gli estremi indietro di `+angle_deg`.
     4. Crea i `MissionWaypoint` con `heading_mode = "auto_course"` e `action = "take_photo"`.
3. **`src/planners/corridor.py` (`generate_corridor_waypoints`)**:
   - Parametri: `origin`, `path_wgs84` (polilinea `>= 2` punti), `alt_agl` (default `35.0`), `width_m` (default `0.0`: se `> 0` genera 2 passate parallele a offset `±width_m/2` tramite `LineString.parallel_offset`), `speed_mps` (default `6.0`).

---

### T2.3 — Pathfinder 3D A* (`pathfinder_3d.py`) & Validatore Sicurezza (`validator.py`)
1. **`src/planners/pathfinder_3d.py`**:
   - Cita nel docstring *Hart, Nilsson & Raphael (1968) — A* Search*.
   - Funzione `segment_intersects_nfz(p1: EnuPoint3D, p2: EnuPoint3D, nfz_list: list[NoFlyZone], origin: ReferenceOrigin, safety_margin_m: float = 4.0) -> list[str]`:
     - Per ogni `NoFlyZone`, converte il poligono in ENU ed espande di `safety_margin_m` (`poly_enu.buffer(safety_margin_m)`).
     - Campionando lungo il segmento 3D (ogni `1.0 m`) + verificando intersezione 2D `LineString([(p1.x,p1.y), (p2.x,p2.y)]).intersects(buffered_poly)` combinata con l'intervallo verticale `[nfz.min_alt_agl - safety_margin_m, nfz.max_alt_agl + safety_margin_m]`, restituisce gli `id` delle NFZ violate.
   - Funzione `find_safe_path_3d(start: EnuPoint3D, goal: EnuPoint3D, nfz_list: list[NoFlyZone], origin: ReferenceOrigin, resolution_m: float = 5.0, safety_margin_m: float = 5.0) -> list[EnuPoint3D]`:
     - Se il segmento diretto `start -> goal` è libero, restituisce `[start, goal]`.
     - Altrimenti esegue **A* su griglia 3D 26-connessa** con passo `resolution_m` (bounding box `start`, `goal` e NFZ con padding di `40m` XY e quota `[5m, 115m]`), euristica euclidea, seguito da *line-of-sight string-pulling* (semplificazione greedy dei nodi collineari/visibili senza collisione) per produrre pochi waypoint puliti!
2. **`src/planners/validator.py`**:
   - Funzione `validate_and_finalize_mission(mission: MissionPlan, auto_reroute_nfz: bool = False, max_allowed_alt_agl: float = 120.0) -> MissionPlan`:
     - Riallinea indici `0..N-1` e coordinate `wgs84`/`enu`.
     - Se `auto_reroute_nfz=True`, per ogni coppia consecutiva `(wp_i, wp_{i+1})` che interseca una NFZ, sostituisce il segmento diretto con i waypoint intermedi restituiti da `find_safe_path_3d(...)`.
     - Calcola `total_distance_m`, `estimated_duration_sec` (somma `dist / speed_mps + hover_sec`), `estimated_battery_pct` (`min(100.0, duration_sec * 0.05 + total_distance_m * 0.015)`), `max_alt_agl`.
     - Popola `validation_warnings` (collisioni NFZ residue, quota `> max_allowed_alt_agl`, batteria stimata `> 80%`, meno di 1 waypoint) e imposta `is_safe = (len(collision_warnings) == 0 and max_alt_agl <= max_allowed_alt_agl and estimated_battery_pct <= 85.0)`.

---

### T2.4 — Suite di Test Matematici (`cognitive_agent/tests/test_geo_and_planners.py`)
Scrivi unit test completi per:
1. I 4 test obbligatori `WGS84 <-> ENU` della Sezione 1.4 del contratto.
2. `generate_orbit_waypoints`: verifica raggio costante `±0.1m`, `heading_mode == "poi"`, `gimbal_pitch_deg < 0`.
3. `generate_grid_waypoints`: verifica che tutti i waypoint cadano dentro/sul bordo del poligono target (`poly.buffer(0.5).contains(...)`).
4. `find_safe_path_3d` + `validate_and_finalize_mission(auto_reroute_nfz=True)`: piazza una `NoFlyZone` quadrata tra `(0, 0, 30)` e `(0, 120, 30)` e dimostra che `auto_reroute_nfz=False` segna `is_safe == False`, mentre `auto_reroute_nfz=True` aggira (o scavalca se `max_alt_agl` basso) la NFZ producendo `is_safe == True`!

---

## Gate Finale Obbligatorio Fase 2
Crea o usa un virtualenv locale in `cognitive_agent/.venv` (aggiungendo `.venv/`, `__pycache__/`, `.pytest_cache/` a `.gitignore` nella root!) ed esegui:
```bash
python3 -m venv cognitive_agent/.venv
cognitive_agent/.venv/bin/pip install -r cognitive_agent/requirements.txt
cognitive_agent/.venv/bin/pytest cognitive_agent/tests/test_geo_and_planners.py -v
```
Quando tutti i test sono `PASSED`: aggiorna `Fase 2` a `DONE` in `AGENTS.md` e fermati.
