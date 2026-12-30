# Every demo in ChatGPT (`chatgpt-gateway`)

Runs 12 of the demo servers behind one MCP address, so that ChatGPT needs one connector and the [Chrome extension](../../extensions/chatgpt-channels-polyfill/README.md) needs one URL.

```bash
pnpm install && pnpm build:ext && pnpm build:demos
pnpm chatgpt                           # all demos, with a public tunnel for ChatGPT
pnpm chatgpt car-telemetry live-ops    # some of them, with fewer tools for the model
pnpm chatgpt --local                   # no tunnel: ChatGPT cannot call the tools
pnpm chatgpt --computer-sound          # Voice can also hear the apps on this Mac, through the extension
```

It prints the addresses and the steps. It needs `cloudflared` or `ngrok`, or set `PUBLIC_URL` to your own tunnel to port `3121`. The demos use their own ports, 100 above the usual ones, so `pnpm start` can run at the same time.

## Two addresses

| | `http://localhost:3120/mcp` | `https://<tunnel>/<key>/mcp` |
| --- | --- | --- |
| For | The extension, on this computer | ChatGPT's servers |
| Tools and App resources | Yes | Yes |
| `realtime/list`, `open` and `close` | Yes | No |
| Who may use it | Programs on this computer, and extensions. Web pages get `403` | Whoever has the key |
| A shell, in the terminal demo | Yes | Only with `--allow-shell` |

Both also have `/<demo>/mcp` for one demo, such as `/car-telemetry-server/mcp`. If two demos have a tool with the same name, each gets its demo's name in front.

**Keep the public address secret.** Whoever has it can use the demos until you stop them, including the remote browser. The key is in `.address-key`, which Git ignores. Delete the file for a new key.

Without `--allow-shell`, ChatGPT cannot start a shell, or type into one that you started. The check comes just before the keys are sent, so do not rely on it if you start a shell at the same moment.

## Limits

- The [agent roundtable](../roundtable-server/README.md) is left out. It can start agents that use your own model, and it has not been tested in ChatGPT.
- [Computer Ears](../computer-ears-server/README.md) needs `--computer-sound`. It can record what this computer plays, so neither its source nor its tools are on the public address, and the local one then accepts no other extension than ours.
- MCP Events and resource subscriptions are not passed on. The extension gives ChatGPT the live state instead.
- OpenAI's models refuse a tool whose input is a union at the top. `doc_apply_edit` has one, so the gateway describes it as one object. The server still checks the real rules.
- A free `cloudflared` address changes at each start. Then change the connector's address in ChatGPT too.

```bash
pnpm --filter @mcp-realtime/chatgpt-gateway test
```
