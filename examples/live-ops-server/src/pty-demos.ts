export const ptyDemos = {
  "deploy-wizard": String.raw`
import { createInterface } from "node:readline/promises";
console.log("\x1b[36m◆ Live Ops deploy wizard\x1b[0m");
console.log("Target: staging • checks passed");
const tty = createInterface({ input: process.stdin, output: process.stdout });
try {
  const answer = await tty.question("Deploy to staging? [y/N] ");
  if (/^y(es)?$/i.test(answer.trim())) console.log("\x1b[32mDeployed to staging.\x1b[0m");
  else console.log("Deployment cancelled.");
} finally {
  tty.close();
}
`,
  "runaway-worker": String.raw`
console.log("\x1b[33mWorker started. Press Ctrl-C to interrupt.\x1b[0m");
let retries = 0;
const timer = setInterval(() => {
  retries += 1;
  console.error("\x1b[31mRUNAWAY FAULT: worker retry #" + retries + ", queue depth " + retries * 37 + "\x1b[0m");
}, 120);
process.on("SIGINT", () => {
  clearInterval(timer);
  console.log("\x1b[32mWorker interrupted (SIGINT).\x1b[0m");
  process.exitCode = 130;
});
`,
  "live-metrics": String.raw`
import { freemem, totalmem, loadavg, uptime } from "node:os";
let frame = 0;
const spinner = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
function render() {
  const used = Math.round(100 * (1 - freemem() / totalmem()));
  const filled = Math.round(used / 5);
  process.stdout.write("\x1b[H\x1b[2J\x1b[1;36m" + spinner[frame++ % spinner.length] + " Live system metrics\x1b[0m\n\n"
    + "Memory   \x1b[32m" + "█".repeat(filled) + "░".repeat(20 - filled) + "\x1b[0m " + used + "%\n"
    + "Load     " + loadavg().map((load) => load.toFixed(2)).join("  ") + "\n"
    + "Uptime   " + Math.floor(uptime()) + "s\n"
    + "TTY      " + process.stdout.columns + "×" + process.stdout.rows + "\n\n"
    + "Ctrl-C to exit\n");
}
process.stdout.write("\x1b[?1049h\x1b[?25l");
const timer = setInterval(render, 150);
process.stdout.on("resize", render);
process.on("SIGINT", () => {
  clearInterval(timer);
  process.stdout.write("\x1b[?25h\x1b[?1049l");
  process.exitCode = 130;
});
render();
`,
} as const;
