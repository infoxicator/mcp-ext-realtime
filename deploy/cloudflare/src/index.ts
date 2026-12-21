import { Container, getContainer } from "@cloudflare/containers";

export interface Env {
  NASA_CONTAINER: DurableObjectNamespace<NasaVideoContainer>;
  TOKYO_CONTAINER: DurableObjectNamespace<TokyoTrafficContainer>;
  WATERING_HOLE_CONTAINER: DurableObjectNamespace<WateringHoleContainer>;
  CF_TURN_KEY_ID?: string;
  CF_TURN_API_TOKEN?: string;
  WEBRTC_ICE_SERVERS?: string;
  WEBRTC_FORCE_TURN_TCP?: string;
  WEBRTC_ICE_TRANSPORT_POLICY?: string;
  MCP_BEARER_TOKEN?: string;
  MCP_LEGACY_MODE?: string;
  NASA_STREAM_URL?: string;
  TOKYO_STREAM_URL?: string;
  WATERING_HOLE_STREAM_URL?: string;
}

function buildCommonEnv(env: Env, serverDir: string, extra: Record<string, string | undefined> = {}): Record<string, string> {
  const vars: Record<string, string> = {
    NODE_ENV: "production",
    PORT: "8080",
    SERVER_DIR: serverDir,
    WEBRTC_USE_STUN: "1",
    WEBRTC_FORCE_TURN_TCP: env.WEBRTC_FORCE_TURN_TCP || "1",
  };
  const optional: Record<string, string | undefined> = {
    CF_TURN_KEY_ID: env.CF_TURN_KEY_ID,
    CF_TURN_API_TOKEN: env.CF_TURN_API_TOKEN,
    WEBRTC_ICE_SERVERS: env.WEBRTC_ICE_SERVERS,
    WEBRTC_ICE_TRANSPORT_POLICY: env.WEBRTC_ICE_TRANSPORT_POLICY,
    MCP_BEARER_TOKEN: env.MCP_BEARER_TOKEN,
    MCP_LEGACY_MODE: env.MCP_LEGACY_MODE,
    ...extra,
  };
  for (const [k, v] of Object.entries(optional)) {
    if (v) vars[k] = v;
  }
  return vars;
}

type ContainerCtx = ConstructorParameters<typeof Container<Env>>[0];

export class NasaVideoContainer extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = "15m";
  enableInternet = true;

  constructor(ctx: ContainerCtx, env: Env) {
    super(ctx, env);
    this.envVars = buildCommonEnv(env, "nasa-video-server", {
      NASA_STREAM_URL: env.NASA_STREAM_URL,
    });
  }
}

export class TokyoTrafficContainer extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = "15m";
  enableInternet = true;

  constructor(ctx: ContainerCtx, env: Env) {
    super(ctx, env);
    this.envVars = buildCommonEnv(env, "tokyo-traffic-server", {
      TOKYO_STREAM_URL: env.TOKYO_STREAM_URL,
    });
  }
}

export class WateringHoleContainer extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = "15m";
  enableInternet = true;

  constructor(ctx: ContainerCtx, env: Env) {
    super(ctx, env);
    this.envVars = buildCommonEnv(env, "watering-hole-server", {
      WATERING_HOLE_STREAM_URL: env.WATERING_HOLE_STREAM_URL,
    });
  }
}

function forwardToPrefix(request: Request, prefix: string): Request {
  const url = new URL(request.url);
  const strippedPath = url.pathname.slice(prefix.length) || "/";
  url.pathname = strippedPath;
  const headers = new Headers(request.headers);
  headers.set("x-forwarded-proto", "https");
  headers.set("x-forwarded-host", url.host);
  return new Request(url.toString(), {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    redirect: "manual",
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/" || pathname === "/health") {
      const origin = url.origin;
      return Response.json(
        {
          ok: true,
          platform: "cloudflare-containers",
          protocol: "2026-07-28",
          stateless: true,
          turnConfigured: Boolean(env.CF_TURN_KEY_ID && env.CF_TURN_API_TOKEN) || Boolean(env.WEBRTC_ICE_SERVERS),
          servers: [
            { id: "nasa-video-server", mcpUrl: `${origin}/nasa/mcp`, healthUrl: `${origin}/nasa/health` },
            { id: "tokyo-traffic-server", mcpUrl: `${origin}/tokyo/mcp`, healthUrl: `${origin}/tokyo/health` },
            { id: "watering-hole-server", mcpUrl: `${origin}/watering-hole/mcp`, healthUrl: `${origin}/watering-hole/health` },
          ],
        },
        {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Content-Type": "application/json",
          },
        },
      );
    }

    if (pathname === "/nasa" || pathname.startsWith("/nasa/")) {
      const container = getContainer(env.NASA_CONTAINER, "primary");
      return container.fetch(forwardToPrefix(request, "/nasa"));
    }

    if (pathname === "/tokyo" || pathname.startsWith("/tokyo/")) {
      const container = getContainer(env.TOKYO_CONTAINER, "primary");
      return container.fetch(forwardToPrefix(request, "/tokyo"));
    }

    if (pathname === "/watering-hole" || pathname.startsWith("/watering-hole/")) {
      const container = getContainer(env.WATERING_HOLE_CONTAINER, "primary");
      return container.fetch(forwardToPrefix(request, "/watering-hole"));
    }

    return new Response("Not Found. Use /nasa/mcp, /tokyo/mcp, or /watering-hole/mcp.", { status: 404 });
  },
};
