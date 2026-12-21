import assert from "node:assert/strict";
import { test } from "node:test";
import { MediaStreamTrack } from "werift";
import { MemoryRealtimeStore, type RealtimeServerConnection } from "../src/server.js";
import { connect, createPeer, peerSource, playTrack, serve, until, voiceSource } from "./helpers.js";

test("the server notices a WebRTC host that vanished", { timeout: 40_000 }, async (t) => {
  const server = await serve(t, peerSource);
  let peer: ReturnType<typeof createPeer>;
  await connect(await server.client(), peerSource, { createPeer: () => (peer = createPeer()) as never });
  // Close the sockets underneath without telling the other side, as a crash would.
  await Promise.all(peer!.iceTransports.map(({ connection }) => connection.close()));
  await until(() => server.closed.length === 1, 30_000);
  await peer!.close();
});

test("a WebRTC open that fails leaves nothing behind", async (t) => {
  const store = new MemoryRealtimeStore();
  let failing: RealtimeServerConnection | undefined;
  const server = await serve(t, peerSource, {
    onPeer(connection) {
      failing = connection;
      throw new Error("No camera.");
    },
  }, { store });
  await assert.rejects(connect(await server.client(), peerSource), /No camera/);
  assert.deepEqual(server.closed, [failing]);
  assert.equal(await store.get(failing!.connectionId), undefined);

  const strict = await serve(t, peerSource);
  await assert.rejects(connect(await strict.client(), { ...peerSource, media: [] }), /must accept the source's video/);
  assert.equal(strict.closed.length, 1);
});

test("audio flows in both directions, and only with a track from the host", async (t) => {
  let heard = 0;
  const server = await serve(t, voiceSource, {
    onPeer(_connection, peer) {
      peer.addTransceiver(playTrack(t, "audio"), { direction: "sendrecv" });
      peer.onTrack.subscribe((track) => track.onReceiveRtp.subscribe(() => { heard += 1; }));
    },
  });
  const client = await server.client();
  let peer: ReturnType<typeof createPeer>;
  let played = 0;
  const create = () => {
    peer = createPeer();
    peer.onTrack.subscribe((track) => track.onReceiveRtp.subscribe(() => { played += 1; }));
    return peer as never;
  };
  const listening = await connect(client, voiceSource, { createPeer: create });
  assert.match(peer!.localDescription!.sdp, /m=audio[^]*a=recvonly/);
  await until(() => played > 5);
  assert.equal(heard, 0);
  await listening.close();

  played = 0;
  const talking = await connect(client, voiceSource, { createPeer: create, tracks: [playTrack(t, "audio") as never] });
  assert.match(peer!.localDescription!.sdp, /m=audio[^]*a=sendrecv/);
  await until(() => played > 5 && heard > 5);
  await talking.close();
  await until(() => server.closed.length === 2);

  await assert.rejects(connect(client, voiceSource, { tracks: [new MediaStreamTrack({ kind: "video" }) as never] }),
    /does not accept this video/);
});
