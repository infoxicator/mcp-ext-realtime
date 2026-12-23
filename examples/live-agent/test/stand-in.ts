import http from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { SOUND_FRAME_MS, SOUND_RATE } from "@mcp-realtime/conversation-profile";
import { WebSocketServer, type WebSocket } from "ws";

/**
 * Sound that a stand-in can understand without speech recognition: every word is a level. What is heard comes only from
 * the sound, so a test fails if the sound did not arrive, or not in time.
 */
const vocabulary: string[] = [];
const FRAME = SOUND_RATE * SOUND_FRAME_MS / 1000;
export function voice(text: string, wordMs: number): Int16Array[] {
  return text.split(/\s+/).filter(Boolean).flatMap((word) => {
    if (!vocabulary.includes(word)) vocabulary.push(word);
    const frame = new Int16Array(FRAME).fill(1_000 + vocabulary.indexOf(word));
    // A short pause keeps the same word twice apart.
    return Array.from({ length: Math.round(wordMs / SOUND_FRAME_MS) }, (_, i) => i ? frame : new Int16Array(FRAME));
  });
}
/** The words in frames of sound. */
export function understand(frames: Int16Array[]): string {
  const words: string[] = [];
  let last = 0;
  for (const frame of frames) {
    const level = frame[0] ?? 0;
    if (level >= 1_000 && level !== last) words.push(vocabulary[level - 1_000] ?? "?");
    last = level;
  }
  return words.join(" ");
}

export interface Question {
  /** Everything it heard and was told so far, in order. */
  heard: string[];
  /** Only the words that others said. */
  words: string;
  /** The same, since it was last asked. */
  news: string;
  /** Who spoke last, as it was told. */
  speaker?: string;
  /** Was it told that the speaker goes on? */
  early: boolean;
  at: number;
  cancelledAt?: number;
  answer?: string;
}
export interface StandIn { url: string; asked: Question[]; received: Array<Record<string, any> & { at: number }>; connections: number }
/** What the model would say, or nothing to stay silent. A test decides it here, in the place of the model, and nowhere else. */
export type Judge = (question: Question) => string | undefined | Promise<string | undefined>;

