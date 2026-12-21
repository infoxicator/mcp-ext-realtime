import { IceServerSchema, type IceServer } from "./protocol.js";

// Remote WebRTC ICE / STUN / TURN configuration

export interface ServerWebRtcConfig {
  /** ICE servers passed to server-side `werift` `RTCPeerConnection`. */
  iceServers: Array<{ urls: string; username?: string; credential?: string }>;
  /** ICE servers advertised to browser/CLI clients in `realtime/list`. */
  clientIceServers?: IceServer[];
  /** Optional ICE transport policy (`"all"` or `"relay"`). */
  iceTransportPolicy?: "all" | "relay";
  /** Optional UDP port range `[min, max]` for containerized/firewalled deployments. */
  icePortRange?: [number, number];
  /** Optional static public IP(s) for 1:1 NAT environments (e.g. Fly.io / VPS). */
  iceAdditionalHostAddresses?: string[];
  /** Force TURN over TCP (for platforms that block raw UDP). */
  forceTurnTCP?: boolean;
}

function parseIceServersEnv(raw?: string): IceServer[] | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = IceServerSchema.array().parse(JSON.parse(trimmed));
    return parsed.length > 0 ? parsed : undefined;
  } catch (err) {
    console.warn("[ext-realtime] Ignoring invalid WEBRTC_ICE_SERVERS JSON:", (err as Error).message);
    return undefined;
  }
}

function parsePortRangeEnv(raw?: string): [number, number] | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const match = trimmed.match(/^(\d+)\s*[-:]\s*(\d+)$/);
  if (!match) return undefined;
  const min = Number(match[1]);
  const max = Number(match[2]);
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1024 || max > 65535 || min >= max) {
    return undefined;
  }
  return [min, max];
}

/** werift takes one URL per entry and no `turns:` or `?transport=`. */
export function toWeriftIceServers(servers: IceServer[]): Array<{ urls: string; username?: string; credential?: string }> {
  const flat: Array<{ urls: string; username?: string; credential?: string }> = [];
  for (const entry of servers) {
    const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    for (const rawUrl of urls) {
      // werift parses `stun:host:port` and `turn:host:port` (not `turns:` or `?transport=...`).
      if (rawUrl.startsWith("turns:")) continue;
      const cleanUrl = rawUrl.split("?")[0];
      if (!cleanUrl.startsWith("stun:") && !cleanUrl.startsWith("turn:")) continue;
      flat.push({
        urls: cleanUrl,
        ...(entry.username ? { username: entry.username } : {}),
        ...(entry.credential ? { credential: entry.credential } : {}),
      });
    }
  }
  return flat;
}

let cachedCloudflareTurn: { iceServers: IceServer[]; expiresAt: number } | undefined;
let pendingCloudflareTurn: Promise<IceServer[] | undefined> | undefined;

