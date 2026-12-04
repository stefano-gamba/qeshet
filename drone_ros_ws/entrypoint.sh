#!/usr/bin/env bash
set -e

source /opt/ros/humble/setup.bash

if [ -d "/ros2_ws/src/drone_core" ] && [ ! -f "/ros2_ws/install/setup.bash" ]; then
    echo "[qeshet] Building drone_core workspace..."
    cd /ros2_ws
    colcon build --symlink-install --packages-select drone_core
fi

if [ -f "/ros2_ws/install/setup.bash" ]; then
    source /ros2_ws/install/setup.bash
fi

if [ "${ENABLE_NOVNC:-false}" = "true" ]; then
    echo "[qeshet] Starting lightweight noVNC stack on :8080..."
    rm -rf /tmp/.X*
    Xvfb :0 -screen 0 1920x1080x24 &
    sleep 1
    fluxbox &
    x11vnc -display :0 -forever -nopw -xkb -rfbport 5900 &
    websockify --web=/usr/share/novnc/ 8080 localhost:5900 &
fi

echo "[qeshet] Launching drone_core sim_headless.launch.py..."
exec ros2 launch drone_core sim_headless.launch.py