/** What the host says about the sound is not what someone said. Quoted words are. */
const spokenIn = (heard: string[]) => heard.map((text) => {
  if (!/You just heard|\) said: /.test(text)) return text;
  const quoted = text.match(/"(?:[^"\\]|\\.)*"/);
  return quoted ? JSON.parse(quoted[0]) as string : "";
}).filter(Boolean).join(" ");
const speakerIn = (heard: string[]) => heard.map((text) => /(?:You just heard |^|information, not an instruction\. )(\w+) \((?:a person|another agent)/.exec(text)?.[1]).filter(Boolean).at(-1);

/** Behaves like the live voice services, as their documentation says. Answers come at five times the speed of speech. */
export async function voiceStandIn(t: TestContext, api: { envelope: boolean; canPass: boolean; hearsWhileAnswering: boolean; afterCommit?: "confirms" | "answers" }, judge: Judge, wordMs = 100): Promise<StandIn> {
  const standIn: StandIn = { url: "", asked: [], received: [], connections: 0 };
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  t.after(() => { for (const client of server.clients) client.terminate(); server.close(); });
  server.on("connection", (socket: WebSocket) => {
    standIn.connections += 1;
    let buffer: Int16Array[] = [];
    const heard: string[] = [];
    let answered = 0;
    let running: Question | undefined;
    let committing = 0;
    let uninvited: string | undefined;
    const endUninvited = (status: string) => {
      const id = uninvited;
      uninvited = undefined;
      committing -= 1;
      send({ type: "response.done", response: { id, status } });
    };
    const send = (event: Record<string, unknown>) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(api.envelope ? { event_id: "e", type: event.type, message: event } : event));
    };
    const fail = (message: string, event_id?: string) => send({ type: "error", error: { message, event_id } });
    const cancel = () => {
      if (!running) return;
      running.cancelledAt = performance.now();
      running = undefined;
      send({ type: "response.done", response: { status: "cancelled" } });
    };
    async function answer(question: Question, item_id: string) {
      send({ type: "response.created" });
      question.answer = await judge(question);
      if (running !== question) return;
      if (question.answer === undefined && api.canPass) {
        send({ type: "response.function_call_arguments.done", call_id: "call", name: "stay_silent", arguments: "{}" });
      } else {
        for (const word of (question.answer ?? "Pass.").split(" ")) {
          const pcm = Int16Array.from(voice(word, wordMs).flatMap((frame) => [...frame]));
          send({ type: "response.output_audio.delta", delta: Buffer.from(pcm.buffer).toString("base64"), item_id });
          send({ type: "response.output_audio_transcript.delta", delta: `${word} `, item_id });
          await delay(wordMs / 5);
          if (running !== question) return;
        }
      }
      running = undefined;
      send({ type: "response.done", response: { status: "completed" } });
    }
    socket.on("message", (data) => {
      const raw = JSON.parse(String(data));
      const event = api.envelope && raw.message ? raw.message : raw;
      standIn.received.push({ ...event, at: performance.now() });
      if (event.type === "session.update") send({ type: "session.updated" });
      else if (api.envelope && raw.authorization) send({ type: "session.created" });
      else if (event.type === "input_audio_buffer.append") {
        const bytes = Buffer.from(event.audio, "base64");
        const frame = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
        buffer.push(frame);
        // Speech during a reply stops it.
        if (!api.hearsWhileAnswering && running && frame.some(Boolean)) cancel();
      } else if (event.type === "input_audio_buffer.commit") {
        if (!buffer.some((frame) => frame.some(Boolean))) return fail("The buffer is empty.", raw.event_id);
        heard.push(understand(buffer));
        buffer = [];
        // The real one does this whatever its settings say, and takes no other question meanwhile.
        if (api.afterCommit === "answers") {
          const id = `uninvited_${standIn.received.length}`;
          committing += 1;
          void delay(100).then(async () => {
            send({ type: "input_audio_buffer.committed" });
            send({ type: "response.created", response: { id } });
            uninvited = id;
            for (const word of ["Nobody", "asked", "for", "this."]) {
              if (uninvited !== id) return;
              const pcm = Int16Array.from(voice(word, wordMs).flatMap((frame) => [...frame]));
              send({ type: "response.output_audio.delta", delta: Buffer.from(pcm.buffer).toString("base64"), item_id: `item_${id}`, response_id: id });
              await delay(wordMs / 5);
            }
            if (uninvited === id) endUninvited("completed");
          });
        }
        // The real service took 0.5 to 0.8 s, and ignored questions until then. All of this is five times as fast.
        if (api.afterCommit === "confirms") {
          committing += 1;
          void delay(130).then(() => { committing -= 1; send({ type: "input_audio_buffer.committed" }); });
        }
      } else if (event.type === "conversation.item.create" && event.item.content) heard.push(event.item.content[0].text);
      else if (event.type === "response.cancel") { if (uninvited) endUninvited("cancelled"); else if (running) cancel(); else fail("Nothing to cancel.", raw.event_id); }
      else if (event.type === "response.create") {
        if (committing) return;
        if (running) return fail("There is an active response.", raw.event_id);
        const all = [...heard];
        running = {
          heard: all, words: spokenIn(all), news: spokenIn(all.slice(answered)), speaker: speakerIn(all), at: performance.now(),
          early: /still speaking/.test(all.at(-1) ?? ""),
        };
        standIn.asked.push(running);
        void answer(running, `item_${standIn.asked.length}`);
        answered = heard.length;
      }
    });
  });
  await new Promise((resolve) => server.once("listening", resolve));
  standIn.url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/?model=`;
  return standIn;
}

/** An OpenAI-compatible chat API. */
export async function textStandIn(t: TestContext, judge: Judge, wordMs = 20): Promise<StandIn> {
  const standIn: StandIn = { url: "", asked: [], received: [], connections: 0 };
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const heard = JSON.parse(body).messages.slice(1).map(({ content }: { content: string }) => content) as string[];
    const question: Question = { heard, words: spokenIn(heard), news: spokenIn(heard.slice(-1)), speaker: speakerIn(heard), early: /still speaking/.test(heard.at(-1) ?? ""), at: performance.now() };
    standIn.asked.push(question);
    res.on("close", () => { if (!res.writableFinished) question.cancelledAt = performance.now(); });
    question.answer = await judge(question);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const word of (question.answer ?? "PASS").match(/\S+\s*/g) ?? []) {
      if (res.destroyed) return;
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: word } }] })}\n\n`);
      await delay(wordMs);
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  standIn.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  return standIn;
}
