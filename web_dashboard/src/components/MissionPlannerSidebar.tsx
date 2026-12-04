import { useState } from 'react';
import {
  Bot,
  Compass,
  Grid3X3,
  Layers,
  Loader2,
  Route,
  Send,
  Sparkles,
  Wrench,
} from 'lucide-react';
import {
  planChat,
  planPrimitive,
  type PlanPrimitiveRequest,
  type PrimitiveType,
} from '../services/agentApi';
import { getDemoScenarios, type DemoScenarioPreset } from '../presets/demoScenarios';
import type { MissionPlan } from '../types/mission';

type SidebarTab = 'copilot' | 'generators' | 'scenarios';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  usedTools?: string[];
  mode?: string;
}

interface MissionPlannerSidebarProps {
  mission: MissionPlan;
  selectedWaypointId: string | null;
  surveyPolygon: Array<{ lat: number; lon: number }>;
  onSelectWaypoint: (wpId: string) => void;
  onMissionLoaded: (nextMission: MissionPlan, surveyPoly?: Array<{ lat: number; lon: number }>) => void;
  onNotify: (message: string, isError?: boolean) => void;
}

const QUICK_PROMPTS: ReadonlyArray<string> = [
  "Pianifica un'orbita elicoidale raggio 25m da quota 20m fino a 40m evitando le no-fly zones",
  'Genera una griglia fotogrammetrica a 40m di quota con spacing 15m',
  'Pianifica un corridoio di ispezione a 35m di quota a 6 m/s',
];

