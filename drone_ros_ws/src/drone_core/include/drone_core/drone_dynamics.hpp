#ifndef DRONE_CORE__DRONE_DYNAMICS_HPP_
#define DRONE_CORE__DRONE_DYNAMICS_HPP_

#include <optional>
#include <string>
#include <vector>

namespace drone_core
{

constexpr double kEarthRadiusM = 6378137.0;
constexpr double kPi = 3.14159265358979323846;
constexpr double kDegToRad = kPi / 180.0;
constexpr double kRadToDeg = 180.0 / kPi;

struct Vec3
{
  double x{0.0};
  double y{0.0};
  double z{0.0};
};

struct GeoPoint3D
{
  double lat{0.0};
  double lon{0.0};
  double alt_agl{0.0};
};

struct GeoOrigin
{
  double lat{45.0766};
  double lon{7.5750};
  double alt_msl{290.0};
};

struct SimWaypoint
{
  Vec3 enu{};
  double speed_mps{5.0};
  std::string heading_mode{"auto_course"};
  double fixed_heading_deg{0.0};
  double gimbal_pitch_deg{-45.0};
  double hover_sec{0.0};
  double acceptance_radius_m{1.5};
};

enum class FlightState
{
  IDLE,
  FLYING,
  PAUSED,
  RTL,
  LANDED,
  ABORTED
};

std::string flightStateToString(FlightState state);

struct DynamicsConfig
{
  double max_xy_speed_mps{15.0};
  double max_z_speed_mps{5.0};
  double max_accel_mps2{4.0};
  double rtl_altitude_m{35.0};
  double base_battery_drain_pct_per_sec{0.03};
  double thrust_battery_drain_factor{0.004};
  double gimbal_slew_rate_deg_per_sec{45.0};
};

class DroneDynamics
{
public:
  explicit DroneDynamics(const DynamicsConfig & config = DynamicsConfig{});

  void loadAndStartMission(
    const std::string & mission_id,
    const GeoOrigin & origin,
    const std::optional<Vec3> & poi_enu,
    const std::vector<SimWaypoint> & waypoints);

  void pause();
  void resume();
  void abort();
  void triggerRtl();

  void step(double dt_sec);

  // Coordinate conversions matching 00_ARCHITECTURE_AND_CONTRACTS.md Section 1.3
  static GeoPoint3D enuToWgs84(const Vec3 & enu, const GeoOrigin & origin);
  static Vec3 wgs84ToEnu(const GeoPoint3D & wgs84, const GeoOrigin & origin);

  // State getters
  FlightState flightState() const { return flight_state_; }
  const std::string & missionId() const { return mission_id_; }
  bool hasMission() const { return !mission_id_.empty(); }
  int activeWaypointIndex() const { return active_waypoint_index_; }
  int totalWaypoints() const { return static_cast<int>(waypoints_.size()); }
  const Vec3 & positionEnu() const { return position_enu_; }
  GeoPoint3D positionWgs84() const { return enuToWgs84(position_enu_, origin_); }
  const Vec3 & velocityEnu() const { return velocity_enu_; }
  double groundSpeedMps() const;
  double headingDeg() const { return heading_deg_; }
  double gimbalPitchDeg() const { return gimbal_pitch_deg_; }
  double batteryPct() const { return battery_pct_; }
  double simTimeSec() const { return sim_time_sec_; }
  const GeoOrigin & origin() const { return origin_; }
  const std::vector<SimWaypoint> & waypoints() const { return waypoints_; }

  // Utility setter for testing or initial placement
  void setPositionEnu(const Vec3 & pos) { position_enu_ = pos; }

private:
  enum class RtlPhase
  {
    CLIMB,
    RETURN_HOME,
    DESCEND
  };

  void applyVelocityControl(const Vec3 & desired_vel, double dt_sec);
  void updateBattery(double dt_sec);
  static double normalizeAngleDeg(double deg);

  DynamicsConfig config_;
  FlightState flight_state_{FlightState::IDLE};
  RtlPhase rtl_phase_{RtlPhase::CLIMB};
  double rtl_target_alt_{35.0};

  std::string mission_id_{};
  GeoOrigin origin_{};
  std::optional<Vec3> poi_enu_{std::nullopt};
  std::vector<SimWaypoint> waypoints_{};

  int active_waypoint_index_{-1};
  bool finishing_mission_{false};
  double hover_elapsed_sec_{0.0};

  Vec3 position_enu_{};
  Vec3 velocity_enu_{};
  double heading_deg_{0.0};
  double gimbal_pitch_deg_{-45.0};
  double battery_pct_{100.0};
  double sim_time_sec_{0.0};
};

}  // namespace drone_core

#endif  // DRONE_CORE__DRONE_DYNAMICS_HPP_
