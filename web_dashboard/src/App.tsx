import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Crosshair,
  Hexagon,
  MousePointer2,
  Navigation,
  PlusCircle,
  RotateCcw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { CesiumViewport } from './components/CesiumViewport';
import { LiveFlightHud } from './components/LiveFlightHud';
import { MissionPlannerSidebar } from './components/MissionPlannerSidebar';
import { TimelinePreviewBar } from './components/TimelinePreviewBar';
import { WaypointInspector } from './components/WaypointInspector';
import { useTelemetrySocket } from './hooks/useTelemetrySocket';
import {
  executeMission,
  getAgentHealth,
  sendMissionCommand,
  validateMission,
  type HealthResponse,
  type RuntimeCommandType,
} from './services/agentApi';
import type {
  CameraMode,
  DrawMode,
  MissionPlan,
  MissionWaypoint,
  NoFlyZone,
  StudioMode,
} from './types/mission';
import { enuToWgs84 } from './utils/coordinates';
import {
  createDefaultMission,
  makeWaypointFromWgs84,
  recomputeMissionStats,
} from './utils/defaultMission';
import { buildMissionTimeline, sampleMissionAtTime } from './utils/previewEngine';

interface ToastNotification {
  id: number;
  message: string;
  isError: boolean;
}

export function App() {
  const [mission, setMission] = useState<MissionPlan>(() => createDefaultMission());
  const [selectedWaypointId, setSelectedWaypointId] = useState<string | null>(
    () => createDefaultMission().waypoints[0]?.id ?? null
  );
  const [drawMode, setDrawMode] = useState<DrawMode>('SELECT');
  const [surveyPolygon, setSurveyPolygon] = useState<
    Array<{ lat: number; lon: number }>
  >([]);
  const [draftPolygon, setDraftPolygon] = useState<
    Array<{ lat: number; lon: number }>
  >([]);

  // Studio & Preview state
  const [studioMode, setStudioMode] = useState<StudioMode>('PREVIEW');
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [previewTimeSec, setPreviewTimeSec] = useState<number>(0);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [cameraMode, setCameraMode] = useState<CameraMode>('FREE_3D');

  // Backend & ROS 2 Telemetry state
  const { telemetry, wsConnected } = useTelemetrySocket();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [isValidating, setIsValidating] = useState<boolean>(false);
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastNotification | null>(null);

  const notify = useCallback((message: string, isError = false) => {
    const id = Date.now();
    setToast({ id, message, isError });
  }, []);

  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = window.setTimeout(() => {
      setToast((curr) => (curr && curr.id === toast.id ? null : curr));
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Poll /api/v1/health every 4s
  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await getAgentHealth();
        if (active) {
          setHealth(res);
        }
      } catch {
        if (active) {
          setHealth(null);
        }
      }
    };
    void poll();
    const intervalId = window.setInterval(() => {
      void poll();
    }, 4000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, []);

  const timeline = useMemo(() => buildMissionTimeline(mission), [mission]);

  // Clamp previewTimeSec if mission gets shorter
  useEffect(() => {
    if (previewTimeSec > timeline.totalDurationSec) {
      setPreviewTimeSec(timeline.totalDurationSec);
    }
  }, [previewTimeSec, timeline.totalDurationSec]);

  // Smooth requestAnimationFrame preview playback loop
  const lastFrameRef = useRef<number | null>(null);
  useEffect(() => {
    if (studioMode !== 'PREVIEW' || !isPlaying || timeline.totalDurationSec <= 0) {
      lastFrameRef.current = null;
      return;
    }

    let rafId = 0;
    const step = (nowMs: number) => {
      if (lastFrameRef.current === null) {
        lastFrameRef.current = nowMs;
      }
      const dtSec = (nowMs - lastFrameRef.current) / 1000.0;
      lastFrameRef.current = nowMs;

      setPreviewTimeSec((prev) => {
        const next = prev + dtSec * playbackSpeed;
        if (next >= timeline.totalDurationSec) {
          setIsPlaying(false);
          return timeline.totalDurationSec;
        }
        return next;
      });

      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [studioMode, isPlaying, playbackSpeed, timeline.totalDurationSec]);

  const previewSample = useMemo(
    () => sampleMissionAtTime(mission, previewTimeSec),
    [mission, previewTimeSec]
  );

  // Active 3D drone pose: LIVE ROS 2 telemetry when in LIVE mode, else Preview sample
  const activeDronePose = useMemo(() => {
    if (studioMode === 'LIVE' && telemetry !== null) {
      return {
        positionWgs84: telemetry.position_wgs84,
        positionEnu: telemetry.position_enu,
        headingDeg: telemetry.heading_deg,
        gimbalPitchDeg: telemetry.gimbal_pitch_deg,
      };
    }
    return {
      positionWgs84: previewSample.positionWgs84,
      positionEnu: previewSample.positionEnu,
      headingDeg: previewSample.headingDeg,
      gimbalPitchDeg: previewSample.gimbalPitchDeg,
    };
  }, [studioMode, telemetry, previewSample]);

  const selectedWaypoint = useMemo(
    () => mission.waypoints.find((w) => w.id === selectedWaypointId) ?? null,
    [mission.waypoints, selectedWaypointId]
  );

  const applyMissionUpdate = useCallback(
    (updater: (prev: MissionPlan) => MissionPlan) => {
      setMission((prev) => {
        const next = updater(prev);
        return {
          ...next,
          stats: recomputeMissionStats(next),
        };
      });
    },
    []
  );

  const handleMissionLoaded = useCallback(
    (nextMission: MissionPlan, nextSurveyPoly?: Array<{ lat: number; lon: number }>) => {
      setMission(nextMission);
      setSelectedWaypointId(nextMission.waypoints[0]?.id ?? null);
      if (nextSurveyPoly !== undefined) {
        setSurveyPolygon(nextSurveyPoly);
      }
      setDraftPolygon([]);
      setDrawMode('SELECT');
      setIsPlaying(false);
      setPreviewTimeSec(0);
    },
    []
  );

  const handleMapClick = useCallback(
    (lat: number, lon: number) => {
      if (drawMode === 'ADD_WAYPOINT') {
        const newId = `wp-${Date.now()}`;
        applyMissionUpdate((prev) => {
          const lastAlt =
            prev.waypoints.length > 0
              ? prev.waypoints[prev.waypoints.length - 1].wgs84.alt_agl
              : 35.0;
          const newWp = makeWaypointFromWgs84(
            newId,
            prev.waypoints.length,
            { lat, lon, alt_agl: lastAlt },
            prev.origin
          );
          return {
            ...prev,
            waypoints: [...prev.waypoints, newWp],
          };
        });
        setSelectedWaypointId(newId);
        return;
      }

      if (drawMode === 'SET_POI') {
        applyMissionUpdate((prev) => ({
          ...prev,
          poi: { lat, lon, alt_agl: 12.0 },
        }));
        setDrawMode('SELECT');
        return;
      }

      if (drawMode === 'DRAW_SURVEY' || drawMode === 'DRAW_NFZ') {
        setDraftPolygon((prev) => [...prev, { lat, lon }]);
      }
    },
    [drawMode, applyMissionUpdate]
  );

  const handleFinishPolygon = useCallback(() => {
    if (draftPolygon.length < 3) {
      return;
    }
    if (drawMode === 'DRAW_SURVEY') {
      setSurveyPolygon(draftPolygon);
    } else if (drawMode === 'DRAW_NFZ') {
      const newNfz: NoFlyZone = {
        id: `nfz-${Date.now()}`,
        name: `No-Fly Zone #${mission.no_fly_zones.length + 1}`,
        vertices_wgs84: draftPolygon,
        min_alt_agl: 0.0,
        max_alt_agl: 80.0,
      };
      applyMissionUpdate((prev) => ({
        ...prev,
        no_fly_zones: [...prev.no_fly_zones, newNfz],
      }));
    }
    setDraftPolygon([]);
    setDrawMode('SELECT');
  }, [draftPolygon, drawMode, mission.no_fly_zones.length, applyMissionUpdate]);

  const handleCancelPolygon = useCallback(() => {
    setDraftPolygon([]);
    setDrawMode('SELECT');
  }, []);

  const handleUpdateWaypoint = useCallback(
    (wpId: string, patch: Partial<MissionWaypoint>) => {
      applyMissionUpdate((prev) => ({
        ...prev,
        waypoints: prev.waypoints.map((wp) =>
          wp.id === wpId ? { ...wp, ...patch } : wp
        ),
      }));
    },
    [applyMissionUpdate]
  );

  const handleUpdateWaypointAltitude = useCallback(
    (wpId: string, altAgl: number) => {
      applyMissionUpdate((prev) => ({
        ...prev,
        waypoints: prev.waypoints.map((wp) => {
          if (wp.id !== wpId) {
            return wp;
          }
          const nextEnu = { ...wp.enu, z: altAgl };
          return {
            ...wp,
            enu: nextEnu,
            wgs84: enuToWgs84(nextEnu, prev.origin),
          };
        }),
      }));
    },
    [applyMissionUpdate]
  );

  const handleDeleteWaypoint = useCallback(
    (wpId: string) => {
      applyMissionUpdate((prev) => {
        const filtered = prev.waypoints
          .filter((wp) => wp.id !== wpId)
          .map((wp, idx) => ({ ...wp, index: idx }));
        return {
          ...prev,
          waypoints: filtered,
        };
      });
      setSelectedWaypointId((curr) => (curr === wpId ? null : curr));
    },
    [applyMissionUpdate]
  );

  const handleDeleteNfz = useCallback(
    (nfzId: string) => {
      applyMissionUpdate((prev) => ({
        ...prev,
        no_fly_zones: prev.no_fly_zones.filter((n) => n.id !== nfzId),
      }));
    },
    [applyMissionUpdate]
  );

  const handleClearPoi = useCallback(() => {
    applyMissionUpdate((prev) => ({ ...prev, poi: null }));
  }, [applyMissionUpdate]);

  const handleResetDemo = useCallback(() => {
    const demo = createDefaultMission();
    setMission(demo);
    setSelectedWaypointId(demo.waypoints[0]?.id ?? null);
    setSurveyPolygon([]);
    setDraftPolygon([]);
    setDrawMode('SELECT');
    setStudioMode('PREVIEW');
    setIsPlaying(false);
    setPreviewTimeSec(0);
    setCameraMode('FREE_3D');
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (timeline.totalDurationSec <= 0) {
      return;
    }
    setStudioMode('PREVIEW');
    setIsPlaying((playing) => {
      if (!playing && previewTimeSec >= timeline.totalDurationSec - 0.05) {
        setPreviewTimeSec(0);
      }
      return !playing;
    });
  }, [previewTimeSec, timeline.totalDurationSec]);

  const handleSwitchDrawMode = useCallback((nextMode: DrawMode) => {
    setDraftPolygon([]);
    setDrawMode(nextMode);
  }, []);

  const handleValidatePlan = useCallback(async () => {
    if (isValidating) {
      return;
    }
    setIsValidating(true);
    try {
      const validated = await validateMission(mission);
      setMission(validated);
      notify(
        validated.stats.is_safe
          ? `Plan validated: SAFE (${validated.stats.total_distance_m.toFixed(0)}m, ${validated.stats.estimated_battery_pct.toFixed(1)}% batt)`
          : `Validation warnings: ${validated.stats.validation_warnings.length}`,
        !validated.stats.is_safe
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Validation failed', true);
    } finally {
      setIsValidating(false);
    }
  }, [isValidating, mission, notify]);

  const handleExecuteMission = useCallback(async () => {
    if (isExecuting) {
      return;
    }
    setIsExecuting(true);
    try {
      const res = await executeMission(mission, false);
      setIsPlaying(false);
      setStudioMode('LIVE');
      notify(`Mission ${res.mission_id} sent to ROS 2 (${res.command}) — Live Mode active`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Mission execution failed', true);
    } finally {
      setIsExecuting(false);
    }
  }, [isExecuting, mission, notify]);

  const handleSendCommand = useCallback(
    async (command: RuntimeCommandType) => {
      try {
        const res = await sendMissionCommand(command);
        notify(`Sent flight command: ${res.command}`);
      } catch (err) {
        notify(err instanceof Error ? err.message : `Command ${command} failed`, true);
      }
    },
    [notify]
  );

  return (
    <div className="studio-root">
      <CesiumViewport
        mission={mission}
        selectedWaypointId={selectedWaypointId}
        drawMode={drawMode}
        cameraMode={cameraMode}
        dronePose={activeDronePose}
        surveyPolygon={surveyPolygon}
        draftPolygon={draftPolygon}
        onSelectWaypoint={setSelectedWaypointId}
        onMapClick={handleMapClick}
      />

      {/* Top Toolbar */}
      <header className="top-toolbar glass-panel">
        <div className="brand-group">
          <div className="brand-badge">
            <Navigation size={16} />
            <span>QESHET</span>
          </div>
          <span className="brand-sub">3D Mission Studio • ROS 2 + AI Copilot</span>
        </div>

        <div className="toolbar-group">
          <button
            type="button"
            className={`tool-btn ${drawMode === 'SELECT' ? 'active' : ''}`}
            onClick={() => handleSwitchDrawMode('SELECT')}
          >
            <MousePointer2 size={14} />
            <span>Select / Pan</span>
          </button>

          <button
            type="button"
            className={`tool-btn ${drawMode === 'ADD_WAYPOINT' ? 'active' : ''}`}
            onClick={() => handleSwitchDrawMode('ADD_WAYPOINT')}
          >
            <PlusCircle size={14} />
            <span>Add Waypoint</span>
          </button>

          <button
            type="button"
            className={`tool-btn accent-amber ${drawMode === 'SET_POI' ? 'active' : ''}`}
            onClick={() => handleSwitchDrawMode('SET_POI')}
          >
            <Crosshair size={14} />
            <span>Set POI</span>
          </button>

          <button
            type="button"
            className={`tool-btn accent-teal ${drawMode === 'DRAW_SURVEY' ? 'active' : ''}`}
            onClick={() => handleSwitchDrawMode('DRAW_SURVEY')}
          >
            <Hexagon size={14} />
            <span>Draw Survey</span>
          </button>

          <button
            type="button"
            className={`tool-btn accent-red ${drawMode === 'DRAW_NFZ' ? 'active' : ''}`}
            onClick={() => handleSwitchDrawMode('DRAW_NFZ')}
          >
            <ShieldAlert size={14} />
            <span>Draw NFZ</span>
          </button>

          <button
            type="button"
            className="tool-btn"
            onClick={handleResetDemo}
            title="Reset Demo Mission"
          >
            <RotateCcw size={14} />
            <span>Reset</span>
          </button>
        </div>
      </header>

      {/* Live Flight Telemetry & ROS 2 Controls HUD */}
      <LiveFlightHud
        mission={mission}
        studioMode={studioMode}
        health={health}
        wsConnected={wsConnected}
        telemetry={telemetry}
        isExecuting={isExecuting}
        isValidating={isValidating}
        onChangeStudioMode={(mode) => {
          if (mode === 'LIVE') {
            setIsPlaying(false);
          }
          setStudioMode(mode);
        }}
        onValidatePlan={() => {
          void handleValidatePlan();
        }}
        onExecuteMission={() => {
          void handleExecuteMission();
        }}
        onSendCommand={(cmd) => {
          void handleSendCommand(cmd);
        }}
      />

      {/* Active Drawing Hint Banner */}
      {drawMode !== 'SELECT' && (
        <div className="draw-hint-banner glass-panel">
          <span>
            {drawMode === 'ADD_WAYPOINT' &&
              'Click anywhere on the 3D globe to append a new waypoint.'}
            {drawMode === 'SET_POI' &&
              'Click on the 3D globe to place the Point of Interest (POI).'}
            {drawMode === 'DRAW_SURVEY' &&
              `Click to add Survey Polygon vertices (${draftPolygon.length} placed, min 3).`}
            {drawMode === 'DRAW_NFZ' &&
              `Click to add No-Fly Zone vertices (${draftPolygon.length} placed, min 3).`}
          </span>

          {(drawMode === 'DRAW_SURVEY' || drawMode === 'DRAW_NFZ') && (
            <>
              <button
                type="button"
                className="tool-btn active"
                disabled={draftPolygon.length < 3}
                onClick={handleFinishPolygon}
              >
                <Check size={13} />
                <span>Finish</span>
              </button>
              <button
                type="button"
                className="tool-btn danger"
                onClick={handleCancelPolygon}
              >
                <X size={13} />
                <span>Cancel</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Status Toast */}
      {toast && (
        <div className={`toast-banner glass-panel ${toast.isError ? 'error' : 'info'}`}>
          <span>{toast.message}</span>
        </div>
      )}

      {/* Left Panel: AI Copilot, Parametric Generators & Demo Scenarios */}
      <MissionPlannerSidebar
        mission={mission}
        selectedWaypointId={selectedWaypointId}
        surveyPolygon={surveyPolygon}
        onSelectWaypoint={setSelectedWaypointId}
        onMissionLoaded={handleMissionLoaded}
        onNotify={notify}
      />

      {/* Right Panel: Selected Waypoint Inspector */}
      <WaypointInspector
        mission={mission}
        selectedWaypoint={selectedWaypoint}
        surveyPolygonCount={surveyPolygon.length}
        onUpdateWaypoint={handleUpdateWaypoint}
        onUpdateWaypointAltitude={handleUpdateWaypointAltitude}
        onDeleteWaypoint={handleDeleteWaypoint}
        onDeleteNfz={handleDeleteNfz}
        onClearPoi={handleClearPoi}
        onClearSurveyPolygon={() => setSurveyPolygon([])}
      />

      {/* Bottom Timeline Preview Bar */}
      <TimelinePreviewBar
        isPlaying={isPlaying}
        currentTimeSec={previewTimeSec}
        totalDurationSec={timeline.totalDurationSec}
        playbackSpeed={playbackSpeed}
        cameraMode={cameraMode}
        sample={previewSample}
        onTogglePlay={handleTogglePlay}
        onReset={() => {
          setStudioMode('PREVIEW');
          setIsPlaying(false);
          setPreviewTimeSec(0);
        }}
        onSeek={(t) => {
          setStudioMode('PREVIEW');
          setIsPlaying(false);
          setPreviewTimeSec(t);
        }}
        onChangeSpeed={setPlaybackSpeed}
        onChangeCameraMode={setCameraMode}
      />
    </div>
  );
}

export default App;
