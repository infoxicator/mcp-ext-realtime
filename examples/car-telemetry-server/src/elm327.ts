import { execFile } from "node:child_process";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import net from "node:net";
import { Duplex } from "node:stream";
import { promisify } from "node:util";

/**
 * Reads a car through an ELM327, the chip in nearly every cheap OBD-II adapter. It only asks for readings and
 * stored codes (services 01, 03 and 07). Nothing here can clear a code or change anything in the car.
 */

const REPLY_MS = 3_000;
/** The first request makes the adapter try each protocol the car could speak. */
const SEARCH_MS = 15_000;

const byte = (value: number) => value * 100 / 255;
const percentAround128 = (value: number) => (value - 128) * 100 / 128;

/** The readings this demo uses, with their standard formulas (SAE J1979). */
export const PIDS = {
  rpm: { pid: 0x0c, decode: ([a, b]: number[]) => (a * 256 + b) / 4 },
  speed: { pid: 0x0d, decode: ([a]: number[]) => a },
  throttle: { pid: 0x11, decode: ([a]: number[]) => byte(a) },
  load: { pid: 0x04, decode: ([a]: number[]) => byte(a) },
  trim: { pid: 0x06, decode: ([a]: number[]) => percentAround128(a) },
  longTrim: { pid: 0x07, decode: ([a]: number[]) => percentAround128(a) },
  coolant: { pid: 0x05, decode: ([a]: number[]) => a - 40 },
  volts: { pid: 0x42, decode: ([a, b]: number[]) => (a * 256 + b) / 1_000 },
} as const;
export type Reading = keyof typeof PIDS;
export type Readings = Record<Reading, number | null>;

/** Asked for in every round. The others change slowly, so each round asks for one of them. */
const FAST: Reading[] = ["rpm", "speed", "throttle", "load", "trim"];
const SLOW: Reading[] = ["coolant", "longTrim", "volts"];
const CODES_EVERY_MS = 3_000;

const hex = (value: number) => value.toString(16).toUpperCase().padStart(2, "0");

/** Splits a reply into messages of bytes. A long one comes as a length and numbered lines. */
export function parseReply(text: string): number[][] {
  const lines = text.split(/[\r\n]+/).map((line) => line.replace(/\s/g, "").toUpperCase()).filter(Boolean);
  const messages: string[] = [];
  let long: { length: number; hex: string } | undefined;
  const finish = () => {
    if (long) messages.push(long.hex.slice(0, long.length * 2));
    long = undefined;
  };
  for (const line of lines) {
    if (/^[0-9A-F]{3}$/.test(line)) {
      finish();
      long = { length: parseInt(line, 16), hex: "" };
    } else if (/^[0-9A-F]:[0-9A-F]+$/.test(line)) {
      if (long) long.hex += line.slice(2);
    } else if (/^(?:[0-9A-F]{2})+$/.test(line)) {
      finish();
      messages.push(line);
    }
  }
  finish();
  return messages.map((message) => [...message.matchAll(/../g)].map(([pair]) => parseInt(pair, 16)));
}

/** Trouble codes from the messages of service 03 or 07. */
export function decodeCodes(messages: number[][], service: 0x03 | 0x07): string[] {
  const codes = messages.filter(([first]) => first === service + 0x40).flatMap((message) => {
    // On CAN the number of codes comes first, which makes the length even. Older cars always send three pairs.
    const pairs = message.slice(message.length % 2 === 0 ? 2 : 1);
    return Array.from({ length: Math.floor(pairs.length / 2) }, (_, index) => [pairs[index * 2], pairs[index * 2 + 1]]);
  });
  return [...new Set(codes.filter(([a, b]) => a || b)
    .map(([a, b]) => `${"PCBU"[a >> 6]}${(a >> 4) & 3}${(a & 15).toString(16).toUpperCase()}${hex(b)}`))];
}

