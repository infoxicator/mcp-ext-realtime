import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { assertVideo, serve, textOf, until, type Host } from "@mcp-realtime/testing";
import { createBrowserServer } from "../server.js";
import { findChromium } from "../src/browser-engine.js";
import { PLAYGROUND_PATH, serverMessageSchema, type BrowserState, type CommandInput, type Receipt } from "../src/protocol.js";
import { addTestSite } from "../src/test-site.js";

const skip = await findChromium() ? false : "Chrome or Chromium is not installed.";
const EMAIL = "grace.hopper@example.test";
const PASSWORD = "Corr3ct-Horse!";
const SECRETS = /grace|hopper|example\.test|corr3|horse/i;

async function start(t: TestContext, idleMs = 60_000, accounts = false) {
  let site = "";
  const browser = createBrowserServer({ startUrl: () => site, idleMs });
  t.after(() => browser.close());
  const server = await serve(t, { registry: browser.registry, createMcpServer: browser.createServer, configureApp: addTestSite, accounts });
  site = server.url + PLAYGROUND_PATH;
  return { ...server, site };
}

/** The user's side of a connection: input and the state their view shows. */
async function watch(host: Host) {
  const feed = await host.follow(await host.call("open_browser_kvm"));
  const messages = () => feed.app.map((payload) => serverMessageSchema.parse(payload));
  const state = (matches: (state: BrowserState) => boolean, what: string) => until(() =>
    messages().filter((message): message is BrowserState => message.type === "browser:state").slice(-1).find(matches), what);
  let nextId = 0;
  async function user(command: CommandInput) {
    const id = `user-${nextId++}`;
    feed.connection.sendApp({ ...command, id });
    return until(() => messages().find((message): message is Receipt => message.type === "browser:action_receipt" && message.id === id), command.type);
  }
  await state(({ engine }) => engine === "chromium", "the browser to start");
  return { ...feed, state, user };
}

for (const path of ["observations", "resource"] as const) test(`the agent reaches a login page, the user signs in, and the agent continues, following ${path}`, { skip, timeout: 60_000 }, async (t) => {
  const logged: string[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => { logged.push(args.join(" ")); });
  }
  const { host: connect } = await start(t);
  const host = await connect();
  const read: string[] = [];
  const call = async (name: string, args = {}) => {
    const result = await host.call(name, args);
    read.push(JSON.stringify(result));
    return { ok: !result.isError, text: textOf(result) };
  };
  const { user, state, bothSay, ...feed } = await watch(host);
  // Everything the model learns without asking comes from this one path.
  const updates = feed[path];
  await assertVideo(feed);

  const login = await call("browser_click", { target: "Your bookings" });
  assert.ok(login.ok, login.text);
  assert.match(login.text, /Sign in.*\/playground\/login/);
  const refused = await call("browser_type", { target: "Password", text: "guess" });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /password field, so nothing was typed.*browser_ask_user/);

  assert.ok((await call("browser_ask_user", { reason: "Please sign in." })).ok);
  await state(({ controller, request }) => controller === "human" && request === "Please sign in.", "the request in the user's view");
  const early = await call("browser_click", { target: "Sign in" });
  assert.equal(early.ok, false);
  assert.match(early.text, /The user has control, so nothing happened/);

  assert.ok((await user({ type: "browser:type", target: "Email", text: EMAIL })).ok);
  assert.ok((await user({ type: "browser:click", target: "Password" })).ok);
  for (const key of PASSWORD) await user({ type: "browser:key", key });
  assert.match((await call("browser_get_state")).text, /The user has control/);
  await user({ type: "browser:key", key: "Enter" });
  await state(({ title }) => title.includes("Your bookings"), "the user to be signed in");

  const from = updates.length;
  await user({ type: "browser:set_control", controller: "shared" });
  // The model learns this without asking.
  const back = await until(() => updates.slice(from).find((text) => /handed control back/.test(text)), "the model to learn of it");
  assert.match(back, /Your bookings/);
  assert.match(back, /You and the user can both act/);
  assert.match(back, /typed in “Email”.*typed in “Password”.*opened “Fieldwork Studio · Your bookings”/);
  assert.match(back, /Buttons: “Cancel Fern Room at 10:00”/);

  const cancelled = await until(async () => {
    const result = await call("browser_click", { target: "Cancel Fern Room at 10:00" });
    if (result.ok) return result;
    assert.match(result.text, /user is using the browser right now/);
  }, "the agent to continue");
  assert.match(cancelled.text, /Fern Room at 10:00 is cancelled/);
  // The page repeats the email, and the state still says what the user did.
  const after = await call("browser_get_state");
  assert.match(after.text, /Signed in as \[typed by the user\]/);
  assert.match(after.text, /Last changes: the user .*handed control back/);

  await bothSay(/Your bookings[^]*is cancelled/);
  for (const text of [...feed.observations, ...feed.resource, ...read, ...logged]) assert.doesNotMatch(text, SECRETS);
});

