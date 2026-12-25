/** Something that plays sound: a real app, or the demo player. */
export interface AudioApp { name: string; playing: boolean }

export interface Computer {
  apps(): Promise<AudioApp[]>;
  /** Starts to hear one app, as 48 kHz mono, until the returned function is called. `ended` says why it stopped by itself. */
  hear(app: string, sound: (samples: Int16Array) => void, ended: (why: string) => void): Promise<() => void>;
}
