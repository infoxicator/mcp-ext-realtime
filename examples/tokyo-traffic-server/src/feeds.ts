import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DEFAULT_CAMERA, type CameraId, type Credit, type SceneState } from "./protocol.js";

const exec = promisify(execFile);
const USER_AGENT = "MCP-Realtime-Demo/0.1 (public video demo)";
const archiveDirectory = new URL(import.meta.url.endsWith(".ts") ? "../archives/" : "../../archives/", import.meta.url);

export type VideoSource = {
  source: Extract<SceneState["source"], "configured-live" | "configured-recording" | "youtube-live" | "archive">;
  videoTitle: string;
  url: string;
  loop: boolean;
  credit?: Credit;
  location?: string;
  startAt?: number;
  localPath?: string;
};

function configuredSource(): VideoSource | undefined {
  const value = process.env.TOKYO_STREAM_URL?.trim();
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (!["http:", "https:", "rtsp:", "rtsps:"].includes(url.protocol)) return undefined;
  const loop = /\.(mp4|webm)$/i.test(url.pathname);
  return {
    source: loop ? "configured-recording" : "configured-live",
    videoTitle: "Configured video feed",
    url: url.href,
    loop,
  };
}

let youtube: Promise<VideoSource | undefined> | undefined;
let youtubeExpiresAt = 0;

function resolveYouTube() {
  if (youtube && Date.now() < youtubeExpiresAt) return youtube;
  youtubeExpiresAt = Date.now() + 60_000;
  youtube = exec("yt-dlp", [
    "--js-runtimes", "node", "--no-playlist", "--match-filter", "is_live", "--socket-timeout", "8",
    "-f", "best[protocol^=m3u8][height<=720]/best[protocol^=m3u8]",
    "--print", "%(title)s", "--print", "%(url)s", LIVE_PAGE,
  ], { timeout: 15_000, killSignal: "SIGKILL" }).then(({ stdout }): VideoSource | undefined => {
    const [title, href] = stdout.trim().split(/\r?\n/);
    if (!title || !href || !URL.canParse(href) || new URL(href).protocol !== "https:") return undefined;
    youtubeExpiresAt = Date.now() + 5 * 60_000;
    return { source: "youtube-live", videoTitle: title, url: href, loop: false, location: LIVE_LOCATION };
  }, () => undefined);
  return youtube;
}

export function warmVideo() {
  if (!configuredSource()) void resolveYouTube();
}

async function waitForSource<T>(source: Promise<T>, signal: AbortSignal) {
  if (signal.aborted) return undefined;
  let abort!: () => void;
  const cancelled = new Promise<undefined>((resolve) => {
    abort = () => resolve(undefined);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([source, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function* resolveFeed(cameraId: CameraId, signal: AbortSignal) {
  if (cameraId === DEFAULT_CAMERA) {
    const configured = configuredSource();
    if (configured) yield configured;
    if (signal.aborted) return;
    const live = await waitForSource(resolveYouTube(), signal);
    if (live && !signal.aborted) yield live;
  }
  if (signal.aborted) return;
  const archive = archives[cameraId];
  // Small excerpts of the listed Wikimedia footage are included for zero-key
  // playback. The full public clip is available if the excerpt is missing.
  yield {
    ...archive, startAt: undefined,
    videoTitle: archive.videoTitle + " (excerpt)",
    localPath: fileURLToPath(new URL(cameraId + ".webm", archiveDirectory)),
  };
  if (!signal.aborted) yield archive;
}

const networkErrors = new Set([
  "ENOTFOUND", "EAI_AGAIN", "ENETDOWN", "ENETUNREACH", "EHOSTUNREACH", "ECONNREFUSED", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT",
]);

export async function archiveNetworkUnavailable(cameraId: CameraId, signal: AbortSignal) {
  try {
    await fetch(archives[cameraId].url, {
      method: "HEAD",
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
    });
    return false;
  } catch (error) {
    if (signal.aborted) return false;
    const failure = error as { name?: string; cause?: { code?: string; errors?: { code?: string }[] } };
    const cause = failure.cause;
    return failure.name === "TimeoutError" || networkErrors.has(cause?.code ?? "")
      || (!!cause?.errors?.length && cause.errors.every(({ code }) => networkErrors.has(code ?? "")));
  }
}

export function listCameras() {
  return Object.entries(archives).map(([id, { url, credit, videoTitle, location }]) => ({
    id, archive: { url, credit, title: videoTitle, location },
    configured: id === DEFAULT_CAMERA && !!configuredSource(),
    youtube: id === DEFAULT_CAMERA ? LIVE_PAGE : null,
  }));
}

const LIVE_PAGE = "https://www.youtube.com/watch?v=5B4LmH4JbnY";
const LIVE_LOCATION = "Shibuya, Tokyo";

// Fixed, verified Wikimedia Commons media URLs avoid depending on live search.
const archives = {
  "shibuya-crossing": {
    source: "archive", loop: true,
    videoTitle: "Shibuya Crossing time-lapse",
    location: "Shibuya, Tokyo",
    url: "https://upload.wikimedia.org/wikipedia/commons/4/47/Shibuya_crossing_time-lapse_2019-01-05.webm",
    credit: {
      creator: "Asanagi", license: "CC0 1.0", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
      page: "https://commons.wikimedia.org/wiki/File:Shibuya_crossing_time-lapse_2019-01-05.webm",
    },
  },
  "shinjuku-traffic": {
    source: "archive", loop: true, startAt: 172,
    videoTitle: "Kabukichō street tour",
    location: "Kabukichō, Shinjuku, Tokyo",
    url: "https://upload.wikimedia.org/wikipedia/commons/transcoded/e/ed/Neo_Tokyo_-_Kabukicho_-TOKYO_-_JAPAN_tour.webm/Neo_Tokyo_-_Kabukicho_-TOKYO_-_JAPAN_tour.webm.240p.vp9.webm",
    credit: {
      creator: "Geisha Tv", license: "CC BY 3.0", licenseUrl: "https://creativecommons.org/licenses/by/3.0/",
      page: "https://commons.wikimedia.org/wiki/File:Neo_Tokyo_-_Kabukicho_-TOKYO_-_JAPAN_tour.webm",
    },
  },
  "tokyo-expressway": {
    source: "archive", loop: true,
    videoTitle: "Rainbow Bridge winter illumination",
    location: "Rainbow Bridge, Tokyo Bay",
    url: "https://upload.wikimedia.org/wikipedia/commons/4/42/Japan%2C_Tokyo_-_Rainbow_bridge_2014.webm",
    credit: {
      creator: "ContributorQ", license: "CC BY 3.0", licenseUrl: "https://creativecommons.org/licenses/by/3.0/",
      page: "https://commons.wikimedia.org/wiki/File:Japan,_Tokyo_-_Rainbow_bridge_2014.webm",
    },
  },
} satisfies Record<CameraId, VideoSource>;
