import type {
  GeoPoint3D,
  NoFlyZone,
  ReferenceOrigin,
} from '../types/mission';
import type { PlanPrimitiveRequest } from '../services/agentApi';
import { DEFAULT_ORIGIN, enuToWgs84 } from '../utils/coordinates';

export interface DemoScenarioPreset {
  id: 'scenario-a' | 'scenario-b';
  title: string;
  badge: string;
  description: string;
  origin: ReferenceOrigin;
  poi: GeoPoint3D | null;
  surveyPolygon: Array<{ lat: number; lon: number }>;
  noFlyZones: NoFlyZone[];
  primitiveRequest: PlanPrimitiveRequest;
}

function makeEnuBox(
  origin: ReferenceOrigin,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): Array<{ lat: number; lon: number }> {
  const corners = [
    { x: minX, y: minY, z: 0 },
    { x: maxX, y: minY, z: 0 },
    { x: maxX, y: maxY, z: 0 },
    { x: minX, y: maxY, z: 0 },
  ];
  return corners.map((c) => {
    const p = enuToWgs84(c, origin);
    return { lat: p.lat, lon: p.lon };
  });
}

export function getDemoScenarios(): DemoScenarioPreset[] {
  const origin: ReferenceOrigin = { ...DEFAULT_ORIGIN };

  // Scenario A: Helical Tower Inspection + NFZ between origin and tower
  const towerCenter = enuToWgs84({ x: 35, y: 65, z: 28 }, origin);
  const scenarioANfz: NoFlyZone = {
    id: 'nfz-scenario-a',
    name: 'Restricted Substation (0–55m)',
    vertices_wgs84: makeEnuBox(origin, 4, 28, 18, 42),
    min_alt_agl: 0.0,
    max_alt_agl: 55.0,
  };

  // Scenario B: Boustrophedon Photogrammetry Survey (90m x 70m) + NFZ obstacle
  const surveyPolygon = makeEnuBox(origin, 20, 110, 45, 115);
  const scenarioBNfz: NoFlyZone = {
    id: 'nfz-scenario-b',
    name: 'Crane Exclusion Prism (0–60m)',
    vertices_wgs84: makeEnuBox(origin, -10, 35, 14, 34),
    min_alt_agl: 0.0,
    max_alt_agl: 60.0,
  };

  return [
    {
      id: 'scenario-a',
      title: 'Scenario A — Helical Tower Inspection + NFZ',
      badge: 'Orbit 3D + A*',
      description:
        '28m tower POI with an adjacent No-Fly Zone between takeoff and target. Generates an 18m→40m helical orbit auto-routed with 3D A*.',
      origin,
      poi: towerCenter,
      surveyPolygon: [],
      noFlyZones: [scenarioANfz],
      primitiveRequest: {
        primitive_type: 'orbit',
        origin,
        no_fly_zones: [scenarioANfz],
        params: {
          poi: towerCenter,
          radius_m: 22.0,
          alt_agl: 18.0,
          end_alt_agl: 40.0,
          num_waypoints: 12,
          speed_mps: 4.5,
          clockwise: true,
          name: 'Scenario A — Helical Tower Inspection',
        },
      },
    },
    {
      id: 'scenario-b',
      title: 'Scenario B — Boustrophedon Photogrammetry + NFZ',
      badge: 'Grid + A*',
      description:
        '90m × 70m survey area separated from takeoff by a 60m No-Fly Zone prism. Generates a nadir boustrophedon grid with 3D A* avoidance.',
      origin,
      poi: null,
      surveyPolygon,
      noFlyZones: [scenarioBNfz],
      primitiveRequest: {
        primitive_type: 'grid',
        origin,
        no_fly_zones: [scenarioBNfz],
        params: {
          polygon_wgs84: surveyPolygon,
          alt_agl: 40.0,
          spacing_m: 18.0,
          angle_deg: 0.0,
          speed_mps: 5.5,
          gimbal_pitch_deg: -90.0,
          name: 'Scenario B — Boustrophedon Survey',
        },
      },
    },
  ];
}
