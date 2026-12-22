# Terminal profile (experiment)

The least that a host and a server need to agree on so that a person can use a terminal the host has never seen. It is the
first profile we built, to see whether live data without media is worth one. **It is not a decision.** The
[results](../../../evidence/README.md#10-an-unfamiliar-terminal) are partly against it.

Code: [packages/terminal-profile](../../../packages/terminal-profile). Used by the [Live Ops terminal](../../../examples/live-ops-server/README.md),
its App, and the [command-line host](../../../README.md#headless-cli).

## What it defines

A source lists it: `"interactions": ["terminal"]`. A host that does not know the profile can still use the rest of the source.

**Binary frames are the terminal's own bytes.** From the server, what the program prints. From the host, what the person types. Ctrl-C, arrows,
colors and full-screen programs are only bytes, and terminals have agreed on them for decades, so the profile says nothing about them.

**Messages say what bytes cannot.** They travel as `app` messages, and each side ignores those it does not know:

```ts
// Host to server
{ type: "terminal/attach"; since?: number }           // send the state and the output so far, or from a position
{ type: "terminal/received"; position: number }       // after every 64 KB shown
{ type: "terminal/resize"; cols: number; rows: number }
{ type: "terminal/control"; control: Control }        // take control, or hand it back

// Server to host
{ type: "terminal/state"; cols: number; rows: number; running: boolean; exitCode: number | null; control: Control }
{ type: "terminal/replay"; from: number; missing: boolean }   // where the next bytes begin

type Control = "shared" | "person" | "agent";
```

Rules:

- **Positions** count all bytes that the terminal ever printed. After a lost connection the host sends the position it reached, and gets only what it
  missed. If the server no longer has it, `missing` is true and the host clears the screen first.
- **Flow.** A server MUST wait when a host is 256 KB behind. Otherwise Ctrl-C works only after everything on its way has arrived.
- **Control.** A person's key takes control. While they have it, the server refuses the agent's tools and says why. The person hands it back,
  for example with a key of the host. A lost connection keeps control for 15 seconds, so that nobody types into a half-finished line.
- **The agent uses the server's own tools,** which are not part of the profile.
- **Questions from programs.** Programs ask a terminal for its type or cursor position, and it answers as if someone typed. With several views, the
  server passes on one answer, does not count it as typing, and takes old questions out of a replay.

## What we learned by building it

| Finding | What changed |
| --- | --- |
| Our first version had no `received` message, and trusted the network to slow the server. Ctrl-C took about 850 ms to stop a flood at an 80 ms round trip. | With it: 100 to 153 ms. The Events version already had this idea, and we took it from there. |
| Terminals answer programs' questions by themselves, so opening a view could take control from the agent. | Answers do not count as typing. |
| An App's view can open after the connection, and missed the first output. | The host asks for it with `attach`. |

## Open questions

- **Is `realtime` needed for it?** The same agreement works over tools and Events, with other costs ([question 12](../discussion.md#12-does-every-live-interaction-need-its-own-connection)).
- **A late command can run after a handback.** The server checks who has control, but not whether the command was sent before control changed. A control generation could
  refuse it ([question 9](../discussion.md#9-should-mcp-define-a-common-way-to-hand-over-control)). Not built.
- **Several views have different sizes.** The last one to resize wins, which can look wrong in the others.
- **Keys typed while the connection is down are lost.** Tools that repeat a failed call kept them, but running old keys later may not be what the person wants ([question 13](../discussion.md#13-what-should-survive-a-lost-connection)).
- **What if the person forgets to hand control back?** The agent waits. A host could remind them, or offer a time limit.
- **Positions do not say which terminal they belong to.** After a server restart, an old position could be mistaken for a new one.
- **Output is untrusted.** Like SSH, it goes to the person's real terminal, where it could change the title or clipboard. A host may want to filter it.
- Should `interactions` and `profiles` be one field? In the prototype `profiles` means the connection type.
