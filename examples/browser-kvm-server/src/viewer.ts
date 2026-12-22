import type { RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, RtpPacket, type RTCPeerConnection } from "werift";
import type { Viewer } from "./session.js";

/** Shows a browser on one connection. */
export function createViewer(connection: RealtimeServerConnection, peer: RTCPeerConnection): Viewer {
  const track = new MediaStreamTrack({ kind: "video" });
  peer.addTransceiver(track, { direction: "sendonly" });
  connection.signal.addEventListener("abort", () => track.stop(), { once: true });
  return {
    sendApp: (message) => connection.sendApp(message),
    observe: (text) => connection.publishObservation([{ type: "text", text }]),
    // Each connection rewrites the packet's header, so each needs its own copy.
    video: (packet) => { if (!connection.signal.aborted) track.writeRtp(RtpPacket.deSerialize(packet)); },
    end: () => void connection.end("source_ended"),
  };
}