test("what the user types stays out of addresses, titles and page text", { skip, timeout: 60_000 }, async (t) => {
  const echo = createHttpServer((request, response) => {
    const said = new URL(request.url!, "http://localhost").searchParams.get("q") ?? "";
    response.setHeader("Content-Type", "text/html").end(`<title>${said} results</title><h1>Results for ${said}</h1>
      <form><input name="q" aria-label="Search"><button>Go</button></form>
      <p id="live"></p><script>document.querySelector("input").oninput = (event) => { live.textContent = event.target.value }</script>`);
  }).listen(0, "127.0.0.1");
  t.after(() => { echo.closeAllConnections(); echo.close(); });
  await until(() => echo.listening, "the echo site");
  const { host: connect } = await start(t);
  const host = await connect();
  const { user, state, observations, resource } = await watch(host);
  await user({ type: "browser:navigate", url: `http://127.0.0.1:${(echo.address() as AddressInfo).port}/` });
  await user({ type: "browser:click", target: "Search" });
  const read: string[] = [];
  // Read while the user types, since the page repeats every key.
  for (const key of "zebra crossing") {
    await user({ type: "browser:key", key });
    read.push(textOf(await host.call("browser_get_state")));
  }
  await user({ type: "browser:key", key: "Enter" });
  await state(({ url }) => url.includes("q=zebra"), "the search");
  read.push(textOf(await host.call("browser_get_state")));
  assert.match(read.at(-1)!, /Results for \[typed by the user\]/);
  assert.match(read.at(-1)!, /\(query hidden\)/);
  for (const text of [...observations, ...resource, ...read]) assert.doesNotMatch(text, /zebra|crossing|zebr\b/);
});

test("a person and the model act at the same time", { skip, timeout: 60_000 }, async (t) => {
  const { host: connect, site } = await start(t);
  const host = await connect();
  const { user, state, bothSay } = await watch(host);

  // The user acts first, so the model has to wait instead of typing over them.
  const [mine, theirs] = await Promise.all([
    user({ type: "browser:type", target: "Name", text: "Lin" }),
    delay(50).then(() => host.call("browser_type", { target: "Name", text: "Agent" })),
  ]);
  assert.ok(mine.ok);
  assert.equal(theirs.isError, true);
  assert.match(textOf(theirs), /user is using the browser right now, so nothing happened/);

  // Afterwards the model can act. It is told that the field changed, but not to what.
  await delay(2_100);
  const reserved = await host.call("browser_click", { target: "Reserve room" });
  assert.ok(!reserved.isError, textOf(reserved));
  assert.match(textOf(reserved), /Fern Room reserved for \[typed by the user\] at 10:00/);
  assert.match(textOf(reserved), /the user typed in “Name”/);

  // A click while the model has control takes over at once, and a claimed actor changes nothing.
  await user({ type: "browser:set_control", controller: "agent" });
  assert.ok((await user({ type: "browser:click", x: 480, y: 580, actor: "agent" } as CommandInput)).ok);
  await state(({ controller }) => controller === "human", "the user to take over");
  await bothSay(/The user has control\. You cannot act.*\n.*took control/);
  assert.equal((await host.call("browser_scroll", { direction: "down" })).isError, true);
  await user({ type: "browser:set_control", controller: "agent" });
  const scrolled = await host.call("browser_scroll", { direction: "down" });
  assert.ok(!scrolled.isError, textOf(scrolled));

  // Focusing a password field takes control too, so the model cannot move the focus while the user types.
  await user({ type: "browser:set_control", controller: "shared" });
  await user({ type: "browser:navigate", url: `${site}/login` });
  await user({ type: "browser:click", target: "Password" });
  await state(({ controller }) => controller === "human", "control to follow the password field");
});

test("tools say what happened without the extension, and callers cannot see each other's browser", { skip, timeout: 60_000 }, async (t) => {
  const { host: connect, site } = await start(t, 60_000, true);
  const [ada, bob] = await Promise.all([connect("ada"), connect("bob")]);
  const none = await ada.call("browser_click", { target: "Reserve room" });
  assert.equal(none.isError, true);
  assert.match(textOf(none), /No browser is open/);
  const opened = await ada.call("open_browser_kvm");
  assert.match(textOf(opened), /Room booking.*\/playground/);
  assert.match(textOf(opened), /textbox “Name” at \d+, \d+/);

  const typed = await ada.call("browser_type", { target: "the Name field", text: "Ada" });
  assert.match(textOf(typed), /“the Name field” now has your text/);
  assert.match(textOf(await ada.call("browser_type", { target: "Name", text: "Ada L" })), /now has your text/);
  assert.match(textOf(await ada.call("browser_click", { target: "Reserve room" })), /reserved for Ada L at 10:00/);
  const missing = await ada.call("browser_click", { target: "Delete everything" });
  assert.equal(missing.isError, true);
  assert.match(textOf(missing), /No control named "Delete everything"\. Available: .*button "Reserve room"/);
  assert.match(textOf(await ada.call("browser_click", { x: 5, y: 590 })), /Nothing on the page changed/);
  const nobody = await ada.call("browser_ask_user", { reason: "Sign in." });
  assert.equal(nobody.isError, true);
  assert.match(textOf(nobody), /Nobody is connected/);

  await bob.call("open_browser_kvm");
  assert.doesNotMatch(textOf(await bob.call("browser_get_state")), /Ada/);
  assert.ok(!(await bob.call("browser_navigate", { url: `${site}?bob=1` })).isError);
  assert.match(textOf(await ada.call("browser_get_state")), /reserved for Ada L/);

  const view = await watch(bob);
  assert.ok(!(await bob.call("browser_close")).isError);
  await until(() => view.connection.ended === "source_ended", "the view to end");
  assert.match(textOf(await bob.call("browser_get_state")), /No browser is open/);
  await until(() => view.resource.at(-1) === "No browser is open.", "the resource to say so");
  assert.doesNotMatch(view.resource.join(), /Ada/);
  assert.match(textOf(await ada.call("browser_get_state")), /reserved for Ada L/);
});
