import { randomUUID } from "node:crypto";
import type { StartRealtimeMcpServerOptions } from "@mcp-realtime/ext-realtime/server";
import { PLAYGROUND_PATH } from "./protocol.js";

const BOOKINGS_PATH = `${PLAYGROUND_PATH}/bookings`;
const LOGIN_PATH = `${PLAYGROUND_PATH}/login`;
const COOKIE = "fieldwork_session";
const MAX_SESSIONS = 100;

const page = (title: string, main: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fieldwork Studio · ${title}</title>
<style>
  * { box-sizing: border-box }
  body { margin: 0; background: #f0eee7; color: #172f2a; font: 16px system-ui, sans-serif }
  header a { color: inherit; float: right; letter-spacing: 0 }
  header { padding: 18px 48px; background: #14332c; color: #f6f7ed; font-weight: 700; letter-spacing: .06em }
  main { max-width: 860px; padding: 30px 0 64px; margin: auto }
  h1 { margin: 0 0 4px; font: 48px Georgia, serif; letter-spacing: -.04em }
  h2 { margin: 0 0 10px; font-size: 19px }
  p { margin: 0; line-height: 1.55 }
  .intro { color: #4a6058; margin-bottom: 24px }
  .layout { display: grid; grid-template-columns: 1.25fr 1fr; gap: 20px; align-items: start }
  form, aside, section { background: #fffcf5; border: 1px solid #d5d9ca; border-radius: 12px; padding: 22px }
  label { display: block; font-size: 14px; font-weight: 700; margin: 12px 0 }
  input, select, button { font: inherit; border-radius: 7px }
  input, select { display: block; width: 100%; padding: 10px; margin-top: 5px; background: white; color: inherit; border: 1px solid #97a69b }
  button { background: #c5eb8a; color: #182b18; border: 1px solid #9db968; padding: 10px 16px; font-weight: 750; cursor: pointer }
  button:hover { background: #d3f0aa }
  :focus-visible { outline: 3px solid #2f775f; outline-offset: 3px }
  output { display: block; margin-top: 12px; min-height: 24px; color: #2a5a43 }
  aside p + p { margin-top: 10px }
  section { margin-top: 20px }
  .narrow { max-width: 440px }
  .notice { color: #8c3a1d; min-height: 24px }
  a { color: #215f4a }
</style>
</head>
<body>
<header>FIELDWORK STUDIO <a href="${BOOKINGS_PATH}">Your bookings</a></header>
<main>
${main}
</main>
</body>
</html>`;

const bookingPage = page("Room booking", `<h1>Book a room</h1>
<p class="intro">Reserve a workspace at Fieldwork Studio.</p>
<div class="layout">
  <form aria-label="Room booking">
    <h2>Reservation details</h2>
    <label>Name <input name="name" autocomplete="off" placeholder="Your name" required maxlength="80"></label>
    <label>Room <select name="room"><option>Fern Room</option><option>Birch Room</option><option>Meadow Room</option></select></label>
    <label>Time <select name="time"><option>10:00</option><option>13:00</option><option>15:00</option></select></label>
    <button>Reserve room</button>
    <output aria-live="polite"></output>
  </form>
  <aside aria-label="Room guide">
    <h2>Room guide</h2>
    <p><strong>Fern</strong> · 2 seats, quiet calls</p>
    <p><strong>Birch</strong> · 4 seats, whiteboard</p>
    <p><strong>Meadow</strong> · 8 seats, large display</p>
    <p><a href="#studio-hours">See studio hours</a></p>
  </aside>
</div>
<section id="studio-hours" aria-label="Studio hours">
  <h2>Studio hours</h2>
  <p>Monday to Friday, 08:00–18:00. All rooms include Wi-Fi and power.</p>
</section>
<script>
  document.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    const booking = new FormData(event.currentTarget);
    const output = document.querySelector("output");
    output.textContent =
      booking.get("room") + " reserved for " + booking.get("name") + " at " + booking.get("time") + ".";
    output.setAttribute("aria-label", output.textContent);
  });
</script>`);

const loginPage = (problem = "") => page("Sign in", `<h1>Sign in</h1>
<p class="intro">This is a test page. Any email and a password of 4 characters or more will do. Do not use a real password.</p>
<form class="narrow" method="post" aria-label="Sign in">
  <label>Email <input name="email" type="email" autocomplete="off" required maxlength="80"></label>
  <label>Password <input name="password" type="password" autocomplete="off" required maxlength="80"></label>
  <button>Sign in</button>
  ${problem && `<p class="notice" role="alert" aria-label="${problem}">${problem}</p>`}
</form>`);

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

type SignedIn = { email: string; cancelled: boolean };

// Real sites show who signed in, so this one does too. The browser has to keep that from the model.
const bookingsPage = ({ email, cancelled }: SignedIn) => page("Your bookings", `<h1>Your bookings</h1>
<p class="intro">Signed in as ${escapeHtml(email)}</p>
<form class="narrow" method="post" aria-label="Bookings">
  ${cancelled
    ? `<p role="status" aria-label="Fern Room at 10:00 is cancelled.">Fern Room at 10:00 is cancelled.</p>`
    : `<h2>Fern Room at 10:00</h2><button>Cancel Fern Room at 10:00</button>`}
</form>`);

/** A small site to try the browser on. Its sign-in is fake: it accepts anyone, and it never stores or logs a password. */
export const addTestSite: NonNullable<StartRealtimeMcpServerOptions["configureApp"]> = (app) => {
  const sessions = new Map<string, SignedIn>();
  const signedIn = (cookies = "") => sessions.get(cookies.match(new RegExp(`${COOKIE}=([\\w-]+)`))?.[1] ?? "");
  const readForm = async (body: AsyncIterable<Buffer>) => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of body) {
      if ((size += chunk.length) > 4096) return new URLSearchParams();
      chunks.push(chunk);
    }
    return new URLSearchParams(Buffer.concat(chunks).toString());
  };

  app.use(PLAYGROUND_PATH, (_req, res, next) => {
    res.set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'self'");
    res.set("Cache-Control", "no-store");
    next();
  });
  app.get(PLAYGROUND_PATH, (_req, res) => { res.type("html").send(bookingPage); });
  app.get(LOGIN_PATH, (_req, res) => { res.type("html").send(loginPage()); });
  app.post(LOGIN_PATH, async (req, res) => {
    const form = await readForm(req);
    const email = form.get("email")?.trim() ?? "";
    if (!email || (form.get("password") ?? "").length < 4) {
      res.status(401).type("html").send(loginPage("Wrong email or password."));
      return;
    }
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
    const id = randomUUID();
    sessions.set(id, { email, cancelled: false });
    res.cookie(COOKIE, id, { httpOnly: true, sameSite: "strict", path: PLAYGROUND_PATH });
    res.redirect(303, BOOKINGS_PATH);
  });
  app.get(BOOKINGS_PATH, (req, res) => {
    const session = signedIn(req.headers.cookie);
    if (session) res.type("html").send(bookingsPage(session));
    else res.redirect(303, LOGIN_PATH);
  });
  app.post(BOOKINGS_PATH, (req, res) => {
    const session = signedIn(req.headers.cookie);
    if (session) session.cancelled = true;
    res.redirect(303, session ? BOOKINGS_PATH : LOGIN_PATH);
  });
};
