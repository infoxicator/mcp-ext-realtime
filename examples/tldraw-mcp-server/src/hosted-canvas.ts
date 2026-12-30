/** The address of the hosted canvas page, reduced to its origin. HTTP only works on this computer. */
export function canvasOrigin(address: string): string {
  const { protocol, hostname, origin } = new URL(address);
  if (protocol !== "https:" && !(protocol === "http:" && ["localhost", "127.0.0.1"].includes(hostname))) {
    throw new Error(`TLDRAW_CANVAS_URL must be an https address: ${address}`);
  }
  return origin;
}

/**
 * An App that shows the canvas from its own domain, in a frame, and passes the messages between it and the host.
 *
 * tldraw checks its license against the domain of the page it runs on. A host such as ChatGPT runs Apps on a domain
 * of its own, which the license does not cover. The canvas page itself is the same build as the App without this.
 */
export function hostedCanvasApp(origin: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Live tldraw canvas</title>
<style>
html, body { margin: 0; background: #11141b; color: #edf0f6; font: 14px/1.5 system-ui, sans-serif; }
iframe { display: block; width: 100%; height: 100dvh; min-height: 300px; border: 0; }
p { margin: 0; padding: 16px; }
</style>
</head>
<body>
<p id="problem" role="alert" hidden></p>
<script>
const origin = ${JSON.stringify(origin)};
const canvas = document.createElement("iframe");
canvas.title = "Live tldraw canvas";
canvas.allow = "clipboard-read; clipboard-write";
const problem = document.querySelector("#problem");
let started = false;

window.addEventListener("message", ({ data, source, origin: from }) => {
  if (!data || typeof data !== "object" || (data.jsonrpc !== "2.0" && data.__mcpRealtime !== true)) return;
  if (source === canvas.contentWindow) {
    if (from !== origin) return;
    window.parent.postMessage(data, "*");
    if (data.method === "ui/initialize") {
      // The canvas listens now. The host may only know this frame, so this frame asks for the live connection.
      started = true;
      problem.hidden = true;
      window.parent.postMessage({ __mcpRealtime: true, type: "realtime/ready" }, "*");
    }
  } else if (source === window.parent || source === window.top) {
    // The canvas draws by itself, so it does not need the source's video.
    if (data.type === "realtime/video-frame") return data.frame.close();
    canvas.contentWindow.postMessage(data, origin);
  }
});

setTimeout(() => {
  if (started) return;
  problem.textContent = "The canvas did not load from " + origin + ". Check that this address works and that this host allows it in a frame.";
  problem.hidden = false;
}, 15000);
canvas.src = origin + "/";
document.body.append(canvas);
</script>
</body>
</html>
`;
}