async function fetchCloudflareTurnIceServers(): Promise<IceServer[] | undefined> {
  const keyId = process.env.CF_TURN_KEY_ID?.trim();
  const apiToken = process.env.CF_TURN_API_TOKEN?.trim();
  if (!keyId || !apiToken) return undefined;

  if (cachedCloudflareTurn && Date.now() < cachedCloudflareTurn.expiresAt) {
    return cachedCloudflareTurn.iceServers;
  }
  if (pendingCloudflareTurn) return pendingCloudflareTurn;

  pendingCloudflareTurn = (async () => {
    try {
      const ttl = 86_400; // 24 hours
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ttl }),
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!res.ok) {
        throw new Error(`Cloudflare TURN API returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as { iceServers?: unknown };
      const rawList = Array.isArray(data.iceServers) ? data.iceServers : data.iceServers ? [data.iceServers] : [];
      const parsed = IceServerSchema.array().parse(rawList);
      if (parsed.length > 0) {
        cachedCloudflareTurn = {
          iceServers: parsed,
          expiresAt: Date.now() + 12 * 3600_000, // Refresh well before 24h TTL
        };
        return parsed;
      }
      return undefined;
    } catch (err) {
      console.error("[ext-realtime] Cloudflare TURN credential generation failed:", (err as Error).message);
      return cachedCloudflareTurn?.iceServers;
    } finally {
      pendingCloudflareTurn = undefined;
    }
  })();

  return pendingCloudflareTurn;
}

/**
 * Resolves server-side and client-side WebRTC ICE/STUN/TURN settings from environment variables.
 * - Localhost default: empty `iceServers` for zero-latency offline development.
 * - Remote deployment (`PUBLIC_URL`, `FLY_APP_NAME`, `CF_TURN_KEY_ID`, `WEBRTC_PUBLIC_IP`,
 *   `WEBRTC_ICE_SERVERS`, or `WEBRTC_USE_STUN=1`): enables STUN/TURN, optional UDP port range,
 *   and public IP advertisement.
 */
export function getServerWebRtcConfig(dynamicIceServers?: IceServer[]): ServerWebRtcConfig {
  const configured = dynamicIceServers ?? parseIceServersEnv(process.env.WEBRTC_ICE_SERVERS);
  const clientConfigured = parseIceServersEnv(process.env.WEBRTC_CLIENT_ICE_SERVERS);
  const isRemote = Boolean(
    configured ||
    process.env.PUBLIC_URL?.trim() ||
    process.env.FLY_APP_NAME?.trim() ||
    process.env.CF_TURN_KEY_ID?.trim() ||
    process.env.WEBRTC_PUBLIC_IP?.trim() ||
    process.env.WEBRTC_USE_STUN === "1" ||
    process.env.WEBRTC_USE_STUN === "true",
  );
  const effectiveServers: IceServer[] =
    configured ?? (isRemote ? [{ urls: "stun:stun.cloudflare.com:3478" }, { urls: "stun:stun.l.google.com:19302" }] : []);
  const publicIps = process.env.WEBRTC_PUBLIC_IP
    ?.split(",")
    .map((ip) => ip.trim())
    .filter(Boolean);
  const policyEnv = process.env.WEBRTC_ICE_TRANSPORT_POLICY?.trim();
  const iceTransportPolicy = policyEnv === "relay" ? "relay" : policyEnv === "all" ? "all" : undefined;

  return {
    iceServers: toWeriftIceServers(effectiveServers),
    clientIceServers: clientConfigured ?? (effectiveServers.length > 0 ? effectiveServers : undefined),
    iceTransportPolicy,
    icePortRange: parsePortRangeEnv(process.env.WEBRTC_ICE_PORT_RANGE),
    iceAdditionalHostAddresses: publicIps && publicIps.length > 0 ? publicIps : undefined,
    forceTurnTCP: process.env.WEBRTC_FORCE_TURN_TCP === "1" || process.env.WEBRTC_FORCE_TURN_TCP === "true",
  };
}

/**
 * Async version of `getServerWebRtcConfig()` that also mints short-lived Cloudflare Realtime TURN
 * credentials automatically when `CF_TURN_KEY_ID` and `CF_TURN_API_TOKEN` are configured.
 */
export async function resolveServerWebRtcConfig(): Promise<ServerWebRtcConfig> {
  const cfTurn = await fetchCloudflareTurnIceServers();
  return getServerWebRtcConfig(cfTurn);
}

/**
 * Strips private `typ host` ICE candidates when TURN relay is active and public (`srflx`/`relay`)
 * candidates are present. Prevents `werift`'s `TurnProtocol` from getting poisoned by `403 Forbidden`
 * errors when Cloudflare/coturn TURN servers reject `CreatePermission`/`ChannelBind` for RFC1918
 * or container-private IPs (e.g. `10.0.0.1`, `192.168.x.x`, `fd00::`, `.local`).
 */
export function sanitizeSdpForRemoteTurn(sdp: string, hasTurn: boolean): string {
  if (!hasTurn) return sdp;
  const lines = sdp.split(/\r?\n/);
  const hasPublicCandidate = lines.some(
    (line) => /^a=candidate:/.test(line) && /\styp (?:srflx|relay|prflx)\b/.test(line),
  );
  if (!hasPublicCandidate) return sdp;
  return lines.filter((line) => !/^a=candidate:.*\styp host\b/.test(line)).join("\r\n");
}

/**
 * Waits briefly for `werift` ICE gathering to finish when remote STUN/TURN servers are configured,
 * ensuring the returned SDP answer includes `srflx` / `relay` candidates for NAT traversal.
 */
export async function waitForWeriftIceGathering(
  peer: {
    iceGatheringState?: string;
    iceGatheringStateChange?: { subscribe: (cb: (state: string) => void) => { unSubscribe: () => void } };
  },
  timeoutMs = 1500,
): Promise<void> {
  if (peer.iceGatheringState === "complete" || !peer.iceGatheringStateChange) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    let sub: { unSubscribe: () => void } | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sub?.unSubscribe(); } catch {}
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    sub = peer.iceGatheringStateChange!.subscribe((state) => {
      if (state === "complete") finish();
    });
    if (peer.iceGatheringState === "complete") finish();
  });
}
