import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { DEFAULT_FEED, feedTitles, type FeedId, type IssPosition, type SceneState } from "./protocol.js";

const NASA_SEARCH = "https://images-api.nasa.gov/search";
const NASA_CDN = "images-assets.nasa.gov";
const ISS_API = "https://api.wheretheiss.at/v1";
const ISS_STATION = "https://ll.thespacedevs.com/2.3.0/space_stations/4/";
const OPEN_NOTIFY = "http://api.open-notify.org/astros.json";
const NASA_LIVE = "https://www.youtube.com/@NASA/live";
const exec = promisify(execFile);

const archiveFeeds = {
  "iss-earth-orbit": {
    query: "International Space Station Earth",
    assets: ["Earth Views from the International Space Station", "NHQ_2019_0626_Earth Views from the ISS"],
  },
  "nasa-artemis-moon": {
    query: "Artemis Moon Orion",
    assets: ["Artemis I FD15 Orion Moon", "Flight Day 14"],
  },
  "nasa-solar-dynamics": {
    query: "Solar Dynamics Observatory Sun",
    assets: ["GSFC_20170804_SDO_m12105_SunSpot", "GSFC_20170211_SDO_m12500_Year7"],
  },
} as const;

type ArchiveFeedId = keyof typeof archiveFeeds;

export type NasaSource = {
  source: Exclude<SceneState["source"], "fallback">;
  videoTitle: string;
  nasaAssetId: string | null;
  url: string;
  loop: boolean;
  privateUrl?: boolean;
};

export const offlineVideo = {
  source: "fallback",
  videoTitle: "Video source unavailable",
  nasaAssetId: null,
} as const;

async function fetchJson<S extends z.ZodType>(url: string | URL, schema: S): Promise<z.output<S>> {
  const response = await fetch(url, { signal: AbortSignal.timeout(3500) });
  if (!response.ok) throw new Error(`Upstream returned HTTP ${response.status}`);
  return schema.parse(await response.json());
}

