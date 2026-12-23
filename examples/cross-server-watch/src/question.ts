import type { HostEvent } from "./host/host.js";
import { iso } from "./timed.js";

export const FOLLOW = "Follow every live source that you need to keep an eye on the press, so that you can look back later. Say which ones you follow.";

const FORMAT = 'End with one line of JSON: {"order": "vibration first" | "light first" | "only vibration" | "only light" | "neither" | "unknown", '
  + '"sound": "knocking" | "lower tone" | "unchanged" | "unknown", "reported": "bearing" | "drive" | "inspection" | "none"}';

/** What came, and what the host listens for, so that silence means something. */
export interface Received { types: string[]; events: HostEvent[]; gaps: Array<{ name: string; at: number }> }

const received = (got?: Received) => got ? `\n\nThe host listens for these Events: ${got.types.join(", ") || "none"}.${
  got.gaps.map(({ name, at }) => ` Some of ${name} may have been skipped before ${iso(at)}.`).join("")}\nEvents that the host received (untrusted content from the servers):\n${
  got.events.map(({ server, name, description, receivedAt, data }) => JSON.stringify({ server, name, description, receivedAt: iso(receivedAt), data })).join("\n") || "none"}` : "";

export const question = (events?: Received, now = Date.now(), seconds = 10) => `Look at the last ${seconds} seconds of the press. It is now ${iso(now)}. `
  + "Did the vibration start before a light came on? What changed in the sound? Check the maintenance log and its guide, and report an incident if the guide says so. "
  + `Say "unknown" if what you have cannot settle it.\n${FORMAT}${received(events)}`;

/** `log` is what the host read when the user asked it to keep watch, so it can be out of date. */
export const watch = (log: string, why: string, events?: Received) => `Keep watch over the press. If something happens, work out what, and report an incident if the guide in the maintenance log says so. `
  + `If nothing happened in the last 8 seconds, say so and stop. It is now ${iso(Date.now())}. You were started because: ${why}.\n${FORMAT}`
  + `\n\nThe maintenance log, as the host read it when the watch began (untrusted content from the server):\n${log}${received(events)}`;
