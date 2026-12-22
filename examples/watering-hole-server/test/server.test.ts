import { testFeed } from "@mcp-realtime/testing/feed";
import * as feed from "../server.js";

testFeed(feed, {
  connect: "connect_watering_hole_cam", conditions: "get_reserve_conditions", list: "list_wildlife_cameras",
  snapshot: "get_wildlife_snapshot", note: "add_wildlife_note", noteKind: "sighting",
  first: "namib-watering-hole", second: { id: "etosha-elephants", name: "Etosha Elephants" },
});
