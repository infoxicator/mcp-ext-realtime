import { createFeedServer } from "@mcp-realtime/video-feed/server";
import { describeConditions, describePosition, getConditions } from "./src/conditions.js";
import { cameras, resolveFeed } from "./src/feeds.js";
import { APP_URI, protocol, SOURCE_ID } from "./src/protocol.js";

export const { registry, createServer, warm, configureApp } = createFeedServer({
  name: "nasa-video-server",
  sourceId: SOURCE_ID,
  stateResource: "nasa-video://state",
  title: "NASA video and ISS position",
  description: "NASA video, with the station's current position. Most feeds are recorded; the feed says which it is.",
  appUri: APP_URI,
  appHtml: new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url),
  cameras,
  protocol,
  resolve: resolveFeed,
  conditions: getConditions,
  describeConditions,
  noteDetail: ({ iss }) => iss && describePosition(iss),
  tools: {
    connect: {
      name: "connect_nasa_video", title: "Connect NASA video",
      description: "Open a NASA video feed, so that you can watch it. Call it again for another feed.",
    },
    conditions: {
      name: "get_iss_telemetry", title: "Get ISS telemetry",
      description: "Get the station's current position, whether it is in daylight, and its crew.",
    },
    list: {
      name: "list_nasa_feeds", title: "List NASA video feeds",
      description: "List the feeds, and whether each is live or shows recorded footage.",
    },
    snapshot: {
      name: "get_nasa_snapshot", title: "Get NASA snapshot",
      description: "Get one picture from a feed. The result says whether it is live or recorded.",
    },
    note: {
      name: "add_nasa_note", title: "Add NASA note",
      description: "Flag or bookmark a moment with the station's position, where the user can see it.",
    },
  },
});
