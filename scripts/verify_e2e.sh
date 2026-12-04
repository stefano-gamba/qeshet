#!/usr/bin/env bash
set -euo pipefail

API_BASE="${API_BASE:-http://localhost:8000}"
WS_URL="${WS_URL:-ws://localhost:8000/ws/telemetry}"
WEB_URL="${WEB_URL:-http://localhost:5173}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [[ -x "${ROOT_DIR}/cognitive_agent/.venv/bin/python" ]]; then
  PYTHON_BIN="${ROOT_DIR}/cognitive_agent/.venv/bin/python"
else
  PYTHON_BIN="python3"
fi

HEALTH_TIMEOUT_SEC="${HEALTH_TIMEOUT_SEC:-90}"

echo "==> [1/6] Waiting for ${API_BASE}/api/v1/health (ros_connected == true, timeout ${HEALTH_TIMEOUT_SEC}s)..."
ROS_OK=0
for i in $(seq 1 "${HEALTH_TIMEOUT_SEC}"); do
  HEALTH_JSON="$(curl -sf "${API_BASE}/api/v1/health" 2>/dev/null || true)"
  if [[ -n "${HEALTH_JSON}" ]]; then
    IS_CONNECTED="$(${PYTHON_BIN} -c 'import json,sys; d=json.loads(sys.argv[1]); print("1" if d.get("status")=="ok" and d.get("ros_connected") is True else "0")' "${HEALTH_JSON}" 2>/dev/null || echo "0")"
    if [[ "${IS_CONNECTED}" == "1" ]]; then
      echo "    Health OK: ${HEALTH_JSON}"
      ROS_OK=1
      break
    fi
  fi
  sleep 1
done

if [[ "${ROS_OK}" != "1" ]]; then
  echo "ERROR: cognitive_agent did not report ros_connected=true within ${HEALTH_TIMEOUT_SEC}s." >&2
  exit 1
fi

echo "==> [2/6] Calling POST /api/v1/plan/chat with NFZ along path..."
CHAT_PAYLOAD='{
  "prompt": "Pianifica un'\''orbita raggio 20m quota 30m",
  "origin": { "lat": 45.0766, "lon": 7.5750, "alt_msl": 290.0 },
  "poi": { "lat": 45.0772, "lon": 7.5750, "alt_agl": 15.0 },
  "polygon_wgs84": [],
  "no_fly_zones": [
    {
      "id": "nfz-e2e-1",
      "name": "E2E Obstacle NFZ",
      "vertices_wgs84": [
        { "lat": 45.07678, "lon": 7.57485 },
        { "lat": 45.07678, "lon": 7.57515 },
        { "lat": 45.07698, "lon": 7.57515 },
        { "lat": 45.07698, "lon": 7.57485 }
      ],
      "min_alt_agl": 0.0,
      "max_alt_agl": 60.0
    }
  ],
  "current_mission": null
}'

CHAT_RESP_FILE="$(mktemp)"
MISSION_FILE="$(mktemp)"
trap 'rm -f "${CHAT_RESP_FILE}" "${MISSION_FILE}"' EXIT

HTTP_CODE="$(curl -s -o "${CHAT_RESP_FILE}" -w "%{http_code}" \
  -X POST "${API_BASE}/api/v1/plan/chat" \
  -H "Content-Type: application/json" \
  -d "${CHAT_PAYLOAD}")"

if [[ "${HTTP_CODE}" != "200" ]]; then
  echo "ERROR: /api/v1/plan/chat returned HTTP ${HTTP_CODE}" >&2
  cat "${CHAT_RESP_FILE}" >&2
  exit 1
fi

"${PYTHON_BIN}" - "${CHAT_RESP_FILE}" "${MISSION_FILE}" <<'PYEOF'
import json, sys

with open(sys.argv[1], "r", encoding="utf-8") as f:
    data = json.load(f)

mission = data.get("mission")
assert isinstance(mission, dict), "Missing mission object in plan/chat response"
stats = mission.get("stats", {})
waypoints = mission.get("waypoints", [])
assert stats.get("is_safe") is True, f"Expected is_safe=true, got {stats}"
assert len(waypoints) >= 6, f"Expected >= 6 waypoints, got {len(waypoints)}"

with open(sys.argv[2], "w", encoding="utf-8") as out:
    json.dump(mission, out)

print(f"    Chat plan OK: mode={data.get('mode')}, tools={data.get('used_tools')}, waypoints={len(waypoints)}, is_safe={stats.get('is_safe')}")
PYEOF

echo "==> [3/6] Calling POST /api/v1/mission/execute..."
EXEC_RESP_FILE="$(mktemp)"
HTTP_CODE="$(curl -s -o "${EXEC_RESP_FILE}" -w "%{http_code}" \
  -X POST "${API_BASE}/api/v1/mission/execute" \
  -H "Content-Type: application/json" \
  --data-binary "@${MISSION_FILE}")"
EXEC_BODY="$(cat "${EXEC_RESP_FILE}")"
rm -f "${EXEC_RESP_FILE}"

if [[ "${HTTP_CODE}" != "200" ]]; then
  echo "ERROR: /api/v1/mission/execute returned HTTP ${HTTP_CODE}: ${EXEC_BODY}" >&2
  exit 1
fi
echo "    Execute OK: ${EXEC_BODY}"

echo "==> [4/6] Waiting 2.5s and verifying live telemetry on ${WS_URL}..."
sleep 2.5

"${PYTHON_BIN}" - "${WS_URL}" <<'PYEOF'
import asyncio, json, sys
import websockets

ws_url = sys.argv[1]

async def check():
    async with websockets.connect(ws_url, open_timeout=5) as ws:
        for _ in range(40):
            raw = await asyncio.wait_for(ws.recv(), timeout=5.0)
            frame = json.loads(raw)
            state = frame.get("flight_state")
            z = float(frame.get("position_enu", {}).get("z", 0.0))
            if state == "FLYING" and z > 0.5:
                print(f"    Telemetry OK: flight_state={state}, z={z:.2f}m, speed={frame.get('ground_speed_mps', 0):.2f} m/s, battery={frame.get('battery_pct', 0):.1f}%")
                return
        raise AssertionError(f"Did not observe flight_state==FLYING and z>0.5 (last frame: {frame})")

asyncio.run(check())
PYEOF

echo "==> [5/6] Sending RTL command via POST /api/v1/mission/command..."
CMD_HTTP="$(curl -s -o /dev/null -w "%{http_code}" \
  -X POST "${API_BASE}/api/v1/mission/command" \
  -H "Content-Type: application/json" \
  -d '{"command": "RTL"}')"

if [[ "${CMD_HTTP}" != "200" ]]; then
  echo "ERROR: /api/v1/mission/command (RTL) returned HTTP ${CMD_HTTP}" >&2
  exit 1
fi
echo "    RTL Command OK (HTTP 200)"

echo "==> [6/6] Checking Web Dashboard HTTP 200 on ${WEB_URL}..."
WEB_HTTP="$(curl -s -o /dev/null -w "%{http_code}" "${WEB_URL}")"
if [[ "${WEB_HTTP}" != "200" ]]; then
  echo "ERROR: Web Dashboard ${WEB_URL} returned HTTP ${WEB_HTTP}" >&2
  exit 1
fi
echo "    Web Dashboard OK (HTTP 200)"

echo "SUCCESS: All Qeshet E2E checks passed!"
