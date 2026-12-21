import crypto from "node:crypto";
import { access, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RealtimeProfile } from "./protocol.js";

export interface ConnectionRecord {
  connectionId: string;
  sourceId: string;
  /** Who opened it. Only the same caller can close it. */
  caller: string;
  profile: RealtimeProfile;
  params: Record<string, unknown>;
  /** Epoch milliseconds. */
  authorizedUntil?: number;
}

/**
 * Ticket and connection records. With a store that instances share, a ticket works once on any of
 * them, and removing a record closes the connection on whichever instance holds it.
 */
export interface RealtimeStore {
  /** `ticketExpiresAt` is epoch milliseconds. */
  add(record: ConnectionRecord, ticket?: { ticket: string; ticketExpiresAt: number }): Promise<void>;
  /** Must be atomic: only one call may ever receive the record for a ticket. Expired tickets return undefined. */
  redeem(ticket: string): Promise<ConnectionRecord | undefined>;
  get(connectionId: string): Promise<ConnectionRecord | undefined>;
  /** Also cancels an unredeemed ticket. */
  remove(connectionId: string): Promise<void>;
  /** Calls back once if the record is gone, now or later, whoever removed it. Returns a function that stops watching. */
  watch(connectionId: string, onRemoved: () => void): () => void;
}

export class MemoryRealtimeStore implements RealtimeStore {
  private readonly records = new Map<string, ConnectionRecord>();
  private readonly tickets = new Map<string, { connectionId: string; expiresAt: number }>();
  private readonly watchers = new Map<string, () => void>();

  async add(record: ConnectionRecord, ticket?: { ticket: string; ticketExpiresAt: number }) {
    for (const [key, { connectionId, expiresAt }] of this.tickets) {
      if (expiresAt > Date.now()) continue;
      this.tickets.delete(key);
      this.records.delete(connectionId);
    }
    this.records.set(record.connectionId, record);
    if (ticket) this.tickets.set(ticket.ticket, { connectionId: record.connectionId, expiresAt: ticket.ticketExpiresAt });
  }

  async redeem(ticket: string) {
    const entry = this.tickets.get(ticket);
    if (!entry) return undefined;
    this.tickets.delete(ticket);
    if (entry.expiresAt > Date.now()) return this.records.get(entry.connectionId);
    this.records.delete(entry.connectionId);
    return undefined;
  }

  async get(connectionId: string) {
    return this.records.get(connectionId);
  }

  async remove(connectionId: string) {
    this.records.delete(connectionId);
    const onRemoved = this.watchers.get(connectionId);
    this.watchers.delete(connectionId);
    onRemoved?.();
  }

  watch(connectionId: string, onRemoved: () => void) {
    if (!this.records.has(connectionId)) {
      queueMicrotask(onRemoved);
      return () => {};
    }
    this.watchers.set(connectionId, onRemoved);
    return () => { this.watchers.delete(connectionId); };
  }
}

/**
 * Shares records between processes on one machine through a directory. A file can be renamed away only
 * once, so only one instance can redeem a ticket. Instances poll for removed records, so a close on another
 * instance takes up to `pollMs`. A record whose instance crashed stays until the directory is cleared.
 */
export class FileRealtimeStore implements RealtimeStore {
  private readonly watchers = new Map<string, () => void>();
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly directory: string, private readonly pollMs = 250) {}

  private recordPath(connectionId: string) {
    // The ID comes from the network, so it must not be able to name another path.
    return /^rt_[a-f0-9]+$/.test(connectionId) ? path.join(this.directory, `${connectionId}.json`) : undefined;
  }

  private ticketPath(ticket: string) {
    return path.join(this.directory, `${crypto.createHash("sha256").update(ticket).digest("hex")}.ticket`);
  }

  private async read<T>(file: string | undefined): Promise<T | undefined> {
    const text = file && await readFile(file, "utf8").catch(ignoreMissing);
    return text ? JSON.parse(text) as T : undefined;
  }

  private async delete(file: string) {
    await unlink(file).catch(ignoreMissing);
  }

  async add(record: ConnectionRecord, ticket?: { ticket: string; ticketExpiresAt: number }) {
    const file = this.recordPath(record.connectionId);
    if (!file) throw new Error("Invalid connection ID.");
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.removeExpired();
    await writeFile(file, JSON.stringify(record), { flag: "wx", mode: 0o600 });
    if (ticket) {
      await writeFile(this.ticketPath(ticket.ticket), JSON.stringify({
        connectionId: record.connectionId, expiresAt: ticket.ticketExpiresAt,
      }), { flag: "wx", mode: 0o600 });
    }
  }

  private async removeExpired() {
    const names = await readdir(this.directory);
    await Promise.all(names.filter((name) => name.endsWith(".ticket")).map((name) => this.take(path.join(this.directory, name), true)));
  }

  /** Deletes a ticket and returns its connection ID to the one caller that claimed it. */
  private async take(file: string, onlyExpired = false): Promise<string | undefined> {
    const entry = await this.read<{ connectionId: string; expiresAt: number }>(file);
    if (!entry) return undefined;
    const expired = entry.expiresAt <= Date.now();
    if (onlyExpired && !expired) return undefined;
    // Not `unlink`: on macOS it can succeed for several concurrent callers.
    const claimed = `${file}.${crypto.randomUUID()}`;
    if (!await rename(file, claimed).then(() => true, ignoreMissing)) return undefined;
    await this.delete(claimed);
    if (!expired) return entry.connectionId;
    await this.remove(entry.connectionId);
    return undefined;
  }

  async redeem(ticket: string) {
    const connectionId = await this.take(this.ticketPath(ticket));
    return connectionId ? this.get(connectionId) : undefined;
  }

  get(connectionId: string) {
    return this.read<ConnectionRecord>(this.recordPath(connectionId));
  }

  async remove(connectionId: string) {
    const file = this.recordPath(connectionId);
    if (file) await this.delete(file);
  }

  watch(connectionId: string, onRemoved: () => void) {
    this.watchers.set(connectionId, onRemoved);
    this.timer ??= setInterval(() => void this.poll(), this.pollMs).unref();
    return () => {
      this.watchers.delete(connectionId);
      if (this.watchers.size > 0) return;
      clearInterval(this.timer);
      this.timer = undefined;
    };
  }

  private async poll() {
    await Promise.all([...this.watchers].map(async ([connectionId, onRemoved]) => {
      const file = this.recordPath(connectionId);
      const exists = file && await access(file).then(() => true, (error: NodeJS.ErrnoException) => error.code !== "ENOENT");
      if (!exists && this.watchers.delete(connectionId)) onRemoved();
    }));
  }
}

function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  if (error.code !== "ENOENT") throw error;
}
