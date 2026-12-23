/**
 * Puts RTP packets in order. WebRTC asks again for a video packet that was lost, so it can arrive after later ones. Without this, one lost packet
 * would cost every picture until the next complete one. After `waitMs` it goes on without the packet.
 */
export class InOrder<T extends { header: { sequenceNumber: number } }> {
  private next?: number;
  private readonly waiting = new Map<number, { packet: T; since: number }>();

  constructor(private readonly release: (packet: T) => void, private readonly waitMs = 200) {}

  add(packet: T, now = Date.now()) {
    const { sequenceNumber } = packet.header;
    this.next ??= sequenceNumber;
    // Before the next one, so it was given up, or it is a copy.
    if (((sequenceNumber - this.next) & 0xffff) >= 0x8000) return;
    this.waiting.set(sequenceNumber, { packet, since: now });
    this.flush();
    while (this.waiting.size && now - Math.min(...[...this.waiting.values()].map(({ since }) => since)) > this.waitMs) {
      const base: number = this.next!;
      this.next = [...this.waiting.keys()].reduce((a, b): number => ((a - base) & 0xffff) < ((b - base) & 0xffff) ? a : b);
      this.flush();
    }
  }

  private flush() {
    for (let found = this.waiting.get(this.next!); found; found = this.waiting.get(this.next!)) {
      this.waiting.delete(this.next!);
      this.next = (this.next! + 1) & 0xffff;
      this.release(found.packet);
    }
  }
}
