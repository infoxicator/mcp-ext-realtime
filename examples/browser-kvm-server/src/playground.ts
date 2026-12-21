export const playgroundHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fieldwork Studio · Room booking</title>
<style>
  * { box-sizing: border-box }
  body { margin: 0; background: #f0eee7; color: #172f2a; font: 16px system-ui, sans-serif }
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
  a { color: #215f4a }
</style>
</head>
<body>
<header>FIELDWORK STUDIO</header>
<main>
<h1>Book a room</h1>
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
</main>
<script>
  document.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    const booking = new FormData(event.currentTarget);
    const output = document.querySelector("output");
    output.textContent =
      booking.get("room") + " reserved for " + booking.get("name") + " at " + booking.get("time") + ".";
    output.setAttribute("aria-label", output.textContent);
  });
</script>
</body>
</html>`;
