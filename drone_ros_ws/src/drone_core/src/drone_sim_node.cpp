#include <chrono>
#include <cmath>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

#include "drone_core/drone_dynamics.hpp"
#include "geometry_msgs/msg/pose_stamped.hpp"
#include "nav_msgs/msg/odometry.hpp"
#include "nav_msgs/msg/path.hpp"
#include "rclcpp/rclcpp.hpp"
#include "sensor_msgs/msg/battery_state.hpp"
#include "std_msgs/msg/string.hpp"

namespace drone_core
{

using json = nlohmann::json;

class DroneSimNode : public rclcpp::Node
{
public:
  DroneSimNode()
  : Node("drone_sim_node")
  {
    cmd_sub_ = this->create_subscription<std_msgs::msg::String>(
      "/qeshet/mission_cmd",
      10,
      std::bind(&DroneSimNode::onMissionCommand, this, std::placeholders::_1));

    telemetry_pub_ = this->create_publisher<std_msgs::msg::String>("/qeshet/telemetry_json", 10);
    odom_pub_ = this->create_publisher<nav_msgs::msg::Odometry>("/qeshet/odom", 10);
    path_pub_ = this->create_publisher<nav_msgs::msg::Path>("/qeshet/active_path", 10);
    battery_pub_ = this->create_publisher<sensor_msgs::msg::BatteryState>("/qeshet/battery", 10);

    // 50 Hz physics integration timer (20ms)
    physics_timer_ = this->create_wall_timer(
      std::chrono::milliseconds(20),
      std::bind(&DroneSimNode::onPhysicsStep, this));

    // 20 Hz telemetry + odometry timer (50ms)
    telemetry_timer_ = this->create_wall_timer(
      std::chrono::milliseconds(50),
      std::bind(&DroneSimNode::onTelemetryPublish, this));

    // 5 Hz battery + active path timer (200ms)
    slow_timer_ = this->create_wall_timer(
      std::chrono::milliseconds(200),
      std::bind(&DroneSimNode::onSlowPublish, this));

    RCLCPP_INFO(this->get_logger(), "Qeshet drone_sim_node started (50Hz physics, 20Hz telemetry).");
  }

private:
  void onMissionCommand(const std_msgs::msg::String::SharedPtr msg)
  {
    try {
      const json payload = json::parse(msg->data);
      if (!payload.is_object() || !payload.contains("command") || !payload["command"].is_string()) {
        RCLCPP_WARN(this->get_logger(), "Ignoring mission_cmd without valid string 'command'.");
        return;
      }

      const std::string command = payload["command"].get<std::string>();

      if (command == "LOAD_AND_START") {
        if (!payload.contains("mission") || !payload["mission"].is_object()) {
          RCLCPP_WARN(this->get_logger(), "LOAD_AND_START missing 'mission' object.");
          return;
        }
        handleLoadAndStart(payload["mission"]);
      } else if (command == "PAUSE") {
        dynamics_.pause();
        RCLCPP_INFO(this->get_logger(), "Command received: PAUSE");
      } else if (command == "RESUME") {
        dynamics_.resume();
        RCLCPP_INFO(this->get_logger(), "Command received: RESUME");
      } else if (command == "ABORT") {
        dynamics_.abort();
        RCLCPP_WARN(this->get_logger(), "Command received: ABORT");
      } else if (command == "RTL") {
        dynamics_.triggerRtl();
        RCLCPP_INFO(this->get_logger(), "Command received: RTL");
      } else {
        RCLCPP_WARN(this->get_logger(), "Unknown command: '%s'", command.c_str());
      }
    } catch (const std::exception & e) {
      RCLCPP_ERROR(this->get_logger(), "Failed to parse /qeshet/mission_cmd JSON: %s", e.what());
    }
  }

