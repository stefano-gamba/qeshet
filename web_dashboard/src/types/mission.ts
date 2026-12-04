export type HeadingMode = 'auto_course' | 'poi' | 'fixed';
export type WaypointAction = 'fly_through' | 'hover' | 'take_photo';
export type DroneFlightState = 'IDLE' | 'FLYING' | 'PAUSED' | 'RTL' | 'LANDED' | 'ABORTED';
export type SimulationCommandType = 'LOAD_AND_START' | 'PAUSE' | 'RESUME' | 'ABORT' | 'RTL';

export interface ReferenceOrigin {
  lat: number;
  lon: number;
  alt_msl: number;
}

export interface GeoPoint3D {
  lat: number;
  lon: number;
  alt_agl: number;
}

export interface EnuPoint3D {
  x: number;
  y: number;
  z: number;
}

export interface MissionWaypoint {
  id: string;
  index: number;
  wgs84: GeoPoint3D;
  enu: EnuPoint3D;
  speed_mps: number;            // Range valido: [0.5, 20.0]
  heading_mode: HeadingMode;
  fixed_heading_deg: number;    // Usato se heading_mode === 'fixed', altrimenti calcolato [0, 360)
  gimbal_pitch_deg: number;     // Range valido: [-90.0, 15.0]
  action: WaypointAction;
  hover_sec: number;            // >= 0.0
  acceptance_radius_m: number;  // Default: 1.5
}

export interface NoFlyZone {
  id: string;
  name: string;
  vertices_wgs84: Array<{ lat: number; lon: number }>; // Minimo 3 vertici
  min_alt_agl: number;          // Default: 0.0
  max_alt_agl: number;          // es. 120.0
}

export interface MissionStats {
  total_distance_m: number;
  estimated_duration_sec: number;
  estimated_battery_pct: number; // Consumo stimato in % [0, 100]
  max_alt_agl: number;
  is_safe: boolean;
  validation_warnings: string[];
}

export interface MissionPlan {
  mission_id: string;
  name: string;
  origin: ReferenceOrigin;
  poi: GeoPoint3D | null;
  waypoints: MissionWaypoint[];
  no_fly_zones: NoFlyZone[];
  stats: MissionStats;
}

export interface TelemetryFrame {
  timestamp_sec: number;
  flight_state: DroneFlightState;
  mission_id: string | null;
  active_waypoint_index: number; // -1 se nessuna missione attiva
  total_waypoints: number;
  position_enu: EnuPoint3D;
  position_wgs84: GeoPoint3D;
  velocity_enu: EnuPoint3D;
  ground_speed_mps: number;
  heading_deg: number;           // [0, 360), 0 = Nord
  gimbal_pitch_deg: number;      // [-90, 15]
  battery_pct: number;           // [0.0, 100.0]
  ros_connected: boolean;        // Valorizzato da cognitive_agent
}

export type CameraMode = 'FREE_3D' | 'CHASE_DRONE' | 'GIMBAL_POV';
export type DrawMode = 'SELECT' | 'ADD_WAYPOINT' | 'SET_POI' | 'DRAW_SURVEY' | 'DRAW_NFZ';
export type StudioMode = 'PREVIEW' | 'LIVE';
