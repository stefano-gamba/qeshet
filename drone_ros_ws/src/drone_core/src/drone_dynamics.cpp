#include "drone_core/drone_dynamics.hpp"

#include <algorithm>
#include <cmath>

namespace drone_core
{

namespace
{

double norm3(const Vec3 & v)
{
  return std::sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

double norm2(double x, double y)
{
  return std::hypot(x, y);
}

}  // namespace

std::string flightStateToString(FlightState state)
{
  switch (state) {
    case FlightState::IDLE:
      return "IDLE";
    case FlightState::FLYING:
      return "FLYING";
    case FlightState::PAUSED:
      return "PAUSED";
    case FlightState::RTL:
      return "RTL";
    case FlightState::LANDED:
      return "LANDED";
    case FlightState::ABORTED:
      return "ABORTED";
  }
  return "IDLE";
}

DroneDynamics::DroneDynamics(const DynamicsConfig & config)
: config_(config)
{
}

GeoPoint3D DroneDynamics::enuToWgs84(const Vec3 & enu, const GeoOrigin & origin)
{
  const double cos_lat0 = std::cos(origin.lat * kDegToRad);
  GeoPoint3D out;
  out.lat = origin.lat + (enu.y / kEarthRadiusM) * kRadToDeg;
  out.lon = origin.lon + (enu.x / (kEarthRadiusM * cos_lat0)) * kRadToDeg;
  out.alt_agl = enu.z;
  return out;
}

Vec3 DroneDynamics::wgs84ToEnu(const GeoPoint3D & wgs84, const GeoOrigin & origin)
{
  const double d_lat_rad = (wgs84.lat - origin.lat) * kDegToRad;
  const double d_lon_rad = (wgs84.lon - origin.lon) * kDegToRad;
  const double cos_lat0 = std::cos(origin.lat * kDegToRad);

  Vec3 out;
  out.x = d_lon_rad * kEarthRadiusM * cos_lat0;
  out.y = d_lat_rad * kEarthRadiusM;
  out.z = wgs84.alt_agl;
  return out;
}

double DroneDynamics::normalizeAngleDeg(double deg)
{
  double wrapped = std::fmod(deg, 360.0);
  if (wrapped < 0.0) {
    wrapped += 360.0;
  }
  if (wrapped >= 360.0) {
    wrapped -= 360.0;
  }
  return wrapped;
}

double DroneDynamics::groundSpeedMps() const
{
  return norm2(velocity_enu_.x, velocity_enu_.y);
}

void DroneDynamics::loadAndStartMission(
  const std::string & mission_id,
  const GeoOrigin & origin,
  const std::optional<Vec3> & poi_enu,
  const std::vector<SimWaypoint> & waypoints)
{
  mission_id_ = mission_id;
  origin_ = origin;
  poi_enu_ = poi_enu;
  waypoints_ = waypoints;
  hover_elapsed_sec_ = 0.0;
  finishing_mission_ = false;
  velocity_enu_ = Vec3{0.0, 0.0, 0.0};
  battery_pct_ = 100.0;

  if (flight_state_ == FlightState::IDLE ||
    flight_state_ == FlightState::LANDED ||
    flight_state_ == FlightState::ABORTED)
  {
    position_enu_ = Vec3{0.0, 0.0, 0.0};
  }

  if (waypoints_.empty()) {
    active_waypoint_index_ = -1;
    flight_state_ = FlightState::IDLE;
    return;
  }

  active_waypoint_index_ = 0;
  flight_state_ = FlightState::FLYING;
}

void DroneDynamics::pause()
{
  if (flight_state_ == FlightState::FLYING) {
    flight_state_ = FlightState::PAUSED;
  }
}

void DroneDynamics::resume()
{
  if (flight_state_ == FlightState::PAUSED) {
    flight_state_ = FlightState::FLYING;
  }
}

void DroneDynamics::abort()
{
  if (flight_state_ != FlightState::IDLE && flight_state_ != FlightState::LANDED) {
    flight_state_ = FlightState::ABORTED;
  }
}

void DroneDynamics::triggerRtl()
{
  if (flight_state_ != FlightState::IDLE && flight_state_ != FlightState::LANDED) {
    flight_state_ = FlightState::RTL;
    rtl_phase_ = RtlPhase::CLIMB;
    rtl_target_alt_ = std::max(position_enu_.z, config_.rtl_altitude_m);
  }
}

void DroneDynamics::applyVelocityControl(const Vec3 & desired_vel, double dt_sec)
{
  const Vec3 dv{
    desired_vel.x - velocity_enu_.x,
    desired_vel.y - velocity_enu_.y,
    desired_vel.z - velocity_enu_.z
  };
  const double dv_norm = norm3(dv);
  const double max_dv = config_.max_accel_mps2 * dt_sec;

  if (dv_norm > max_dv && dv_norm > 1e-9) {
    const double scale = max_dv / dv_norm;
    velocity_enu_.x += dv.x * scale;
    velocity_enu_.y += dv.y * scale;
    velocity_enu_.z += dv.z * scale;
  } else {
    velocity_enu_ = desired_vel;
  }

  // Clamp absolute horizontal and vertical speeds to physical limits
  const double xy_speed = norm2(velocity_enu_.x, velocity_enu_.y);
  if (xy_speed > config_.max_xy_speed_mps && xy_speed > 1e-9) {
    const double scale = config_.max_xy_speed_mps / xy_speed;
    velocity_enu_.x *= scale;
    velocity_enu_.y *= scale;
  }
  velocity_enu_.z = std::clamp(velocity_enu_.z, -config_.max_z_speed_mps, config_.max_z_speed_mps);

  // Semi-implicit Euler integration
  position_enu_.x += velocity_enu_.x * dt_sec;
  position_enu_.y += velocity_enu_.y * dt_sec;
  position_enu_.z = std::max(0.0, position_enu_.z + velocity_enu_.z * dt_sec);
}

void DroneDynamics::updateBattery(double dt_sec)
{
  const double speed = norm3(velocity_enu_);
  const double drain_rate =
    config_.base_battery_drain_pct_per_sec +
    config_.thrust_battery_drain_factor * speed * speed;
  battery_pct_ = std::clamp(battery_pct_ - drain_rate * dt_sec, 0.0, 100.0);
}

void DroneDynamics::step(double dt_sec)
{
  if (dt_sec <= 0.0) {
    return;
  }
  sim_time_sec_ += dt_sec;

  switch (flight_state_) {
    case FlightState::IDLE:
    case FlightState::LANDED: {
      velocity_enu_ = Vec3{0.0, 0.0, 0.0};
      return;
    }

    case FlightState::PAUSED: {
      applyVelocityControl(Vec3{0.0, 0.0, 0.0}, dt_sec);
      if (norm3(velocity_enu_) < 1e-3) {
        velocity_enu_ = Vec3{0.0, 0.0, 0.0};
      }
      updateBattery(dt_sec);
      return;
    }

    case FlightState::FLYING: {
      if (finishing_mission_ || active_waypoint_index_ < 0 ||
        active_waypoint_index_ >= static_cast<int>(waypoints_.size()))
      {
        applyVelocityControl(Vec3{0.0, 0.0, 0.0}, dt_sec);
        if (norm3(velocity_enu_) < 0.1) {
          velocity_enu_ = Vec3{0.0, 0.0, 0.0};
          flight_state_ = FlightState::LANDED;
        }
        updateBattery(dt_sec);
        return;
      }

      const SimWaypoint & wp = waypoints_[static_cast<size_t>(active_waypoint_index_)];
      const Vec3 diff{
        wp.enu.x - position_enu_.x,
        wp.enu.y - position_enu_.y,
        wp.enu.z - position_enu_.z
      };
      const double dist = norm3(diff);

      if (dist <= wp.acceptance_radius_m) {
        if (hover_elapsed_sec_ < wp.hover_sec) {
          hover_elapsed_sec_ += dt_sec;
          applyVelocityControl(Vec3{0.0, 0.0, 0.0}, dt_sec);
        } else {
          hover_elapsed_sec_ = 0.0;
          if (active_waypoint_index_ + 1 < static_cast<int>(waypoints_.size())) {
            active_waypoint_index_++;
          } else {
            finishing_mission_ = true;
            applyVelocityControl(Vec3{0.0, 0.0, 0.0}, dt_sec);
            if (norm3(velocity_enu_) < 0.1) {
              velocity_enu_ = Vec3{0.0, 0.0, 0.0};
              flight_state_ = FlightState::LANDED;
            }
          }
        }
      } else {
        const double max_wp_speed = std::clamp(wp.speed_mps, 0.5, config_.max_xy_speed_mps);
        const double desired_speed = std::min(max_wp_speed, std::max(0.5, dist * 0.8));
        Vec3 desired_vel{
          (diff.x / dist) * desired_speed,
          (diff.y / dist) * desired_speed,
          (diff.z / dist) * desired_speed
        };

        // Ensure horizontal speed respects wp.speed_mps and vertical respects max_z_speed_mps
        const double desired_xy = norm2(desired_vel.x, desired_vel.y);
        if (desired_xy > max_wp_speed && desired_xy > 1e-9) {
          const double s = max_wp_speed / desired_xy;
          desired_vel.x *= s;
          desired_vel.y *= s;
        }
        desired_vel.z = std::clamp(
          desired_vel.z, -config_.max_z_speed_mps, config_.max_z_speed_mps);

        applyVelocityControl(desired_vel, dt_sec);
      }

      // Update heading according to contract: 0 deg = +Y North, 90 deg = +X East
      if (wp.heading_mode == "fixed") {
        heading_deg_ = normalizeAngleDeg(wp.fixed_heading_deg);
      } else if (wp.heading_mode == "poi" && poi_enu_.has_value()) {
        const double dx = poi_enu_->x - position_enu_.x;
        const double dy = poi_enu_->y - position_enu_.y;
        if (norm2(dx, dy) > 1e-3) {
          heading_deg_ = normalizeAngleDeg(std::atan2(dx, dy) * kRadToDeg);
        }
      } else {
        // auto_course
        if (groundSpeedMps() >= 0.1) {
          heading_deg_ = normalizeAngleDeg(std::atan2(velocity_enu_.x, velocity_enu_.y) * kRadToDeg);
        }
      }

      // Smoothly interpolate gimbal pitch
      const double target_pitch = std::clamp(wp.gimbal_pitch_deg, -90.0, 15.0);
      const double pitch_diff = target_pitch - gimbal_pitch_deg_;
      const double max_pitch_step = config_.gimbal_slew_rate_deg_per_sec * dt_sec;
      if (std::abs(pitch_diff) <= max_pitch_step) {
        gimbal_pitch_deg_ = target_pitch;
      } else {
        gimbal_pitch_deg_ += (pitch_diff > 0.0 ? max_pitch_step : -max_pitch_step);
      }

      updateBattery(dt_sec);
      if (battery_pct_ <= 15.0 && flight_state_ == FlightState::FLYING) {
        triggerRtl();
      }
      return;
    }

    case FlightState::RTL: {
      Vec3 target = position_enu_;
      double cruise_speed = std::min(8.0, config_.max_xy_speed_mps);

      if (rtl_phase_ == RtlPhase::CLIMB) {
        target = Vec3{position_enu_.x, position_enu_.y, rtl_target_alt_};
        if (std::abs(position_enu_.z - rtl_target_alt_) < 0.5) {
          rtl_phase_ = RtlPhase::RETURN_HOME;
        }
      }

      if (rtl_phase_ == RtlPhase::RETURN_HOME) {
        target = Vec3{0.0, 0.0, rtl_target_alt_};
        if (norm2(position_enu_.x, position_enu_.y) < 0.5) {
          rtl_phase_ = RtlPhase::DESCEND;
        }
      }

      if (rtl_phase_ == RtlPhase::DESCEND) {
        target = Vec3{0.0, 0.0, 0.0};
        cruise_speed = std::min(3.0, config_.max_z_speed_mps);
        if (position_enu_.z <= 0.15) {
          position_enu_.x = 0.0;
          position_enu_.y = 0.0;
          position_enu_.z = 0.0;
          velocity_enu_ = Vec3{0.0, 0.0, 0.0};
          flight_state_ = FlightState::LANDED;
          return;
        }
      }

      const Vec3 diff{
        target.x - position_enu_.x,
        target.y - position_enu_.y,
        target.z - position_enu_.z
      };
      const double dist = norm3(diff);
      Vec3 desired_vel{0.0, 0.0, 0.0};
      if (dist > 1e-6) {
        const double desired_speed = std::min(cruise_speed, std::max(0.5, dist * 0.8));
        desired_vel.x = (diff.x / dist) * desired_speed;
        desired_vel.y = (diff.y / dist) * desired_speed;
        desired_vel.z = std::clamp(
          (diff.z / dist) * desired_speed,
          -config_.max_z_speed_mps,
          config_.max_z_speed_mps);
      }

      applyVelocityControl(desired_vel, dt_sec);

      if (groundSpeedMps() >= 0.1) {
        heading_deg_ = normalizeAngleDeg(std::atan2(velocity_enu_.x, velocity_enu_.y) * kRadToDeg);
      }

      updateBattery(dt_sec);
      return;
    }

    case FlightState::ABORTED: {
      if (position_enu_.z <= 0.15) {
        position_enu_.z = 0.0;
        velocity_enu_ = Vec3{0.0, 0.0, 0.0};
        flight_state_ = FlightState::LANDED;
        return;
      }

      const double descent_speed = std::min(2.5, config_.max_z_speed_mps);
      applyVelocityControl(Vec3{0.0, 0.0, -descent_speed}, dt_sec);
      updateBattery(dt_sec);
      return;
    }
  }
}

}  // namespace drone_core
