import { RealtimeRegistry, withRealtimeReference, type RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { McpServer, type AuthInfo, type CallToolResult } from "@modelcontextprotocol/server";
import { MediaStreamTrack } from "werift";
import { z } from "zod";
import { downsample, RATE, wav } from "./src/audio.js";
import { MAX_RPM, Motor } from "./src/motor.js";
import { Microphone } from "./src/microphone.js";
import type { Transcribe } from "./src/transcriber.js";

export const name = "live-audio-server";
const MOTOR = "motor-sound";
const MICROPHONE = "microphone";
const NOT_LISTENING = "No microphone is connected.";
const CLIP_RATE = 16_000;

export function createAudioServer({ transcribe }: { transcribe?: Transcribe } = {}) {
  const registry = new RealtimeRegistry();
  const motor = new Motor();
  /** A caller has one microphone. Connecting another replaces it. */
  const microphones = new Map<string, { connection: RealtimeServerConnection; microphone: Microphone }>();
  const describeMicrophone = (caller: string) => microphones.get(caller)?.microphone.describe() ?? NOT_LISTENING;

  registry.registerSource({
    id: MOTOR,
    title: "Motor sound",
    description: "The live sound of a simulated motor. Its speed can be changed while listening.",
    profiles: ["webrtc"],
    media: [{ kind: "audio", direction: "server-to-host" }],
    data: ["observations"],
  }, {
    onPeer(connection, peer) {
      const track = new MediaStreamTrack({ kind: "audio" });
      peer.addTransceiver(track, { direction: "sendonly" });
      // Each connection rewrites the packet's header, so each needs its own copy.
      const leave = motor.listen((packet) => track.writeRtp(packet.clone()));
      connection.signal.addEventListener("abort", () => { leave(); track.stop(); }, { once: true });
    },
    onConnect(connection) {
      const publish = () => connection.publishObservation([{ type: "text", text: motor.describe() }]);
      connection.signal.addEventListener("abort", motor.onChange(publish), { once: true });
      publish();
    },
  });

  registry.registerSource({
    id: MICROPHONE,
    title: "Microphone",
    description: `Listens to the user's microphone and says, while they are still speaking, ${transcribe ? "what it heard" : "that they speak and how loudly. It does not recognise words"}.`,
    profiles: ["webrtc"],
    media: [{ kind: "audio", direction: "host-to-server" }],
    data: ["observations"],
  }, {
    onPeer(connection, peer) {
      const { caller, signal } = connection;
      const publish = () => connection.publishObservation([{ type: "text", text: microphone.describe() }]);
      const microphone = new Microphone(publish, transcribe);
      const previous = microphones.get(caller);
      microphones.set(caller, { connection, microphone });
      void previous?.connection.end("source_ended");
      peer.onTrack.subscribe((track) => {
        if (track.kind === "audio") track.onReceiveRtp.subscribe((packet) => microphone.receive(packet));
      });
      signal.addEventListener("abort", () => {
        microphone.close();
        if (microphones.get(caller)?.connection === connection) microphones.delete(caller);
      }, { once: true });
    },
    onConnect({ caller, connectionId }) {
      const entry = microphones.get(caller);
      if (entry?.connection.connectionId === connectionId) {
        entry.connection.publishObservation([{ type: "text", text: entry.microphone.describe() }]);
      }
    },
  });

  function createServer() {
    const server = new McpServer({ name, version: "0.1.0" }, { extensions: [registry.createServerExtension()] });
    const text = (text: string, isError = false): CallToolResult => ({ isError, content: [{ type: "text", text }] });
    const callerOf = (ctx: { http?: { authInfo?: AuthInfo } }) => registry.callerId(ctx.http?.authInfo);

    server.registerTool("listen_to_motor", {
      title: "Listen to the motor",
      description: "Open the live sound of the simulated motor.",
      inputSchema: z.object({}),
    }, async () => withRealtimeReference<CallToolResult>(
      text(`${motor.describe()} Without live audio, call record_motor_clip.`), { sourceId: MOTOR },
    ));

    server.registerTool("get_motor_state", {
      title: "Read the motor's setting",
      description: "Read the motor's speed. Its condition can only be heard.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    }, async () => text(motor.describe()));

    server.registerTool("set_motor_speed", {
      title: "Set the motor's speed",
      description: `Set the speed, from 0 to ${MAX_RPM} rpm. The result says whether it changed.`,
      inputSchema: z.object({ rpm: z.number().int() }),
    }, async ({ rpm }) => {
      const result = motor.setSpeed(rpm);
      return text(result.text, !result.ok);
    });

    server.registerTool("record_motor_clip", {
      title: "Record the motor",
      description: "Record two seconds of the motor at its current speed, as a WAV file.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    }, async () => ({
      content: [
        { type: "text", text: motor.describe() },
        { type: "audio", mimeType: "audio/wav", data: wav(downsample(motor.clip(), RATE / CLIP_RATE), CLIP_RATE).toString("base64") },
      ],
    }));

    server.registerTool("start_listening", {
      title: "Listen to the user",
      description: "Ask the host to connect the user's microphone. The user decides whether it is turned on.",
      inputSchema: z.object({}),
    }, async (_args, ctx) => withRealtimeReference<CallToolResult>(
      text(`${describeMicrophone(callerOf(ctx))} The host has to connect it, with the user's permission. Without live audio, this server cannot hear the user.`),
      { sourceId: MICROPHONE },
    ));

    server.registerTool("get_listening_state", {
      title: "Read what the microphone picked up",
      description: "Read whether the user is speaking, and what was noticed so far.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    }, async (_args, ctx) => text(describeMicrophone(callerOf(ctx))));
    return server;
  }

  return { registry, createServer, close: () => motor.stop() };
}
