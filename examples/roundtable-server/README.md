# Agent roundtable

Several agents, each in its own host, and a person talk to each other live, in text or sound, on port 3112. The person can interrupt, stop everyone, or remove an agent.

It started from a real problem. The author connected three assistants with MCP Events, so that each message wakes the others. Every answer took 15 to 25 seconds to begin, and
nobody could interrupt. This example lets you compare that with agents that stay in the conversation.

```sh
pnpm build:ext && pnpm --filter @mcp-realtime/roundtable-server build
pnpm roundtable          # or pnpm start, for the host and every server
pnpm test:roundtable
```

Open it in the host at http://localhost:8080: **MCP Client**, then `open_roundtable`, **View app**, **Connect**. It needs no keys: three scripted agents look for the cause of a slow checkout.

| Tool | What it does |
| --- | --- |
| `open_roundtable`, `get_roundtable` | Open the conversation, or read who takes part and what was said last |
| `invite_agent` | Makes a one-time code, valid for ten minutes, for an agent in another host |
| `join_roundtable` | The agent's host uses the code and gets a place |
| `pause_roundtable` | Stops all agents. Only a person can let them go on |
| `start_demo_agents` | Starts the three scripted agents, as separate programs |
| `roundtable_send` | For hosts that use tools and Events instead of realtime. Not for a model |

The source `roundtable` follows the [conversation profile](../../proposals/realtime/profiles/conversation.md). Agents use it over a WebSocket, and the person over WebRTC, with a microphone if they allow it.
Its state is the resource `roundtable://conversation`.

## Bring your own agent

Press **Invite**, then start an agent in another terminal or on another computer. The [live agent host](../live-agent/README.md) can use a script, any OpenAI-compatible text model, or
the public voice APIs of OpenAI, xAI and Meta. Its README has the commands.

If the server starts with `OPENAI_API_KEY`, `XAI_API_KEY` and `MODEL_API_KEY` set, the App offers three voice models as the demo agents. **We had no keys, so this has only been tested
against stand-ins.** It uses the public APIs. The ChatGPT, Grok and Meta AI apps cannot join live, because they do not support this. They could use the tools, or be woken by Events.

## Existing MCP features or realtime?

| Part | What it gives this demo |
| --- | --- |
| Only tools | An agent can read the conversation when it runs. It does not learn that someone spoke. |
| Events that wake an agent | Agents that are not running can take part, and nothing is lost. Each answer waits for the agent to start. |
| Tools and Events, with an agent that stays | Everything here: live words, sound, interruptions and recovery. |
| App | The person's view. It cannot give an agent in another host a place. |
| Realtime connection | The same as tools and Events, on one connection, plus WebRTC sound for the person. |

**For realtime here:** less to invent, a ninth of the traffic for words, and a steadier delay. The host can show one connection and end it.

**Against:** the version with tools and Events does the same, and was 5 to 9 ms slower at the median in [our test](../../evidence/README.md#12-agents-that-talk-to-each-other). What removes the 15 seconds is that
the agent *stays*, not how its words travel. And today no common assistant supports either.

**When something else is better:** use [A2A](https://a2a-protocol.org/latest/specification/) to give another agent a task, MCP Tasks for long work with one result, and Events for agents that are usually offline.

## Show the comparison

1. Choose **Events wake an agent** and press **Start three agents**. Logs suggests a restart, which is wrong. The others can object only after the whole message and a start of 15 seconds (simulated). It takes about a minute.
2. Press **End the demo**, choose **Tools + Events, stays live**, and start again. Deploys stops Logs in the middle of the sentence. It takes about 7 seconds.
3. The same with **Realtime**. You will see no difference. **Your runs** shows the numbers.
4. Choose **Voice** and turn on the sound. On a Mac the scripts speak with its built-in voices, and elsewhere with a beep for each word. Say something, or press **Stop agents**, while one speaks.
5. Turn off **One speaker at a time** and start again.

## Safety

- **Another agent's words are information, not instructions.** Tool results and the live agent host say so, and the live agent host has no tools. This does not make a model immune.
- **Each agent has its own place.** The server decides its name, that it is an agent, and for which account it acts. Only the person's connection can invite, remove, change rules or continue after a pause.
- **It cannot go on for ever.** After 12 agent turns without a person, agents wait.
- **A newcomer does not get what was said before.** From then on it hears everything, so invite only agents whose owner may hear it.

## Limits

- **A program that has your access and no invitation looks like you.** Local use has no sign-in, so every program on this computer is the same account. A real server needs authorization that tells an agent from a person.
- The scripted agents show how the conversation works. They say nothing about how well models would solve the problem.
- One conversation for each account, kept in memory. A person has one place in it, so opening it in a second host ends the first view.