export class Elm327 {
  private received = "";
  private waiting?: { resolve: (reply: string) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
  private failure?: Error;
  private readonly unsupported = new Set<Reading>();

  constructor(private readonly link: Duplex) {
    link.setEncoding("latin1");
    link.on("data", (text: string) => {
      this.received += text.replaceAll("\0", "");
      const end = this.received.indexOf(">");
      if (end < 0) return;
      const reply = this.received.slice(0, end);
      this.received = this.received.slice(end + 1);
      const { waiting } = this;
      this.waiting = undefined;
      clearTimeout(waiting?.timer);
      waiting?.resolve(reply);
    });
    link.on("error", (error) => this.fail(error));
    link.on("close", () => this.fail(new Error("The adapter closed the connection.")));
  }

  private fail(error: Error) {
    this.failure ??= error;
    clearTimeout(this.waiting?.timer);
    this.waiting?.reject(this.failure);
    this.waiting = undefined;
  }

  close() {
    this.link.destroy();
  }

  private command(command: string, timeout = REPLY_MS): Promise<string> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new Error(`The adapter did not answer ${command}.`));
        this.link.destroy();
      }, timeout);
      this.waiting = { resolve, reject, timer };
      this.link.write(`${command}\r`);
    });
  }

  /** Resets the adapter, turns off everything that makes replies longer, and finds the car. */
  async start(): Promise<void> {
    await this.command("ATZ");
    for (const setting of ["ATE0", "ATL0", "ATS0", "ATH0", "ATSP0"]) await this.command(setting);
    const reply = await this.command("0100", SEARCH_MS);
    if (!parseReply(reply).some(([service]) => service === 0x41)) {
      throw new Error(`The adapter works, but the car does not answer (${reply.replace(/\s+/g, " ").trim().slice(0, 60)}). Is the ignition on?`);
    }
  }

  async read(reading: Reading): Promise<number | null> {
    if (this.unsupported.has(reading)) return null;
    const { pid, decode } = PIDS[reading];
    const reply = await this.command(`01${hex(pid)}`);
    // Several control units can answer. The first is the engine's in practice.
    const message = parseReply(reply).find(([service, answered]) => service === 0x41 && answered === pid);
    if (message) return decode(message.slice(2));
    if (/NO ?DATA|\?/.test(reply) && (await this.command("010C")).includes("41")) this.unsupported.add(reading);
    return null;
  }

  async codes(): Promise<string[]> {
    const stored = decodeCodes(parseReply(await this.command("03")), 0x03);
    const pending = decodeCodes(parseReply(await this.command("07")), 0x07);
    return [...new Set([...stored, ...pending])];
  }
}

export interface PollOptions {
  /** At most this many rounds a second. A real adapter is usually slower. */
  hertz: number;
  signal: AbortSignal;
  onReadings: (readings: Readings) => void;
  onCodes: (codes: string[]) => void;
}

/** Reads the car until the signal aborts or the link fails. */
export async function poll(elm: Elm327, { hertz, signal, onReadings, onCodes }: PollOptions): Promise<void> {
  const slow: Partial<Readings> = {};
  let codesAt = -Infinity;
  for (let round = 0; !signal.aborted; round += 1) {
    const started = performance.now();
    const readings = {} as Readings;
    for (const reading of FAST) readings[reading] = await elm.read(reading);
    // The first round fills all of them.
    for (const reading of round === 0 ? SLOW : [SLOW[round % SLOW.length]]) slow[reading] = await elm.read(reading);
    if (signal.aborted) return;
    onReadings({ ...readings, ...slow } as Readings);
    if (started - codesAt > CODES_EVERY_MS) {
      codesAt = started;
      onCodes(await elm.codes());
    }
    // Also yields when the adapter is slower than this.
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, started + 1_000 / hertz - performance.now())));
  }
}

/** `tcp://192.168.0.10:35000` for a Wi-Fi adapter, or a serial device such as `/dev/cu.OBDII` for Bluetooth and USB. */
export async function openLink(address: string): Promise<Duplex> {
  if (address.startsWith("tcp://")) {
    const { hostname, port } = new URL(address);
    const socket = net.connect({ host: hostname, port: Number(port || 35_000), noDelay: true });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => socket.destroy(new Error(`No answer from ${address}.`)), 5_000);
      socket.once("connect", () => { clearTimeout(timer); resolve(); });
      socket.once("error", (error) => { clearTimeout(timer); reject(error); });
    });
    return socket;
  }
  const baud = process.env.OBD_BAUD ?? "38400";
  const { O_RDWR, O_NOCTTY } = constants;
  const file = await open(address, O_RDWR | O_NOCTTY);
  // While the device is open, because macOS forgets the settings when it closes.
  await promisify(execFile)("stty", [process.platform === "darwin" ? "-f" : "-F", address, baud, "raw", "-echo"]);
  const readable = createReadStream("", { fd: file.fd, autoClose: false });
  const writable = createWriteStream("", { fd: file.fd, autoClose: false });
  const link = Duplex.from({ readable, writable });
  link.once("close", () => void file.close().catch(() => {}));
  return link;
}
