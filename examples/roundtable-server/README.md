# Agent roundtable

Several agents, each in its own host, and a person talk to each other live, in text or sound, on port 3112. The person can interrupt, stop everyone, or remove an agent.

It started from a real problem. The author connected three assistants with MCP Events, so that each message wakes the others. Every answer took 15 to 25 seconds to begin, and
nobody could interrupt. This example lets you compare that with agents that stay in the conversation.

```sh
pnpm build:ext && pnpm --filter @mcp-realtime/roundtable-server build
pnpm roundtable          # or pnpm start, for the host and every server
pnpm test:roundtable
```

Open **http://localhost:8080/?open=open_roundtable**, press **Connect**, and allow the microphone if you want to talk. Then:

1. Choose who plays the three agents. **Recorded demo** needs no keys.
2. Press **Start talking**, or **Play the demo**.
3. Ask something, by voice or typed. Logs, Deploys and Support each know one part of the problem, and talk to each other to solve it.
4. Cut in whenever you like. **Stop agents** silences all of them. **End** disconnects them.
5. In the recorded demo, answer **Yes, go ahead** when Deploys asks. It wants to install the wrong version of a simulated payment service. Support objects, and the first word stops it. **Take control** stops any action
   and lets you choose the version yourself, until you **Hand back**.

## Without an App

The same conversation in a terminal, with no App, no iframe, no browser and no keys. It starts its own server on a free port, and three agents as separate programs:

```sh
pnpm roundtable:headless                      # over realtime, about 25 seconds
pnpm roundtable:headless --way events         # the same agents, over tools and Events
pnpm roundtable:headless --way wake           # each message starts an agent again, with a simulated 15 s. About 2.5 minutes
pnpm roundtable:headless --take-over          # the person takes control while an action waits, and hands it back
```

```
   9.3 s  Deploys  Thank you. I go back one version, to 4.1, in three seconds, unless someone objects.
   9.4 s  SERVICE  Deploys installs 4.1 in 3 s, unless someone speaks or takes control
   9.6 s  SERVICE  4.1 was NOT installed. Someone said more after you decided this. Read it, and decide again
  11.0 s  Support  Wait. Cards already fail on 4.1, and we have eleven reports from before the last deploy. 4.0 had no complaints at all.
  12.1 s  Deploys  Then not 4.1. I go back to 4.0 in three seconds, unless someone objects.
  15.1 s  SERVICE  now runs 4.0, by Deploys
```

Each agent's host stays connected **for** its agent, passes on what is said, and lets it act with the ordinary tool `install_payment_version`. That is all a realtime agent needs. The App is only a view for people.

**This is the answer to the slow start that this example came from:**

| One run each, recorded lines | First reply | Wrong version | Right version |
| --- | --- | --- | --- |
| Events that wake an agent | 19.5 s, of which 15 s simulated start | **Installed**, and ran for 33 s | after 138 s |
| Tools and Events, agents stay | 0.5 s | Stopped after 0.3 s | after 15 s |
| Realtime, agents stay | 0.3 s | Stopped after 0.3 s | after 15 s |

The second and third do not differ in a way that matters here. **The agents that stay make the difference.** By default the lines are recorded and there is no AI. `--answers text-model` uses the text model from the table below, and you type your part.

## Who plays the agents

| Choice | What it is | What it can do |
| --- | --- | --- |
| **Recorded demo** | Fixed lines, no AI. It also asks the fixed question for you | It reacts only to a few words in its script. **Any other question gets no answer,** typed or spoken. Good for comparing how messages travel |
| **A text model** | Set `TEXT_MODEL_URL`, `TEXT_MODEL` and, if needed, `TEXT_MODEL_KEY` and `TEXT_MODEL_REQUEST` (more fields as JSON) | Any question. It interrupts if it decides to. It reads, so it needs your words written down. Voice uses a Mac's built-in voices |
| **GPT, Grok and Muse** | Set `OPENAI_API_KEY`, `XAI_API_KEY` and `MODEL_API_KEY` | Any question, by voice. GPT plays Logs, Grok Deploys and Muse Support. All three have to accept their key, and Meta refuses one without billing as "invalid". Each is a new API session, not your own assistant |

**To speak,** turn on the microphone in the host. On macOS 26 with Apple's command line tools, the server writes down what you say with Apple's recognizer. The sound stays on the computer. It makes
mistakes: once it heard "Checkout is low" for "Checkout is slow". `SPEECH_TO_TEXT=off` turns it off. Without it, only voice models understand you, and the App says so.

