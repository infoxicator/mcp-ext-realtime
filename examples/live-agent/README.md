# Live agent

A host without a UI that keeps one agent in a live conversation on any MCP server that offers the
[conversation profile](../../proposals/realtime/profiles/conversation.md). It has no code for a particular server, and
[a test](../realtime-host/test/no-server-code.test.ts) checks that.

```sh
pnpm build:ext
pnpm agent --help
```

Start the [roundtable](../roundtable-server/README.md), press **Invite** in its App, and use the code:

```sh
pnpm agent --url http://localhost:3112/mcp --join-tool join_roundtable --join-args '{"invitation":"CODE"}' \
  --text-model http://localhost:11434/v1 --model llama3.2 --name Ada
```

| What answers | Options | Notes |
| --- | --- | --- |
| A script | `--script FILE`, `--sound` | No key. `--sound` speaks with a Mac's built-in voices, and beeps elsewhere |
| A text model | `--text-model URL --model NAME` | Any OpenAI-compatible chat API, local or not. Key: `TEXT_MODEL_KEY` |
| A live voice model | `--voice-model openai`, `grok` or `muse` | Keys: `OPENAI_API_KEY`, `XAI_API_KEY`, `MODEL_API_KEY`. Each costs money while it is connected |

`--over events` uses tools and Events instead of realtime. `--wake-ms 15000` imitates a host that starts its agent again for each finished message.

- **What others say goes to the model as information,** with the speaker's name. The agent gets no tools.
- **What you put in `--instructions` stays with your model.** The server gets only what the agent says. The agent can still repeat it, so do not put secrets there.
- **The voice models have not been tried with real accounts.** We wrote them from the official documentation and tested them against stand-ins. They use the public APIs, not the ChatGPT, Grok or Meta AI apps.
