import { openPty } from "../lib/pty.js";

/** What a server puts behind its terminal. */
export interface Program {
  write(bytes: Uint8Array): void;
  resize(size: { cols: number; rows: number }): void;
  pause(): void;
  resume(): void;
  stop(): Promise<void>;
}
export type Run = (onOutput: (bytes: Uint8Array) => void, onExit: (code: number) => void) => Program;

export interface Case {
  name: string;
  run: Run;
  prompt: string;
  /** What a person types for each part of the test. The hosts don't know these. */
  commands: { echo: string; lines: (n: number) => string; endless: string; ticks: (n: number) => string; size: string; exit: string };
}

/** A shell on a real pseudo-terminal, as a remote computer offers. */
export const shell: Case = {
  name: "bash on a real terminal",
  run: (onOutput, onExit) => openPty(["/bin/bash", "--noprofile", "--norc", "-i"], {
    env: { PS1: "sh> ", BASH_SILENCE_DEPRECATION_WARNING: "1", HISTFILE: "/dev/null" }, onOutput, onExit,
  }),
  prompt: "sh> ",
  commands: {
    echo: "stty -echo -icanon min 1; echo RE\"\"ADY; cat; stty sane; echo; echo DO\"\"NE",
    lines: (n) => `seq 1 ${n}`,
    endless: "seq 1 999999999",
    ticks: (n) => `for i in $(seq 1 ${n}); do echo tick $i; sleep 0.05; done`,
    size: "stty size",
    exit: "exit 7",
  },
};

/** The console of a network switch that exists only in this process, written in another way: it has no terminal device at all. */
export const network: Case = {
  name: "simulated switch console",
  run(onOutput, onExit) {
    let line = "";
    let size = "24 80";
    let raw = false;
    let paused = false;
    let job: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const print = (text: string) => onOutput(Buffer.from(text));
    const prompt = () => print("core-sw1# ");
    const finish = () => { job = undefined; clearTimeout(timer); prompt(); };
    const step = () => { if (job && !paused) job(); };
    const log = (to: number) => {
      let n = 0;
      job = () => {
        let block = "";
        while (block.length < 16_384 && n < to) block += `${++n}\r\n`;
        print(block);
        if (n >= to) finish();
        else timer = setTimeout(step, 0);
      };
      step();
    };
    const commands: Record<string, (argument: number) => void> = {
      "monitor keys": () => { raw = true; print("READY\r\n"); },
      "show log": (n) => log(n || Infinity),
      "ping": (n) => {
        let i = 0;
        job = () => { print(`tick ${++i}\r\n`); if (i >= n) finish(); else timer = setTimeout(step, 50); };
        step();
      },
      "show terminal": () => { print(`${size}\r\n`); prompt(); },
      "logout": () => onExit(7),
    };
    setTimeout(prompt, 0);
    return {
      write(bytes) {
        for (const key of Buffer.from(bytes).toString("latin1")) {
          if (key === "\x03") {
            raw = false;
            line = "";
            print("^C\r\n");
            finish();
          } else if (raw) print(key);
          else if (key === "\r") {
            print("\r\n");
            const [, verb, argument] = line.match(/^(.*?)(?: (\d+))?$/)!;
            line = "";
            const command = commands[verb!];
            if (command) command(Number(argument ?? 0));
            else { print("% Unknown command\r\n"); prompt(); }
          } else { line += key; print(key); }
        }
      },
      resize({ cols, rows }) { size = `${rows} ${cols}`; },
      pause() { paused = true; },
      resume() { paused = false; clearTimeout(timer); step(); },
      async stop() { job = undefined; clearTimeout(timer); },
    };
  },
  prompt: "core-sw1# ",
  commands: {
    echo: "monitor keys", lines: (n) => `show log ${n}`, endless: "show log", ticks: (n) => `ping ${n}`,
    size: "show terminal", exit: "logout",
  },
};
