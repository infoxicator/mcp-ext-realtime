import { test } from "node:test";
import assert from "node:assert/strict";
import { reactorState } from "../src/reactor.js";
import { TEMPERATURE_THRESHOLD, type TelemetryTick } from "../src/ops-protocol.js";

const tick: TelemetryTick = {
  type: "telemetry:tick", seq: 1, timestamp: 0, tempC: 105, rpm: 5200,
  loadPercent: 91, cpuPercent: 19, memPercent: 64, fault: true, status: "fault",
};

test("heat and venting follow the readings, independent of the fault label", () => {
  const at = (tempC: number) => reactorState({ connected: true, status: "fault", tick: { ...tick, tempC } });
  assert.equal(at(47).steam, 0);
  assert.ok(at(78).steam > 0 && at(78).steam < at(105).steam);
  assert.equal(at(TEMPERATURE_THRESHOLD).heat, 1);
  assert.equal(at(105).rpm, 5200);
  assert.equal(at(105).power, .91);
});

test("E-STOP overrides a stale hot tick, and a disconnected model stays dark", () => {
  for (const props of [
    { connected: true, status: "estop", tick },
    { connected: false, status: "fault", tick },
    { connected: true, status: "nominal" },
  ] as const) {
    const { running, rpm, power, steam } = reactorState(props);
    assert.deepEqual([running, rpm, power, steam], [false, 0, 0, 0]);
  }
});
