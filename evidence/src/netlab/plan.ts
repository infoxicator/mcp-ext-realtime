/** Prints what can be run, and encodes the test video the first time. */
import { prepare } from "./picture.js";
import { CONDITIONS, TASKS } from "./tasks.js";
await prepare();
console.log(JSON.stringify({
  probe: { arms: ["probe"], extraArms: [], seconds: 13, conditions: [...CONDITIONS.watching!.filter(({ disturbance }) => !disturbance), ...CONDITIONS.listening!.filter(({ rateKbit }) => rateKbit)] },
  ...Object.fromEntries(Object.entries(TASKS).map(([name, { arms, extraArms = [], seconds }]) => [name, { arms, extraArms, seconds, conditions: CONDITIONS[name] }])),
}));
process.exit(0);
