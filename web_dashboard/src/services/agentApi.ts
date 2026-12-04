import type {
  GeoPoint3D,
  MissionPlan,
  NoFlyZone,
  ReferenceOrigin,
} from '../types/mission';

export type LlmMode = 'deterministic' | 'gemini' | 'openai' | 'ollama';
export type PrimitiveType = 'orbit' | 'grid' | 'corridor';
export type RuntimeCommandType = 'PAUSE' | 'RESUME' | 'ABORT' | 'RTL';

export interface HealthResponse {
  status: string;
  llm_mode: LlmMode;
  ros_connected: boolean;
}

export interface OrbitPrimitiveParams {
  poi?: GeoPoint3D;
  center_wgs84?: GeoPoint3D;
  radius_m: number;
  alt_agl: number;
  end_alt_agl?: number;
  num_waypoints: number;
  speed_mps: number;
  clockwise?: boolean;
  name?: string;
}

export interface GridPrimitiveParams {
  polygon_wgs84?: Array<{ lat: number; lon: number }>;
  alt_agl: number;
  spacing_m: number;
  angle_deg: number;
  speed_mps: number;
  gimbal_pitch_deg: number;
  name?: string;
}

export interface CorridorPrimitiveParams {
  path_wgs84?: Array<{ lat: number; lon: number }>;
  alt_agl: number;
  width_m: number;
  speed_mps: number;
  gimbal_pitch_deg: number;
  name?: string;
}

export type PrimitiveParams =
  | OrbitPrimitiveParams
  | GridPrimitiveParams
  | CorridorPrimitiveParams;

export interface PlanPrimitiveRequest {
  primitive_type: PrimitiveType;
  origin: ReferenceOrigin;
  no_fly_zones: NoFlyZone[];
  params: PrimitiveParams;
}

export interface PlanChatRequest {
  prompt: string;
  origin: ReferenceOrigin;
  poi: GeoPoint3D | null;
  polygon_wgs84: Array<{ lat: number; lon: number }>;
  no_fly_zones: NoFlyZone[];
  current_mission: MissionPlan | null;
}

export interface PlanChatResponse {
  assistant_reply: string;
  mission: MissionPlan;
  used_tools: string[];
  mode: string;
}

export interface MissionExecuteResponse {
  status: string;
  command: string;
  mission_id: string;
}

export interface MissionCommandResponse {
  status: string;
  command: RuntimeCommandType;
}

export const API_BASE_URL: string =
  import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8000';

export const WS_TELEMETRY_URL: string =
  import.meta.env.VITE_WS_URL ?? 'ws://localhost:8000/ws/telemetry';

interface ErrorPayload {
  detail?: string;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let detail = `HTTP ${response.status} ${response.statusText}`;
    try {
      const payload = (await response.json()) as ErrorPayload;
      if (typeof payload.detail === 'string' && payload.detail.length > 0) {
        detail = payload.detail;
      }
    } catch {
      // Ignore non-JSON error body
    }
    throw new Error(detail);
  }

  return (await response.json()) as T;
}

export async function getAgentHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/api/v1/health', { method: 'GET' });
}

export async function planPrimitive(
  payload: PlanPrimitiveRequest
): Promise<MissionPlan> {
  return requestJson<MissionPlan>('/api/v1/plan/primitive', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function planChat(
  payload: PlanChatRequest
): Promise<PlanChatResponse> {
  return requestJson<PlanChatResponse>('/api/v1/plan/chat', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function validateMission(
  mission: MissionPlan
): Promise<MissionPlan> {
  return requestJson<MissionPlan>('/api/v1/plan/validate', {
    method: 'POST',
    body: JSON.stringify(mission),
  });
}

export async function executeMission(
  mission: MissionPlan,
  force = false
): Promise<MissionExecuteResponse> {
  return requestJson<MissionExecuteResponse>('/api/v1/mission/execute', {
    method: 'POST',
    body: JSON.stringify({ ...mission, force }),
  });
}

export async function sendMissionCommand(
  command: RuntimeCommandType
): Promise<MissionCommandResponse> {
  return requestJson<MissionCommandResponse>('/api/v1/mission/command', {
    method: 'POST',
    body: JSON.stringify({ command }),
  });
}
