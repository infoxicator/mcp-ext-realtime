#!/usr/bin/env node
/**
 * Runs every demo through the packaged extension, in Chromium: `pnpm test:chatgpt`.
 *
 * chatgpt.com is a stand-in here. It has what matters to the extension: a strict CSP, Apps two frames deep on
 * `*.web-sandbox.oaiusercontent.com`, MCP Apps messages, a message box, and a Voice call with an empty video line, which this
 * page answers itself. So a pass says nothing about changes in the real ChatGPT.
 *
 *   --shots <folder>   saves a picture of each App and of what Voice received
 *   GATEWAY_URL        uses demos that already run, such as http://localhost:3120/mcp
 *   ONLY=car_open      opens one demo, or several with commas. ONLY=panel checks the panel's controls
 *   WRITTEN=1          writes every App into its frame with `document.write`. Otherwise every second one
 *   DEBUG=1            prints the browser's errors; HEADED=1 shows the browser
 *
 * Three browsers share the work and one set of demos. Checks that use the same demo are in the same browser.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { postMcpJsonRpc } from "./mcp-http.js";

const extension = path.dirname(fileURLToPath(import.meta.url));
const shots = process.argv.includes("--shots") ? path.resolve(process.argv[process.argv.indexOf("--shots") + 1]) : undefined;
if (shots) mkdirSync(shots, { recursive: true });
const PORT = 13_120;
const gateway = process.env.GATEWAY_URL ?? `http://localhost:${PORT}/mcp`;

let nextId = 1;
const mcp = async (method, params, url = gateway) => (await postMcpJsonRpc(url, { jsonrpc: "2.0", id: nextId++, method, params }, { timeoutMs: 60_000 })).result;
const callTool = (name, args = {}, url) => mcp("tools/call", { name, arguments: args }, url);
/** A server that an App brings itself, and that the gateway does not have. */
const ownServer = `http://localhost:${PORT + 2}/mcp`;
async function act(name, args) {
  const result = await callTool(name, args);
  assert.ok(!result.isError, `${name}: ${JSON.stringify(result.content)}`);
  return result;
}

async function until(what, check, timeoutMs = 12_000) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${what}. Last: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ===========================================================================
// The stand-in for ChatGPT
// ===========================================================================

const CHATGPT = `<!doctype html><meta charset="utf-8"><title>Stand-in</title>
<style>body{font:15px system-ui;margin:0 0 0 24px;width:820px}iframe.app{width:800px;height:640px;border:1px solid #ccc;display:block;margin:12px 0}
#prompt-textarea{border:1px solid #999;min-height:40px;padding:8px;white-space:pre-wrap}#voice{width:480px;height:270px;background:#000}</style>
<div id="chat"></div><form><div id="prompt-textarea" contenteditable="true"></div><button type="button" data-testid="send-button">Send</button></form><video id="voice" autoplay muted playsinline></video>
<script>
const log = window.standIn = { contexts: [], messages: [], pasted: [], sent: [], apps: [], leaks: [] };
document.querySelector("#prompt-textarea").addEventListener("paste", (event) => {
  event.preventDefault();
  event.currentTarget.append(event.clipboardData.getData("text/plain"));
  log.pasted.push({ text: event.clipboardData.getData("text/plain"), files: [...event.clipboardData.files].map(({ name, size }) => ({ name, size })) });
});
document.querySelector("[data-testid=send-button]").addEventListener("click", () => {
  const box = document.querySelector("#prompt-textarea");
  log.sent.push(box.textContent);
  box.textContent = "";
});
window.addEventListener("message", async ({ data, source }) => {
  if (data?.leaked) log.leaks.push(data.leaked);
  const app = log.apps.find(({ frame }) => frame.contentWindow === source);
  if (!app || data?.jsonrpc !== "2.0") return;
  const answer = (result) => source.postMessage({ jsonrpc: "2.0", id: data.id, result }, "*");
  if (data.method === "ui/initialize") answer({
    protocolVersion: data.params.protocolVersion, hostInfo: { name: "stand-in", version: "1" },
    hostCapabilities: { serverTools: {}, message: { text: {} }, updateModelContext: { text: {}, image: {} } },
    hostContext: { theme: "light", displayMode: "inline" },
  });
  else if (data.method === "ui/notifications/initialized") {
    source.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: app.args } }, "*");
    source.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: app.result }, "*");
  } else if (data.method === "ui/update-model-context") { log.contexts.push({ app: app.tool, ...data.params }); answer({}); }
  else if (data.method === "ui/message") { log.messages.push(data.params); answer({}); }
  else if (data.method === "tools/call") answer(await window.callTool(data.params.name, data.params.arguments));
  else if (data.id !== undefined) answer({});
});
window.openApp = (tool, result, url) => {
  const frame = Object.assign(document.createElement("iframe"), { className: "app", src: url });
  log.apps.push({ tool, args: {}, result, frame });
  document.querySelector("#chat").append(frame);
};
window.startVoice = async () => {
  const [here, there] = [new RTCPeerConnection(), new RTCPeerConnection()];
  window.voice = { here, there };
  here.onicecandidate = ({ candidate }) => there.addIceCandidate(candidate);
  there.onicecandidate = ({ candidate }) => here.addIceCandidate(candidate);
  there.ontrack = ({ track }) => {
    if (track.kind === "video") document.querySelector("#voice").srcObject = new MediaStream([track]);
    else {
      const analyser = new AudioContext().createAnalyser();
      const stream = new MediaStream([track]);
      Object.assign(new Audio(), { srcObject: stream, muted: true });
      analyser.context.createMediaStreamSource(stream).connect(analyser);
      window.voice.analyser = analyser;
    }
  };
  // Silent, so that only the source can be heard. It sends that silence: without samples, Chrome keeps the last loudness.
  const context = new AudioContext();
  const silence = new ConstantSourceNode(context, { offset: 0 });
  const output = context.createMediaStreamDestination();
  silence.connect(output);
  silence.start();
  window.voice.microphone = output.stream.getAudioTracks()[0];
  here.addTrack(window.voice.microphone);
  // ChatGPT's own voice, silent until a check lets it speak
  const speech = new GainNode(context, { gain: 0 });
  const tone = new OscillatorNode(context, { frequency: 300 });
  const said = context.createMediaStreamDestination();
  tone.connect(speech).connect(said);
  tone.start();
  window.voice.speak = (on) => { speech.gain.value = on ? 0.3 : 0; };
  there.addTrack(said.stream.getAudioTracks()[0]);
  here.ontrack = ({ track }) => { window.voice.player = Object.assign(new Audio(), { srcObject: new MediaStream([track]), muted: true }); };
  here.addTransceiver("video", { direction: "sendonly" });
  await here.setLocalDescription(await here.createOffer());
  await there.setRemoteDescription(here.localDescription);
  await there.setLocalDescription(await there.createAnswer());
  await here.setRemoteDescription(there.localDescription);
};
window.loudness = () => {
  const { analyser } = window.voice;
  const samples = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(samples);
  return Math.max(...samples.map(Math.abs));
};
</script>`;

