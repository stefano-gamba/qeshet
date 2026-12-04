import { Sliders, Trash2, ShieldAlert, MapPin } from 'lucide-react';
import type {
  HeadingMode,
  MissionPlan,
  MissionWaypoint,
  WaypointAction,
} from '../types/mission';

interface WaypointInspectorProps {
  mission: MissionPlan;
  selectedWaypoint: MissionWaypoint | null;
  surveyPolygonCount: number;
  onUpdateWaypoint: (wpId: string, patch: Partial<MissionWaypoint>) => void;
  onUpdateWaypointAltitude: (wpId: string, altAgl: number) => void;
  onDeleteWaypoint: (wpId: string) => void;
  onDeleteNfz: (nfzId: string) => void;
  onClearPoi: () => void;
  onClearSurveyPolygon: () => void;
}

export function WaypointInspector({
  mission,
  selectedWaypoint,
  surveyPolygonCount,
  onUpdateWaypoint,
  onUpdateWaypointAltitude,
  onDeleteWaypoint,
  onDeleteNfz,
  onClearPoi,
  onClearSurveyPolygon,
}: WaypointInspectorProps) {
  return (
    <aside className="right-panel glass-panel">
      <div className="panel-header">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Sliders size={14} />
          {selectedWaypoint
            ? `Waypoint #${selectedWaypoint.index + 1}`
            : 'Scene Inspector'}
        </span>
        {selectedWaypoint && (
          <button
            type="button"
            className="tool-btn danger"
            onClick={() => onDeleteWaypoint(selectedWaypoint.id)}
            title="Delete Waypoint"
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>

      {selectedWaypoint ? (
        <>
          <div className="muted-note">
            WGS84: {selectedWaypoint.wgs84.lat.toFixed(6)}, {selectedWaypoint.wgs84.lon.toFixed(6)}
            <br />
            ENU: ({selectedWaypoint.enu.x.toFixed(1)}E, {selectedWaypoint.enu.y.toFixed(1)}N,{' '}
            {selectedWaypoint.enu.z.toFixed(1)}U) m
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="wp-alt">
              <span>Altitude (AGL)</span>
              <strong>{selectedWaypoint.wgs84.alt_agl.toFixed(1)} m</strong>
            </label>
            <input
              id="wp-alt"
              type="range"
              className="field-range"
              min={5}
              max={120}
              step={1}
              value={selectedWaypoint.wgs84.alt_agl}
              onChange={(e) =>
                onUpdateWaypointAltitude(selectedWaypoint.id, Number(e.target.value))
              }
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="wp-speed">
              <span>Cruise Speed</span>
              <strong>{selectedWaypoint.speed_mps.toFixed(1)} m/s</strong>
            </label>
            <input
              id="wp-speed"
              type="range"
              className="field-range"
              min={0.5}
              max={20}
              step={0.5}
              value={selectedWaypoint.speed_mps}
              onChange={(e) =>
                onUpdateWaypoint(selectedWaypoint.id, {
                  speed_mps: Number(e.target.value),
                })
              }
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="wp-heading-mode">
              <span>Heading Mode</span>
            </label>
            <select
              id="wp-heading-mode"
              className="field-select"
              value={selectedWaypoint.heading_mode}
              onChange={(e) =>
                onUpdateWaypoint(selectedWaypoint.id, {
                  heading_mode: e.target.value as HeadingMode,
                })
              }
            >
              <option value="auto_course">Auto Course (Along Path)</option>
              <option value="poi">Track POI</option>
              <option value="fixed">Fixed Heading</option>
            </select>
          </div>

          {selectedWaypoint.heading_mode === 'fixed' && (
            <div className="field-group">
              <label className="field-label" htmlFor="wp-fixed-hdg">
                <span>Fixed Heading</span>
                <strong>{selectedWaypoint.fixed_heading_deg.toFixed(0)}°</strong>
              </label>
              <input
                id="wp-fixed-hdg"
                type="range"
                className="field-range"
                min={0}
                max={359}
                step={1}
                value={selectedWaypoint.fixed_heading_deg}
                onChange={(e) =>
                  onUpdateWaypoint(selectedWaypoint.id, {
                    fixed_heading_deg: Number(e.target.value),
                  })
                }
              />
            </div>
          )}

          <div className="field-group">
            <label className="field-label" htmlFor="wp-gimbal">
              <span>Gimbal Pitch</span>
              <strong>{selectedWaypoint.gimbal_pitch_deg.toFixed(0)}°</strong>
            </label>
            <input
              id="wp-gimbal"
              type="range"
              className="field-range"
              min={-90}
              max={15}
              step={1}
              value={selectedWaypoint.gimbal_pitch_deg}
              onChange={(e) =>
                onUpdateWaypoint(selectedWaypoint.id, {
                  gimbal_pitch_deg: Number(e.target.value),
                })
              }
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="wp-action">
              <span>Waypoint Action</span>
            </label>
            <select
              id="wp-action"
              className="field-select"
              value={selectedWaypoint.action}
              onChange={(e) =>
                onUpdateWaypoint(selectedWaypoint.id, {
                  action: e.target.value as WaypointAction,
                })
              }
            >
              <option value="fly_through">Fly Through</option>
              <option value="hover">Hover</option>
              <option value="take_photo">Take Photo</option>
            </select>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="wp-hover">
              <span>Hover Duration</span>
              <strong>{selectedWaypoint.hover_sec.toFixed(1)} s</strong>
            </label>
            <input
              id="wp-hover"
              type="range"
              className="field-range"
              min={0}
              max={30}
              step={0.5}
              value={selectedWaypoint.hover_sec}
              onChange={(e) =>
                onUpdateWaypoint(selectedWaypoint.id, {
                  hover_sec: Number(e.target.value),
                })
              }
            />
          </div>
        </>
      ) : (
        <div className="muted-note">
          Click any waypoint on the 3D globe or in the left list to edit altitude, speed,
          heading mode, gimbal pitch, and hover duration.
        </div>
      )}

      <div className="panel-header" style={{ marginTop: 8 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <MapPin size={14} />
          POI & Survey Area
        </span>
      </div>

      {mission.poi ? (
        <div className="wp-row">
          <div>
            <strong>Active POI</strong>
            <div className="muted-note">
              {mission.poi.lat.toFixed(5)}, {mission.poi.lon.toFixed(5)} ({mission.poi.alt_agl}m)
            </div>
          </div>
          <button type="button" className="tool-btn danger" onClick={onClearPoi}>
            <Trash2 size={12} />
          </button>
        </div>
      ) : (
        <div className="muted-note">No POI set. Use "Set POI" in the toolbar.</div>
      )}

      {surveyPolygonCount >= 3 && (
        <div className="wp-row">
          <div>
            <strong>Survey Polygon</strong>
            <div className="muted-note">{surveyPolygonCount} vertices defined</div>
          </div>
          <button
            type="button"
            className="tool-btn danger"
            onClick={onClearSurveyPolygon}
          >
            <Trash2 size={12} />
          </button>
        </div>
      )}

      <div className="panel-header" style={{ marginTop: 8 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <ShieldAlert size={14} />
          No-Fly Zones ({mission.no_fly_zones.length})
        </span>
      </div>

      {mission.no_fly_zones.length === 0 ? (
        <div className="muted-note">No restricted airspaces defined.</div>
      ) : (
        mission.no_fly_zones.map((nfz) => (
          <div key={nfz.id} className="wp-row">
            <div>
              <strong>{nfz.name}</strong>
              <div className="muted-note">
                {nfz.min_alt_agl}m – {nfz.max_alt_agl}m AGL • {nfz.vertices_wgs84.length} pts
              </div>
            </div>
            <button
              type="button"
              className="tool-btn danger"
              onClick={() => onDeleteNfz(nfz.id)}
              title="Delete No-Fly Zone"
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))
      )}
    </aside>
  );
}
