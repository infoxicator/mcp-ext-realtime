import { useCallback, useEffect, useRef, useState } from "react";
import {
  RealtimeAppClient,
  type RealtimeAppInfo,
  type RealtimeVideoFrame,
  type CspExfilTestResult,
} from "./app-bridge.js";
import type { RealtimeConnectionState } from "./protocol.js";

export interface UseRealtimeAppOptions {
  onData?: (
    payload: unknown,
    meta: { sender: "server" | "model" | "host"; timestamp: number; isBinary?: boolean },
  ) => void;
  onVideoFrame?: (frame: RealtimeVideoFrame) => void;
}

export interface UseRealtimeAppReturn {
  attached: RealtimeAppInfo | null;
  state: RealtimeConnectionState;
  error?: string;
  send: (payload: unknown) => void;
  runCspExfilTest: () => Promise<CspExfilTestResult>;
  lastCspTest: CspExfilTestResult | null;
}

/**
 * React hook for sandboxed MCP Apps (`SEP-1865`) to consume a Host-Owned Realtime Connection
 * over `AppBridge` while maintaining `connect-src 'none'`.
 */
export function useRealtimeApp(options: UseRealtimeAppOptions = {}): UseRealtimeAppReturn {
  const clientRef = useRef<RealtimeAppClient | null>(null);
  const onDataRef = useRef(options.onData);
  const onVideoFrameRef = useRef(options.onVideoFrame);
  onDataRef.current = options.onData;
  onVideoFrameRef.current = options.onVideoFrame;

  const [attached, setAttached] = useState<RealtimeAppInfo | null>(null);
  const [state, setState] = useState<RealtimeConnectionState>("idle");
  const [error, setError] = useState<string | undefined>(undefined);
  const [lastCspTest, setLastCspTest] = useState<CspExfilTestResult | null>(null);

  useEffect(() => {
    const client = new RealtimeAppClient();
    clientRef.current = client;

    const u1 = client.onAttach((info) => setAttached(info));
    const u2 = client.onStateChange((nextState, nextError) => {
      setState(nextState);
      setError(nextError);
    });
    const u3 = client.onData((payload, meta) => {
      onDataRef.current?.(payload, meta);
    });
    const u4 = client.onVideoFrame((frame) => {
      if (onVideoFrameRef.current) {
        onVideoFrameRef.current(frame);
      } else {
        frame.frame.close();
      }
    });

    return () => {
      u1();
      u2();
      u3();
      u4();
      client.dispose();
      clientRef.current = null;
    };
  }, []);

  const send = useCallback((payload: unknown) => {
    clientRef.current?.send(payload);
  }, []);

  const runCspExfilTest = useCallback(async () => {
    const res = (await clientRef.current?.runCspExfilTest()) ?? {
      blocked: false,
      fetchBlocked: false,
      wsBlocked: false,
      detail: "Source client not ready",
    };
    setLastCspTest(res);
    return res;
  }, []);

  return {
    attached,
    state,
    error,
    send,
    runCspExfilTest,
    lastCspTest,
  };
}
