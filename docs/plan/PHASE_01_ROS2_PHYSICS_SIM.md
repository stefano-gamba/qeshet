# PHASE 01 — Modulo Simulazione Fisica C++ & ROS 2 (`drone_ros_ws`)

> **PREREQUISITO**: Leggi `AGENTS.md` e `docs/plan/00_ARCHITECTURE_AND_CONTRACTS.md`. **NON** leggere i file `PHASE_02..05`.
> Aggiorna subito `Fase 1` in `AGENTS.md` a `IN_PROGRESS` prima di iniziare.

---

## Obiettivo della Fase 1
Implementare in `drone_ros_ws/src/drone_core/` un simulatore dinamico 3D deterministico in C++17 (`DroneDynamics`) testato con GTest, avvolgerlo nel nodo ROS 2 `drone_sim_node`, esporre `rosbridge_websocket` sulla porta `:9090` e predisporre il launch file headless predefinito + il launch file opzionale con Gazebo Fortress.

---

## Trappole da Evitare (Anti-Allucinazione)
- **Disaccoppiamento C++/ROS**: `drone_dynamics.hpp` e `drone_dynamics.cpp` **NON** devono includere `rclcpp/rclcpp.hpp` né messaggi ROS 2. Usano solo la standard library C++17 (`<cmath>`, `<vector>`, `<string>`, `<optional>`, `<algorithm>`).
- **Volume Docker `/ros2_ws/src`**: in `docker-compose.yml` la cartella `./drone_ros_ws/src` è montata come volume a runtime. Pertanto `colcon build` va eseguito nello script di entrypoint o con `docker compose exec drone_ros ...`, non solo a build-time dell'immagine.
- **Rosbridge in Python Launch**: avvia `rosbridge_websocket` direttamente come `Node(package='rosbridge_server', executable='rosbridge_websocket', ...)` invece di includere file launch XML esterni.

---

## Micro-Task Sequenziali

### T1.1 — Infrastruttura Docker & Dipendenze Pacchetto (`drone_ros_ws`)
1. **Modifica `drone_ros_ws/Dockerfile`**:
   - Aggiungi ai pacchetti `apt-get install`:
     - `ros-humble-rosbridge-server`
     - `ros-humble-ament-cmake-gtest`
     - `nlohmann-json3-dev`
     - `python3-colcon-common-extensions`
   - Crea `drone_ros_ws/entrypoint.sh` (rendendolo eseguibile `chmod +x` nel `Dockerfile`) che:
     1. Fa `source /opt/ros/humble/setup.bash`.
     2. Se `/ros2_ws/src/drone_core` è presente e `/ros2_ws/install/setup.bash` non esiste, esegue `colcon build --symlink-install --packages-select drone_core`.
     3. Fa `source /ros2_ws/install/setup.bash`.
     4. Avvia in background lo stack grafico leggero noVNC (`Xvfb`, `fluxbox`, `x11vnc`, `websockify` su `:8080`) **solo se** la variabile d'ambiente `ENABLE_NOVNC=true` (default `false` per risparmiare CPU su Apple Silicon!).
     5. Avvia `ros2 launch drone_core sim_headless.launch.py`.
2. **Modifica `docker-compose.yml` (sezione `drone_ros`)**:
   - Esponi sia `"9090:9090"` (obbligatoria per `rosbridge`) sia `"8080:8080"` (noVNC opzionale).
   - Aggiungi `environment: - ENABLE_NOVNC=${ENABLE_NOVNC:-false}`.
3. **Modifica `drone_ros_ws/src/drone_core/package.xml`**:
   - Aggiungi `<depend>std_msgs</depend>`, `<depend>nav_msgs</depend>`, `<depend>sensor_msgs</depend>`, `<exec_depend>rosbridge_server</exec_depend>`, `<exec_depend>launch</exec_depend>`, `<exec_depend>launch_ros</exec_depend>`, `<test_depend>ament_cmake_gtest</test_depend>`.