  void handleLoadAndStart(const json & mission)
  {
    const std::string mission_id = mission.value("mission_id", std::string("unnamed_mission"));

    GeoOrigin origin;
    if (mission.contains("origin") && mission["origin"].is_object()) {
      const auto & orig = mission["origin"];
      origin.lat = orig.value("lat", origin.lat);
      origin.lon = orig.value("lon", origin.lon);
      origin.alt_msl = orig.value("alt_msl", origin.alt_msl);
    }

    std::optional<Vec3> poi_enu = std::nullopt;
    if (mission.contains("poi") && mission["poi"].is_object()) {
      const auto & poi = mission["poi"];
      GeoPoint3D poi_wgs;
      poi_wgs.lat = poi.value("lat", origin.lat);
      poi_wgs.lon = poi.value("lon", origin.lon);
      poi_wgs.alt_agl = poi.value("alt_agl", 0.0);
      poi_enu = DroneDynamics::wgs84ToEnu(poi_wgs, origin);
    }

    std::vector<SimWaypoint> waypoints;
    if (mission.contains("waypoints") && mission["waypoints"].is_array()) {
      for (const auto & wp_json : mission["waypoints"]) {
        if (!wp_json.is_object()) {
          continue;
        }
        SimWaypoint wp;
        if (wp_json.contains("enu") && wp_json["enu"].is_object()) {
          const auto & enu = wp_json["enu"];
          wp.enu.x = enu.value("x", 0.0);
          wp.enu.y = enu.value("y", 0.0);
          wp.enu.z = enu.value("z", 0.0);
        } else if (wp_json.contains("wgs84") && wp_json["wgs84"].is_object()) {
          const auto & wgs = wp_json["wgs84"];
          GeoPoint3D pt{
            wgs.value("lat", origin.lat),
            wgs.value("lon", origin.lon),
            wgs.value("alt_agl", 0.0)
          };
          wp.enu = DroneDynamics::wgs84ToEnu(pt, origin);
        }

        wp.speed_mps = wp_json.value("speed_mps", 5.0);
        wp.heading_mode = wp_json.value("heading_mode", std::string("auto_course"));
        wp.fixed_heading_deg = wp_json.value("fixed_heading_deg", 0.0);
        wp.gimbal_pitch_deg = wp_json.value("gimbal_pitch_deg", -45.0);
        wp.hover_sec = wp_json.value("hover_sec", 0.0);
        wp.acceptance_radius_m = wp_json.value("acceptance_radius_m", 1.5);
        waypoints.push_back(wp);
      }
    }

    dynamics_.loadAndStartMission(mission_id, origin, poi_enu, waypoints);
    publishActivePath();
    RCLCPP_INFO(
      this->get_logger(),
      "Loaded mission '%s' with %zu waypoints.",
      mission_id.c_str(),
      waypoints.size());
  }

  void onPhysicsStep()
  {
    dynamics_.step(0.02);
  }

