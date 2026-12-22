# Shared browser (port 3108)

A person and a model use one browser. The model acts through tools. The person sees the page as live video,
can take over at any moment, and hands back when done. The model then learns what changed without asking.

```sh
pnpm build:ext && pnpm --filter @mcp-realtime/browser-kvm-server build
pnpm --filter @mcp-realtime/browser-kvm-server start
```

It needs FFmpeg with libvpx, and Chrome or Chromium. Without Chrome it draws a simple booking form that
has no sign-in page.

## The story to try

The browser opens a local test site. Its sign-in is fake and accepts any email and a password of four
characters or more. Don't use a real password.

1. Ask the model to cancel your Fern Room booking. It opens "Your bookings" and reaches a sign-in page.
2. It cannot type in a password field, so it calls `browser_ask_user`. The view shows its request.
3. Sign in, then press **Hand back**.
4. The model reads that you signed in and which page is open, and cancels the booking.

**To compare the subscribed resource with observations**, use steps 2 to 4 with Compare open. The state changes when you
get control, when the page changes, when you hand back and when the booking is cancelled. Watch whether each
change arrives together with the video. For quick changes, switch between Human, Shared and Agent.

## Who acts when

- **Human:** the model's actions are refused, and the result says so. **Agent:** the model acts, and your click or key takes over.
  **Shared:** both act, but the model has to wait for two seconds after your last click or key.
- Selecting a password field gives you control, so the model cannot move the focus while you type.
- This keeps two people from colliding. It is not access control: both act for the same account.

## What the model can read

- `browser_get_state`, the `browser-kvm://state` resource and the observations never contain what you typed, also when the page
  repeats it. Addresses lose their query. While you have control, they give only the page's name and address.
- A page can change what you typed, for example by translating it. The server cannot recognise that.
- **The video still shows the page.** Password fields show dots, but an email address is readable. If the host sends
  the video to a model, the model can see it. The proposal has no way for a server to ask a host to pause that.
- There is no screenshot tool, because it would have the same problem for hosts without the extension.

Each caller has one browser. It closes after five minutes without viewers or tool calls (`BROWSER_KVM_IDLE_MS`), or with
`browser_close`. Without authentication everyone is the same caller, so the server listens on loopback only. For
remote use, set `BROWSER_KVM_HOST=0.0.0.0` and `MCP_BEARER_TOKEN`. `BROWSER_KVM_CHROME` and `BROWSER_KVM_FFMPEG` choose the programs.

## Why not a tool, an Event or an App?

**For a live connection**

- The person has to see and use a page that runs on another machine. That needs continuous pictures one way and quick input the other.
- Key presses took about 41 ms both as tool calls and on a connection, but a tool call used 985 bytes a key against 49, and
  overlapping calls sometimes arrived out of order.
- An App could open its own connection to the server. Then every server builds its own streaming, the App needs
  network access, and the host can only close the whole App. It has no agreed way to see, pause or share the stream itself.

**Against**

- The model does not need it. Its actions are tools, and the text state is enough for this story.
- Following the state needs neither video nor a new message type. With an 80 ms round trip and one change a second, a subscribed
  resource took 124 ms and an observation 41 ms. A model that takes turns gains almost nothing from either over
  reading the state each turn.
- With an App, `ui/update-model-context` gave the model the same state as fast as an observation.

Open question: whether state and video on separate paths get out of step in a way that confuses a model. This demo is meant to show that.

The numbers are from the [measurements](../../evidence/README.md), made with a scripted page and no real model.
