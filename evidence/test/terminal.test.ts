import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { TerminalScreen } from "../../examples/live-ops-server/src/pty-text.js";
import { Link } from "../src/lib/net.js";
import { openPty } from "../src/lib/pty.js";
import { sleep } from "../src/lib/util.js";
import { designs } from "../src/terminal/designs.js";
import { network, shell, type Case } from "../src/terminal/programs.js";

const cliFolder = fileURLToPath(new URL("../../examples/headless-cli", import.meta.url));

/** A program in a terminal of our own, and the screen that a person would see. */
function watch(t: TestContext, command: string[], size: { cols: number; rows: number }, cwd?: string) {
  const screen = new TerminalScreen(size);
  const decoder = new TextDecoder();
  let title = "";
  let exit: number | undefined;
  const pty = openPty(command, {
    ...size, cwd, onExit: (code) => { exit = code; },
    onOutput(bytes) {
      const text = decoder.decode(bytes, { stream: true });
      title = [...text.matchAll(/\x1b\]0;([^\x07]*)\x07/g)].at(-1)?.[1] ?? title;
      screen.write(text);
    },
  });
  t.after(() => pty.stop());
  const shows = async (what: RegExp | (() => boolean), timeout = 15_000) => {
    const end = Date.now() + timeout;
    for (;;) {
      await screen.flush();
      if (typeof what === "function" ? what() : what.test(screen.text())) return;
      if (Date.now() > end) assert.fail(`Expected ${what}, title ${JSON.stringify(title)}, in:\n${screen.text()}`);
      await sleep(20);
    }
  };
  return { pty, screen, shows, title: () => title, exit: () => exit };
}

async function openCli(t: TestContext, program: Case, size = { cols: 90, rows: 28 }) {
  const server = await designs.find(({ name }) => name.startsWith("Realtime"))!.serve(program.run);
  const link = await Link.create(server.port);
  t.after(async () => { await link.close(); await server.close(); });
  const cli = watch(t, [process.execPath, "--import", "tsx", "src/index.ts", "--url", link.url(), "--source", "console"], size, cliFolder);
  await cli.shows(() => cli.screen.text() === program.prompt.trim());
  return { link, cli };
}

test("the command-line host is a full terminal for a shell on a server it does not know", { timeout: 60_000 }, async (t) => {
  const { link, cli } = await openCli(t, shell);
  const folder = mkdtempSync(join(tmpdir(), "terminal-test-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const file = join(folder, "notes.txt");
  writeFileSync(file, Array.from({ length: 200 }, (_, i) => `${i + 1}: ${"brown fox ".repeat(i % 12)}é✓`).join("\n") + "\n");

  assert.match(cli.title(), /you and the agent can type/);
  cli.pty.write("stty size\r");
  await cli.shows(/^28 90$/m);
  assert.match(cli.title(), /you have control/);

  // The same editor, once here and once through the host.
  const local = watch(t, ["/usr/bin/vim", "-u", "NONE", "-n", "notes.txt"], { cols: 90, rows: 28 }, folder);
  cli.pty.write(`cd ${folder}; clear; vim -u NONE -n notes.txt\r`);
  const same = () => cli.screen.text() === local.screen.text() && local.screen.text().includes("brown fox");
  await cli.shows(same);
  for (const keys of ["50G", "ihello \x1b", "\x06", "/11: \r", ":set nowrap\r", "\x1b[A\x1b[A"]) {
    for (const each of [local, cli]) each.pty.write(keys);
    await sleep(150);
    await cli.shows(same);
  }
  assert.match(cli.screen.text(), /111: brown fox/);
  for (const each of [local, cli]) each.pty.resize({ cols: 70, rows: 20 });
  for (const each of [local, cli]) each.screen.resize({ cols: 70, rows: 20 });
  await sleep(300);
  for (const each of [local, cli]) each.pty.write("\x0c");
  await cli.shows(same);
  cli.pty.write(":q!\r");
  await cli.shows(/sh>$/);

  cli.pty.write("sleep 60\r");
  await sleep(200);
  cli.pty.write("\x03");
  await cli.shows(/\^C\n(?:.*\n)?sh>$/);

  // Out to the commands of the host, and back to the same screen.
  cli.pty.write("echo still $((40 + 2))\r");
  await cli.shows(/still 42\nsh>$/);
  cli.pty.write("\x1d");
  await cli.shows(/Left the terminal/);
  cli.pty.write("sources\r");
  await cli.shows(/console \(Console\) \| profiles=\[websocket\]/);
  cli.pty.write("terminal\r");
  await cli.shows(/still 42\nsh>$/);

  // The network goes away while the program prints.
  cli.pty.write("clear; for i in 1 2 3 4 5 6 7 8 9; do echo line $i; sleep 0.1; done\r");
  await cli.shows(/line 2/);
  link.cut();
  await sleep(600);
  link.restore();
  await cli.shows(/^line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\nline 9\nsh>$/);

  cli.pty.write("exit 7\r");
  await cli.shows(/The program ended with exit code 7\./);
  cli.pty.write("quit\r");
  await cli.shows(() => cli.exit() === 0);
});

test("the same host, unchanged, is a terminal for a console that has no terminal device", { timeout: 30_000 }, async (t) => {
  const { cli } = await openCli(t, network);
  cli.pty.write("show terminal\r");
  await cli.shows(/^28 90$/m);
  cli.pty.write("show log\r");
  await sleep(500);
  cli.pty.write("\x03");
  await cli.shows(/\^C\ncore-sw1#$/);
  cli.pty.write("logout\r");
  await cli.shows(/The program ended with exit code 7\./);
});

test("each design carries keys in order, the size and the exit code", { timeout: 60_000 }, async (t) => {
  await Promise.all(designs.flatMap((design) => [shell, network].map(async (program) => {
    const server = await design.serve(program.run);
    const link = await Link.create(server.port, 20);
    const sshLink = server.sshPort ? await Link.create(server.sshPort, 20) : undefined;
    const terminal = await design.attach(link, sshLink);
    t.after(async () => { await terminal.close(); await link.close(); await sshLink?.close(); await server.close(); });
    let text = "";
    terminal.onOutput((bytes) => { text += Buffer.from(bytes).toString("latin1"); });
    const until = async (check: () => boolean) => {
      for (const end = Date.now() + 15_000; !check(); await sleep(10)) if (Date.now() > end) assert.fail(`${design.name}, ${program.name}: ${JSON.stringify(text.slice(-300))}`);
    };
    await until(() => text.includes(program.prompt));
    terminal.resize({ cols: 101, rows: 31 });
    await sleep(200);
    for (const key of `${program.commands.size}\r`) terminal.type(key);
    await until(() => text.includes("31 101"));
    await until(() => text.endsWith(program.prompt));
    terminal.type(`${program.commands.exit}\r`);
    await until(() => terminal.exitCode() === 7);
  })));
});
