/** The conversation as a page, to check with your own eyes what the model had to go on. The host does not need it. */
import type { AgentMessage } from "../../realtime-host/src/agent-protocol.js";

const escape = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
const nice = (text: string) => text.split("\n").map((line) => {
  try { return JSON.stringify(JSON.parse(line), null, 1).replace(/\[\s+([^[\]{}]*?)\s+\]/g, (_, inner: string) => `[${inner.replace(/\s+/g, " ")}]`); } catch { return line; }
}).join("\n");

export function asPage(model: string, incident: string, messages: AgentMessage[]): string {
  const parts = messages.map((message) => {
    if (message.role === "user") return `<section><h2>User</h2><pre>${escape(message.content)}</pre></section>`;
    if (message.role === "assistant") {
      return `<section class="model"><h2>Model</h2>${message.content ? `<pre>${escape(message.content)}</pre>` : ""}${
        (message.toolCalls ?? []).map((call) => `<p><b>${escape(call.name)}</b> <code>${escape(JSON.stringify(call.arguments))}</code></p>`).join("")}</section>`;
    }
    return `<section><h2>Result of ${escape(message.name)}${message.isError ? " (failed)" : ""}</h2><div class="pictures">${
      (message.images ?? []).map(({ data }, i) => `<img alt="Picture ${i + 1}" src="data:image/jpeg;base64,${data}">`).join("")
    }</div><details><summary>${message.content.length} characters</summary><pre>${escape(nice(message.content))}</pre></details></section>`;
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>What the model received</title><style>
:root{color-scheme:light dark}body{font:16px/1.5 system-ui;max-width:900px;margin:2rem auto;padding:0 1rem}section{border-top:1px solid #8886;padding:.5rem 0}
h1{font-size:1.4rem}h2{font-size:1rem;margin:.3rem 0}.model{padding-left:1rem;border-left:4px solid #3a7bd5}pre,code{white-space:pre-wrap;overflow-wrap:anywhere;font-size:.85rem}
.pictures{display:flex;flex-wrap:wrap;gap:6px}img{width:200px;max-width:48%}</style>
<h1>What the model received</h1><p>${escape(model)}, incident ${escape(incident)}. Nothing here is hidden or added.</p>${parts.join("\n")}</html>\n`;
}
