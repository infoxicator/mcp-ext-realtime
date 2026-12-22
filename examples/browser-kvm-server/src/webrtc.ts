import type { RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, type RTCPeerConnection } from "werift";
import { BrowserSession } from "./session.js";

export function openBrowser(connection: RealtimeServerConnection, peer: RTCPeerConnection, startUrl: string) {
  const track = new MediaStreamTrack({ kind: "video" });
  peer.addTransceiver(track, { direction: "sendonly" });
  return new BrowserSession(connection.connectionId, startUrl, (message) => connection.sendApp(message), (packet) => {
    if (!connection.signal.aborted) track.writeRtp(packet);
  });
}
