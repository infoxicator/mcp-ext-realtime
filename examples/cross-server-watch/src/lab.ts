/** Starts the three servers as separate processes, and gives each only its own part of the scenario. */
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Link } from "../../../evidence/src/lib/net.js";
import type { FromParent } from "./servers/kit.js";
import type { Scenario } from "./world.js";

export const SERVERS = ["camera", "telemetry", "maintenance"] as const;
export type ServerName = typeof SERVERS[number];

export type Ports = Record<ServerName, number>;
type Settings = Pick<Scenario, ServerName>;

/**
 * Three processes that share no memory and have no address of each other. They are kept for the next incident, because starting them
 * takes seconds, but each incident gets new servers in them.
 */
export class Lab {
  private constructor(private readonly children: Record<ServerName, ChildProcess>) {}

  static async start(): Promise<Lab> {
    return new Lab(Object.fromEntries(SERVERS.map((name) => [name, fork(fileURLToPath(new URL(`servers/${name}.ts`, import.meta.url)), [],
      { execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc"] })])) as Record<ServerName, ChildProcess>);
  }

  private tell<T>(name: ServerName, message: FromParent<object>): Promise<T> {
    const child = this.children[name];
    return new Promise((resolve, reject) => {
      const ended = (code: number | null) => reject(new Error(`The ${name} server stopped with code ${code}.`));
      if (child.exitCode !== null) return ended(child.exitCode);
      child.once("exit", ended);
      child.once("message", (answer) => { child.off("exit", ended); resolve(answer as T); });
      child.send(message);
    });
  }

  /** Gives each server its own part of the scenario, and nothing of the others'. */
  async prepare(settings: Settings, ports: Partial<Ports> = {}): Promise<Ports> {
    return Object.fromEntries(await Promise.all(SERVERS.map(async (name) =>
      [name, (await this.tell<{ port: number }>(name, { config: { ...settings[name], port: ports[name] } })).port]))) as Ports;
  }
  /** Starts the machine at a true time in the future. */
  begin(startAt: number) { for (const name of SERVERS) this.children[name].send({ startAt }); }
  async reset() { await Promise.all(SERVERS.map((name) => this.tell(name, { stop: true }))); }
  close() { for (const child of Object.values(this.children)) child.kill("SIGKILL"); }
}

/** One host's network: a metered proxy for each server. */
export class Network {
  down = false;
  private constructor(private readonly links: Record<ServerName, Link>) {}

  static async create(ports: Ports): Promise<Network> {
    return new Network(Object.fromEntries(await Promise.all(SERVERS.map(async (name) => [name, await Link.create(ports[name])]))) as Record<ServerName, Link>);
  }
  url(name: ServerName) { return this.links[name].url(); }
  cut() { this.down = true; for (const link of Object.values(this.links)) link.cut(); }
  restore() { this.down = false; for (const link of Object.values(this.links)) link.restore(); }
  get used() {
    const all = Object.values(this.links).map((link) => link.bytes());
    return { bytes: all.reduce((sum, { up, down }) => sum + up + down, 0), requests: all.reduce((sum, { requests }) => sum + requests, 0) };
  }
  async close() { await Promise.all(Object.values(this.links).map((link) => link.close())); }
}
