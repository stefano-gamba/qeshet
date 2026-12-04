#include <gtest/gtest.h>

#include <cmath>
#include <optional>
#include <vector>

#include "drone_core/drone_dynamics.hpp"

using drone_core::DroneDynamics;
using drone_core::FlightState;
using drone_core::GeoOrigin;
using drone_core::GeoPoint3D;
using drone_core::SimWaypoint;
using drone_core::Vec3;

TEST(DroneDynamicsTest, CoordinateConversionRoundTrip)
{
  const GeoOrigin origin{45.0766, 7.5750, 290.0};

  // Vector 1: Origin
  const Vec3 enu1{0.0, 0.0, 30.0};
  const GeoPoint3D wgs1 = DroneDynamics::enuToWgs84(enu1, origin);
  EXPECT_NEAR(wgs1.lat, 45.0766, 1e-9);
  EXPECT_NEAR(wgs1.lon, 7.5750, 1e-9);
  EXPECT_NEAR(wgs1.alt_agl, 30.0, 1e-9);

  // Vector 2: 100m North
  const Vec3 enu2{0.0, 100.0, 45.0};
  const GeoPoint3D wgs2 = DroneDynamics::enuToWgs84(enu2, origin);
  EXPECT_NEAR(wgs2.lat, 45.0774983, 1e-6);
  EXPECT_NEAR(wgs2.lon, 7.5750000, 1e-7);
  EXPECT_NEAR(wgs2.alt_agl, 45.0, 1e-9);

  // Vector 3: 100m East, -50m North
  const Vec3 enu3{100.0, -50.0, 25.0};
  const GeoPoint3D wgs3 = DroneDynamics::enuToWgs84(enu3, origin);
  EXPECT_NEAR(wgs3.lat, 45.0761508, 1e-6);
  EXPECT_NEAR(wgs3.lon, 7.5762721, 1e-6);
  EXPECT_NEAR(wgs3.alt_agl, 25.0, 1e-9);

  // Round-trip check within 1e-4 m
  const Vec3 rt3 = DroneDynamics::wgs84ToEnu(wgs3, origin);
  EXPECT_NEAR(rt3.x, enu3.x, 1e-4);
  EXPECT_NEAR(rt3.y, enu3.y, 1e-4);
  EXPECT_NEAR(rt3.z, enu3.z, 1e-4);
}

TEST(DroneDynamicsTest, WaypointProgressionAndCompletion)
{
  DroneDynamics sim;
  const GeoOrigin origin{45.0766, 7.5750, 290.0};

  SimWaypoint wp1;
  wp1.enu = Vec3{10.0, 0.0, 10.0};
  wp1.speed_mps = 5.0;
  wp1.acceptance_radius_m = 1.5;

  SimWaypoint wp2;
  wp2.enu = Vec3{20.0, 10.0, 10.0};
  wp2.speed_mps = 5.0;
  wp2.acceptance_radius_m = 1.5;

  sim.loadAndStartMission("test_m1", origin, std::nullopt, {wp1, wp2});
  EXPECT_EQ(sim.flightState(), FlightState::FLYING);
  EXPECT_EQ(sim.activeWaypointIndex(), 0);

  bool saw_second_wp = false;
  for (int i = 0; i < 1500; ++i) {  // 30 seconds at 50 Hz
    sim.step(0.02);
    if (sim.activeWaypointIndex() == 1) {
      saw_second_wp = true;
    }
    if (sim.flightState() == FlightState::LANDED) {
      break;
    }
  }

  EXPECT_TRUE(saw_second_wp);
  EXPECT_EQ(sim.flightState(), FlightState::LANDED);
  EXPECT_NEAR(sim.positionEnu().x, 20.0, 2.0);
  EXPECT_NEAR(sim.positionEnu().y, 10.0, 2.0);
  EXPECT_NEAR(sim.positionEnu().z, 10.0, 2.0);
}

TEST(DroneDynamicsTest, SpeedAndAccelerationLimits)
{
  DroneDynamics sim;
  const GeoOrigin origin{45.0766, 7.5750, 290.0};

  SimWaypoint wp;
  wp.enu = Vec3{150.0, 0.0, 20.0};
  wp.speed_mps = 6.0;
  wp.acceptance_radius_m = 1.5;

  sim.loadAndStartMission("test_speed", origin, std::nullopt, {wp});

  double max_ground_speed = 0.0;
  for (int i = 0; i < 1000; ++i) {
    sim.step(0.02);
    max_ground_speed = std::max(max_ground_speed, sim.groundSpeedMps());
    EXPECT_LE(sim.groundSpeedMps(), wp.speed_mps + 0.05);
  }
  EXPECT_GT(max_ground_speed, 5.0);
}

TEST(DroneDynamicsTest, PauseAndResume)
{
  DroneDynamics sim;
  const GeoOrigin origin{45.0766, 7.5750, 290.0};

  SimWaypoint wp;
  wp.enu = Vec3{80.0, 0.0, 20.0};
  wp.speed_mps = 8.0;
  wp.acceptance_radius_m = 1.5;

  sim.loadAndStartMission("test_pause", origin, std::nullopt, {wp});

  // Fly for 3 seconds
  for (int i = 0; i < 150; ++i) {
    sim.step(0.02);
  }
  EXPECT_GT(sim.positionEnu().x, 5.0);

  // Pause and allow deceleration to complete
  sim.pause();
  EXPECT_EQ(sim.flightState(), FlightState::PAUSED);
  for (int i = 0; i < 200; ++i) {
    sim.step(0.02);
  }
  const Vec3 stopped_pos = sim.positionEnu();

  // Verify position remains stationary while paused
  for (int i = 0; i < 100; ++i) {
    sim.step(0.02);
  }
  EXPECT_NEAR(sim.positionEnu().x, stopped_pos.x, 1e-4);
  EXPECT_NEAR(sim.positionEnu().y, stopped_pos.y, 1e-4);
  EXPECT_NEAR(sim.positionEnu().z, stopped_pos.z, 1e-4);

  // Resume and verify movement continues
  sim.resume();
  EXPECT_EQ(sim.flightState(), FlightState::FLYING);
  for (int i = 0; i < 100; ++i) {
    sim.step(0.02);
  }
  EXPECT_GT(sim.positionEnu().x, stopped_pos.x + 2.0);
}

TEST(DroneDynamicsTest, RtlReturnsToOrigin)
{
  DroneDynamics sim;
  const GeoOrigin origin{45.0766, 7.5750, 290.0};

  SimWaypoint wp;
  wp.enu = Vec3{100.0, 100.0, 20.0};
  wp.speed_mps = 6.0;

  sim.loadAndStartMission("test_rtl", origin, std::nullopt, {wp});
  sim.setPositionEnu(Vec3{50.0, 40.0, 20.0});
  sim.triggerRtl();
  EXPECT_EQ(sim.flightState(), FlightState::RTL);

  for (int i = 0; i < 3000; ++i) {  // up to 60s
    sim.step(0.02);
    if (sim.flightState() == FlightState::LANDED) {
      break;
    }
  }

  EXPECT_EQ(sim.flightState(), FlightState::LANDED);
  EXPECT_NEAR(sim.positionEnu().x, 0.0, 0.5);
  EXPECT_NEAR(sim.positionEnu().y, 0.0, 0.5);
  EXPECT_NEAR(sim.positionEnu().z, 0.0, 0.2);
}
