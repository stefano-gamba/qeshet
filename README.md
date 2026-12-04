# Qeshet

Open-source modular platform for 3D autonomous UAV mission planning, cognitive guidance, and physics simulation.

## Architecture

Qeshet is split into three decoupled services communicating over frozen spatial (`WGS84 <-> ENU`) and JSON contracts:

| Module | Directory | Stack | Ports | Responsibility |
| :--- | :--- | :--- | :--- | :--- |
| **Physics Sim** | `drone_ros_ws/` | ROS 2 Humble, C++17, GTest, `rosbridge_server`, Gazebo Fortress | `:9090` (WS rosbridge), `:8080` (optional noVNC) | 3D ENU drone dynamics, battery model, 20 Hz telemetry (`/qeshet/telemetry_json`, `/qeshet/odom`, `/qeshet/battery`, `/qeshet/active_path`) |
| **Cognitive Agent** | `cognitive_agent/` | Python 3.11, FastAPI, Pydantic v2, LangGraph Dual-Mode | `:8000` (REST + WS `/ws/telemetry`) | Deterministic planners (Orbit/Spiral, Boustrophedon Grid, Corridor), 3D A* NFZ avoidance, LangGraph Dual-Mode copilot, ROS bridge |
| **Mission Studio 3D** | `web_dashboard/` | React 18, TypeScript, Vite, CesiumJS (Token-Free) | `:5173` (Web UI) | Token-free OpenStreetMap 3D globe, interactive waypoint/POI/NFZ editor, animated Mission Preview (`Free 3D`, `Chase`, `Gimbal POV`), AI Copilot, Live Flight HUD |

## Quick Start (Full Stack via Docker Compose)

Prerequisites: [Docker](https://www.docker.com/products/docker-desktop/) running locally.

```bash
# Build and start all 3 services (drone_ros, cognitive_agent, web_dashboard)
docker compose up -d --build

# Run automated end-to-end smoke test (ROS 2 + Cognitive Agent + Web Dashboard)
./scripts/verify_e2e.sh
```

### Access URLs

- **Mission Studio 3D (Web UI)**: [http://localhost:5173](http://localhost:5173)
- **Cognitive Agent API Docs (Swagger)**: [http://localhost:8000/docs](http://localhost:8000/docs)
- **Optional ROS 2 / RViz2 Desktop (noVNC)**: start with `ENABLE_NOVNC=true docker compose up -d` and open [http://localhost:8080/vnc.html](http://localhost:8080/vnc.html) (click **Connect**, no password required).

## Optional LLM Provider Configuration

By default, `cognitive_agent` runs with `LLM_PROVIDER=deterministic` (zero API keys required, 100% reproducible tool-calling). To enable an external or local LLM provider:

```bash
# Gemini
LLM_PROVIDER=gemini GEMINI_API_KEY="your-key" docker compose up -d

# OpenAI
LLM_PROVIDER=openai OPENAI_API_KEY="your-key" docker compose up -d

# Local Ollama
LLM_PROVIDER=ollama OLLAMA_BASE_URL="http://host.docker.internal:11434" docker compose up -d
```

The LLM never emits raw 3D coordinates: it exclusively invokes deterministic geometric planners and 3D A* NFZ routing tools.

## Local Development & Tests

```bash
# 1. Frontend typecheck, unit tests (Vitest) & production build
(cd web_dashboard && npx tsc --noEmit && npm run test -- --run && npm run build)

# 2. Backend unit & API tests (Pytest)
cognitive_agent/.venv/bin/pytest cognitive_agent/tests/ -v

# 3. C++ physics unit tests inside ROS 2 container
docker compose exec drone_ros bash -c "source /opt/ros/humble/setup.bash && cd /ros2_ws && colcon test --packages-select drone_core && colcon test-result --verbose"
```
