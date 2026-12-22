import http from "node:http";
import type { AddressInfo } from "node:net";
import { sleep } from "../lib/util.js";

/** What it says, by who asks and what they heard last. Only this file knows these words. The host and the server do not. */
function answer(name: string, last: string): string {
  if (/still speaking/.test(last)) {
    return name === "Deploys" && /restart/.test(last) ? "No, a restart keeps the wrong setting. Roll the change back instead, please." : "PASS";
  }
  if (/gift/i.test(last)) return name === "Support" ? "Yes, gift cards work the whole time." : "PASS";
  if (name === "Logs" && /a person/.test(last)) {
    return "I would restart the payment service. It frees the connections at once. Then we watch the errors for ten minutes and write a report. After that we go home.";
  }
  if (name === "Support" && /restart keeps/.test(last)) {
    return "That fits what customers tell me. The first complaint came three minutes after two. Only cards fail, and nothing else does. I can tell them it is being fixed.";
  }
  return "PASS";
}

/** Has the API of a chat model, and fixed answers. It shows when agents are asked and heard, and nothing about judgment. */
export async function standInModel(): Promise<string> {
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> };
    const text = answer(/name here is (\w+)/.exec(messages[0]!.content)?.[1] ?? "", messages.at(-1)!.content);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    // About as slow as a fast hosted model.
    await sleep(300);
    for (const word of text.match(/\S+\s*/g) ?? []) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: word } }] })}\n\n`);
      await sleep(20);
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}
