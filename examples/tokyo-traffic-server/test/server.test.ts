import { testFeed } from "@mcp-realtime/testing/feed";
import * as feed from "../server.js";

testFeed(feed, {
  connect: "connect_tokyo_traffic_cam", conditions: "get_tokyo_conditions", list: "list_tokyo_cameras",
  snapshot: "get_tokyo_snapshot", note: "add_tokyo_note", noteKind: "incident",
  first: "shibuya-crossing", second: { id: "shinjuku-traffic", name: "Shinjuku Traffic" },
});
