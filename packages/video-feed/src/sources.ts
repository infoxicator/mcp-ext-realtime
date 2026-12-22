import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Credit } from "./protocol.js";
import { cached } from "./fetch.js";

const exec = promisify(execFile);

export interface VideoSource {
  footage: "live" | "recording" | "archive";
  title: string;
  url: string;
  loop: boolean;
  /** Set when it differs from the camera's own. */
  location?: string;
  credit?: Credit;
  startAt?: number;
  localPath?: string;
  /** Keep the URL and FFmpeg's messages about it out of results and logs. */
  privateUrl?: boolean;
}

/** A stream or file the operator configured. */
export function configuredSource(variable: string): VideoSource | undefined {
  const value = process.env[variable]?.trim();
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (!["http:", "https:", "rtsp:", "rtsps:"].includes(url.protocol)) return undefined;
  const loop = /\.(mp4|webm)$/i.test(url.pathname);
  return { footage: loop ? "recording" : "live", title: "Configured video feed", url: url.href, loop, privateUrl: true };
}

/** A YouTube Live page, if `yt-dlp` is installed and it is live now. Set `VIDEO_FEED_YOUTUBE=0` to skip it. */
export function youtubeSource(page: string, location?: string) {
  if (process.env.VIDEO_FEED_YOUTUBE === "0") return async () => undefined;
  return cached(async (): Promise<VideoSource> => {
    const { stdout } = await exec("yt-dlp", [
      "--js-runtimes", "node", "--no-playlist", "--match-filter", "is_live", "--socket-timeout", "8",
      "-f", "best[protocol^=m3u8][height<=720]/best[protocol^=m3u8]",
      "--print", "%(title)s", "--print", "%(url)s", page,
    ], { timeout: 15_000, killSignal: "SIGKILL" });
    const [title, href] = stdout.trim().split(/\r?\n/);
    if (!title || !href || !URL.canParse(href) || new URL(href).protocol !== "https:") throw new Error("Not live");
    return { footage: "live", title, url: href, loop: false, location, privateUrl: true };
  }, 5 * 60_000, 60_000);
}

export type Archive = Required<Pick<VideoSource, "title" | "url" | "location" | "credit">> & { startAt?: number };

/**
 * Cameras with recorded footage and, for the first one, a live stream when there is one. Excerpts of the
 * recordings are in `directory`; the full public clip is used if an excerpt is missing.
 */
export function archiveCameras(options: {
  archives: Record<string, Archive>;
  directory: URL;
  configuredBy: string;
  live: { page: string; location: string };
}) {
  const { archives, directory, configuredBy, live } = options;
  const [first] = Object.keys(archives);
  const youtube = youtubeSource(live.page, live.location);
  return {
    async *resolve(cameraId: string): AsyncGenerator<VideoSource> {
      if (cameraId === first) {
        const configured = configuredSource(configuredBy);
        if (configured) yield configured;
        const stream = await youtube();
        if (stream) yield stream;
      }
      const archive = { ...archives[cameraId], footage: "archive", loop: true } as const;
      yield {
        ...archive, startAt: undefined, title: `${archive.title} (excerpt)`,
        localPath: fileURLToPath(new URL(`${cameraId}.webm`, directory)),
      };
      yield archive;
    },
    footageOf: (cameraId: string) => cameraId === first
      ? "Live when the public stream is up, otherwise recorded." : "Recorded footage, not live.",
  };
}
