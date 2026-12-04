import { useEffect, useRef } from 'react';
import {
  Cartesian2,
  Cartesian3,
  Cartographic,
  Color,
  CustomDataSource,
  Ellipsoid,
  HeadingPitchRange,
  HorizontalOrigin,
  ImageryLayer,
  Ion,
  LabelStyle,
  Math as CesiumMath,
  Matrix4,
  OpenStreetMapImageryProvider,
  PolygonHierarchy,
  PolylineDashMaterialProperty,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  VerticalOrigin,
  Viewer,
} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import type {
  CameraMode,
  DrawMode,
  EnuPoint3D,
  GeoPoint3D,
  MissionPlan,
  ReferenceOrigin,
} from '../types/mission';
import { DEG_TO_RAD, enuToWgs84 } from '../utils/coordinates';
import { computeCameraFootprintEnu } from '../utils/previewEngine';

export interface DronePose {
  positionWgs84: GeoPoint3D;
  positionEnu: EnuPoint3D;
  headingDeg: number;
  gimbalPitchDeg: number;
}

interface CesiumViewportProps {
  mission: MissionPlan;
  selectedWaypointId: string | null;
  drawMode: DrawMode;
  cameraMode: CameraMode;
  dronePose: DronePose;
  surveyPolygon: Array<{ lat: number; lon: number }>;
  draftPolygon: Array<{ lat: number; lon: number }>;
  onSelectWaypoint: (wpId: string | null) => void;
  onMapClick: (lat: number, lon: number) => void;
}

interface ReferenceBuilding {
  id: string;
  name: string;
  cornersEnu: ReadonlyArray<{ x: number; y: number }>;
  heightM: number;
}

const REFERENCE_BUILDINGS: ReadonlyArray<ReferenceBuilding> = [
  {
    id: 'ref-bldg-1',
    name: 'North-East Hangar',
    cornersEnu: [
      { x: 24, y: 28 },
      { x: 46, y: 28 },
      { x: 46, y: 52 },
      { x: 24, y: 52 },
    ],
    heightM: 18,
  },
  {
    id: 'ref-bldg-2',
    name: 'Control Tower Block',
    cornersEnu: [
      { x: 52, y: 34 },
      { x: 66, y: 34 },
      { x: 66, y: 48 },
      { x: 52, y: 48 },
    ],
    heightM: 28,
  },
  {
    id: 'ref-bldg-3',
    name: 'South Workshop',
    cornersEnu: [
      { x: -30, y: -38 },
      { x: -10, y: -38 },
      { x: -10, y: -20 },
      { x: -30, y: -20 },
    ],
    heightM: 14,
  },
];

function buildEnvironmentScene(
  ds: CustomDataSource,
  origin: ReferenceOrigin
): void {
  ds.entities.removeAll();

  // 3D extruded reference buildings around origin for immediate spatial depth
  for (const bldg of REFERENCE_BUILDINGS) {
    const positions = bldg.cornersEnu.map((c) => {
      const wgs = enuToWgs84({ x: c.x, y: c.y, z: 0 }, origin);
      return Cartesian3.fromDegrees(wgs.lon, wgs.lat, 0);
    });
    ds.entities.add({
      id: bldg.id,
      name: bldg.name,
      polygon: {
        hierarchy: new PolygonHierarchy(positions),
        height: 0,
        extrudedHeight: bldg.heightM,
        material: Color.fromCssColorString('#475569').withAlpha(0.88),
        outline: true,
        outlineColor: Color.fromCssColorString('#94a3b8').withAlpha(0.7),
      },
    });
  }

  // Takeoff Helipad "H" at ENU (0, 0, 0)
  const padRadiusM = 6.0;
  const padPositions: Cartesian3[] = [];
  const padSides = 24;
  for (let i = 0; i < padSides; i++) {
    const theta = (2 * Math.PI * i) / padSides;
    const wgs = enuToWgs84(
      { x: padRadiusM * Math.cos(theta), y: padRadiusM * Math.sin(theta), z: 0 },
      origin
    );
    padPositions.push(Cartesian3.fromDegrees(wgs.lon, wgs.lat, 0.15));
  }

  ds.entities.add({
    id: 'home-helipad',
    polygon: {
      hierarchy: new PolygonHierarchy(padPositions),
      height: 0.15,
      material: Color.fromCssColorString('#0f172a').withAlpha(0.92),
      outline: true,
      outlineColor: Color.fromCssColorString('#22d3ee'),
      outlineWidth: 2,
    },
  });

  ds.entities.add({
    id: 'home-helipad-label',
    position: Cartesian3.fromDegrees(origin.lon, origin.lat, 0.5),
    label: {
      text: 'H',
      font: 'bold 16px Inter, sans-serif',
      fillColor: Color.fromCssColorString('#22d3ee'),
      outlineColor: Color.BLACK,
      outlineWidth: 2,
      style: LabelStyle.FILL_AND_OUTLINE,
      verticalOrigin: VerticalOrigin.CENTER,
      horizontalOrigin: HorizontalOrigin.CENTER,
    },
  });
}

