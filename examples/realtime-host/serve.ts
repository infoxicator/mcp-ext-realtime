/**
 * Dual-origin server for the MCP Realtime Host Playground (modeled on ext-apps/examples/basic-host/serve.ts):
 * - Host server (port 8080): serves host UI + API endpoints (server list, GPT-6.3 Astra WebRTC proxy, Gemini proxy)
 * - Sandbox server (port 8081): serves sandbox.html with tamper-proof HTTP CSP header enforcing `connect-src 'none'`
 */

import { DEFAULT_DEMO_SERVERS } from "@mcp-realtime/ext-channels/protocol";
import type { McpUiResourceCsp } from "@modelcontextprotocol/ext-apps";
import cors from "cors";
import express from "express";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const HOST_PORT = parseInt(process.env.HOST_PORT || "8080", 10);
const SANDBOX_PORT = parseInt(process.env.SANDBOX_PORT || "8081", 10);
const DIRECTORY = join(__dirname, "dist");

const SERVERS: string[] = process.env.SERVERS
  ? JSON.parse(process.env.SERVERS)
  : DEFAULT_DEMO_SERVERS.map((s) => s.url);

// ============ Host Server (port 8080) ============
const hostApp = express();
hostApp.use(cors());
hostApp.use(express.json({ limit: "10mb" }));

// Never serve sandbox.html from the Host origin
hostApp.use((req, res, next) => {
  if (req.path === "/sandbox.html") {
    res.status(404).send("Sandbox is served on a separate origin (port " + SANDBOX_PORT + ")");
    return;
  }
  next();
});

hostApp.get("/api/servers", (_req, res) => {
  res.json({
    servers: SERVERS,
    sandboxOrigin: `http://localhost:${SANDBOX_PORT}`,
    defaults: DEFAULT_DEMO_SERVERS,
  });
});

hostApp.get("/api/providers", (_req, res) => {
  res.json({
    openaiConfigured: Boolean(process.env.OPENAI_API_KEY),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
  });
});

/**
 * Secure backend proxy for GPT-6.3 Astra / OpenAI Realtime WebRTC sessions.
 * Keeps OPENAI_API_KEY off the browser and out of any MCP server or iframe.
 */
hostApp.post("/api/v1/live/sessions", async (req, res) => {
  const apiKey = (req.body?.apiKey as string | undefined) || process.env.OPENAI_API_KEY;
  const sdp = req.body?.sdp as string | undefined;
  const model = (req.body?.model as string | undefined) || "gpt-6.3-astra";

  if (!apiKey) {
    res.status(400).json({
      error: "OPENAI_API_KEY is not configured. Set OPENAI_API_KEY in env or provide one in the Model panel.",
    });
    return;
  }
  if (!sdp) {
    res.status(400).json({ error: "Missing SDP offer" });
    return;
  }

  try {
    const upstream = await fetch("https://api.openai.com/v1/live/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        transport: { type: "webrtc", sdp },
      }),
    });

    const text = await upstream.text();
    if (!upstream.ok) {
      res.status(upstream.status).json({
        error: `OpenAI Live API error (${upstream.status}): ${text}`,
      });
      return;
    }

    try {
      res.json(JSON.parse(text));
    } catch {
      res.json({ sdp: text });
    }
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

/**
 * Secure backend proxy for Gemini multimodal frame reasoning (1fps frame + prompt).
 */
hostApp.post("/api/gemini/describe", async (req, res) => {
  const apiKey = (req.body?.apiKey as string | undefined) || process.env.GEMINI_API_KEY;
  const imageBase64 = req.body?.imageBase64 as string | undefined;
  const prompt =
    (req.body?.prompt as string | undefined) ||
    "Describe concisely what you see in this live security camera frame, noting any people, movement, text, or anomalies.";
  const model = (req.body?.model as string | undefined) || "gemini-2.5-flash";

  if (!apiKey) {
    res.status(400).json({
      error: "GEMINI_API_KEY is not configured. Set GEMINI_API_KEY in env or provide one in the Model panel.",
    });
    return;
  }
  if (!imageBase64) {
    res.status(400).json({ error: "Missing imageBase64 frame payload" });
    return;
  }

  try {
    const { GoogleGenAI } = await import("@google/genai");
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType: "image/jpeg",
                data: imageBase64,
              },
            },
          ],
        },
      ],
    });
    res.json({ text: response.text ?? "(No text returned)" });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

hostApp.use(express.static(DIRECTORY, { dotfiles: "allow" }));

hostApp.get("/", (_req, res) => {
  res.redirect("/index.html");
});

// ============ Sandbox Server (port 8081) ============
const sandboxApp = express();
sandboxApp.use(cors());

function sanitizeCspDomains(domains?: string[]): string[] {
  if (!domains) return [];
  return domains.filter((d) => typeof d === "string" && !/[;\r\n'" ]/.test(d));
}

/**
 * Builds a strict CSP header for sandboxed MCP Apps.
 * Crucially, `connect-src` defaults to `'none'` so sandboxed iframes CANNOT open
 * direct fetch/XHR/WebSocket/WebRTC connections — all live data MUST come through
 * the Host-owned channel via AppBridge.
 */
function buildStrictCspHeader(csp?: McpUiResourceCsp): string {
  const resourceDomains = sanitizeCspDomains(csp?.resourceDomains).join(" ");
  const connectDomains = sanitizeCspDomains(csp?.connectDomains).join(" ");
  const frameDomains = sanitizeCspDomains(csp?.frameDomains).join(" ") || null;
  const baseUriDomains = sanitizeCspDomains(csp?.baseUriDomains).join(" ") || null;

  const directives = [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' blob: data: ${resourceDomains}`.trim(),
    `style-src 'unsafe-inline' blob: data: ${resourceDomains}`.trim(),
    `img-src data: blob: ${resourceDomains}`.trim(),
    `font-src data: blob: ${resourceDomains}`.trim(),
    `media-src data: blob: ${resourceDomains}`.trim(),
    connectDomains ? `connect-src ${connectDomains}` : "connect-src 'none'",
    `worker-src blob: ${resourceDomains}`.trim(),
    frameDomains ? `frame-src ${frameDomains}` : "frame-src 'none'",
    "object-src 'none'",
    baseUriDomains ? `base-uri ${baseUriDomains}` : "base-uri 'none'",
  ];

  return directives.join("; ");
}

sandboxApp.get(["/", "/sandbox.html"], (req, res) => {
  let cspConfig: McpUiResourceCsp | undefined;
  if (typeof req.query.csp === "string") {
    try {
      cspConfig = JSON.parse(req.query.csp);
    } catch (e) {
      console.warn("[Sandbox] Invalid CSP query param:", e);
    }
  }

  const cspHeader = buildStrictCspHeader(cspConfig);
  res.setHeader("Content-Security-Policy", cspHeader);
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");

  res.sendFile(join(DIRECTORY, "sandbox.html"), { dotfiles: "allow" });
});

sandboxApp.use((_req, res) => {
  res.status(404).send("Only sandbox.html is served on this origin");
});

hostApp.listen(HOST_PORT, (err) => {
  if (err) {
    console.error("Failed to start Host server:", err);
    process.exit(1);
  }
  console.log(`Host server:    http://localhost:${HOST_PORT}`);
});

sandboxApp.listen(SANDBOX_PORT, (err) => {
  if (err) {
    console.error("Failed to start Sandbox server:", err);
    process.exit(1);
  }
  console.log(`Sandbox server: http://localhost:${SANDBOX_PORT} (connect-src 'none')`);
});
