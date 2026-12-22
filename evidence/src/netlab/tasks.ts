import type { TaskDefinition } from "./job.js";
import { control } from "./control.js";
import { conversation } from "./conversation.js";
import { listening } from "./listening.js";
import type { Condition } from "./shape.js";
import { watching } from "./watching.js";

/** To add an option, give it a name in the task's `arms` and handle that name in `serve` and `host`. */
export const TASKS: Record<string, TaskDefinition> = { watching, listening, conversation, control };

const base: Condition[] = [
  { name: "no delay", rttMs: 0 },
  { name: "80 ms", rttMs: 80 },
  { name: "200 ms", rttMs: 200 },
  { name: "80 ms, 1% loss", rttMs: 80, lossPercent: 1 },
  { name: "80 ms, 3% loss", rttMs: 80, lossPercent: 3 },
  { name: "80 ms, 8% loss", rttMs: 80, lossPercent: 8 },
  { name: "200 ms, 3% loss", rttMs: 200, lossPercent: 3 },
  { name: "80 ms, jitter 20 ms", rttMs: 80, jitterMs: 20 },
];
const slow = (rateKbit: number): Condition => ({ name: `80 ms, ${rateKbit} kbit/s`, rttMs: 80, rateKbit });
const outage = (seconds: number): Condition => ({ name: `80 ms, ${seconds} s outage`, rttMs: 80, disturbance: { from: 14_000, to: 14_000 + seconds * 1000, net: { lossPercent: 100 } } });
const dip = (rateKbit: number): Condition => ({ name: `80 ms, 5 s at ${rateKbit} kbit/s`, rttMs: 80, disturbance: { from: 14_000, to: 19_000, net: { rateKbit } } });

export const CONDITIONS: Record<string, Condition[]> = {
  watching: [...base, slow(1000), slow(500), slow(250), outage(2), outage(5), dip(200)],
  listening: [...base, slow(100), slow(64), outage(2), outage(5)],
  conversation: [...base, slow(100)],
  control: [base[0]!, base[1]!, base[2]!, base[4]!, base[5]!, slow(2000), slow(500)],
};
