/** Network conditions, applied with tc to the outgoing side of both containers. Runs inside a container only. */
import { execFileSync } from "node:child_process";
import { clock } from "./clock.js";

export interface Net {
  /** Added round trip. Half is added in each direction. */
  rttMs: number;
  /** Standard deviation of the delay in each direction. Packets are delayed, not reordered. */
  jitterMs?: number;
  /** Independent random loss in each direction. */
  lossPercent?: number;
  rateKbit?: number;
}
export interface Condition extends Net {
  name: string;
  /** Changes in the middle of the run, in ms after the media starts. The network then returns to normal. */
  disturbance?: { from: number; to: number; net: Partial<Net> };
}

/** Longest time a packet can wait in the queue of the slow link, the same for UDP and TCP. */
const QUEUE_MS = 300;
const FAST_KBIT = 20_000;

const tc = (command: string) => execFileSync("tc", command.split(" "), { stdio: ["ignore", "pipe", "pipe"] }).toString();
const netem = (net: Net) => `netem limit 10000 delay ${net.rttMs / 2}ms${net.jitterMs ? ` ${net.jitterMs}ms distribution normal` : ""}` +
  `${net.lossPercent ? ` loss ${net.lossPercent}%` : ""} rate 1gbit`; // With a rate, netem keeps packets in order.
const tbf = (net: Net) => `tbf rate ${net.rateKbit ?? FAST_KBIT}kbit burst ${net.rateKbit ? 3200 : 16_000} latency ${QUEUE_MS}ms`;

export function clearNetwork(): void {
  try { tc("qdisc del dev eth0 root"); } catch { /* Nothing was set. */ }
}

/** Without this, netem would treat up to 64 KB of TCP as one packet, and lose or keep it as a whole. */
export function disableOffloads(): void {
  execFileSync("ethtool", ["-K", "eth0", "tso", "off", "gso", "off", "gro", "off"], { stdio: "ignore" });
}

export function applyNetwork(condition: Condition, mediaStartsAt: number): () => { packets: number; bytes: number; lost: number; queueDrops: number } {
  clearNetwork();
  tc(`qdisc add dev eth0 root handle 1: ${netem(condition)}`);
  tc(`qdisc add dev eth0 parent 1:1 handle 10: ${tbf(condition)}`);
  const timers: NodeJS.Timeout[] = [];
  const change = (net: Net) => {
    tc(`qdisc change dev eth0 root handle 1: ${netem(net)}`);
    tc(`qdisc change dev eth0 parent 1:1 handle 10: ${tbf(net)}`);
  };
  if (condition.disturbance) {
    const { from, to, net } = condition.disturbance;
    timers.push(setTimeout(() => change({ ...condition, ...net }), mediaStartsAt + from - clock()));
    timers.push(setTimeout(() => change(condition), mediaStartsAt + to - clock()));
  }
  return () => {
    for (const timer of timers) clearTimeout(timer);
    const stats = JSON.parse(tc("-s -j qdisc show dev eth0")) as Array<{ kind: string; packets: number; bytes: number; drops: number }>;
    const root = stats.find(({ kind }) => kind === "netem")!;
    const queue = stats.find(({ kind }) => kind === "tbf")!;
    clearNetwork();
    return { packets: queue.packets, bytes: queue.bytes, lost: root.drops, queueDrops: queue.drops };
  };
}
