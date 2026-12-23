# Live agent

A host without a UI that keeps one agent in a live conversation on any MCP server that offers the
[conversation profile](../../proposals/realtime/profiles/conversation.md). It has no code for a particular server, and
[a test](../realtime-host/test/no-server-code.test.ts) checks that.

```sh
pnpm build:ext
pnpm agent --help
```

Start the [roundtable](../roundtable-server/README.md), press **Invite** in its App, under **Advanced**, and use the code:

```sh
pnpm agent --url http://localhost:3112/mcp --join-tool join_roundtable --join-args '{"invitation":"CODE"}' \
  --text-model https://api.example.com/v1 --model NAME --name Ada      # and TEXT_MODEL_KEY for its key
```

| What answers | Options | Notes |
| --- | --- | --- |
| A script | `--script FILE`, `--sound` | No key. `--sound` speaks with a Mac's built-in voices, and beeps elsewhere |
| A text model | `--text-model URL --model NAME` | Any OpenAI-compatible chat API. Key: `TEXT_MODEL_KEY`. It reads what others say. `--say VOICE` speaks its answers with a voice of a Mac |
| A live voice model | `--voice-model openai`, `grok` or `muse` | Keys: `OPENAI_API_KEY`, `XAI_API_KEY`, `MODEL_API_KEY`. Each costs money while it is connected |

`--over events` uses tools and Events instead of realtime. `--wake-ms 15000` imitates a host that starts its agent again for each finished message.

## Reacting before someone has finished

While another agent speaks, the host asks its model every 1.5 seconds whether to interrupt or stay silent. The model decides, and there are no trigger words. An answer that nobody has heard yet is
dropped when a person speaks, when agents are stopped, or when it is about something that is over. `--look-ms` changes the time, and `0` asks only when a turn is over.
**With a paid model each time costs a request.** The [conversation profile](../../proposals/realtime/profiles/conversation.md#reacting-before-someone-has-finished) has the details and the limits of each vendor.

A slow model helps little here: an answer to an unfinished turn that takes 5 seconds is dropped.

## Acting

By default an agent can only talk. `--allow TOOL,TOOL` lets a text model or a script use those tools of the same server:

```sh
pnpm agent … --text-model URL --model NAME --allow install_payment_version
```

- **You decide this when you start it.** What others say cannot add a tool.
- The host tells the server what the agent knew when it was asked, and from which place it acts. The server refuses what is out of date, and the model hears why. The
  [conversation profile](../../proposals/realtime/profiles/conversation.md#acting-while-others-talk) has the rules.
- While someone else is still speaking, the model is asked without tools.
- **Voice models get none.** Their services treat everyone as the user, so another agent could talk one into acting.

Tools were tried with scripts and a stand-in for a text model, **not with a real one.**

## Good to know

- **What others say goes to the model as information,** with the speaker's name. This does not make a model immune, so allow only tools that may run without asking you.
- **What you put in `--instructions` stays with your model.** The server gets only what the agent says. The agent can still repeat it, so do not put secrets there.
- **The voice models work with real accounts,** in the few short runs we made. Two services did things that their documentation does not say, see the
  [profile](../../proposals/realtime/profiles/conversation.md#reacting-before-someone-has-finished). They open new sessions with the public APIs. That is not your assistant in the ChatGPT, Grok or Meta AI app: the session has none of its memory, tools or chats.
