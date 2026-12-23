import { cached, configuredSource, fetchJson, youtubeSource, type VideoSource } from "@mcp-realtime/video-feed/server";
import { z } from "zod";
import { DEFAULT_FEED, feeds, type FeedId } from "./protocol.js";

const NASA_SEARCH = "https://images-api.nasa.gov/search";
const NASA_CDN = "images-assets.nasa.gov";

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
} satisfies Record<Exclude<FeedId, "custom-live">, { query: string; assets: string[] }>;
type ArchiveFeedId = keyof typeof archiveFeeds;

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

async function loadArchive(feedId: ArchiveFeedId): Promise<VideoSource[]> {
  const { query, assets } = archiveFeeds[feedId];
  const search = new URL(NASA_SEARCH);
  search.search = new URLSearchParams({ q: query, media_type: "video", page_size: "24" }).toString();
  const { collection } = await fetchJson(search, searchSchema);

  const sources = await Promise.all(assets.map(async (assetId): Promise<VideoSource | undefined> => {
    const item = collection.items.find(({ data }) => data[0]?.nasa_id === assetId);
    const manifest = nasaUrl(item?.href);
    if (!manifest) return undefined;

    const files = await fetchJson(manifest, z.array(z.string())).catch(() => []);
    const videos = files.map(nasaUrl).filter((url) => url && /\.mp4$/i.test(url.pathname));
    const url = ["~small.mp4", "~mobile.mp4", "~medium.mp4"].map((suffix) =>
      videos.find((file) => file?.pathname.endsWith(suffix)),
    ).find(Boolean) ?? videos[0];
    if (!url) return undefined;
    return { footage: "archive", title: item?.data[0]?.title ?? feeds[feedId].name, url: url.href, loop: true };
  }));

  const ready = sources.filter((source) => source !== undefined);
  if (!ready.length) throw new Error(`No NASA media found for ${feedId}`);
  return ready;
}

const archive = (feedId: ArchiveFeedId) => cached(() => loadArchive(feedId), 30 * 60_000, 30_000);
const archives = {
  "iss-earth-orbit": archive("iss-earth-orbit"),
  "nasa-artemis-moon": archive("nasa-artemis-moon"),
  "nasa-solar-dynamics": archive("nasa-solar-dynamics"),
};
/** The cameras outside the station. Then whatever NASA shows live, which is often video from the station. */
const liveStreams = [
  youtubeSource("https://www.youtube.com/watch?v=1NnJYU17ulc", "the International Space Station"),
  youtubeSource("https://www.youtube.com/@NASA/live", "NASA's public live stream"),
];

const configured = () => configuredSource("NASA_STREAM_URL");

export async function* resolveFeed(id: string): AsyncGenerator<VideoSource> {
  if (id === "custom-live") {
    const source = configured();
    if (source) yield source;
    return;
  }
  if (id === DEFAULT_FEED) {
    for (const live of liveStreams) {
      const source = await live();
      if (source) yield source;
    }
  }
  yield* await archives[id as ArchiveFeedId]() ?? [];
}

export const cameras = Object.fromEntries(Object.entries(feeds).map(([id, feed]) => [id, {
  ...feed,
  footage: id === DEFAULT_FEED
    ? "NASA's public live stream when it is up, which may show something else. Otherwise recorded footage."
    : id === "custom-live" ? "The stream or file the operator configured." : "Recorded footage, not live.",
  ...(id === "custom-live" && {
    unavailable: () => configured() ? undefined : "No custom feed is configured on this server. Choose another feed.",
  }),
}]));
