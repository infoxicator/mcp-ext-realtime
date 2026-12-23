/** Runs one incident after another in its own process, so that parallel runs do not slow each other's timers. */
import { Lab } from "./lab.js";
import { warmUp } from "./pictures.js";
import { runScenario, type RunResult } from "./run.js";
import { makeClip } from "./servers/clip.js";
import { makeScenario, type Condition, type Kind } from "./world.js";

export interface Answer { result?: RunResult; error?: string }

const lab = await Lab.start();
const sample = await makeClip({ ...makeScenario("nothing", "clean", 1).camera, lengthMs: 300 });
await warmUp(sample.jpeg[0]!, sample.vp8[0]);
process.once("disconnect", () => { lab.close(); process.exit(0); });
process.on("message", async ([kind, condition, seed]: [Kind, Condition, number]) => {
  const answer: Answer = await runScenario(lab, makeScenario(kind, condition, seed)).then((result) => ({ result }), (error: unknown) => ({ error: error instanceof Error ? error.stack : String(error) }));
  process.send!(answer);
});
