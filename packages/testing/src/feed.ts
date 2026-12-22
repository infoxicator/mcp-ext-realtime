import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { StartRealtimeMcpServerOptions } from "@mcp-realtime/ext-realtime/server";
import { assertVideo, openHost, serve, textOf, until } from "./index.js";

interface FeedServer {
  registry: StartRealtimeMcpServerOptions["registry"];
  createServer: StartRealtimeMcpServerOptions["createMcpServer"];
}

/** What every public video server must do. The cameras must show recorded footage. */
export function testFeed(feed: FeedServer, names: {
  connect: string; conditions: string; list: string; snapshot: string; note: string;
  noteKind: string; first: string; second: { id: string; name: string };
}) {
  test("watch, take notes, and follow the user to another camera", async (t) => {
    const server = await serve(t, { registry: feed.registry, createMcpServer: feed.createServer, accounts: true });
    const [host, elsewhere, stranger] = [await server.host(), await server.host(), await server.host("eve")];

    // Without the extension: the same tools, and a picture that says it is not live.
    const plain = await openHost(t, `${server.url}/mcp`, "eve", false);
    const snapshot = await plain.call(names.snapshot, { cameraId: names.first });
    assert.match(textOf(snapshot), /recorded, not live/);
    const image = (snapshot.content as Array<{ type: string; data?: string }>).find(({ type }) => type === "image");
    assert.equal(Buffer.from(image!.data!, "base64").readUInt16BE(0), 0xffd8);
    assert.match(textOf(await plain.call(names.list)), new RegExp(`${names.second.id}.*not live`));
    assert.ok(textOf(await plain.call(names.conditions)).length > 20);

    const connected = await host.call(names.connect, { cameraId: names.first });
    assert.match(textOf(connected), new RegExp(names.snapshot));
    const video = await host.follow(connected);
    await assertVideo(video);
    await video.observation(/recorded, not live: “.*”, on a loop/);

    // A note reaches this caller everywhere, and nobody else.
    const second = await elsewhere.follow(await elsewhere.call(names.connect, { cameraId: names.first }));
    const other = await stranger.follow(await stranger.call(names.connect, { cameraId: names.first }));
    const saved = await host.call(names.note, { cameraId: names.first, kind: names.noteKind, text: "Two at the left" });
    assert.match(textOf(saved), /^Saved a .*: Two at the left/);
    await Promise.all([video, second].map(({ bothSay }) => bothSay(/by the model: “Two at the left”/)));

    const rejected = await host.call(names.connect, { cameraId: "nowhere" });
    assert.equal(rejected.isError, true);
    assert.equal((await host.call(names.note, { cameraId: names.first, kind: names.noteKind, text: " " })).isError, true);

    video.connection.sendApp({ type: "feed:select_camera", cameraId: names.second.id, actor: "model" });
    await video.bothSay(new RegExp(`(^|\\n)${names.second.name}[^]*recorded[^]*Last change: the user switched here from`));
    video.connection.sendApp({ type: "feed:note", kind: "bookmark", text: "Come back to this" });
    await video.bothSay(/bookmark on .* by the user: “Come back to this”/);
    const before = video.packets.video.length;
    await until(() => video.packets.video.length > before + 30, "video from the second camera");
    assert.ok(![...other.observations, ...other.resource, JSON.stringify(other.app)].some((text) => /Two at the left|Come back/.test(text)));

    // Conditions are checked every two seconds, but only a change is worth an observation.
    await delay(700);
    const said = video.observations.length;
    await delay(4_500);
    assert.ok(video.observations.length - said <= 1, video.observations.slice(said).join("\n---\n"));
    // The notes stay after the connection closes, for a host that only subscribes.
    await Promise.all([video.connection.close(), second.connection.close()]);
    await until(() => /^No camera is open\.[^]*Come back to this/.test(video.resource.at(-1) ?? ""), "the state without a connection");
  });
}
