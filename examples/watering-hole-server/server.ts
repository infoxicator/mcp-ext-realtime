import { archiveCameras, createFeedServer } from "@mcp-realtime/video-feed/server";
import { archives, LIVE } from "./src/archives.js";
import { describeConditions, getConditions } from "./src/conditions.js";
import { APP_NAME, APP_URI, cameras, protocol, SOURCE_ID } from "./src/protocol.js";

const built = !import.meta.url.endsWith(".ts");
const footage = archiveCameras({
  archives, live: LIVE, configuredBy: "WATERING_HOLE_STREAM_URL",
  directory: new URL(built ? "../archives/" : "./archives/", import.meta.url),
});

export const { registry, createServer, warm, configureApp } = createFeedServer({
  name: "watering-hole-server",
  sourceId: SOURCE_ID,
  stateResource: "watering-hole://state",
  title: APP_NAME,
  description: "Video of wildlife at African watering holes. One camera is live when its public stream is up; the others show recorded footage.",
  appUri: APP_URI,
  appHtml: new URL(built ? "./mcp-app.html" : "./dist/mcp-app.html", import.meta.url),
  cameras: Object.fromEntries(Object.entries(cameras).map(([id, camera]) => [id, { ...camera, footage: footage.footageOf(id) }])),
  protocol,
  resolve: footage.resolve,
  conditions: getConditions,
  describeConditions,
  tools: {
    connect: {
      name: "connect_watering_hole_cam", title: `Connect to ${APP_NAME}`,
      description: "Open a wildlife camera, so that you can watch it. Call it again for another camera.",
    },
    conditions: {
      name: "get_reserve_conditions", title: "Get Etosha conditions",
      description: "Get the current time, weather and light in Etosha, and recent iNaturalist sightings nearby.",
    },
    list: {
      name: "list_wildlife_cameras", title: "List wildlife cameras",
      description: "List the cameras, and whether each is live or shows recorded footage.",
    },
    snapshot: {
      name: "get_wildlife_snapshot", title: "Get wildlife snapshot",
      description: "Get one picture from a camera. The result says whether it is live or recorded.",
    },
    note: {
      name: "add_wildlife_note", title: "Add wildlife note",
      description: "Save a sighting or a bookmark for a camera, where the user can see it.",
    },
  },
});
