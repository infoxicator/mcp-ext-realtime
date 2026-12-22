import type { RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, type RTCPeerConnection } from "werift";
import { cameraCommandSchema } from "./camera.js";
import type { Camera } from "./camera-device.js";
import { startCameraVideo, type CameraSource } from "./camera-video.js";

/** Shows a camera on one connection. */
export function openCamera(connection: RealtimeServerConnection, peer: RTCPeerConnection, camera: Camera, source: CameraSource) {
  const track = new MediaStreamTrack({ kind: "video" });
  peer.addTransceiver(track, { direction: "sendonly" });
  let video: ReturnType<typeof startCameraVideo> | undefined;

  const publish = () => {
    connection.sendApp(camera.state);
    connection.publishObservation([{ type: "text", text: camera.describe() }]);
  };
  const unsubscribe = camera.onChange(publish);

  const fail = (error: Error) => {
    if (connection.signal.aborted) return;
    console.error(`[security-cam-server] ${camera.state.cameraId}: ${error.message}`);
    void connection.end("source_ended");
  };

  return {
    start() {
      video = startCameraVideo(source, track, camera.frame, connection.signal, fail);
      video.catch(fail);
      publish();
    },
    receive(payload: unknown) {
      const { data: command } = cameraCommandSchema.safeParse(payload);
      switch (command?.type) {
        case "ptz:move": camera.move(command.direction, "human"); break;
        case "camera:spotlight": camera.setSpotlight(command.enabled, "human"); break;
        case "scene:inject_event": camera.simulate(command.event); break;
      }
    },
    async stop() {
      unsubscribe();
      track.stop();
      await video?.then((stopVideo) => stopVideo(), () => undefined);
    },
  };
}