function cached<T>(load: () => Promise<T>, ttl: number, retryAfter: number) {
  let value: T | undefined;
  let expiresAt = 0;
  let pending: Promise<T | undefined> | undefined;
  return (force = false): Promise<T | undefined> => {
    if (pending) return pending;
    if (!force && Date.now() < expiresAt) return Promise.resolve(value);

    pending = load().then((next) => {
      value = next;
      expiresAt = Date.now() + ttl;
      return value;
    }, () => {
      expiresAt = Date.now() + retryAfter;
      return value;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

const searchSchema = z.object({
  collection: z.object({
    items: z.array(z.object({
      href: z.string().optional(),
      data: z.array(z.object({ title: z.string(), nasa_id: z.string() })),
    })),
  }),
});

function nasaUrl(href?: string) {
  if (!href || !URL.canParse(href)) return undefined;
  const url = new URL(href);
  if (url.hostname !== NASA_CDN || !["https:", "http:"].includes(url.protocol)) return undefined;
  url.protocol = "https:";
  return url;
}

async function loadArchive(feedId: ArchiveFeedId): Promise<NasaSource[]> {
  const { query, assets } = archiveFeeds[feedId];
  const search = new URL(NASA_SEARCH);
  search.search = new URLSearchParams({ q: query, media_type: "video", page_size: "24" }).toString();
  const { collection } = await fetchJson(search, searchSchema);

  const sources = await Promise.all(assets.map(async (assetId): Promise<NasaSource | undefined> => {
    const item = collection.items.find(({ data }) => data[0]?.nasa_id === assetId);
    const manifest = nasaUrl(item?.href);
    if (!manifest) return undefined;

    const files = await fetchJson(manifest, z.array(z.string())).catch(() => []);
    const videos = files.map(nasaUrl).filter((url) => url && /\.mp4$/i.test(url.pathname));
    const url = ["~small.mp4", "~mobile.mp4", "~medium.mp4"].map((suffix) =>
      videos.find((file) => file?.pathname.endsWith(suffix)),
    ).find(Boolean) ?? videos[0];
    if (!url) return undefined;

    return {
      source: "nasa-cdn-video",
      videoTitle: item?.data[0]?.title ?? feedTitles[feedId],
      nasaAssetId: assetId,
      url: url.href,
      loop: true,
    };
  }));

  const ready = sources.filter((source) => source !== undefined);
  if (!ready.length) throw new Error(`No NASA media found for ${feedId}`);
  return ready;
}

const archives = {
  "iss-earth-orbit": cached(() => loadArchive("iss-earth-orbit"), 30 * 60_000, 30_000),
  "nasa-artemis-moon": cached(() => loadArchive("nasa-artemis-moon"), 30 * 60_000, 30_000),
  "nasa-solar-dynamics": cached(() => loadArchive("nasa-solar-dynamics"), 30 * 60_000, 30_000),
};

function configuredSource(): NasaSource | undefined {
  const value = process.env.NASA_STREAM_URL?.trim();
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (!["http:", "https:", "rtsp:", "rtsps:"].includes(url.protocol)) return undefined;
  return {
    source: "nasa-live-hls",
    videoTitle: "Configured video feed",
    nasaAssetId: null,
    url: url.href,
    loop: /\.mp4$/i.test(url.pathname),
    privateUrl: true,
  };
}

const youtubeSource = cached(async (): Promise<NasaSource> => {
  const { stdout } = await exec("yt-dlp", [
    "--no-playlist", "--match-filter", "is_live", "--socket-timeout", "3",
    "-f", "best[protocol^=m3u8][height<=720]/best[protocol^=m3u8]",
    "--print", "%(title)s", "--print", "%(url)s", NASA_LIVE,
  ], { timeout: 5000, killSignal: "SIGKILL" });
  const [title, href] = stdout.trim().split(/\r?\n/);
  if (!title || !/\b(?:ISS|space station)\b/i.test(title) || !href || !URL.canParse(href)
    || new URL(href).protocol !== "https:") {
    throw new Error("No NASA YouTube live HLS stream");
  }
  return {
    source: "nasa-live-hls",
    videoTitle: title,
    nasaAssetId: null,
    url: href,
    loop: false,
    privateUrl: true,
  };
}, 10 * 60_000, 60_000);

export async function resolveFeed(feedId: FeedId): Promise<NasaSource[]> {
  const configured = configuredSource();
  const wantsLive = feedId === DEFAULT_FEED || feedId === "custom-live";
  const [archive, youtube] = await Promise.all([
    archives[feedId === "custom-live" ? DEFAULT_FEED : feedId](),
    wantsLive && !configured ? youtubeSource() : undefined,
  ]);
  const live = wantsLive ? configured ?? youtube : undefined;
  return live ? [live, ...(archive ?? [])] : archive ?? [];
}

const positionSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  altitude: z.number(),
  velocity: z.number(),
  footprint: z.number(),
  visibility: z.enum(["daylight", "eclipsed"]),
  timestamp: z.number(),
  units: z.literal("kilometers"),
});
const regionSchema = z.object({
  country_code: z.string().nullish(),
  timezone_id: z.string().nullish(),
});
const openNotifySchema = z.object({
  people: z.array(z.object({ name: z.string(), craft: z.string() })),
});
const expeditionsSchema = z.object({
  active_expeditions: z.array(z.object({ id: z.number() })),
});
const expeditionCrewSchema = z.object({
  crew: z.array(z.object({ astronaut: z.object({ name: z.string(), in_space: z.boolean() }) })),
});

export const getPosition = cached(async (): Promise<IssPosition> => {
  const position = await fetchJson(`${ISS_API}/satellites/25544`, positionSchema);
  const coordinate = [position.latitude, position.longitude].map((value) => value.toFixed(5)).join(",");
  const region = await fetchJson(`${ISS_API}/coordinates/${coordinate}`, regionSchema).catch(() => null);
  return {
    latitude: position.latitude,
    longitude: position.longitude,
    altitudeKm: position.altitude,
    velocityKmh: position.velocity,
    footprintKm: position.footprint,
    visibility: position.visibility,
    countryCode: region?.country_code?.match(/^[A-Z]{2}$/)?.[0] ?? null,
    timezoneId: region?.timezone_id || null,
    timestamp: position.timestamp * 1000,
  };
}, 1800, 2000);

async function expeditionCrew() {
  const { active_expeditions } = await fetchJson(ISS_STATION, expeditionsSchema);
  const expeditions = await Promise.all(active_expeditions.map(({ id }) =>
    fetchJson(`https://ll.thespacedevs.com/2.3.0/expeditions/${id}/`, expeditionCrewSchema),
  ));
  return [...new Set(expeditions.flatMap(({ crew }) =>
    crew.filter(({ astronaut }) => astronaut.in_space).map(({ astronaut }) => astronaut.name),
  ))];
}

const emptyCrew = { crew: [], crewSource: null };
const getCrew = cached(async (): Promise<{
  crew: string[];
  crewSource: SceneState["crewSource"];
}> => {
  // Open Notify can return a successful but outdated manifest. Prefer the active ISS expedition.
  const [active, openNotify] = await Promise.all([
    expeditionCrew().catch(() => []),
    fetchJson(OPEN_NOTIFY, openNotifySchema).catch(() => undefined),
  ]);
  if (active.length) return { crew: active, crewSource: "launch-library" };
  if (!openNotify) throw new Error("ISS crew sources unavailable");
  return {
    crew: openNotify.people.filter(({ craft }) => craft === "ISS").map(({ name }) => name),
    crewSource: "open-notify",
  };
}, 30 * 60_000, 60_000);

export async function getTelemetry(force = false) {
  const [position, crew] = await Promise.all([getPosition(force), getCrew()]);
  return { iss: position ?? null, ...(crew ?? emptyCrew) };
}

export function warmFeeds() {
  for (const id of Object.keys(archives) as ArchiveFeedId[]) void resolveFeed(id);
  void getTelemetry();
}
