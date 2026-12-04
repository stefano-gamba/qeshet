# Usa l'immagine base ufficiale ROS 2 (supporta nativamente ARM64)
FROM ros:humble

ENV DEBIAN_FRONTEND=noninteractive

# Impostiamo il display sul monitor virtuale che creeremo
ENV DISPLAY=:0
# Forziamo il rendering 3D sulla CPU in modo nativo dentro Linux
ENV LIBGL_ALWAYS_SOFTWARE=1
ENV GALLIUM_DRIVER=llvmpipe

# Installiamo ROS, Gazebo, rosbridge, GTest, nlohmann-json, i driver MESA e lo stack Web-VNC
RUN apt-get update && apt-get install -y \
    ros-humble-desktop \
    ros-humble-ros-gz \
    ros-humble-rosbridge-server \
    ros-humble-ament-cmake-gtest \
    nlohmann-json3-dev \
    python3-colcon-common-extensions \
    mesa-utils \
    xvfb \
    x11vnc \
    fluxbox \
    novnc \
    websockify \
    xterm \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /ros2_ws

# Setup dell'ambiente ROS
RUN echo "source /opt/ros/humble/setup.bash" >> ~/.bashrc
RUN echo "if [ -f /ros2_ws/install/setup.bash ]; then source /ros2_ws/install/setup.bash; fi" >> ~/.bashrc

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

CMD ["/usr/local/bin/entrypoint.sh"]