/** ChatGPT's own frame around an App. It passes on MCP Apps messages, and nothing else. */
const sandbox = (html, opaque) => `<!doctype html><style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block}</style><body><script>
const inner = document.createElement("iframe");
inner.setAttribute("sandbox", ${opaque ? '"allow-scripts"' : '"allow-scripts allow-same-origin"'});
window.addEventListener("message", ({ data, source }) => {
  if (data?.__mcpRealtime) window.top.postMessage({ leaked: data.type }, "*");
  if (data?.jsonrpc !== "2.0") return;
  if (source === window.parent) inner.contentWindow.postMessage(data, "*");
  else if (source === inner.contentWindow) window.parent.postMessage(data, "*");
});
const html = ${JSON.stringify(html).replaceAll("<", "\\u003c")};
document.body.append(inner);
${opaque ? "inner.srcdoc = html;" : "inner.contentDocument.open(); inner.contentDocument.write(html); inner.contentDocument.close();"}
</script>`;

// ===========================================================================
// What ChatGPT does in each demo, by a tool. The result must then be in the live state
// ===========================================================================

const mark = `e2e ${Math.random().toString(36).slice(2, 8)}`;
const DEMOS = {
  connect_camera_feed: () => act("flag_camera_event", { cameraId: "front-driveway", note: mark }),
  open_collab_board: () => act("add_node", { kind: "service", label: mark }),
  open_ops_console: async () => {
    const { runId, running } = (await callTool("pty_get_screen")).structuredContent;
    if (running) await act("pty_stop", { runId });
    await act("pty_start", { preset: "deploy-wizard" });
    return /Deploy to staging\?/;
  },
  connect_nasa_video: () => act("add_nasa_note", { cameraId: "iss-earth-orbit", kind: "bookmark", text: mark }),
  connect_tokyo_traffic_cam: () => act("add_tokyo_note", { cameraId: "shibuya-crossing", kind: "bookmark", text: mark }),
  connect_watering_hole_cam: () => act("add_wildlife_note", { cameraId: "namib-watering-hole", kind: "bookmark", text: mark }),
  connect_tldraw_canvas: async () => {
    const { revision } = (await act("tldraw_get_shapes")).structuredContent;
    await act("tldraw_apply_actions", { revision, actions: [{ op: "create", shapeId: `shape:${mark.replace(" ", "-")}`, _type: "note", x: 0, y: 0, text: mark }] });
  },
  open_browser_kvm: async () => {
    await act("browser_navigate", { url: "https://example.com/" });
    return /Example Domain/;
  },
  open_disco_studio: async () => {
    const { revision } = (await act("disco_get_state")).structuredContent;
    await act("disco_apply_patch", { revision, melody: { lyrics: mark } });
  },
  open_live_doc: () => act("doc_create", { docId: `${mark.replace(" ", "-")}.md` }).then(() => new RegExp(mark.replace(" ", "-"))),
  car_open: () => act("car_coach_driver", { text: mark }),
};

