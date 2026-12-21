import { useCallback, useEffect, useRef, useState } from "react";
import {
  RealtimeAppClient,
  type CspExfilTestResult,
  type RealtimeAppInfo,
  type RealtimeAppState,
  type RealtimeVideoFrame,
} from "./app-bridge.js";
import type { EndReason } from "./protocol.js";

export interface UseRealtimeAppOptions {
  onApp?: (payload: unknown) => void;
  onBinary?: (bytes: Uint8Array) => void;
  onVideoFrame?: (frame: RealtimeVideoFrame) => void;
}

export interface UseRealtimeAppReturn {
  attached: RealtimeAppInfo | null;
  state: RealtimeAppState;
  /** Why the server ended the connection, if it said. */
  ended?: EndReason;
  sendApp: (payload: unknown) => void;
  sendBinary: (bytes: Uint8Array) => void;
  runCspExfilTest: () => Promise<CspExfilTestResult>;
  lastCspTest: CspExfilTestResult | null;
}

/** Connects a sandboxed MCP App (`SEP-1865`, `connect-src 'none'`) to the connection its host owns. */
export function useRealtimeApp(options: UseRealtimeAppOptions = {}): UseRealtimeAppReturn {
  const clientRef = useRef<RealtimeAppClient | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [attached, setAttached] = useState<RealtimeAppInfo | null>(null);
  const [{ state, ended }, setState] = useState<{ state: RealtimeAppState; ended?: EndReason }>({ state: "idle" });
  const [lastCspTest, setLastCspTest] = useState<CspExfilTestResult | null>(null);

  useEffect(() => {
    const client = new RealtimeAppClient();
    clientRef.current = client;
    client.onAttach(setAttached);
    client.onStateChange((state, ended) => setState({ state, ended }));
    client.onApp((payload) => optionsRef.current.onApp?.(payload));
    client.onBinary((bytes) => optionsRef.current.onBinary?.(bytes));
    client.onVideoFrame((frame) => {
      if (optionsRef.current.onVideoFrame) optionsRef.current.onVideoFrame(frame);
      else frame.frame.close();
    });
    return () => {
      client.dispose();
      clientRef.current = null;
    };
  }, []);

  const sendApp = useCallback((payload: unknown) => clientRef.current?.sendApp(payload), []);
  const sendBinary = useCallback((bytes: Uint8Array) => clientRef.current?.sendBinary(bytes), []);

  const runCspExfilTest = useCallback(async () => {
    const result = (await clientRef.current?.runCspExfilTest()) ?? {
      blocked: false, fetchBlocked: false, wsBlocked: false, detail: "Realtime client not ready",
    };
    setLastCspTest(result);
    return result;
  }, []);

  return { attached, state, ended, sendApp, sendBinary, runCspExfilTest, lastCspTest };
}
