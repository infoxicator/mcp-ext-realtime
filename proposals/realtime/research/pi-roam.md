# What Pi Roam means for the realtime proposal

Looked at on 2026-12-22. Pi Roam is a public alpha, launched 2026-12-21. Its source is in the
[Pi repository][pi], read at commit [`617e7da`][pi] (version 1.11.0, plus later commits). I read the
code and docs but did not run it. The proposal and contract were read as uncommitted drafts on the
same day.

> **Later note, 22 December 2026.** We used this research to call shared documents and whiteboards weak examples. That went too far. It
> shows that an agent *can* take part by reading on demand, not that following along has no value. See
> [decisions.md](../decisions.md#why-we-widened-the-scope-again). The text below is unchanged.

## Conclusion

**A Pi Roam-style shared app can be an MCP server today, and mostly does not need `realtime`.**
The server holds the shared state and decides who may do what. People on different hosts, and their
agents, meet there. Presence, roles, invitations and conflict handling are the server's application
data. None of them needs a new protocol.

**Pi Roam is evidence against one of our examples.** Its shared documents and whiteboards never tell
the agent what a person changed. The agent reads the current state when it needs it, and a person
says "look at this" when it matters. For apps like these, tools, an MCP App and resource
subscriptions are enough. `realtime` still has a case for audio, video, shared browsers and state
that changes faster than a model can usefully ask.

**Two small contract edits are worth making.** No new methods, fields or message types.

1. Say who the "caller" is, and stop treating the message's path as proof of who acted.
2. Say that an observation is for one connection, and that anything the model must not miss has to
   stay in it.

I looked for a third and found none that passes the bar.

## How Pi Roam works

Everything here was confirmed in source or docs at the commit above, unless marked *inferred*.

### 1. Plugins and apps

- A plugin is a folder with a `plugin.json` and up to three parts: `server.ts`, `worker.ts` and
  `web.tsx` ([plugins.md][p-shape]).
- The server part runs once per installation as trusted code. The worker part runs once per session
  as that session's agent. The web part runs in each browser tab as the signed-in person
  ([plugins.md][p-where]).
- Owners install from npm, git or a folder. Agents with access to the machine can also write and
  load plugins ([pi-roam.md][p-install]).
- **Plugins are not sandboxed.** One exception is an HTML widget, which runs in an isolated frame
  ([README][widgets]). Agents also run unsandboxed: roles limit what they do inside Roam, "not what
  they can do in a shell" ([launch post][post]).

### 2. Shared state

- **Model:** the server owns the state, in SQLite ([server.ts][sqlite]). Clients never write to their
  own copy. They call a method and see the result, with optional optimistic display
  ([page.md][optimistic]).
- **On the wire:** a WebSocket. A client holds an object, gets a full snapshot, then a change per
  commit. If it falls behind, changes are merged and it gets the latest. Cursors use a separate
  lossy event type ([message.ts][wire], [design.md][events]).
- **Conflicts** are settled by each plugin, in arrival order at the server:
  - A whiteboard change updates only the fields it names, in one transaction, and skips items that
    are gone ([store.ts][board-change]).
  - Text gives each character an ID, so edits merge ([target-api.md][text]).
  - In a widget's JSON state, the last change to a key wins ([README][widgets]).
- **Reconnecting:** the client retries and takes a new snapshot ([connection.ts][reconnect],
  [design.md][recovery]). Offline, the page opens but has no data ([page.md][offline]).

### 3. Several people and an agent

- A session has one main agent, which everyone shares, plus subagents it starts
  ([pi-roam.md][p-agents]).
- **Presence is the open connection.** Holding the object is being there; losing the link is leaving
  ([design.md][presence]).
- **Identity comes from the authenticated link,** never from the message. The whiteboard stamps every
  item and cursor with the caller ([server.ts][stamp]).
- The model is told who wrote each input, by a block that only the host writes
  ([senders.ts][senders]).
- **A person and the agent at once:** both edits reach the server and are settled as above. An agent's
  text edit must match the current text exactly once, or it is refused ([thing-text.ts][replace]). A
  message sent while the agent works either joins the current run or waits ([Durable README][steer]).

### 4. How the agent sees changes

This matters most for our design.

| State | What the agent gets |
| --- | --- |
| Whiteboard | **Nothing on its own.** It calls `view` or `read`. A person can send the region they are looking at, with a note, or mention the board. ([worker.ts][board-worker], [sends.ts][board-send]) |
| Document | **Nothing on its own.** It calls `read`. Comments arrive as the person's message. ([README][docs-plugin]) |
| Widget state | It calls `state`. ([README][widgets]) |
| Widget errors | **Included in the model request while there are any,** latest version only, labelled untrusted. ([worker.ts][widget-errors]) |

So the plugin decides, and for people's edits the built-in plugins chose "ask".

The widget errors work almost exactly like our observation: current state, older versions dropped,
read when the model is about to run, marked untrusted. That supports the *shape* of observations. It
does not support using them for every shared app.

The comparison has a limit. In Roam, people and the agent share a conversation, so a person can point
at things. If Ben is on another host, Ana's host gets no message from him. *Inferred:* the
need to learn about others' changes is therefore stronger across hosts than inside Roam.

### 5. How the agent acts

Through tools only. A tool and a person's click call the same server method, and the server knows
which one called ([worker.ts][board-worker], [server.ts][stamp]). This matches our rule.

### 6. Roles, views and invitations

- Roles are Viewer, Participant, Editor and Admin, per place or item. Each kind of item says which role
  may do what ([pi-roam.md][p-roles]).
- **The server enforces them.** A caller who was not granted a method cannot call it, and access changes
  apply to open connections ([design.md][admission]).
- **The agent has its own role,** separate from the person's. Clearing a whiteboard is for people only
  ([contract.ts][wipe]).
- Custom views are the plugin's page showing what the person was granted
  ([board-view.tsx][view]). *Inferred:* I found no separate "view per role" feature.
- An invitation is a link with a role, a number of uses and an expiry
  ([target-api.md][invites]).

### 7. Remote devices

- With your own tunnel or proxy, you add the host name Roam should accept ([README][public-address]).
- With Radius, the server opens one outbound WebSocket to a relay, and browsers reach it through that
  ([remote-link.ts][radius]). Roam decides who has access and Radius copies the list
  ([radius-sharing.md][radius-rule]).

### 8. MCP

- **Roam is an MCP client, for tools.** It supports Streamable HTTP and stdio
  ([README][mcp-plugin]).
- **I found no MCP Apps support in Roam.** The Pi CLI explicitly leaves out `ui://` resources
  ([mcp.md][mcp-apps]).
- I found no way for Roam to act as an MCP server.
- **A server's sign-in belongs to the place, not to each person** ([README][mcp-signin]). *Inferred:*
  an MCP server sees everyone in that place as one caller.
- Roam drops a tool result's `_meta` before the model's code sees it ([code-mode-tools.ts][mcp-meta]).
  Our handoff reference would be ignored, and the rest of the result still used, as the contract
  intends.

## What covers each ability

| Ability | Covered by | Change needed |
| --- | --- | --- |
| Shared, saved state | Server's own data | None |
| Agent reads and acts | Tools | None |
| Merging and conflicts | Server's own data | None. Offer narrow edits and refuse stale ones. |
| Person's live view, cursors | MCP App with its own connection | None. Passing `app` messages to an App belongs in the Apps extension. |
| Person points the agent at something | `ui/message` or `ui/update-model-context` in an App | None |
| Agent learns that state changed | [Resource subscription][subs], then a read | None, for slow changes |
| Agent learns that something happened | [Events][events-ext] | None |
| Agent follows video, audio or fast state | **Realtime** | None |
| Who is present | Server counts open connections | None, once "caller" is defined (edit 1) |
| Who did what | Server, from the authorized caller | **Edit 1** |
| Telling my model what your agent did | Tool result or observation text | **Edit 2** |
| Roles, custom views | Server, on each tool call and `realtime/open` | None |
| Agent has fewer rights than its user | Host approval, or a narrower token | None. Not enforceable by the server when both use one token. |
| Invitations | Server's own link and sign-in | None |
| One shared agent for several people | Host | None. Not a server's concern. |
| Tunnels and relays | Deployment, or TURN for WebRTC | None |
| Installing plugins and page code | Host | None. This would make MCP an app platform. |

## Several people on different hosts

**It already works, because the server holds the shared state.** Each host opens its own connection to
the same source, each with its own authorization. Nothing in the contract assumes only one.

| Question | Answer |
| --- | --- |
| Presence | The server knows which connections are open. It can put names in the App and the observation. It cannot tell whether a person is watching or only a model is connected. |
| Identity | It works if the server maps the token to an account. The contract does not say so, and that is a real gap (edit 1). The host's name is available from [`clientInfo`][clientinfo], for display only. |
| Roles | The server checks each call. When access drops, it can send `ended` with `insufficient_authorization`, and the host can reopen with less access. |
| Another person's agent | The server can say "Ben's agent moved Launch to Friday". The host needs no special code. |
| Several people in one host | They may look like one person, as in Roam. This is an authorization question, and `realtime` should not solve it. |

## Where our design is wrong or heavier than needed

1. **"The path tells them who acted" is wrong when Apps are involved.** An App can also call tools
   ([Apps specification][apps-calls]), so a person's click can arrive as `tools/call`. The proposal's
   "tool calls come from the model" has the same problem.
2. **The proposal's comparison misses the best alternative.** For "model follows live state with no
   App" it lists repeated tool calls. A subscribed resource is better: the server says it changed, and
   the host reads the latest. At two updates a second or less, that is close to an observation. Realtime
   saves a request per update and shares a connection with media. The proposal should say this, and the
   evidence work should test it.
3. **Shared documents and boards are weak examples.** Lead with cameras, voice and shared browsers.
4. **Observations have the right shape,** and acting through tools is right. Pi Roam does both.
5. **We were right not to add state sync.** Roam uses three different conflict rules in three plugins.
   A single protocol rule would fit none of them well.

Points 2 and 3 are for the proposal, not the contract. I did not edit either file.

## Example: one board, two hosts

A planning board on one MCP server. Ana uses Claude and may edit. Ben uses ChatGPT and may only view at
first. This assumes both hosts support the extension; I have not confirmed that either does.

**✗** marks what the contract cannot do today. **△** marks what works only if the server author guesses
the right rule.

| # | Step | Message | Contract |
| --- | --- | --- | --- |
| 1 | Ana asks for the board | `tools/call open_board` → text, plus `_meta` with `sourceId: "board-7"` | ✓ |
| 2 | Claude connects | `realtime/open {sourceId: "board-7", profile: "websocket"}` → `connectionId: "rt_a"`, `url`, `ticket` | ✓ |
| 3 | Ana's model gets the state | `observation seq 1: "3 cards. Ana is here."` | ✓ |
| 4 | Ana invites Ben | `tools/call invite {role: "viewer"}` → link. Ben signs in on the server's site and adds the server to ChatGPT. | ✓, outside MCP |
| 5 | ChatGPT finds and opens the board | `realtime/list` → includes `board-7`; `realtime/open` → `rt_b` | ✓ |
| 6 | Both models can see who is there | To each: `observation: "3 cards. Ana and Ben are here."` | △ edit 1: the server needs an account, not a token |
| 7 | Ben's board draws live | `app {payload: …}` reaches ChatGPT, which must pass it to the App | ✗ No defined route from host to App. An App using its own connection avoids this. |
| 8 | Ben's agent tries to edit | `tools/call move_card` → `isError: "Ben can view, not edit."` | ✓ |
| 9 | Ana makes Ben an editor by clicking in the App | App → host → `tools/call set_role` | △ edit 1: arrives like a model's call |
| 10 | Ben's agent moves a card | `tools/call move_card {card: "Launch", to: "Fri", from: "Thu"}` → "Moved" | ✓ |
| 11 | Ana's agent moves the same card at once | `tools/call move_card {card: "Launch", to: "Mon", from: "Thu"}` → `isError: "Ben's agent moved it to Fri. Read again."` | ✓ The server's rule |
| 12 | Ana's model learns what happened | To Ana: `observation: "Launch is Fri. Last changes: Ben's agent moved Launch, Thu to Fri."` | △ edit 2: a separate "Ben moved it" observation could be dropped |
| 13 | Ana's idle agent should react | Host decides whether to start a turn. If it must, use an Event. | ✓ By design |
| 14 | Ben is removed | To Ben: `ended {reason: "revoked"}`, then close. To Ana: `observation: "Ana is here."` | ✓ |

**Without `realtime`:** drop steps 2, 5 and 14's `ended`. Observations become a subscribed resource, and
the App opens its own connection. Everything else is the same. This is why a board is a weak
example for the proposal.

## Recommended changes, in order of value

### 1. Say who the caller is

In `contract.md`, **Acting**, replace:

> `app` messages from the host are the user's input. Servers MUST NOT trust an `actor` field in a
> payload; the path tells them who acted.

with:

> `app` messages from the host are input from the user's side. Servers MUST take who acted from the
> authorized caller, never from an `actor` field in a payload. The path is only a hint about whether the
> person or the model acted, because an App can also call tools. Servers MUST NOT use it to grant access.

In **Authorization and lifetime**, add as the first item:

> The caller is the account that authorized the request, as the server identifies it. It MUST stay the
> same when the access token is refreshed. Several connections, also from different hosts, can belong to
> one caller.

- **Enables:** correct names, presence and roles across hosts, and closing a connection after a token
  refresh. The need is real: the unfinished core package identifies a caller by a hash of the access
  token unless told otherwise. By default, one person would count as two on two hosts, and as someone
  new after a refresh.
- **Strongest argument against:** this is ordinary OAuth practice, and a server author should know it.
  Some tokens also identify no person, so "account" is sometimes only a client or a service.

### 2. Say what an observation is for

In `contract.md`, **Rules for observations**, add:

> - An observation is for one connection. It MUST contain only what that caller may see, and can differ
>   between callers.
> - Older observations are dropped. If the model must know about a change, such as who made it, keep it in
>   the state for a while ("Last changes: …"), or use an Event if it must not be missed.

- **Enables:** telling one model what another person's agent did, without a new message type. It also
  prevents a server from sending everyone the same text when they have different access.
- **Strongest argument against:** the first rule follows from authorization, and the second from "replaces
  the previous one". It adds text without adding an ability.

### Considered and rejected

| Idea | Why not |
| --- | --- |
| Participant list, presence message or roles in the contract | The server already has these, and every app needs different ones. |
| State sync or merge rules | Application data. See point 5 above. |
| A stale-state check on tool calls | A tool can take the expected old value, as in step 11. |
| Removing `seq` | Both transports are ordered by default, so it adds little. Core already uses it, so removing it saves less than it costs. |
| Passing live traffic to Apps | A real gap (step 7), but it belongs in the Apps extension, as the proposal says. |

## Effect on work in progress

Read on 2026-12-22 from uncommitted work on `realtime/core`, which may have changed.

- **Edit 1 affects core slightly.** The wire format does not change. `defaultCaller` in `registry.ts`
  hashes the token, which would break the new rule. It needs a stable account from the server
  whenever requests are authorized. The `identifyCaller` option already exists.
- **Edit 2 needs no core change.** `publishObservation` already works per connection and has the caller.
  Example servers should build the text per caller if access differs.

## Not confirmed

- Nothing was run. Reconnection, merging and access changes are from code and docs, not tests I ran.
- Radius's relay is not in this repository. Only Roam's side and Radius's public docs were read.
- Pi Roam's reference docs include plans. Where possible I checked the code for the claims above; the
  invitation, text-merging, presence, recovery and live access-change claims rest on the docs.
- Whether Claude or ChatGPT subscribe to resources, or give updates to the model. This decides how
  strong the resource alternative is in practice.
- That observations beat a subscribed resource for any source without media. Nobody has measured it.

[pi]: https://github.com/earendil-works/pi/tree/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam
[post]: https://earendil.com/posts/pi-roam/
[p-shape]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/docs/plugins.md#L5-L26
[p-where]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/docs/plugins.md#L28
[p-install]: https://docs.earendil.com/pi/latest/roam#plugins
[p-agents]: https://docs.earendil.com/pi/latest/roam#sessions-and-agents
[p-roles]: https://docs.earendil.com/pi/latest/roam#roles
[widgets]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/html-widgets/README.md
[sqlite]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/src/server.ts#L384
[optimistic]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/docs/page.md?plain=1#L359-L363
[wire]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/packages/chord/src/link/message.ts#L93-L212
[events]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/packages/chord/docs/design.md?plain=1#L3136-L3142
[board-change]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/canvas/store.ts#L227-L257
[text]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/docs/target-api.md?plain=1#L887-L894
[reconnect]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/packages/chord/src/surfaces/connection.ts#L1-L6
[recovery]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/packages/chord/docs/design.md?plain=1#L691-L697
[offline]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/docs/page.md?plain=1#L965
[presence]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/packages/chord/docs/design.md?plain=1#L3667-L3686
[stamp]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/canvas/server.ts#L45-L49
[senders]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/harness/senders.ts#L9-L17
[replace]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/src/things/thing-text.ts#L754-L777
[steer]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/packages/durable/README.md?plain=1#L652-L653
[board-worker]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/canvas/worker.ts#L1-L5
[board-send]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/canvas/sends.ts#L43-L103
[docs-plugin]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/markdown-documents/README.md
[widget-errors]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/html-widgets/worker.ts#L337-L375
[admission]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/packages/chord/docs/design.md?plain=1#L1192-L1217
[wipe]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/canvas/contract.ts#L345-L361
[view]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/canvas/board-view.tsx#L90-L94
[invites]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/docs/target-api.md?plain=1#L4728-L4734
[public-address]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/public-address/README.md
[radius]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/radius/remote-link.ts#L1-L20
[radius-rule]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/docs/radius-sharing.md?plain=1#L48-L62
[mcp-plugin]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/mcp/README.md
[mcp-signin]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/mcp/README.md?plain=1#L110
[mcp-apps]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/packages/coding-agent/docs/mcp.md?plain=1#L275
[mcp-meta]: https://github.com/earendil-works/pi/blob/617e7da0bd6958c390fb4c2fa78b03a7fb4313e1/apps/roam/plugins/mcp/code-mode-tools.ts#L93
[subs]: https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions
[events-ext]: https://modelcontextprotocol.io/extensions/events/overview
[clientinfo]: https://modelcontextprotocol.io/specification/2026-07-28/basic
[apps-calls]: https://github.com/modelcontextprotocol/ext-apps/blob/28501ce9f6db6f3adf170915ebdbb2dac6915da3/specification/2026-01-26/apps.mdx?plain=1#L395-L402
