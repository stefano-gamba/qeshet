import {
  Activity,
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  Home,
  Pause,
  Play,
  Radio,
  Rocket,
  ShieldCheck,
  Square,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { HealthResponse, RuntimeCommandType } from '../services/agentApi';
import type { MissionPlan, StudioMode, TelemetryFrame } from '../types/mission';

interface LiveFlightHudProps {
  mission: MissionPlan;
  studioMode: StudioMode;
  health: HealthResponse | null;
  wsConnected: boolean;
  telemetry: TelemetryFrame | null;
  isExecuting: boolean;
  isValidating: boolean;
  onChangeStudioMode: (mode: StudioMode) => void;
  onValidatePlan: () => void;
  onExecuteMission: () => void;
  onSendCommand: (command: RuntimeCommandType) => void;
}

export function LiveFlightHud({
  mission,
  studioMode,
  health,
  wsConnected,
  telemetry,
  isExecuting,
  isValidating,
  onChangeStudioMode,
  onValidatePlan,
  onExecuteMission,
  onSendCommand,
}: LiveFlightHudProps) {
  const agentOnline = health !== null && health.status === 'ok';
  const rosConnected = telemetry?.ros_connected ?? health?.ros_connected ?? false;
  const flightState = telemetry?.flight_state ?? 'IDLE';
  const batteryPct = telemetry ? telemetry.battery_pct : 100.0;
  const groundSpeed = telemetry ? telemetry.ground_speed_mps : 0.0;
  const altAgl = telemetry ? telemetry.position_enu.z : 0.0;
  const activeWpText =
    telemetry && telemetry.total_waypoints > 0 && telemetry.active_waypoint_index >= 0
      ? `${telemetry.active_waypoint_index + 1}/${telemetry.total_waypoints}`
      : `—/${mission.waypoints.length}`;

  const canExecute =
    agentOnline &&
    rosConnected &&
    mission.stats.is_safe &&
    mission.waypoints.length > 0 &&
    !isExecuting;

  const canControlFlight = agentOnline && rosConnected;

  return (
    <section className="live-hud glass-panel" aria-label="Live Flight HUD">
      {/* Connection Badges & Studio Mode */}
      <div className="hud-group">
        <div className={`status-pill ${agentOnline ? 'safe' : 'unsafe'}`}>
          {agentOnline ? <Wifi size={12} /> : <WifiOff size={12} />}
          <span>API: {agentOnline ? health.llm_mode : 'offline'}</span>
        </div>

        <div className={`status-pill ${rosConnected ? 'safe' : 'unsafe'}`}>
          <Radio size={12} />
          <span>ROS 2: {rosConnected ? 'connected' : 'offline'}</span>
        </div>

        <div
          className={`status-pill ${wsConnected ? 'safe' : 'muted'}`}
          title="Telemetry WebSocket (/ws/telemetry)"
        >
          <Activity size={12} />
          <span>WS</span>
        </div>

        <div className="mode-toggle">
          <button
            type="button"
            className={`tool-btn ${studioMode === 'PREVIEW' ? 'active' : ''}`}
            onClick={() => onChangeStudioMode('PREVIEW')}
          >
            Preview
          </button>
          <button
            type="button"
            className={`tool-btn accent-teal ${studioMode === 'LIVE' ? 'active' : ''}`}
            onClick={() => onChangeStudioMode('LIVE')}
          >
            Live ROS
          </button>
        </div>
      </div>

      {/* Live Telemetry Readouts */}
      <div className="hud-metrics">
        <div className="hud-metric">
          <span className="hud-label">State</span>
          <strong className={`hud-value state-${flightState.toLowerCase()}`}>
            {flightState}
          </strong>
        </div>
        <div className="hud-metric">
          <span className="hud-label">
            <BatteryCharging size={11} /> Batt
          </span>
          <strong className="hud-value">{batteryPct.toFixed(0)}%</strong>
        </div>
        <div className="hud-metric">
          <span className="hud-label">Speed</span>
          <strong className="hud-value">{groundSpeed.toFixed(1)} m/s</strong>
        </div>
        <div className="hud-metric">
          <span className="hud-label">Alt AGL</span>
          <strong className="hud-value">{altAgl.toFixed(1)} m</strong>
        </div>
        <div className="hud-metric">
          <span className="hud-label">Active WP</span>
          <strong className="hud-value">{activeWpText}</strong>
        </div>
        <div
          className={`status-pill ${mission.stats.is_safe ? 'safe' : 'unsafe'}`}
          title={
            mission.stats.validation_warnings.length > 0
              ? mission.stats.validation_warnings.join(' | ')
              : 'Mission passed safety validation'
          }
        >
          {mission.stats.is_safe ? (
            <CheckCircle2 size={12} />
          ) : (
            <AlertTriangle size={12} />
          )}
          <span>
            {mission.stats.is_safe
              ? 'SAFE'
              : `${mission.stats.validation_warnings.length} WARN`}
          </span>
        </div>
      </div>

      {/* Flight & Validation Controls */}
      <div className="hud-actions">
        <button
          type="button"
          className="tool-btn"
          disabled={!agentOnline || isValidating}
          onClick={onValidatePlan}
          title="Validate & align mission on backend (/api/v1/plan/validate)"
        >
          <ShieldCheck size={13} />
          <span>{isValidating ? 'Validating...' : 'Validate'}</span>
        </button>

        <button
          type="button"
          className="tool-btn execute-btn"
          disabled={!canExecute}
          onClick={onExecuteMission}
          title={
            !mission.stats.is_safe
              ? 'Resolve safety warnings before executing in ROS 2'
              : 'Send LOAD_AND_START to ROS 2 simulator'
          }
        >
          <Rocket size={13} />
          <span>{isExecuting ? 'Sending...' : 'Execute in ROS 2'}</span>
        </button>

        <button
          type="button"
          className="tool-btn"
          disabled={!canControlFlight}
          onClick={() => onSendCommand('PAUSE')}
          title="Pause mission"
        >
          <Pause size={13} />
          <span>Pause</span>
        </button>

        <button
          type="button"
          className="tool-btn"
          disabled={!canControlFlight}
          onClick={() => onSendCommand('RESUME')}
          title="Resume mission"
        >
          <Play size={13} />
          <span>Resume</span>
        </button>

        <button
          type="button"
          className="tool-btn accent-amber"
          disabled={!canControlFlight}
          onClick={() => onSendCommand('RTL')}
          title="Return to Launch"
        >
          <Home size={13} />
          <span>RTL</span>
        </button>

        <button
          type="button"
          className="tool-btn danger"
          disabled={!canControlFlight}
          onClick={() => onSendCommand('ABORT')}
          title="Abort mission immediately"
        >
          <Square size={13} />
          <span>Abort</span>
        </button>
      </div>
    </section>
  );
}