function isPickedEntityWithId(
  picked: unknown
): picked is { id: { id: string } } {
  if (typeof picked !== 'object' || picked === null || !('id' in picked)) {
    return false;
  }
  const candidate = (picked as { id: unknown }).id;
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    'id' in candidate &&
    typeof (candidate as { id: unknown }).id === 'string'
  );
}

export function CesiumViewport({
  mission,
  selectedWaypointId,
  drawMode,
  cameraMode,
  dronePose,
  surveyPolygon,
  draftPolygon,
  onSelectWaypoint,
  onMapClick,
}: CesiumViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const envDsRef = useRef<CustomDataSource | null>(null);
  const missionDsRef = useRef<CustomDataSource | null>(null);
  const droneDsRef = useRef<CustomDataSource | null>(null);

  // Keep latest callbacks & drawMode in refs for the Cesium ScreenSpaceEventHandler
  const drawModeRef = useRef<DrawMode>(drawMode);
  const onSelectWaypointRef = useRef(onSelectWaypoint);
  const onMapClickRef = useRef(onMapClick);

  useEffect(() => {
    drawModeRef.current = drawMode;
  }, [drawMode]);

  useEffect(() => {
    onSelectWaypointRef.current = onSelectWaypoint;
  }, [onSelectWaypoint]);

  useEffect(() => {
    onMapClickRef.current = onMapClick;
  }, [onMapClick]);

  // Initialize token-free CesiumJS Viewer once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    Ion.defaultAccessToken = '';

    const osmProvider = new OpenStreetMapImageryProvider({
      url: 'https://tile.openstreetmap.org/',
    });

    const viewer = new Viewer(container, {
      baseLayer: new ImageryLayer(osmProvider),
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      animation: false,
      timeline: false,
      infoBox: false,
      selectionIndicator: false,
      shouldAnimate: true,
    });

    viewer.scene.globe.depthTestAgainstTerrain = false;

    const envDs = new CustomDataSource('qeshet-env');
    const missionDs = new CustomDataSource('qeshet-mission');
    const droneDs = new CustomDataSource('qeshet-drone');

    void viewer.dataSources.add(envDs);
    void viewer.dataSources.add(missionDs);
    void viewer.dataSources.add(droneDs);

    viewerRef.current = viewer;
    envDsRef.current = envDs;
    missionDsRef.current = missionDs;
    droneDsRef.current = droneDs;

    buildEnvironmentScene(envDs, mission.origin);

    // Center camera at tilted 3D perspective (-38 deg pitch, 220m range) around origin
    const originTarget = Cartesian3.fromDegrees(
      mission.origin.lon,
      mission.origin.lat,
      10
    );
    viewer.camera.lookAt(
      originTarget,
      new HeadingPitchRange(
        CesiumMath.toRadians(20),
        CesiumMath.toRadians(-38),
        220
      )
    );
    viewer.camera.lookAtTransform(Matrix4.IDENTITY);

    // Interactive map click handler
    const handler = new ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction(
      (movement: ScreenSpaceEventHandler.PositionedEvent) => {
        const mode = drawModeRef.current;
        if (mode === 'SELECT') {
          const picked: unknown = viewer.scene.pick(movement.position);
          if (isPickedEntityWithId(picked) && picked.id.id.startsWith('wp:')) {
            onSelectWaypointRef.current(picked.id.id.slice(3));
            return;
          }
          onSelectWaypointRef.current(null);
          return;
        }

        const cartesian = viewer.camera.pickEllipsoid(
          movement.position,
          Ellipsoid.WGS84
        );
        if (!cartesian) {
          return;
        }
        const cartographic = Cartographic.fromCartesian(cartesian);
        const lat = CesiumMath.toDegrees(cartographic.latitude);
        const lon = CesiumMath.toDegrees(cartographic.longitude);
        onMapClickRef.current(lat, lon);
      },
      ScreenSpaceEventType.LEFT_CLICK
    );

    return () => {
      handler.destroy();
      viewer.destroy();
      viewerRef.current = null;
      envDsRef.current = null;
      missionDsRef.current = null;
      droneDsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-build environment if mission origin changes
  useEffect(() => {
    const envDs = envDsRef.current;
    if (!envDs) {
      return;
    }
    buildEnvironmentScene(envDs, mission.origin);
  }, [mission.origin]);

  // Render mission trajectory, waypoints + drop-lines, NFZs, survey polygon & POI
  useEffect(() => {
    const ds = missionDsRef.current;
    if (!ds) {
      return;
    }
    ds.entities.removeAll();

    // 1. 3D Trajectory polyline + ground shadow
    if (mission.waypoints.length >= 2) {
      const airPositions = mission.waypoints.map((wp) =>
        Cartesian3.fromDegrees(wp.wgs84.lon, wp.wgs84.lat, wp.wgs84.alt_agl)
      );
      const groundPositions = mission.waypoints.map((wp) =>
        Cartesian3.fromDegrees(wp.wgs84.lon, wp.wgs84.lat, 0.25)
      );

      ds.entities.add({
        id: 'mission-path-3d',
        polyline: {
          positions: airPositions,
          width: 3.5,
          material: Color.fromCssColorString('#22d3ee'),
        },
      });

      ds.entities.add({
        id: 'mission-path-shadow',
        polyline: {
          positions: groundPositions,
          width: 2.0,
          material: Color.fromCssColorString('#0ea5e9').withAlpha(0.32),
        },
      });
    }

    // 2. Waypoints + vertical dashed drop-lines
    for (const wp of mission.waypoints) {
      const isSelected = wp.id === selectedWaypointId;
      const topPos = Cartesian3.fromDegrees(
        wp.wgs84.lon,
        wp.wgs84.lat,
        wp.wgs84.alt_agl
      );
      const groundPos = Cartesian3.fromDegrees(wp.wgs84.lon, wp.wgs84.lat, 0.1);

      ds.entities.add({
        id: `wp-drop:${wp.id}`,
        polyline: {
          positions: [groundPos, topPos],
          width: isSelected ? 2.2 : 1.4,
          material: new PolylineDashMaterialProperty({
            color: isSelected
              ? Color.fromCssColorString('#f59e0b').withAlpha(0.9)
              : Color.fromCssColorString('#38bdf8').withAlpha(0.55),
            dashLength: 10,
          }),
        },
      });

      ds.entities.add({
        id: `wp:${wp.id}`,
        position: topPos,
        point: {
          pixelSize: isSelected ? 14 : 10,
          color: isSelected
            ? Color.fromCssColorString('#f59e0b')
            : Color.fromCssColorString('#22d3ee'),
          outlineColor: Color.WHITE,
          outlineWidth: isSelected ? 2.5 : 1.5,
        },
        label: {
          text: `${wp.index + 1}`,
          font: 'bold 12px Inter, sans-serif',
          fillColor: Color.WHITE,
          outlineColor: Color.fromCssColorString('#0b1020'),
          outlineWidth: 3,
          style: LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cartesian2(0, -18),
          verticalOrigin: VerticalOrigin.BOTTOM,
        },
      });
    }

    // 3. No-Fly Zones (3D extruded translucent red prisms)
    for (const nfz of mission.no_fly_zones) {
      if (nfz.vertices_wgs84.length < 3) {
        continue;
      }
      const nfzPositions = nfz.vertices_wgs84.map((v) =>
        Cartesian3.fromDegrees(v.lon, v.lat, nfz.min_alt_agl)
      );
      ds.entities.add({
        id: `nfz:${nfz.id}`,
        name: nfz.name,
        polygon: {
          hierarchy: new PolygonHierarchy(nfzPositions),
          height: nfz.min_alt_agl,
          extrudedHeight: nfz.max_alt_agl,
          material: Color.fromCssColorString('#f43f5e').withAlpha(0.3),
          outline: true,
          outlineColor: Color.fromCssColorString('#fb7185'),
          outlineWidth: 2,
        },
      });
    }

    // 4. Survey Polygon (translucent teal)
    if (surveyPolygon.length >= 3) {
      const surveyPositions = surveyPolygon.map((v) =>
        Cartesian3.fromDegrees(v.lon, v.lat, 0.35)
      );
      ds.entities.add({
        id: 'survey-polygon',
        polygon: {
          hierarchy: new PolygonHierarchy(surveyPositions),
          height: 0.35,
          material: Color.fromCssColorString('#2dd4bf').withAlpha(0.24),
          outline: true,
          outlineColor: Color.fromCssColorString('#2dd4bf'),
          outlineWidth: 2,
        },
      });
    }

    // 5. Draft Polygon while drawing Survey or NFZ
    if (draftPolygon.length > 0) {
      const draftColor =
        drawMode === 'DRAW_NFZ'
          ? Color.fromCssColorString('#f43f5e')
          : Color.fromCssColorString('#2dd4bf');

      draftPolygon.forEach((pt, idx) => {
        ds.entities.add({
          id: `draft-pt-${idx}`,
          position: Cartesian3.fromDegrees(pt.lon, pt.lat, 0.6),
          point: {
            pixelSize: 8,
            color: draftColor,
            outlineColor: Color.WHITE,
            outlineWidth: 1.5,
          },
        });
      });

      if (draftPolygon.length >= 2) {
        const linePts = draftPolygon.map((pt) =>
          Cartesian3.fromDegrees(pt.lon, pt.lat, 0.6)
        );
        ds.entities.add({
          id: 'draft-line',
          polyline: {
            positions: linePts,
            width: 2.5,
            material: draftColor,
          },
        });
      }

      if (draftPolygon.length >= 3) {
        ds.entities.add({
          id: 'draft-fill',
          polygon: {
            hierarchy: new PolygonHierarchy(
              draftPolygon.map((pt) => Cartesian3.fromDegrees(pt.lon, pt.lat, 0.4))
            ),
            height: 0.4,
            material: draftColor.withAlpha(0.22),
          },
        });
      }
    }

    // 6. POI marker (amber)
    if (mission.poi) {
      const poiTop = Cartesian3.fromDegrees(
        mission.poi.lon,
        mission.poi.lat,
        mission.poi.alt_agl
      );
      const poiGround = Cartesian3.fromDegrees(
        mission.poi.lon,
        mission.poi.lat,
        0.1
      );

      ds.entities.add({
        id: 'mission-poi-drop',
        polyline: {
          positions: [poiGround, poiTop],
          width: 2,
          material: Color.fromCssColorString('#f59e0b').withAlpha(0.75),
        },
      });

      ds.entities.add({
        id: 'mission-poi',
        position: poiTop,
        point: {
          pixelSize: 13,
          color: Color.fromCssColorString('#f59e0b'),
          outlineColor: Color.WHITE,
          outlineWidth: 2,
        },
        label: {
          text: 'POI',
          font: 'bold 12px Inter, sans-serif',
          fillColor: Color.fromCssColorString('#fde68a'),
          outlineColor: Color.BLACK,
          outlineWidth: 3,
          style: LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cartesian2(0, -18),
          verticalOrigin: VerticalOrigin.BOTTOM,
        },
      });
    }
  }, [mission, selectedWaypointId, surveyPolygon, draftPolygon, drawMode]);

  // Render 3D Drone + Camera Frustum Pyramid and update Chase / Gimbal POV camera
  useEffect(() => {
    const ds = droneDsRef.current;
    const viewer = viewerRef.current;
    if (!ds || !viewer) {
      return;
    }

    ds.entities.removeAll();

    const dronePos = Cartesian3.fromDegrees(
      dronePose.positionWgs84.lon,
      dronePose.positionWgs84.lat,
      dronePose.positionWgs84.alt_agl
    );
    const droneGround = Cartesian3.fromDegrees(
      dronePose.positionWgs84.lon,
      dronePose.positionWgs84.lat,
      0.15
    );

    // Drone marker + altitude drop-line
    ds.entities.add({
      id: 'active-drone-drop',
      polyline: {
        positions: [droneGround, dronePos],
        width: 1.5,
        material: new PolylineDashMaterialProperty({
          color: Color.WHITE.withAlpha(0.45),
          dashLength: 8,
        }),
      },
    });

    ds.entities.add({
      id: 'active-drone',
      position: dronePos,
      ellipsoid: {
        radii: new Cartesian3(2.2, 2.2, 0.9),
        material: Color.fromCssColorString('#f8fafc'),
        outline: true,
        outlineColor: Color.fromCssColorString('#22d3ee'),
      },
      label: {
        text: `UAV ${dronePose.positionEnu.z.toFixed(0)}m`,
        font: 'bold 11px Inter, sans-serif',
        fillColor: Color.fromCssColorString('#67e8f9'),
        outlineColor: Color.BLACK,
        outlineWidth: 3,
        style: LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cartesian2(0, -20),
        verticalOrigin: VerticalOrigin.BOTTOM,
      },
    });

    // Camera Frustum Pyramid (4 rays + ground footprint polygon)
    const footprintEnu = computeCameraFootprintEnu(
      dronePose.positionEnu,
      dronePose.headingDeg,
      dronePose.gimbalPitchDeg
    );

    const footprintCart = footprintEnu.map((pt) => {
      const wgs = enuToWgs84(pt, mission.origin);
      return Cartesian3.fromDegrees(wgs.lon, wgs.lat, 0.3);
    });

    footprintCart.forEach((corner, idx) => {
      ds.entities.add({
        id: `frustum-ray-${idx}`,
        polyline: {
          positions: [dronePos, corner],
          width: 1.5,
          material: Color.fromCssColorString('#f59e0b').withAlpha(0.65),
        },
      });
    });

    ds.entities.add({
      id: 'frustum-footprint',
      polygon: {
        hierarchy: new PolygonHierarchy(footprintCart),
        height: 0.3,
        material: Color.fromCssColorString('#f59e0b').withAlpha(0.18),
        outline: true,
        outlineColor: Color.fromCssColorString('#fbbf24').withAlpha(0.85),
        outlineWidth: 2,
      },
    });

    // Camera tracking modes
    if (cameraMode === 'GIMBAL_POV') {
      viewer.camera.setView({
        destination: dronePos,
        orientation: {
          heading: CesiumMath.toRadians(dronePose.headingDeg),
          pitch: CesiumMath.toRadians(dronePose.gimbalPitchDeg),
          roll: 0.0,
        },
      });
    } else if (cameraMode === 'CHASE_DRONE') {
      const hRad = dronePose.headingDeg * DEG_TO_RAD;
      const chaseEnu: EnuPoint3D = {
        x: dronePose.positionEnu.x - Math.sin(hRad) * 42.0,
        y: dronePose.positionEnu.y - Math.cos(hRad) * 42.0,
        z: dronePose.positionEnu.z + 20.0,
      };
      const chaseWgs = enuToWgs84(chaseEnu, mission.origin);
      const chasePos = Cartesian3.fromDegrees(
        chaseWgs.lon,
        chaseWgs.lat,
        chaseWgs.alt_agl
      );
      viewer.camera.setView({
        destination: chasePos,
        orientation: {
          heading: CesiumMath.toRadians(dronePose.headingDeg),
          pitch: CesiumMath.toRadians(-24.0),
          roll: 0.0,
        },
      });
    }
  }, [dronePose, cameraMode, mission.origin]);

  return <div ref={containerRef} className="cesium-container" />;
}
