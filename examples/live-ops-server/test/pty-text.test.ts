import assert from "node:assert/strict";
import { test } from "node:test";
import { TerminalScreen } from "../src/pty-text.js";

async function screenOf(...chunks: string[]) {
  const screen = new TerminalScreen({ cols: 20, rows: 4 });
  for (const chunk of chunks) screen.write(chunk);
  await screen.flush();
  return screen;
}

test("line editors that redraw typed text read as the finished line", async () => {
  // Captured from the Python REPL.
  const screen = await screenOf(">>> prin\x1b[?25l\x1b[4D\x1b[36mprint\x1b[0m\x1b[?25h(6*7)\r\n42\r\n>>> ");
  assert.equal(screen.text(), ">>> print(6*7)\n42\n>>>");
});

test("full-screen programs show one current frame and leave the shell behind", async () => {
  const screen = await screenOf("$ top\r\n", "\x1b[?1049h", "\x1b[H\x1b[2JCPU 1\r\nMEM 1", "\x1b[H\x1b[2JCPU 2\r\nMEM 2", "\x1b[1;5H3");
  assert.equal(screen.text(), "CPU 3\nMEM 2");
  screen.write("\x1b[?1049l$ ");
  await screen.flush();
  assert.equal(screen.text(), "$ top\n$");
});

test("scrollback, wrapped lines, resize and split sequences are preserved", async () => {
  const screen = await screenOf("1\r\n2\r\n3\r\n4\r\n5\r\n", "abcdefghijklmnopqrstuvwxyz\r\n", "Deploy? \x1b[3", "2m[y/N] ");
  assert.equal(screen.text(), "1\n2\n3\n4\n5\nabcdefghijklmnopqrstuvwxyz\nDeploy? [y/N]");
  assert.equal(screen.text(2), "abcdefghijklmnopqrstuvwxyz\nDeploy? [y/N]");
  assert.match(screen.atCursor(), /Deploy\? \[y\/N\]$/);
  screen.resize({ cols: 40, rows: 10 });
  await screen.flush();
  assert.match(screen.text(), /abcdefghijklmnopqrstuvwxyz\nDeploy\? \[y\/N\]$/);
});
