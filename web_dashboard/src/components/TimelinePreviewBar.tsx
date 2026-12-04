import { Camera, Compass, Eye, Pause, Play, RotateCcw } from 'lucide-react';
import type { CameraMode } from '../types/mission';
import type { PreviewSample } from '../utils/previewEngine';

interface TimelinePreviewBarProps {
  isPlaying: boolean;
  currentTimeSec: number;
  totalDurationSec: number;
  playbackSpeed: number;
  cameraMode: CameraMode;
  sample: PreviewSample;
  onTogglePlay: () => void;
  onReset: () => void;
  onSeek: (timeSec: number) => void;
  onChangeSpeed: (speed: number) => void;
  onChangeCameraMode: (mode: CameraMode) => void;
}

const SPEED_OPTIONS: ReadonlyArray<number> = [1, 2, 5];

function formatTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const mins = Math.floor(clamped / 60);
  const rem = Math.floor(clamped % 60);
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function TimelinePreviewBar({
  isPlaying,
  currentTimeSec,
  totalDurationSec,
  playbackSpeed,
  cameraMode,
  sample,
  onTogglePlay,
  onReset,
  onSeek,
  onChangeSpeed,
  onChangeCameraMode,
}: TimelinePreviewBarProps) {
  return (
    <div className="timeline-bar glass-panel">
      <div className="timeline-controls">
        <button
          type="button"
          className={`tool-btn ${isPlaying ? 'active' : ''}`}
          onClick={onTogglePlay}
          disabled={totalDurationSec <= 0}
          title={isPlaying ? 'Pause Mission Preview' : 'Play Mission Preview'}
        >
          {isPlaying ? <Pause size={14} /> : <Play size={14} />}
          <span>{isPlaying ? 'Pause' : 'Preview'}</span>
        </button>

        <button
          type="button"
          className="tool-btn"
          onClick={onReset}
          disabled={totalDurationSec <= 0}
          title="Reset Timeline to Start"
        >
          <RotateCcw size={14} />
        </button>

        {SPEED_OPTIONS.map((spd) => (
          <button
            key={spd}
            type="button"
            className={`tool-btn ${playbackSpeed === spd ? 'active' : ''}`}
            onClick={() => onChangeSpeed(spd)}
          >
            {spd}x
          </button>
        ))}
      </div>

      <div className="timeline-scrubber">
        <div className="timeline-meta">
          <span>
            {formatTime(currentTimeSec)} / {formatTime(totalDurationSec)}
            {sample.isHovering ? ' • HOVER' : ''}
          </span>
          <span>
            WP {sample.activeWaypointIndex >= 0 ? `#${sample.activeWaypointIndex + 1}` : '—'} • ALT{' '}
            {sample.positionEnu.z.toFixed(1)}m • HDG {sample.headingDeg.toFixed(0)}° • GIMBAL{' '}
            {sample.gimbalPitchDeg.toFixed(0)}°
          </span>
        </div>
        <input
          type="range"
          className="field-range"
          min={0}
          max={Math.max(0.1, totalDurationSec)}
          step={0.1}
          value={Math.min(currentTimeSec, totalDurationSec)}
          disabled={totalDurationSec <= 0}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="Mission Preview Timeline"
        />
      </div>

      <div className="camera-selector">
        <button
          type="button"
          className={`tool-btn ${cameraMode === 'FREE_3D' ? 'active' : ''}`}
          onClick={() => onChangeCameraMode('FREE_3D')}
          title="Free 3D Orbit Camera"
        >
          <Compass size={14} />
          <span>Free 3D</span>
        </button>
        <button
          type="button"
          className={`tool-btn ${cameraMode === 'CHASE_DRONE' ? 'active' : ''}`}
          onClick={() => onChangeCameraMode('CHASE_DRONE')}
          title="Chase Drone Camera"
        >
          <Eye size={14} />
          <span>Chase</span>
        </button>
        <button
          type="button"
          className={`tool-btn ${cameraMode === 'GIMBAL_POV' ? 'active' : ''}`}
          onClick={() => onChangeCameraMode('GIMBAL_POV')}
          title="First-Person Gimbal POV"
        >
          <Camera size={14} />
          <span>Gimbal POV</span>
        </button>
      </div>
    </div>
  );
}
