import assert from "node:assert/strict";
import net, { type AddressInfo } from "node:net";
import { test } from "node:test";
import { until } from "@mcp-realtime/demo-state/testing";
import { Drive } from "../src/drive.js";
import { decodeCodes, Elm327, openLink, parseReply, type Readings } from "../src/elm327.js";
import { SimulatedAdapter } from "../src/simulated-car.js";

const readings: Readings = { rpm: 1_726, speed: 60, throttle: 20, load: 40, trim: 12.5, longTrim: -3.125, coolant: 91, volts: 14.1 };

test("replies are read as adapters write them", () => {
  assert.deepEqual(parseReply("410C1AF8\r\r"), [[0x41, 0x0c, 0x1a, 0xf8]]);
  assert.deepEqual(parseReply("SEARCHING...\r41 00 BE 3F A8 13\r"), [[0x41, 0, 0xbe, 0x3f, 0xa8, 0x13]]);
  assert.deepEqual(parseReply("NO DATA\r"), []);
  // Two control units answer, then a long message in numbered lines, padded at the end.
  assert.equal(parseReply("410D3C\r410D3C\r").length, 2);
  assert.deepEqual(decodeCodes(parseReply("008\r0:430301710300\r1:0217AAAAAAAAAA\r"), 3), ["P0171", "P0300", "P0217"]);
});

test("codes are decoded from cars with and without CAN", () => {
  assert.deepEqual(decodeCodes(parseReply("4300"), 3), []);
  assert.deepEqual(decodeCodes(parseReply("43010171"), 3), ["P0171"]);
  // Before CAN there is no count, and the rest is filled with zeros.
  assert.deepEqual(decodeCodes(parseReply("43017103000000"), 3), ["P0171", "P0300"]);
  assert.deepEqual(decodeCodes(parseReply("4701C123"), 7), ["U0123"]);
});

test("the reader gets the car's values through the adapter's own language", async () => {
  const sent: string[] = [];
  const adapter = new SimulatedAdapter({ codes: ["P0171", "P0300", "P0217", "P0420"], readings: { ...readings, volts: null } });
  const write = adapter.write.bind(adapter);
  adapter.write = ((text: string) => { sent.push(text.trim()); return write(text); }) as never;
  const elm = new Elm327(adapter);
  await elm.start();
  assert.equal(await elm.read("rpm"), 1_726);
  assert.equal(await elm.read("speed"), 60);
  assert.equal(await elm.read("coolant"), 91);
  assert.equal(await elm.read("trim"), 12.5);
  assert.equal(await elm.read("volts"), null, "This car does not report it");
  assert.deepEqual(await elm.codes(), ["P0171", "P0300", "P0217", "P0420"]);
  // Only settings of the adapter, and the services that read.
  for (const command of sent) assert.match(command, /^(AT\w+|01[0-9A-F]{2}|03|07)$/);
  elm.close();
  await assert.rejects(elm.read("rpm"), /closed the connection/);
});

test("a real link over the network is read, and found again after it drops", async (t) => {
  const sockets = new Set<net.Socket>();
  const adapter = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    const elm = new SimulatedAdapter({ codes: ["P0171"], readings });
    socket.pipe(elm).pipe(socket);
  });
  await new Promise<void>((resolve) => adapter.listen(0, "127.0.0.1", resolve));
  const drive = new Drive({ link: `tcp://127.0.0.1:${(adapter.address() as AddressInfo).port}` });
  t.after(() => { drive.close(); sockets.forEach((socket) => socket.destroy()); adapter.close(); });

  await until(() => /^Real car, read over OBD-II\. .*[^]*Now: 60 km\/h, 1726 rpm[^]*stored P0171/.test(drive.describe()), "the readings");
  assert.doesNotMatch(drive.describe(), /Simulated|fault/i);
  assert.throws(() => drive.diagnose("vacuum_leak", "A guess"), /hardly been driven/);
  sockets.forEach((socket) => socket.destroy());
  await until(() => /connection lost/.test(drive.describe()), "the loss");
  assert.throws(() => drive.coach("Go"), /not connected/);
  await until(() => /Now: 60 km\/h/.test(drive.describe()), "the reconnection");
});

test("an address with no adapter fails with a reason", async () => {
  await assert.rejects(openLink("tcp://127.0.0.1:1"), /ECONNREFUSED/);
  await assert.rejects(openLink("/dev/there-is-no-adapter"), /ENOENT/);
});