export function MissionPlannerSidebar({
  mission,
  selectedWaypointId,
  surveyPolygon,
  onSelectWaypoint,
  onMissionLoaded,
  onNotify,
}: MissionPlannerSidebarProps) {
  const [activeTab, setActiveTab] = useState<SidebarTab>('copilot');
  const [isBusy, setIsBusy] = useState<boolean>(false);

  // Tab 1: AI Copilot state
  const [promptInput, setPromptInput] = useState<string>('');
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Describe your 3D UAV mission in Italian or English. I will invoke verified geometric planners and 3D A* NFZ avoidance.',
    },
  ]);

  // Tab 2: Parametric Generators state
  const [primitiveType, setPrimitiveType] = useState<PrimitiveType>('orbit');
  const [orbitRadius, setOrbitRadius] = useState<number>(25);
  const [orbitStartAlt, setOrbitStartAlt] = useState<number>(25);
  const [orbitEndAlt, setOrbitEndAlt] = useState<number>(40);
  const [orbitWaypoints, setOrbitWaypoints] = useState<number>(12);
  const [gridAlt, setGridAlt] = useState<number>(40);
  const [gridSpacing, setGridSpacing] = useState<number>(15);
  const [gridAngle, setGridAngle] = useState<number>(0);
  const [corridorAlt, setCorridorAlt] = useState<number>(35);
  const [corridorWidth, setCorridorWidth] = useState<number>(12);
  const [genSpeed, setGenSpeed] = useState<number>(5);

  const scenarios = getDemoScenarios();

  const handleSendChat = async (promptText?: string) => {
    const trimmed = (promptText ?? promptInput).trim();
    if (!trimmed || isBusy) {
      return;
    }

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      text: trimmed,
    };
    setMessages((prev) => [...prev, userMsg]);
    if (!promptText) {
      setPromptInput('');
    }

    setIsBusy(true);
    try {
      const response = await planChat({
        prompt: trimmed,
        origin: mission.origin,
        poi: mission.poi,
        polygon_wgs84: surveyPolygon,
        no_fly_zones: mission.no_fly_zones,
        current_mission: mission,
      });

      const assistantMsg: ChatMessage = {
        id: `asst-${Date.now()}`,
        role: 'assistant',
        text: response.assistant_reply,
        usedTools: response.used_tools,
        mode: response.mode,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      onMissionLoaded(response.mission);
      onNotify(
        `AI Copilot generated "${response.mission.name}" (${response.mission.waypoints.length} WP)`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Copilot request failed';
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          text: `Error: ${msg}`,
        },
      ]);
      onNotify(msg, true);
    } finally {
      setIsBusy(false);
    }
  };

  const handleGeneratePrimitive = async () => {
    if (isBusy) {
      return;
    }
    setIsBusy(true);
    try {
      let payload: PlanPrimitiveRequest;
      if (primitiveType === 'orbit') {
        payload = {
          primitive_type: 'orbit',
          origin: mission.origin,
          no_fly_zones: mission.no_fly_zones,
          params: {
            ...(mission.poi ? { poi: mission.poi } : {}),
            radius_m: orbitRadius,
            alt_agl: orbitStartAlt,
            end_alt_agl: orbitEndAlt,
            num_waypoints: orbitWaypoints,
            speed_mps: genSpeed,
            clockwise: true,
          },
        };
      } else if (primitiveType === 'grid') {
        payload = {
          primitive_type: 'grid',
          origin: mission.origin,
          no_fly_zones: mission.no_fly_zones,
          params: {
            ...(surveyPolygon.length >= 3 ? { polygon_wgs84: surveyPolygon } : {}),
            alt_agl: gridAlt,
            spacing_m: gridSpacing,
            angle_deg: gridAngle,
            speed_mps: genSpeed,
            gimbal_pitch_deg: -90,
          },
        };
      } else {
        const corridorPath =
          mission.waypoints.length >= 2
            ? mission.waypoints.map((w) => ({ lat: w.wgs84.lat, lon: w.wgs84.lon }))
            : undefined;
        payload = {
          primitive_type: 'corridor',
          origin: mission.origin,
          no_fly_zones: mission.no_fly_zones,
          params: {
            ...(corridorPath ? { path_wgs84: corridorPath } : {}),
            alt_agl: corridorAlt,
            width_m: corridorWidth,
            speed_mps: genSpeed,
            gimbal_pitch_deg: -60,
          },
        };
      }

      const generated = await planPrimitive(payload);
      onMissionLoaded(generated);
      onNotify(`Generated ${primitiveType.toUpperCase()} mission (${generated.waypoints.length} WP)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Primitive generation failed', true);
    } finally {
      setIsBusy(false);
    }
  };

  const handleLoadScenario = async (scenario: DemoScenarioPreset) => {
    if (isBusy) {
      return;
    }
    setIsBusy(true);
    try {
      const generated = await planPrimitive(scenario.primitiveRequest);
      onMissionLoaded(generated, scenario.surveyPolygon);
      onNotify(`Loaded ${scenario.title} (${generated.waypoints.length} WP, 3D A* verified)`);
    } catch (err) {
      onNotify(
        err instanceof Error
          ? `Scenario load failed: ${err.message}`
          : 'Scenario load failed',
        true
      );
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <aside className="left-panel glass-panel">
      {/* 3-Tab Switcher */}
      <div className="sidebar-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'copilot'}
          className={`tab-btn ${activeTab === 'copilot' ? 'active' : ''}`}
          onClick={() => setActiveTab('copilot')}
        >
          <Bot size={13} />
          <span>Copilot</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'generators'}
          className={`tab-btn ${activeTab === 'generators' ? 'active' : ''}`}
          onClick={() => setActiveTab('generators')}
        >
          <Wrench size={13} />
          <span>Generators</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'scenarios'}
          className={`tab-btn ${activeTab === 'scenarios' ? 'active' : ''}`}
          onClick={() => setActiveTab('scenarios')}
        >
          <Layers size={13} />
          <span>Scenarios</span>
        </button>
      </div>

      {/* Tab 1: AI Copilot */}
      {activeTab === 'copilot' && (
        <div className="tab-body">
          <div className="chat-history">
            {messages.map((m) => (
              <div key={m.id} className={`chat-bubble ${m.role}`}>
                <div className="chat-text">{m.text}</div>
                {m.usedTools && m.usedTools.length > 0 && (
                  <div className="tool-badges">
                    {m.mode && <span className="tool-badge mode">{m.mode}</span>}
                    {m.usedTools.map((tool, idx) => (
                      <span key={`${tool}-${idx}`} className="tool-badge">
                        {tool}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="quick-prompts">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                className="quick-prompt-chip"
                disabled={isBusy}
                onClick={() => {
                  void handleSendChat(q);
                }}
              >
                <Sparkles size={11} />
                <span>{q}</span>
              </button>
            ))}
          </div>

          <form
            className="chat-form"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendChat();
            }}
          >
            <input
              type="text"
              className="field-input"
              placeholder="Ask AI Copilot to plan a 3D mission..."
              value={promptInput}
              disabled={isBusy}
              onChange={(e) => setPromptInput(e.target.value)}
            />
            <button
              type="submit"
              className="tool-btn active"
              disabled={isBusy || promptInput.trim().length === 0}
              title="Send Prompt"
            >
              {isBusy ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
            </button>
          </form>
        </div>
      )}

      {/* Tab 2: Parametric Generators */}
      {activeTab === 'generators' && (
        <div className="tab-body">
          <div className="primitive-pills">
            <button
              type="button"
              className={`tool-btn ${primitiveType === 'orbit' ? 'active' : ''}`}
              onClick={() => setPrimitiveType('orbit')}
            >
              <Compass size={13} />
              <span>Orbit</span>
            </button>
            <button
              type="button"
              className={`tool-btn ${primitiveType === 'grid' ? 'active' : ''}`}
              onClick={() => setPrimitiveType('grid')}
            >
              <Grid3X3 size={13} />
              <span>Grid</span>
            </button>
            <button
              type="button"
              className={`tool-btn ${primitiveType === 'corridor' ? 'active' : ''}`}
              onClick={() => setPrimitiveType('corridor')}
            >
              <Route size={13} />
              <span>Corridor</span>
            </button>
          </div>

          {primitiveType === 'orbit' && (
            <>
              <div className="field-group">
                <div className="field-label">
                  <span>Radius</span>
                  <strong>{orbitRadius} m</strong>
                </div>
                <input
                  type="range"
                  className="field-range"
                  min={8}
                  max={80}
                  step={1}
                  value={orbitRadius}
                  onChange={(e) => setOrbitRadius(Number(e.target.value))}
                />
              </div>
              <div className="field-group">
                <div className="field-label">
                  <span>Start / End Alt AGL</span>
                  <strong>
                    {orbitStartAlt}m → {orbitEndAlt}m
                  </strong>
                </div>
                <div className="dual-range">
                  <input
                    type="number"
                    className="field-input"
                    min={5}
                    max={120}
                    value={orbitStartAlt}
                    onChange={(e) => setOrbitStartAlt(Number(e.target.value))}
                  />
                  <input
                    type="number"
                    className="field-input"
                    min={5}
                    max={120}
                    value={orbitEndAlt}
                    onChange={(e) => setOrbitEndAlt(Number(e.target.value))}
                  />
                </div>
              </div>
              <div className="field-group">
                <div className="field-label">
                  <span>Waypoints</span>
                  <strong>{orbitWaypoints}</strong>
                </div>
                <input
                  type="range"
                  className="field-range"
                  min={6}
                  max={24}
                  step={1}
                  value={orbitWaypoints}
                  onChange={(e) => setOrbitWaypoints(Number(e.target.value))}
                />
              </div>
            </>
          )}

          {primitiveType === 'grid' && (
            <>
              <div className="muted-note">
                {surveyPolygon.length >= 3
                  ? `Using drawn survey polygon (${surveyPolygon.length} vertices).`
                  : 'No polygon drawn — will use default 80m × 60m survey zone.'}
              </div>
              <div className="field-group">
                <div className="field-label">
                  <span>Altitude AGL</span>
                  <strong>{gridAlt} m</strong>
                </div>
                <input
                  type="range"
                  className="field-range"
                  min={15}
                  max={100}
                  step={1}
                  value={gridAlt}
                  onChange={(e) => setGridAlt(Number(e.target.value))}
                />
              </div>
              <div className="field-group">
                <div className="field-label">
                  <span>Line Spacing</span>
                  <strong>{gridSpacing} m</strong>
                </div>
                <input
                  type="range"
                  className="field-range"
                  min={6}
                  max={40}
                  step={1}
                  value={gridSpacing}
                  onChange={(e) => setGridSpacing(Number(e.target.value))}
                />
              </div>
              <div className="field-group">
                <div className="field-label">
                  <span>Sweep Angle</span>
                  <strong>{gridAngle}°</strong>
                </div>
                <input
                  type="range"
                  className="field-range"
                  min={0}
                  max={180}
                  step={5}
                  value={gridAngle}
                  onChange={(e) => setGridAngle(Number(e.target.value))}
                />
              </div>
            </>
          )}

          {primitiveType === 'corridor' && (
            <>
              <div className="field-group">
                <div className="field-label">
                  <span>Altitude AGL</span>
                  <strong>{corridorAlt} m</strong>
                </div>
                <input
                  type="range"
                  className="field-range"
                  min={10}
                  max={100}
                  step={1}
                  value={corridorAlt}
                  onChange={(e) => setCorridorAlt(Number(e.target.value))}
                />
              </div>
              <div className="field-group">
                <div className="field-label">
                  <span>Corridor Width (0 = single line)</span>
                  <strong>{corridorWidth} m</strong>
                </div>
                <input
                  type="range"
                  className="field-range"
                  min={0}
                  max={40}
                  step={2}
                  value={corridorWidth}
                  onChange={(e) => setCorridorWidth(Number(e.target.value))}
                />
              </div>
            </>
          )}

          <div className="field-group">
            <div className="field-label">
              <span>Cruise Speed</span>
              <strong>{genSpeed.toFixed(1)} m/s</strong>
            </div>
            <input
              type="range"
              className="field-range"
              min={1}
              max={15}
              step={0.5}
              value={genSpeed}
              onChange={(e) => setGenSpeed(Number(e.target.value))}
            />
          </div>

          <button
            type="button"
            className="tool-btn active full-width"
            disabled={isBusy}
            onClick={() => {
              void handleGeneratePrimitive();
            }}
          >
            {isBusy ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
            <span>Generate {primitiveType.toUpperCase()} Plan</span>
          </button>
        </div>
      )}

      {/* Tab 3: Demo Scenarios */}
      {activeTab === 'scenarios' && (
        <div className="tab-body">
          {scenarios.map((scenario) => (
            <div key={scenario.id} className="scenario-card">
              <div className="scenario-header">
                <strong>{scenario.title}</strong>
                <span className="tool-badge">{scenario.badge}</span>
              </div>
              <p className="muted-note" style={{ margin: 0 }}>
                {scenario.description}
              </p>
              <button
                type="button"
                className="tool-btn active full-width"
                disabled={isBusy}
                onClick={() => {
                  void handleLoadScenario(scenario);
                }}
              >
                {isBusy ? <Loader2 size={13} className="spin" /> : <Layers size={13} />}
                <span>Load Scenario</span>
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Compact Mission Summary & Waypoint List */}
      <div className="panel-header" style={{ marginTop: 4 }}>
        <span>{mission.name}</span>
      </div>

      <div className="stats-grid">
        <div className="stat-card">
          <span className="stat-label">Distance</span>
          <span className="stat-value">{mission.stats.total_distance_m.toFixed(0)} m</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Duration</span>
          <span className="stat-value">{mission.stats.estimated_duration_sec.toFixed(0)} s</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Max Alt</span>
          <span className="stat-value">{mission.stats.max_alt_agl.toFixed(0)} m</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Est. Batt</span>
          <span className="stat-value">{mission.stats.estimated_battery_pct.toFixed(1)}%</span>
        </div>
      </div>

      {mission.stats.validation_warnings.length > 0 && (
        <div className="warning-box">
          {mission.stats.validation_warnings.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}

      <div className="panel-header" style={{ marginTop: 2 }}>
        <span>Waypoints ({mission.waypoints.length})</span>
      </div>

      <div className="wp-list">
        {mission.waypoints.map((wp) => (
          <div
            key={wp.id}
            className={`wp-row ${wp.id === selectedWaypointId ? 'selected' : ''}`}
            onClick={() => onSelectWaypoint(wp.id)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                onSelectWaypoint(wp.id);
              }
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <span className="wp-index-badge">{wp.index + 1}</span>
              <div>
                <strong>{wp.wgs84.alt_agl.toFixed(0)}m AGL</strong>
                <div className="muted-note">
                  {wp.speed_mps.toFixed(1)} m/s • {wp.gimbal_pitch_deg}°
                  {wp.hover_sec > 0 ? ` • ${wp.hover_sec}s` : ''}
                </div>
              </div>
            </div>
            <span className="muted-note">{wp.heading_mode}</span>
          </div>
        ))}
      </div>
    </aside>
  );
}
