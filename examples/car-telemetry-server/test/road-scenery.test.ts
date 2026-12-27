import assert from "node:assert/strict";
import { test } from "node:test";
import { CarVideoRenderer, type CarVideoFrameState } from "../src/car-sim-video.js";
import { RoadScenery } from "../src/road-scenery.js";

test("the deer crosses at a fixed road position even when the driver stops", () => {
  const scenery = new RoadScenery();
  const deerAt = (second: number) => scenery.objects(310, second).find((object) => object.kind === "deer");

  scenery.update(310, 65, 21);
  const start = deerAt(21);
  assert.ok(start && start.x > 0);
  scenery.update(310, 0, 23);
  const halfway = deerAt(23);
  assert.ok(halfway && halfway.x < 0);
  assert.equal(halfway.z, start.z);
  assert.notEqual(halfway.pose, start.pose);

  scenery.update(310, 10, 27);
  assert.equal(deerAt(27), undefined, "resuming the drive doesn't start the crossing again");
  scenery.update(0, 0, 0);
  scenery.update(310, 65, 21);
  assert.deepEqual(deerAt(21), start, "a new drive starts a new crossing");
});

test("speed-limit signs and the deer change the windscreen image", () => {
  const scenery = new RoadScenery();
  const renderer = new CarVideoRenderer();
  scenery.update(310, 65, 21);

  for (const [distance, second, expected] of [[155, 15, 50], [320, 23, "deer"], [417, 32, 80]] as const) {
    const object = scenery.objects(distance, second).find((object) => object.kind === "deer" ? expected === "deer" : object.limit === expected);
    assert.ok(object);

    const state: CarVideoFrameState = {
      distance, second, speed: 65, roadObjects: [object], rpm: 2600, throttle: 32, brake: 0,
      load: 60, coolant: 90, grade: 0, running: true, codes: [], misfireFlash: 0,
    };
    const withScenery = Buffer.from(renderer.render(state));
    assert.notDeepEqual(withScenery, renderer.render({ ...state, roadObjects: [] }));
  }
});
