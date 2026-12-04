cmake_minimum_required(VERSION 3.8)
project(drone_core)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(CMAKE_COMPILER_IS_GNUCXX OR CMAKE_CXX_COMPILER_ID MATCHES "Clang")
  add_compile_options(-Wall -Wextra -Wpedantic)
endif()

# Trova le dipendenze necessarie
find_package(ament_cmake REQUIRED)
find_package(rclcpp REQUIRED)
find_package(geometry_msgs REQUIRED)
find_package(std_msgs REQUIRED)
find_package(nav_msgs REQUIRED)
find_package(sensor_msgs REQUIRED)
find_package(nlohmann_json REQUIRED)

# Libreria fisica pura C++17 (senza dipendenze ROS 2)
add_library(drone_dynamics STATIC
  src/drone_dynamics.cpp
)
target_include_directories(drone_dynamics PUBLIC
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
  $<INSTALL_INTERFACE:include>
)

# Nodo ROS 2 simulatore fisico Qeshet
add_executable(drone_sim_node src/drone_sim_node.cpp)
target_link_libraries(drone_sim_node
  drone_dynamics
  nlohmann_json::nlohmann_json
)
ament_target_dependencies(drone_sim_node
  rclcpp
  std_msgs
  geometry_msgs
  nav_msgs
  sensor_msgs
)

# Genera l'eseguibile del Publisher esistente
add_executable(publisher_node src/coordinate_publisher.cpp)
ament_target_dependencies(publisher_node rclcpp geometry_msgs)

# Genera l'eseguibile del Subscriber esistente
add_executable(subscriber_node src/coordinate_subscriber.cpp)
ament_target_dependencies(subscriber_node rclcpp geometry_msgs)

# Installa gli eseguibili nella directory di destinazione (fondamentale per ros2 run)
install(TARGETS
  drone_sim_node
  publisher_node
  subscriber_node
  DESTINATION lib/${PROJECT_NAME}
)

# Installa i launch files
install(DIRECTORY launch
  DESTINATION share/${PROJECT_NAME}/
)

if(BUILD_TESTING)
  find_package(ament_cmake_gtest REQUIRED)
  ament_add_gtest(test_drone_dynamics test/test_drone_dynamics.cpp)
  target_link_libraries(test_drone_dynamics drone_dynamics)
endif()

ament_package()
