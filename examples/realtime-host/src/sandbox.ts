/**
 * Double-iframe sandbox proxy (modeled on ext-apps/examples/basic-host/src/sandbox.ts).
 * Runs on http://localhost:8081 with HTTP CSP `connect-src 'none'`.
 *
 * Relays both:
 * 1. Official `@modelcontextprotocol/ext-apps` AppBridge JSON-RPC messages
 * 2. `@mcp-realtime/ext-realtime` bridge messages — including zero-copy Transferable `ImageBitmap`
 *    video frames from Host-owned WebRTC streams into the locked-down inner MCP App iframe.
 */

import { isRealtimeBridgeMessage } from "@mcp-realtime/ext-realtime/protocol";
import {
  buildAllowAttribute,
  type McpUiSandboxProxyReadyNotification,
  type McpUiSandboxResourceReadyNotification,
} from "@modelcontextprotocol/ext-apps/app-bridge";

const ALLOWED_REFERRER_PATTERN = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/;

if (window.self === window.top) {
  throw new Error("sandbox.html must only be loaded inside an iframe");
}

if (!document.referrer) {
  throw new Error("Missing referrer");
}
if (!ALLOWED_REFERRER_PATTERN.test(document.referrer)) {
  throw new Error(`Disallowed host referrer: ${document.referrer}`);
}

const EXPECTED_HOST_ORIGIN = new URL(document.referrer).origin;
const OWN_ORIGIN = new URL(window.location.href).origin;

const inner = document.createElement("iframe");
inner.style.width = "100%";
inner.style.height = "100%";
inner.style.border = "none";
inner.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
document.body.appendChild(inner);

const RESOURCE_READY_NOTIFICATION: McpUiSandboxResourceReadyNotification["method"] =
  "ui/notifications/sandbox-resource-ready";
const PROXY_READY_NOTIFICATION: McpUiSandboxProxyReadyNotification["method"] =
  "ui/notifications/sandbox-proxy-ready";

window.addEventListener("message", (event) => {
  if (event.source === window.parent) {
    if (event.origin !== EXPECTED_HOST_ORIGIN) {
      console.error("[Sandbox] Rejecting parent message from unexpected origin:", event.origin);
      return;
    }

    if (event.data && event.data.method === RESOURCE_READY_NOTIFICATION) {
      const { html, sandbox, permissions } = event.data.params;
      if (typeof sandbox === "string") {
        inner.setAttribute("sandbox", sandbox);
      }
      const allowAttribute = buildAllowAttribute(permissions);
      if (allowAttribute) {
        inner.setAttribute("allow", allowAttribute);
      }
      if (typeof html === "string") {
        const doc = inner.contentDocument || inner.contentWindow?.document;
        if (doc) {
          doc.open();
          doc.write(html);
          doc.close();
        } else {
          inner.srcdoc = html;
        }
      }
      return;
    }

    if (inner.contentWindow) {
      // Preserve zero-copy transfer for WebRTC video ImageBitmap frames
      if (
        isRealtimeBridgeMessage(event.data) &&
        event.data.type === "realtime/video-frame" &&
        typeof ImageBitmap !== "undefined" &&
        event.data.frame instanceof ImageBitmap
      ) {
        inner.contentWindow.postMessage(event.data, "*", [event.data.frame]);
      } else {
        inner.contentWindow.postMessage(event.data, "*");
      }
    }
  } else if (event.source === inner.contentWindow) {
    if (event.origin !== OWN_ORIGIN) {
      console.error("[Sandbox] Rejecting inner message from unexpected origin:", event.origin);
      return;
    }
    window.parent.postMessage(event.data, EXPECTED_HOST_ORIGIN);
  }
});

window.parent.postMessage(
  {
    jsonrpc: "2.0",
    method: PROXY_READY_NOTIFICATION,
    params: {},
  },
  EXPECTED_HOST_ORIGIN,
);