/** The hosted tldraw canvas, from this computer's build and with its real headers. Nothing is loaded from the internet. */
function hostedCanvas() {
  const folder = path.join(extension, "../../examples/tldraw-mcp-server");
  const headers = readFileSync(path.join(folder, "hosted/_headers"), "utf8").matchAll(/^ +([\w-]+): (.+)$/gm);
  return {
    contentType: "text/html; charset=utf-8", body: readFileSync(path.join(folder, "dist/mcp-app.html")),
    headers: Object.fromEntries([...headers].map(([, name, value]) => [name.toLowerCase(), value])),
  };
}

/** Opens a browser with the extension and the stand-in, checks each of these demos there, and then runs `more`. */
async function inBrowser(appTools, more) {
  if (!appTools.length) return;
  const profile = mkdtempSync(path.join(tmpdir(), "mcp-channels-e2e-"));
  const browser = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: !process.env.HEADED, viewport: { width: 1280, height: 900 }, permissions: ["microphone"],
    args: [
      `--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream", "--auto-accept-this-tab-capture", "--autoplay-policy=no-user-gesture-required",
    ],
  });
  const pages = new Map();
  /** The other sites that an App may show in a frame, by the App's address. */
  const frameDomains = new Map();
  await browser.route("https://chatgpt.com/**", (route) => route.fulfill({
    contentType: "text/html; charset=utf-8", body: CHATGPT,
    headers: { "content-security-policy": "default-src 'self' 'unsafe-inline' blob: data:; connect-src 'self'; frame-src https://*.oaiusercontent.com" },
  }));
  await browser.route("https://*.web-sandbox.oaiusercontent.com/**", (route) => route.fulfill({
    contentType: "text/html; charset=utf-8", body: pages.get(route.request().url()),
    headers: { "content-security-policy": "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src blob: data:; worker-src blob:; connect-src 'none'; frame-src 'self' blob: data: " + (frameDomains.get(route.request().url()) ?? []).join(" ") },
  }));

  const page = await browser.newPage();
  await page.exposeFunction("callTool", callTool);
  if (process.env.DEBUG) {
    page.on("console", (message) => { if (["error", "warning"].includes(message.type())) console.log(`    ${message.type()}: ${message.text().slice(0, 300)}`); });
    page.on("pageerror", (error) => console.log(`    ${error.stack?.slice(0, 500)}`));
  }
  await page.goto("https://chatgpt.com/");
  const hud = page.locator("#mcp-channels-hud-root");
  const text = (selector) => hud.locator(selector).textContent();
  const show = async () => { if (await hud.locator("#pill").isVisible()) await hud.locator("#pill").click(); };
  const click = async (selector) => { await show(); await hud.locator(selector).click(); };

  await show();
  await hud.locator("#input-url").fill(gateway);
  await click("#btn-discover");
  await until("the panel lists every source", async () => (await hud.locator("#select-channel option").count()) === sources.length);
  console.log(`OK  The panel lists ${sources.length} live sources`);

  await page.evaluate(() => window.startVoice());
  const voicePicture = () => page.evaluate(() => {
    const video = document.querySelector("#voice");
    if (video.readyState < 2) return undefined;
    const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 36 });
    const context = canvas.getContext("2d");
    context.drawImage(video, 0, 0, 64, 36);
    const { data } = context.getImageData(0, 0, 64, 36);
    const light = Array.from({ length: 64 * 36 }, (_, index) => data[index * 4] + data[index * 4 + 1] + data[index * 4 + 2]);
    return { width: video.videoWidth, height: video.videoHeight, frames: video.getVideoPlaybackQuality().totalVideoFrames, range: Math.max(...light) - Math.min(...light) };
  });
  /** The color in a corner of what Voice sees: dark, or red once the source is lost. */
  const voiceCorner = () => page.evaluate(() => {
    const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
    context.drawImage(document.querySelector("#voice"), 2, 2, 4, 4, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  });
  const contexts = (name) => page.evaluate((name) => window.standIn.contexts.filter(({ app }) => app === name), name);
  const stateIn = async (name) => (await contexts(name)).at(-1)?.content.map(({ text }) => text ?? "").join("\n") ?? "";
  const appOf = (name) => page.frames().find((frame) => frame.url().endsWith(`?app=${name}`))?.childFrames()[0];

  for (const [index, tool] of appTools.entries()) {
    const { name } = tool;
    const begun = Date.now();
    try {
      const result = await act(name);
      const { sourceId } = result._meta["io.modelcontextprotocol/realtime"];
      const source = sources.find(({ id }) => id === sourceId);
      const { contents: [{ text: html, _meta }] } = await mcp("resources/read", { uri: tool._meta.ui.resourceUri });
      const framed = _meta?.ui?.csp?.frameDomains ?? [];
      const url = `https://mcp-endpoint-${index}.web-sandbox.oaiusercontent.com/?app=${name}`;
      // Both ways a host can put an App in its own frame. The hosted canvas only allows a frame that has an address
      pages.set(url, sandbox(html, process.env.WRITTEN || framed.length ? false : index % 2 === 0));
      frameDomains.set(url, framed);
      for (const domain of framed) await browser.route(`${domain}/**`, (route) => route.fulfill(hostedCanvas()));
      await page.evaluate(([name, result, url]) => window.openApp(name, result, url), [name, result, url]);

      await until("the panel asks the user", async () => (await text("#signal-text")).includes(source.title));
      assert.equal((await contexts(name)).length, 0, "Nothing goes to ChatGPT before the user agrees");
      await click("#btn-signal-attach");

      await until("ChatGPT gets the live state", async () => (await stateIn(name)).includes("Its latest state is between"));
      await until("the panel says that ChatGPT took it", async () => (await text("#model-status")).includes("with your next message"));
      if (source.media) await until("ChatGPT gets a picture", async () => (await contexts(name)).some(({ content }) => content.some(({ type }) => type === "image")));
      const expects = await DEMOS[name]?.() ?? undefined;
      if (DEMOS[name]) {
        await until("the change by the tool reaches ChatGPT", async () => expects instanceof RegExp ? expects.test(await stateIn(name)) : (await stateIn(name)).includes(mark));
      }
      const expected = source.media ? "live video" : "the live state";
      await until(`Voice receives ${expected}`, async () => {
        const picture = await voicePicture();
        return picture?.range > 60 && picture.frames > 2 && (await text("#badge-text")).includes(`Sending ${expected}`);
      });
      if (framed.length) {
        const canvas = page.frames().find((frame) => framed.includes(new URL(frame.url() || "about:blank").origin));
        await until("the canvas in the hosted frame shows the change", () => canvas.getByText(mark).first().isVisible());
        await until("the hosted canvas is live", async () => (await canvas.locator(".connection").textContent()).startsWith("Live"));
        // Without a valid license for its own domain, tldraw removes the editor after five seconds.
        await pause(6_000);
        assert.ok(await canvas.locator(".tl-canvas").isVisible(), "tldraw accepts its license in the hosted frame");
      }
      if (name === "open_disco_studio") {
        await checkDiscoAudio({ page, app: appOf(name), hud, click });
      }
      console.log(`OK  ${name}: App, live state${source.media ? " and pictures" : ""} for the model, a change by a tool, and ${expected} for Voice (${((Date.now() - begun) / 1000).toFixed(1)} s)`);
    } catch (error) {
      failures.push(name);
      console.log(`FAILED  ${name}: ${error.message}\n        Panel: ${await text("#badge-text")} ${await text("#error-box")}`);
    }
    if (shots) {
      await page.locator("#voice").screenshot({ path: path.join(shots, `${name}-voice.png`) }).catch(() => {});
      await page.locator("iframe.app").last().screenshot({ path: path.join(shots, `${name}-app.png`), timeout: 10_000 }).catch(() => {});
    }
  }

  // =========================================================================
  // The panel's controls, and the sources without an App
  // =========================================================================
  async function check(what, run) {
    try {
      await run();
      console.log(`OK  ${what}`);
    } catch (error) {
      failures.push(what);
      console.log(`FAILED  ${what}: ${error.message}\n        Panel: ${await text("#badge-text")} ${await text("#error-box")}`);
    }
  }
  /** Chooses a source in the panel by hand. An App in the chat that waits for it gets it too. */
  async function attach(id, button = "#btn-attach") {
    await show();
    if (await hud.locator("#btn-disconnect").isVisible()) await click("#btn-disconnect");
    await until("the panel is free", () => hud.locator("#btn-attach").isEnabled());
    await hud.locator("#select-channel").selectOption(id);
    await click(button);
    await until(`${id} is attached`, async () => await hud.locator("#btn-pause").isVisible() || Promise.reject(new Error(await text("#error-box"))));
  }

  try {
    if (!process.env.ONLY || process.env.ONLY === "panel" || more === checkOther) await more({ page, pages, voiceCorner, hud, text, click, check, attach, contexts, stateIn, appOf, voicePicture, appTools });
    await check("ChatGPT's own frames saw no message of a source", async () => {
      assert.deepEqual(await page.evaluate(() => [...new Set(window.standIn.leaks)]), []);
    });
  } finally {
    await browser.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

async function checkDiscoAudio({ page, app, hud, click }) {
  const voiceIsQuiet = async () => (await page.evaluate(() => window.loudness())) < 0.001;
  const microphoneRestored = () => page.evaluate(() => window.voice.here.getSenders()[0].track === window.voice.microphone);
  const voiceHearsMusic = async () => (await page.evaluate(() => window.loudness())) > 0.02;
  const playToVoice = hud.locator("#btn-play");
  const soundHint = hud.locator("#sound-hint");
  const volume = app.getByRole("slider", { name: "Speaker volume" });
  const speakerGain = () => app.evaluate(() => window.speakers.gain.value);

  await until("the music control is visible before playback starts", () => playToVoice.isVisible());
  assert.equal(await playToVoice.innerText(), "Share live music with Voice");
  assert.ok(await playToVoice.isDisabled(), "Sharing waits for the synth audio");
  assert.match(await soundHint.innerText(), /Press Start Audio/);

  await app.evaluate(() => {
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (...args) {
      if (this instanceof GainNode && args[0] === this.context.destination) window.speakers = this;
      return connect.apply(this, args);
    };
    const post = MessagePort.prototype.postMessage;
    window.suppressMusicSamples = true;
    MessagePort.prototype.postMessage = function (data, ...args) {
      if (window.suppressMusicSamples && data?.samples instanceof Float32Array) return;
      return post.call(this, data, ...args);
    };
  });
  await volume.fill("25");
  await app.getByRole("button", { name: "Start Audio" }).click();
  await until("the synth is available to Voice", () => playToVoice.isEnabled());
  assert.equal(await speakerGain(), 0.25, "The synth starts at the selected volume");
  await volume.fill("0");
  await until("the local speakers are muted during playback", async () => (await speakerGain()) < 0.001);
  assert.ok(await voiceIsQuiet(), "Voice has silence until the user shares");

  await click("#btn-play");
  await until("the panel reports missing App audio", async () => (await soundHint.innerText()).includes("Waiting for audio from Disco Studio"));
  assert.ok(await voiceIsQuiet(), "A started share with no samples is quiet");
  await app.evaluate(() => { window.suppressMusicSamples = false; });
  await until("Voice hears the synth with local playback muted", voiceHearsMusic, 4_000);
  await until("the panel reports active outbound music", async () => (await soundHint.innerText()).includes("Chrome is sending music"));
  await pause(7_000);
  await until("Voice still hears the synth after the previous clip limit", voiceHearsMusic, 2_000);
  await until("the remote Voice connection reports receipt", async () => (await soundHint.innerText()).includes("reports receiving audio"));
  assert.equal(await playToVoice.innerText(), "Stop sharing music");

  await app.getByRole("button", { name: "Pause", exact: true }).click();
  await until("pausing the groove lets Voice hear quiet", voiceIsQuiet);
  await until("the panel reports the quiet mix", async () => (await soundHint.innerText()).includes("mix is quiet"));
  assert.equal(await microphoneRestored(), false, "The live music stream remains connected");
  await app.getByRole("button", { name: "Play Groove" }).click();
  await until("Voice hears the resumed groove", voiceHearsMusic, 4_000);

  await click("#btn-play");
  await until("Stop sharing music restores the microphone", async () => await microphoneRestored() && await voiceIsQuiet(), 3_000);
  await click("#btn-play");
  await until("Voice hears music after sharing again", voiceHearsMusic, 4_000);
  await click("#btn-pause");
  await until("pausing the source stops sharing and restores the microphone", async () => await microphoneRestored() && await voiceIsQuiet(), 3_000);
  await click("#btn-pause");
  await click("#btn-play");
  await until("Voice hears music before ending the call", voiceHearsMusic, 4_000);

  await page.evaluate(() => {
    window.voice.here.close();
    window.voice.there.close();
  });
  await until("ending the Voice call stops sharing", async () => (await playToVoice.innerText()) === "Share live music with Voice");
  await page.evaluate(() => window.startVoice());
  await until("the next Voice call starts without music", async () => await microphoneRestored() && await voiceIsQuiet());
}

async function checkOther({ page, hud, text, click, check, stateIn, voicePicture, appTools }) {
  if (!appTools.some(({ name }) => name === "open_ops_console")) return;
  await check("What the user types in the App's terminal reaches the program, as bytes", async () => {
    const last = page.frames().filter((frame) => frame.url().endsWith("?app=open_ops_console")).at(-1);
    assert.ok(last);
    // Its App lost the source to the next demo, so open it again as ChatGPT would.
    const result = await act("open_ops_console");
    await page.evaluate(([result, url]) => window.openApp("open_ops_console", result, url), [result, last.url()]);
    // A terminal draws nothing while it is off the screen.
    await page.locator("iframe.app").last().evaluate((frame) => frame.scrollIntoView({ block: "center" }));
    await until("the panel asks the user", async () => (await text("#signal-text")).includes("Terminal") && hud.locator("#btn-signal-attach").isVisible());
    await click("#btn-signal-attach");
    const app = page.frames().filter((frame) => frame.url() === last.url()).at(-1).childFrames()[0];
    await until("the App shows the question", async () => {
      const shown = await app.locator("body").innerText();
      return /Deploy to staging/.test(shown) || Promise.reject(new Error(shown.replace(/\s+/g, " ")));
    });
    await app.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type("n");
    await page.keyboard.press("Enter");
    await until("the program answers", async () => /cancelled/.test(JSON.stringify((await callTool("pty_get_screen")).structuredContent)));
    await until("ChatGPT sees it", async () => /cancelled/.test(await stateIn("open_ops_console")));
  });

  await check("Voice sees the App itself, and only the App", async () => {
    // Chrome sends the part of the App that is on the screen.
    await page.locator("iframe.app").last().evaluate((frame) => frame.scrollIntoView({ block: "center" }));
    await click("#btn-show-app");
    await until("Voice gets the App", async () => (await text("#badge-text")).includes("Sending the App"));
    const { width, height } = await until("the picture has the App's shape", async () => {
      const picture = await voicePicture();
      if (picture && Math.abs(picture.width / picture.height - 800 / 640) < 0.05) return picture;
      throw new Error(`${picture?.width} x ${picture?.height}`);
    });
    if (shots) await page.locator("#voice").screenshot({ path: path.join(shots, "app-itself-voice.png") });
    assert.ok(width && height);
    await click("#btn-show-app");
  });
}

async function checkPanel({ page, pages, voiceCorner, hud, text, click, check, attach, contexts, stateIn, appOf, voicePicture }) {
  await check("Pause stops the state, the pictures and Voice, and the App stays live", async () => {
    await attach("security-cam-front-driveway");
    await until("ChatGPT has the state", async () => (await text("#model-status")).includes("with your next message") || Promise.reject(new Error(await text("#model-status"))));
    await click("#btn-pause");
    await until("it is paused", async () => (await text("#badge-text")).startsWith("Paused"));
    await pause(1_000);
    const before = [(await contexts("connect_camera_feed")).length, (await voicePicture()).frames];
    await act("flag_camera_event", { cameraId: "front-driveway", note: "while paused" });
    await pause(4_000);
    assert.deepEqual([(await contexts("connect_camera_feed")).length, (await voicePicture()).frames], before);
    assert.match(await stateIn("connect_camera_feed"), /paused by the user/);
    await until("the App still sees the change", async () => /while paused/.test(await appOf("connect_camera_feed").locator("body").innerText()));
    await click("#btn-pause");
    await until("ChatGPT gets the state again", async () => (await stateIn("connect_camera_feed")).includes("while paused"));
  });

  await check("Live changes start a turn when the user turned that on", async () => {
    await attach("car-telemetry");
    await until("ChatGPT has the state", async () => (await text("#model-status")).includes("with your next message") || Promise.reject(new Error(await text("#model-status"))));
    const turns = () => page.evaluate(() => window.standIn.messages.length);
    assert.equal(await turns(), 0);
    await hud.locator("#select-follow").selectOption("3");
    await act("car_coach_driver", { text: `follow ${mark}` });
    await until("a turn starts", async () => (await turns()) > 0);
    await hud.locator("#select-follow").selectOption("");
  });

  await check("Computer sound: the user picks one app, and Voice hears it until the user stops, but not while ChatGPT speaks", async () => {
    const loud = async () => (await page.evaluate(() => window.loudness())) > 0.01;
    const quiet = async () => (await page.evaluate(() => window.loudness())) < 0.001;
    /** The tune has short rests, so quiet is a second without sound. */
    const staysQuiet = async () => { for (let i = 0; i < 10; i++) { if (!await quiet()) return false; await pause(100); } return true; };
    if (await hud.locator("#btn-disconnect").isVisible()) await click("#btn-disconnect");
    await hud.locator("#select-channel").selectOption("computer-audio");
    await until("the panel lists the apps", async () => (await hud.locator("#select-app option").allTextContents()).some((name) => name.startsWith("Demo player")), 60_000);
    await click("#btn-attach");
    await until("nothing opens before the user picks an app", async () => (await text("#error-box")).includes("Choose which app"));
    await hud.locator("#select-app").selectOption("Demo player");
    await click("#btn-attach");
    await until("the button names the app", async () => await hud.locator("#btn-play").isVisible() && (await text("#btn-play")) === "Share Demo player with Voice");
    assert.ok(await staysQuiet(), "Voice hears nothing until the user shares");
    await click("#btn-play");
    await until("Voice hears it", loud, 4_000);
    await pause(7_000);
    await until("Voice still hears it after seven seconds", loud, 2_000);
    if (shots) await hud.locator("#drawer").screenshot({ path: path.join(shots, "computer-sound-panel.png") });

    const microphone = (track) => page.evaluate((track) => window.voice.here.getSenders()[0].replaceTrack(track ? window.voice.microphone : null), track);
    await microphone(false);
    await until("Voice hears it while the microphone is off", loud, 3_000);
    await microphone(true);
    await click("#btn-play");
    await until("the user stops it", async () => (await text("#btn-play")) === "Share Demo player with Voice" && await staysQuiet());
    assert.ok(await page.evaluate(() => window.voice.here.getSenders()[0].track === window.voice.microphone), "Voice has its microphone back");

    // As for a browser, whose sound has ChatGPT's own voice in it
    await page.evaluate(() => window.postMessage({ source: "mcp-channels-content", type: "PLAY_TO_VOICE", requestId: "e2e", payload: { echoes: true } }, location.origin));
    await until("Voice hears it while ChatGPT is silent", loud, 4_000);
    await page.evaluate(() => window.voice.speak(true));
    await until("Voice does not hear it while ChatGPT speaks", staysQuiet, 5_000);
    await page.evaluate(() => window.voice.speak(false));
    await until("Voice hears it again", loud, 3_000);
    await click("#btn-disconnect");
    await until("disconnecting stops it", staysQuiet);
  });

  await check("Without an App: Voice hears the motor until the user stops it, and its state goes into a message", async () => {
    await attach("motor-sound");
    await until("its state arrived", () => hud.locator("#btn-state").isEnabled());
    await act("set_motor_speed", { rpm: 1_500 });
    assert.ok(await page.evaluate(() => window.loudness()) < 0.01, "Silent before");
    await until("the sound arrived", () => hud.locator("#btn-play").isVisible());
    await click("#btn-play");
    await until("Voice hears it", async () => (await page.evaluate(() => window.loudness())) > 0.02, 4_000);
    await click("#btn-play");
    await until("it stops", async () => (await page.evaluate(() => window.loudness())) < 0.001, 3_000);
    assert.ok(await page.evaluate(() => window.voice.here.getSenders()[0].track === window.voice.microphone), "Voice has its microphone back");
    await until("the panel shows 1500", async () => {
      await click("#btn-state");
      return /1,?500/.test(await page.evaluate(() => window.standIn.pasted.at(-1)?.text));
    });
    await click("#btn-picture");
    await until("a picture is in the message", () => page.evaluate(() => window.standIn.pasted.at(-1)?.files[0]?.size > 1_000));
  });

  await check("The microphone goes to a source only by its own button, and stops at once", async () => {
    const heard = async () => (await callTool("get_listening_state")).content[0].text;
    await attach("microphone-input");
    assert.equal(await hud.locator("#btn-stop-microphone").isVisible(), false);
    await attach("microphone-input", "#btn-attach-microphone");
    const silent = await heard();
    await until("the server hears the microphone", async () => (await heard()) !== silent);
    await click("#btn-stop-microphone");
    await until("it stopped", async () => !await hud.locator("#btn-stop-microphone").isVisible());
  });

  await check("An App with its own server: the user is asked with its address, and the source follows it to a new room", async () => {
    await click("#btn-disconnect");
    const url = "https://mcp-endpoint-own.web-sandbox.oaiusercontent.com/?app=own";
    // As MCP Grand Prix does it
    pages.set(url, sandbox(`<script>
      const ask = (room) => window.top.postMessage({ __mcpRealtime: true, type: "realtime/request-open", relay: false,
        serverUrl: ${JSON.stringify(ownServer)}, channelId: "race", params: { room } }, "https://chatgpt.com");
      addEventListener("message", ({ data }) => { if (data.room) ask(data.room); });
      ask("one");
    </script>`, true));
    await page.evaluate((url) => window.openApp("own", {}, url), url);
    await until("the panel names the server", async () => (await text("#signal-text")).includes(ownServer) && hud.locator("#btn-signal-attach").isVisible());
    const rooms = async () => (await callTool("rooms", {}, ownServer)).content[0].text;
    assert.equal(await rooms(), "", "Nothing is opened before the user agrees");
    await click("#btn-signal-attach");
    await until("the first room is open", async () => (await rooms()) === "one" && (await text("#badge-text")).includes("Sending the live state"));
    await page.frames().filter((frame) => frame.url() === url).at(-1).childFrames()[0].evaluate(() => ask("two"));
    await until("the second room is open", async () => (await rooms()) === "one two");
    await until("Voice sees it", async () => { const [red] = await voiceCorner(); return red < 40; });
  });

  await check("A source can make Voice speak first, only with permission, and not while paused", async () => {
    const say = (words) => callTool("say", { text: words }, ownServer);
    const sent = () => page.evaluate(() => window.standIn.sent);
    // The panel adds nothing to a message that somebody is writing.
    await page.evaluate(() => { document.querySelector("#prompt-textarea").textContent = ""; });
    await say("without permission");
    await until("the panel names the server", async () => await hud.locator("#row-speaks").isVisible() && (await text("#speaks-host")) === new URL(ownServer).host);
    await pause(2_500);
    assert.deepEqual(await sent(), []);
    await click("#btn-pause");
    await hud.locator("#check-speaks").check();
    await say("while paused");
    await pause(2_500);
    assert.deepEqual(await sent(), []);
    await click("#btn-pause");
    await say("Safety car is out");
    await until("the message is sent", async () => (await sent()).includes("Safety car is out"));
    await hud.locator("#check-speaks").uncheck();
  });

  await check("When a source ends, Voice sees that its data is old, until the user disconnects", async () => {
    await callTool("end", {}, ownServer);
    await until("the panel says it", async () => (await text("#badge-text")).startsWith("The source ended"));
    await until("Voice sees it", async () => { const [red, green] = await voiceCorner(); return red > 60 && green < 45; });
    if (shots) await page.locator("#voice").screenshot({ path: path.join(shots, "lost-voice.png") });
  });

  await check("Disconnect ends the source and takes the picture away from Voice", async () => {
    await click("#btn-disconnect");
    await until("Voice gets nothing", () => page.evaluate(() => window.voice.here.getSenders()[1].track === null));
  });
}

const children = [];
const failures = [];
let demoErrors = "";
let tools;
let sources;

try {
  if (!process.env.GATEWAY_URL) {
    const child = spawn(process.execPath, ["--import", "tsx", "main.ts", "--local", "--computer-sound"], {
      cwd: path.join(extension, "../../examples/chatgpt-gateway"), stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GATEWAY_PORT: String(PORT), DEMO_PORT_OFFSET: "10000", VIDEO_FEED_YOUTUBE: "0", SOURCE: "sim" },
    });
    children.push(child);
    child.stderr.on("data", (chunk) => { demoErrors = (demoErrors + chunk).slice(-6_000); });
    await new Promise((resolve, reject) => {
      child.stdout.on("data", (chunk) => { if (/demos run/.test(chunk)) resolve(); });
      child.on("exit", () => reject(new Error("The demos did not start.")));
    });
  }
  if (!process.env.ONLY || process.env.ONLY === "panel") {
    children.push(spawn(process.execPath, ["--import", "tsx", "test/own-server.ts"], {
      cwd: path.join(extension, "../../examples/chatgpt-gateway"), stdio: "ignore", env: { ...process.env, PORT: String(PORT + 2) },
    }));
    await until("the App's own server runs", async () => (await mcp("tools/list", {}, ownServer)).tools.length);
  }
  ({ tools } = await mcp("tools/list"));
  ({ sources } = await mcp("realtime/list"));
  const inPanel = ["connect_camera_feed", "car_open"];
  const only = process.env.ONLY === "panel" ? inPanel : process.env.ONLY?.split(",");
  const appTools = tools.filter((tool) => tool._meta?.ui?.resourceUri && (!only || only.includes(tool.name)));
  const others = appTools.filter(({ name }) => !inPanel.includes(name));
  // The terminal needs its own browser's last App, so it comes last there.
  others.sort((a, b) => (a.name === "open_ops_console") - (b.name === "open_ops_console"));
  await Promise.all([
    inBrowser(others.filter((_, index) => index % 2 === 0), checkOther),
    inBrowser(others.filter((_, index) => index % 2 === 1), checkOther),
    inBrowser(appTools.filter(({ name }) => inPanel.includes(name)), checkPanel),
  ]);

  if (failures.length) {
    console.log(`\n${failures.length} failed. What the demos last said:\n${demoErrors}`);
    process.exitCode = 1;
  } else console.log("\nAll passed.");
} finally {
  // The next run needs their ports.
  await Promise.all(children.map((child) => {
    const ended = child.exitCode !== null || new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    return ended;
  }));
}