  void onTelemetryPublish()
  {
    const rclcpp::Time stamp = this->now();
    const Vec3 pos_enu = dynamics_.positionEnu();
    const GeoPoint3D pos_wgs84 = dynamics_.positionWgs84();
    const Vec3 vel_enu = dynamics_.velocityEnu();

    json telemetry = {
      {"timestamp_sec", stamp.seconds()},
      {"flight_state", flightStateToString(dynamics_.flightState())},
      {"mission_id", dynamics_.hasMission() ? json(dynamics_.missionId()) : json(nullptr)},
      {"active_waypoint_index", dynamics_.activeWaypointIndex()},
      {"total_waypoints", dynamics_.totalWaypoints()},
      {"position_enu", {{"x", pos_enu.x}, {"y", pos_enu.y}, {"z", pos_enu.z}}},
      {"position_wgs84", {
          {"lat", pos_wgs84.lat},
          {"lon", pos_wgs84.lon},
          {"alt_agl", pos_wgs84.alt_agl}
        }},
      {"velocity_enu", {{"x", vel_enu.x}, {"y", vel_enu.y}, {"z", vel_enu.z}}},
      {"ground_speed_mps", dynamics_.groundSpeedMps()},
      {"heading_deg", dynamics_.headingDeg()},
      {"gimbal_pitch_deg", dynamics_.gimbalPitchDeg()},
      {"battery_pct", dynamics_.batteryPct()},
      {"ros_connected", true}
    };

    std_msgs::msg::String telemetry_msg;
    telemetry_msg.data = telemetry.dump();
    telemetry_pub_->publish(telemetry_msg);

    // Publish nav_msgs/Odometry in ENU map frame
    nav_msgs::msg::Odometry odom_msg;
    odom_msg.header.stamp = stamp;
    odom_msg.header.frame_id = "map";
    odom_msg.child_frame_id = "base_link";
    odom_msg.pose.pose.position.x = pos_enu.x;
    odom_msg.pose.pose.position.y = pos_enu.y;
    odom_msg.pose.pose.position.z = pos_enu.z;

    // Convert navigation heading (0=North/+Y, 90=East/+X) to ROS ENU yaw (0=East/+X, CCW)
    const double yaw_enu_rad = (90.0 - dynamics_.headingDeg()) * kDegToRad;
    odom_msg.pose.pose.orientation.x = 0.0;
    odom_msg.pose.pose.orientation.y = 0.0;
    odom_msg.pose.pose.orientation.z = std::sin(yaw_enu_rad * 0.5);
    odom_msg.pose.pose.orientation.w = std::cos(yaw_enu_rad * 0.5);

    odom_msg.twist.twist.linear.x = vel_enu.x;
    odom_msg.twist.twist.linear.y = vel_enu.y;
    odom_msg.twist.twist.linear.z = vel_enu.z;
    odom_pub_->publish(odom_msg);
  }

  void onSlowPublish()
  {
    const rclcpp::Time stamp = this->now();

    sensor_msgs::msg::BatteryState batt_msg;
    batt_msg.header.stamp = stamp;
    batt_msg.header.frame_id = "base_link";
    batt_msg.voltage = 22.2f;
    batt_msg.percentage = static_cast<float>(dynamics_.batteryPct() / 100.0);
    batt_msg.present = true;
    battery_pub_->publish(batt_msg);

    publishActivePath();
  }

  void publishActivePath()
  {
    nav_msgs::msg::Path path_msg;
    path_msg.header.stamp = this->now();
    path_msg.header.frame_id = "map";

    for (const auto & wp : dynamics_.waypoints()) {
      geometry_msgs::msg::PoseStamped pose;
      pose.header = path_msg.header;
      pose.pose.position.x = wp.enu.x;
      pose.pose.position.y = wp.enu.y;
      pose.pose.position.z = wp.enu.z;
      pose.pose.orientation.w = 1.0;
      path_msg.poses.push_back(pose);
    }

    path_pub_->publish(path_msg);
  }

  DroneDynamics dynamics_;
  rclcpp::Subscription<std_msgs::msg::String>::SharedPtr cmd_sub_;
  rclcpp::Publisher<std_msgs::msg::String>::SharedPtr telemetry_pub_;
  rclcpp::Publisher<nav_msgs::msg::Odometry>::SharedPtr odom_pub_;
  rclcpp::Publisher<nav_msgs::msg::Path>::SharedPtr path_pub_;
  rclcpp::Publisher<sensor_msgs::msg::BatteryState>::SharedPtr battery_pub_;
  rclcpp::TimerBase::SharedPtr physics_timer_;
  rclcpp::TimerBase::SharedPtr telemetry_timer_;
  rclcpp::TimerBase::SharedPtr slow_timer_;
};

}  // namespace drone_core

int main(int argc, char * argv[])
{
  rclcpp::init(argc, argv);
  rclcpp::spin(std::make_shared<drone_core::DroneSimNode>());
  rclcpp::shutdown();
  return 0;
}
