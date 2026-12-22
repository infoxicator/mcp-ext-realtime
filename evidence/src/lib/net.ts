import net from "node:net";

/**
 * A TCP proxy between one test arm and its server. It counts every byte in both directions
 * (HTTP headers and WebSocket framing included), can add a fixed round-trip delay, and can cut the
 * link to simulate a lost connection. With a delay, a new connection first waits two round trips, as a
 * TCP and TLS 1.3 handshake would. With a download speed, a sender that is faster has to wait, after a queue of
 * 50 ms. It does not model jitter or packet loss.
 */
export class Link {
  bytesUp = 0;
  bytesDown = 0;
  /** HTTP requests seen, including any the SDK makes by itself. A WebSocket upgrade is one. */
  requests = 0;
  connections = 0;
  private readonly sockets = new Set<net.Socket>();
  private down = false;
  private constructor(private readonly server: net.Server, readonly rttMs: number, private readonly downBytesPerMs: number) {}

  static async create(targetPort: number, rttMs = 0, downBytesPerMs = Infinity): Promise<Link> {
    let link!: Link;
    const server = net.createServer((client) => {
      if (link.down) return void client.destroy();
      const upstream = net.connect(targetPort, "127.0.0.1");
      const track = (socket: net.Socket) => {
        socket.setNoDelay(true);
        link.sockets.add(socket);
        socket.on("close", () => link.sockets.delete(socket));
      };
      link.connections += 1;
      const readyAt = performance.now() + 2 * link.rttMs;
      track(client);
      track(upstream);
      link.pipe(client, upstream, (n, chunk) => {
        link.bytesUp += n;
        if (/^(POST|GET|DELETE) \//.test(chunk.toString("latin1", 0, 8))) link.requests += 1;
      }, readyAt);
      link.pipe(upstream, client, (n) => { link.bytesDown += n; }, 0, link.downBytesPerMs);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    link = new Link(server, rttMs, downBytesPerMs);
    return link;
  }

  private pipe(
    from: net.Socket, to: net.Socket, count: (bytes: number, chunk: Buffer) => void, readyAt = 0, bytesPerMs = Infinity,
  ): void {
    let freeAt = 0;
    // One queue, because two timers with almost the same delay can fire in the wrong order.
    const queue: Array<{ at: number; work: () => void }> = [];
    const run = () => {
      while (queue.length && queue[0]!.at <= performance.now()) queue.shift()!.work();
      if (queue.length) setTimeout(run, Math.max(1, queue[0]!.at - performance.now()));
    };
    const later = (work: () => void) => {
      const at = Math.max(readyAt, freeAt, performance.now()) + this.rttMs / 2;
      if (!queue.length && at <= performance.now()) return work();
      queue.push({ at, work });
      if (queue.length === 1) setTimeout(run, at - performance.now());
    };
    from.on("data", (chunk) => {
      count(chunk.length, chunk);
      if (bytesPerMs !== Infinity) {
        freeAt = Math.max(freeAt, performance.now()) + chunk.length / bytesPerMs;
        const queued = freeAt - performance.now();
        if (queued > 50) {
          from.pause();
          setTimeout(() => from.resume(), queued - 50);
        }
      }
      later(() => { if (!to.destroyed) to.write(chunk); });
    });
    from.on("end", () => later(() => to.end()));
    from.on("error", () => to.destroy());
    from.on("close", () => later(() => to.destroy()));
  }

  get port(): number {
    return (this.server.address() as net.AddressInfo).port;
  }

  url(path = "/mcp"): string {
    return `http://127.0.0.1:${this.port}${path}`;
  }

  /** Drops every connection and refuses new ones until `restore()`. */
  cut(): void {
    this.down = true;
    for (const socket of this.sockets) socket.destroy();
  }

  restore(): void {
    this.down = false;
  }

  bytes(): { up: number; down: number; requests: number; connections: number } {
    return { up: this.bytesUp, down: this.bytesDown, requests: this.requests, connections: this.connections };
  }

  async close(): Promise<void> {
    this.cut();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
