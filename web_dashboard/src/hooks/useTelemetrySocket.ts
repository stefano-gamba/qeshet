import { useEffect, useRef, useState } from 'react';
import { WS_TELEMETRY_URL } from '../services/agentApi';
import type { TelemetryFrame } from '../types/mission';

export interface TelemetrySocketState {
  telemetry: TelemetryFrame | null;
  wsConnected: boolean;
}

const RECONNECT_DELAY_MS = 2000;

export function useTelemetrySocket(
  url: string = WS_TELEMETRY_URL
): TelemetrySocketState {
  const [telemetry, setTelemetry] = useState<TelemetryFrame | null>(null);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const reconnectTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    let socket: WebSocket | null = null;

    const connect = () => {
      if (!active) {
        return;
      }
      try {
        socket = new WebSocket(url);
      } catch {
        setWsConnected(false);
        reconnectTimerRef.current = window.setTimeout(connect, RECONNECT_DELAY_MS);
        return;
      }

      socket.onopen = () => {
        if (!active) {
          return;
        }
        setWsConnected(true);
      };

      socket.onmessage = (event: MessageEvent<string>) => {
        if (!active) {
          return;
        }
        try {
          const parsed = JSON.parse(event.data) as TelemetryFrame;
          if (
            typeof parsed.timestamp_sec === 'number' &&
            typeof parsed.flight_state === 'string'
          ) {
            setTelemetry(parsed);
          }
        } catch {
          // Ignore malformed frame
        }
      };

      socket.onerror = () => {
        socket?.close();
      };

      socket.onclose = () => {
        if (!active) {
          return;
        }
        setWsConnected(false);
        reconnectTimerRef.current = window.setTimeout(connect, RECONNECT_DELAY_MS);
      };
    };

    connect();

    return () => {
      active = false;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (socket !== null) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        socket.close();
      }
    };
  }, [url]);

  return { telemetry, wsConnected };
}
