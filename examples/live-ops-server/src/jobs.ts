import type { ProcessPreset } from "./ops-protocol.js";

// Each preset is a fixed Node program. Channel input is passed only to stdin.
const setup = `
const input = require("node:readline").createInterface({ input: process.stdin });
input.on("line", (line) => console.log("[stdin] " + line));
`;

export const jobScripts: Record<ProcessPreset, string> = {
  "deploy-pipeline": setup + `
const stages = [
  "Checking workspace",
  "Resolving build inputs",
  "Building service artifact",
  "Running smoke checks",
  "Publishing to staging",
  "Verifying staging health",
];
let stage = 0;
console.log("Deploy pipeline started");
const timer = setInterval(() => {
  console.log("[" + (stage + 1) + "/" + stages.length + "] " + stages[stage]);
  if (++stage === stages.length) {
    clearInterval(timer);
    console.log("Deployment complete");
    input.close();
    process.stdin.pause();
  }
}, 700);
`,
  "stress-test-runaway": setup + `
let iteration = 0;
console.log("Stress test started");
setInterval(() => {
  iteration++;
  if (iteration >= 4) {
    console.error("RUNAWAY: simulated worker saturation at iteration " + iteration);
  } else {
    console.log("Ramp step " + iteration + "/3");
  }
}, 350);
`,
  "system-diagnostics": setup + `
const os = require("node:os");
const checks = [
  () => "Platform: " + os.platform() + " " + os.arch(),
  () => "Node: " + process.version,
  () => "Logical CPUs: " + os.cpus().length,
  () => "Free memory: " + Math.round(os.freemem() / 2 ** 20) + " MiB",
  () => "Uptime: " + Math.floor(os.uptime()) + " s",
];
console.log("System diagnostics started");
const timer = setInterval(() => {
  console.log(checks.shift()());
  if (checks.length === 0) {
    clearInterval(timer);
    console.log("Diagnostics complete");
    input.close();
    process.stdin.pause();
  }
}, 350);
`,
};
