import OpusScript from "opusscript";
import { RtpHeader, RtpPacket } from "werift";

/** Opus in WebRTC always runs at 48 kHz. Frames are 20 ms, mono. */
export const RATE = 48_000;
export const FRAME = RATE / 50;
const OPUS_PAYLOAD_TYPE = 111;

const toBuffer = (samples: Int16Array) => Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);

/** Turns frames of sound into RTP packets. */
export class OpusSender {
  private readonly opus = new OpusScript(RATE, 1, OpusScript.Application.AUDIO);
  private sequence = Math.floor(Math.random() * 0x8000);
  private timestamp = Math.floor(Math.random() * 0x7fffffff);

  packet(frame: Int16Array): RtpPacket {
    const payload = this.opus.encode(toBuffer(frame), FRAME);
    this.sequence = (this.sequence + 1) & 0xffff;
    this.timestamp = (this.timestamp + FRAME) >>> 0;
    return new RtpPacket(new RtpHeader({
      payloadType: OPUS_PAYLOAD_TYPE, sequenceNumber: this.sequence, timestamp: this.timestamp, ssrc: 1,
    }), Buffer.from(payload));
  }

  close() { this.opus.delete(); }
}

/** Turns RTP packets back into sound. Drops packets that arrive late or twice. */
export class OpusReceiver {
  private readonly opus = new OpusScript(RATE, 1);
  private last?: number;

  samples({ header, payload }: RtpPacket): Int16Array | undefined {
    const ahead = this.last === undefined ? 1 : (header.sequenceNumber - this.last) & 0xffff;
    if (payload.length === 0 || ahead === 0 || ahead > 0x8000) return;
    this.last = header.sequenceNumber;
    try {
      const pcm = this.opus.decode(payload);
      return new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
    } catch {
      return; // Not Opus, or damaged.
    }
  }

  close() { this.opus.delete(); }
}

/** Lowers the rate by averaging groups of samples. */
export function downsample(samples: Int16Array, factor: number): Int16Array {
  return Int16Array.from({ length: Math.floor(samples.length / factor) }, (_, i) => {
    let sum = 0;
    for (let j = 0; j < factor; j++) sum += samples[i * factor + j];
    return sum / factor;
  });
}

export function wav(samples: Int16Array, rate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.byteLength, 40);
  return Buffer.concat([header, toBuffer(samples)]);
}