---

### T1.2 — Motore Fisico Puro C++17 (`DroneDynamics`) & Unit Test GTest
1. **Crea `drone_ros_ws/src/drone_core/include/drone_core/drone_dynamics.hpp` e `src/drone_dynamics.cpp`**:
   - Strutture dati interne:
     - `Vec3 { double x{0.0}, y{0.0}, z{0.0}; }` (frame ENU in metri)
     - `GeoOrigin { double lat{45.0766}, lon{7.5750}, alt_msl{290.0}; }`
     - `SimWaypoint`: `Vec3 enu`, `double speed_mps`, `std::string heading_mode` (`"auto_course"`, `"poi"`, `"fixed"`), `double fixed_heading_deg`, `double gimbal_pitch_deg`, `double hover_sec`, `double acceptance_radius_m`.
     - `enum class FlightState { IDLE, FLYING, PAUSED, RTL, LANDED, ABORTED };`
   - Parametri fisici di default (`DynamicsConfig`):
     - `max_xy_speed_mps = 15.0`, `max_z_speed_mps = 5.0`, `max_accel_mps2 = 4.0`, `rtl_altitude_m = 35.0`, `base_battery_drain_pct_per_sec = 0.03`, `thrust_battery_drain_factor = 0.004`.
   - Metodi pubblici di `DroneDynamics`:
     - `void loadAndStartMission(const std::string& mission_id, const GeoOrigin& origin, const std::optional<Vec3>& poi_enu, const std::vector<SimWaypoint>& waypoints);`
     - `void pause();`, `void resume();`, `void abort();`, `void triggerRtl();`
     - `void step(double dt_sec);` (integrazione semi-implicita di Eulero):
       - In `FLYING`: calcola il vettore verso `waypoints[active_idx].enu`. Se distanza `< acceptance_radius_m`, attende eventuale `hover_sec` e avanza `active_idx++` (se era l'ultimo waypoint, passa a `LANDED` o mantiene quota finale con velocità zero impostando `LANDED` quando velocità `< 0.1 m/s`).
       - Rallentamento dolce in arrivo: `desired_speed = std::min(wp.speed_mps, std::max(0.5, dist * 0.8))`.
       - Limita la variazione di velocità con `max_accel_mps2 * dt_sec`.
       - Calcola `heading_deg` in `[0, 360)` secondo la convenzione del contratto (`0° = +Y Nord`, `90° = +X Est`):
         - `"auto_course"`: `atan2(vx, vy)` (se velocità orizzontale `< 0.1 m/s`, mantiene l'heading precedente).
         - `"poi"` (se `poi_enu` presente): `atan2(poi.x - pos.x, poi.y - pos.y)`.
         - `"fixed"`: `wp.fixed_heading_deg`.
       - Interpola dolcemente `gimbal_pitch_deg` verso `wp.gimbal_pitch_deg`.
       - In `RTL`: sale prima a `std::max(pos.z, rtl_altitude_m)`, torna a `(0, 0, rtl_altitude_m)` e poi scende a `(0, 0, 0)` passando a `LANDED`.
       - In `ABORTED`: azzera velocità target e scende verticalmente a `0 m` passando a `LANDED`.
       - Riduce `battery_pct` in `[0.0, 100.0]`; se `battery_pct <= 15.0` durante `FLYING`, innesca automaticamente `RTL`.
     - Implementa anche helper statici `enuToWgs84` e `wgs84ToEnu` seguendo **esattamente** le formule di `00_ARCHITECTURE_AND_CONTRACTS.md` Sezione 1.3.
2. **Crea `drone_ros_ws/src/drone_core/test/test_drone_dynamics.cpp`**:
   - Scrivi almeno **5 unit test GTest**:
     1. `CoordinateConversionRoundTrip`: verifica i 3 vettori obbligatori della Sezione 1.4 del contratto.
     2. `WaypointProgressionAndCompletion`: missione a 2 waypoint vicini $\rightarrow$ verifica arrivo al secondo waypoint e transizione a `LANDED`.
     3. `SpeedAndAccelerationLimits`: verifica che `ground_speed_mps` non superi mai `wp.speed_mps + 0.05`.
     4. `PauseAndResume`: in `PAUSED` la posizione si arresta e riprende con `resume()`.
     5. `RtlReturnsToOrigin`: invocando `triggerRtl()` da `(50, 40, 20)` il drone torna a `(0, 0, 0)` e atterra.

**Gate Verifica T1.2** (dentro il container o ambiente ROS 2):
```bash
docker compose build drone_ros
docker compose run --rm drone_ros bash -c "source /opt/ros/humble/setup.bash && colcon build --packages-select drone_core && colcon test --packages-select drone_core --event-handlers console_direct+ && colcon test-result --verbose"
```

---

### T1.3 — Nodo ROS 2 `drone_sim_node` & Launch Files
1. **Crea `drone_ros_ws/src/drone_core/src/drone_sim_node.cpp`**:
   - Usa `nlohmann::json` (`#include <nlohmann/json.hpp>`) per il parsing sicuro (con `try/catch` senza far crashare il nodo su JSON malformato!) di `/qeshet/mission_cmd` (`std_msgs::msg::String`).
   - Timer fisico interno a **50 Hz** (`20ms` $\rightarrow$ `dynamics_.step(0.02)`).
   - Timer telemetria a **20 Hz** (`50ms`):
     - Pubblica `/qeshet/telemetry_json` (`std_msgs::msg::String`) rispettando tutte le chiavi di `TelemetryFrame` in `00_ARCHITECTURE_AND_CONTRACTS.md` Sezione 3.3 (`ros_connected: true`).
     - Pubblica `/qeshet/odom` (`nav_msgs::msg::Odometry`, `header.frame_id = "map"`, `child_frame_id = "base_link"`).
   - Timer lento a **5 Hz** (`200ms`): pubblica `/qeshet/battery` (`sensor_msgs::msg::BatteryState`) e `/qeshet/active_path` (`nav_msgs::msg::Path`).
2. **Crea i Launch Files in `drone_ros_ws/src/drone_core/launch/`**:
   - `sim_headless.launch.py`: lancia `drone_sim_node` + `rosbridge_websocket` (`port: 9090`, `address: '0.0.0.0'`).
   - `sim_gazebo.launch.py`: include/avvia `drone_sim_node` + `rosbridge_websocket` + processo opzionale `ign gazebo -s -r shapes.sdf` per test con motore Gazebo Fortress headless.
3. **Aggiorna `drone_ros_ws/src/drone_core/CMakeLists.txt`**:
   - Mantieni compilabili `publisher_node` e `subscriber_node` esistenti.
   - Aggiungi libreria statica `drone_dynamics`, eseguibile `drone_sim_node`, installazione della cartella `launch/` in `share/${PROJECT_NAME}/` e blocco `if(BUILD_TESTING)` con `ament_add_gtest(test_drone_dynamics test/test_drone_dynamics.cpp)`.

---

## Gate Finale Obbligatorio Fase 1
Esegui i seguenti comandi e assicurati che restituiscano `exit code 0`:
```bash
docker compose up -d --build drone_ros
docker compose exec drone_ros bash -c "source /opt/ros/humble/setup.bash && colcon build --packages-select drone_core && colcon test --packages-select drone_core --event-handlers console_direct+ && colcon test-result --verbose"
docker compose exec drone_ros bash -c "source /opt/ros/humble/setup.bash && source /ros2_ws/install/setup.bash && ros2 topic echo /qeshet/telemetry_json --once"
```
Verifica che l'output di `/qeshet/telemetry_json` contenga `"flight_state":"IDLE"` e `"battery_pct":100.0`.
Quando passa: aggiorna `Fase 1` a `DONE` in `AGENTS.md` e fermati.
