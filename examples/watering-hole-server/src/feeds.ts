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
  localPath?: string;
};

function configuredSource(): VideoSource | undefined {
  const value = process.env.WATERING_HOLE_STREAM_URL?.trim();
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
    ...archive,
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

const LIVE_PAGE = "https://www.youtube.com/watch?v=ydYDqZQpim8";
const LIVE_LOCATION = "Gondwana Namib Park, Namibia";

// Fixed, verified Wikimedia Commons media URLs avoid depending on live search.
const archives = {
  "namib-watering-hole": {
    source: "archive", loop: true,
    videoTitle: "Elephant calf at a Namibian waterhole",
    location: "Namutoni, Etosha National Park",
    url: "https://upload.wikimedia.org/wikipedia/commons/b/b7/African_Elephant_Movie_2019-07-28.webm",
    credit: {
      creator: "Axel Tschentscher", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
      page: "https://commons.wikimedia.org/wiki/File:African_Elephant_Movie_2019-07-28.webm",
    },
  },
  "etosha-elephants": {
    source: "archive", loop: true,
    videoTitle: "Elephants jostling at the Namutoni waterhole",
    location: "Namutoni, Etosha National Park",
    url: "https://upload.wikimedia.org/wikipedia/commons/transcoded/c/c9/African_Elephant_Waterhole_Pushing_2019-07-28.ogv/African_Elephant_Waterhole_Pushing_2019-07-28.ogv.480p.vp9.webm",
    credit: {
      creator: "Axel Tschentscher", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
      page: "https://commons.wikimedia.org/wiki/File:African_Elephant_Waterhole_Pushing_2019-07-28.ogv",
    },
  },
  "savanna-riverbank": {
    source: "archive", loop: true,
    videoTitle: "Plains zebras coming to drink",
    location: "Satara, Kruger National Park, South Africa",
    url: "https://upload.wikimedia.org/wikipedia/commons/transcoded/6/61/Plains_Zebra_%28Equus_quagga_burchellii%29_coming_to_drink_....webm/Plains_Zebra_%28Equus_quagga_burchellii%29_coming_to_drink_....webm.480p.vp9.webm",
    credit: {
      creator: "Bernard DUPONT", license: "CC BY-SA 2.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/2.0/",
      page: "https://commons.wikimedia.org/wiki/File:Plains_Zebra_(Equus_quagga_burchellii)_coming_to_drink_....webm",
    },
  },
} satisfies Record<CameraId, VideoSource>;