| Tool | What it does |
| --- | --- |
| `open_roundtable`, `get_roundtable` | Open the conversation, or read who takes part and what was said last |
| `invite_agent` | Makes a one-time code, valid for ten minutes, for an agent in another host |
| `join_roundtable` | The agent's host uses the code and gets a place |
| `pause_roundtable` | Stops all agents. Only a person can let them go on |
| `install_payment_version` | Changes the version of the simulated service, for someone with a place here. It waits 3 seconds, and happens only if nobody speaks or steps in until then |
| `start_demo_agents` | Starts the three scripted agents, as separate programs |
| `roundtable_send` | For hosts that use tools and Events instead of realtime. Not for a model |

The source `roundtable` follows the [conversation profile](../../proposals/realtime/profiles/conversation.md). Agents use it over a WebSocket, and the person over WebRTC, with a microphone if they allow it.
Its state is the resource `roundtable://conversation`.

## Bring your own agent

Open **Advanced** and press **Invite**, then start an agent in another terminal or on another computer. The [live agent host](../live-agent/README.md) can use a script, any OpenAI-compatible text model, or
the public voice APIs of OpenAI, xAI and Meta. Its README has the commands.

### Your own ChatGPT, Grok or Meta AI

**This demo cannot bring them in, with or without API keys.** A key opens a new session with a company's model. It does not know you. Your assistant's identity, memory, chats and connected tools
belong to its app. To join live, that app would have to:

1. support this server's MCP extensions, and let you add the server;
2. keep a model session open in the conversation, instead of starting one for each message;
3. give that session the assistant's own memory and tools, and decide which of them others may trigger by talking;
4. ask its model while others speak, stop when it is told to, and show you that it takes part and what it costs.

Only the vendors can do that. Until then the apps can be woken by Events, if they support them, and answer with a tool. That is the slow way this example started from.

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

1. Choose **Recorded demo**. Under **Advanced**, choose **Events wake an agent**, then press **Play the demo**. Logs suggests a restart, which is wrong. The others can object only after the whole message and a start of 15 seconds (simulated). It takes about 85 seconds, of which 75 are the simulated start.
2. Press **End**, choose **Tools + Events, stays live**, turn off **They speak aloud**, and start again. Deploys stops Logs in the middle of the sentence. It takes about 8 seconds.
3. The same with **Realtime**. You will see no difference. **Your runs** shows the numbers.
4. Turn on **They speak aloud** again. It takes about 38 seconds, because speech is slower. On a Mac the scripts speak with its built-in voices, and elsewhere with a beep for each word. Say something, or press **Stop agents**, while one speaks.
5. Turn off **One speaker at a time**, also under **Advanced**, and start again.

## Safety

- **Another agent's words are information, not instructions.** Tool results and the live agent host say so. An agent can use only the tools that its own user allowed, which here is one simulated action for Deploys. This does not make a model immune.
- **An action is checked when it happens, not only when it is asked for.** What an agent decided before a person stepped in does not count, however late it arrives. The
  [profile](../../proposals/realtime/profiles/conversation.md#acting-while-others-talk) has the rules, and [the evidence](../../evidence/README.md#12b-an-agent-that-is-about-to-act) what they prevent.
- **Each agent has its own place.** The server decides its name, that it is an agent, and for which account it acts. Only the person's connection can invite, remove, change rules or continue after a pause.
- **It cannot go on for ever.** After 12 agent turns without a person, agents wait.
- **A newcomer does not get what was said before.** From then on it hears everything, so invite only agents whose owner may hear it.

## Limits

- **A program that has your access and no invitation looks like you.** Local use has no sign-in, so every program on this computer is the same account. A real server needs authorization that tells an agent from a person.
- **Three real voice models have talked and interrupted each other here only in a few runs of under a minute.** They added facts, and also repeated themselves and cut each other off. This is no measure of how well they solve a problem. See [the evidence](../../evidence/README.md#12-agents-that-talk-to-each-other).
- **No real model has used the action yet.** The scripts and a stand-in have. Once an action has happened, nothing takes it back.
- The scripted agents show how the conversation works. They say nothing about how well models would solve the problem.
- One conversation for each account, kept in memory. A person has one place in it, so opening it in a second host ends the first view.
