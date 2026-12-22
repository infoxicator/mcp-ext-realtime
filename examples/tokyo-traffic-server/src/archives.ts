import type { Archive } from "@mcp-realtime/video-feed/server";

export const LIVE = { page: "https://www.youtube.com/watch?v=5B4LmH4JbnY", location: "Shibuya, Tokyo" };

// Fixed, verified Wikimedia Commons media URLs avoid depending on live search.
export const archives = {
  "shibuya-crossing": {
    title: "Shibuya Crossing time-lapse",
    location: "Shibuya, Tokyo",
    url: "https://upload.wikimedia.org/wikipedia/commons/4/47/Shibuya_crossing_time-lapse_2019-01-05.webm",
    credit: {
      creator: "Asanagi", license: "CC0 1.0", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
      page: "https://commons.wikimedia.org/wiki/File:Shibuya_crossing_time-lapse_2019-01-05.webm",
    },
  },
  "shinjuku-traffic": {
    startAt: 172,
    title: "Kabukichō street tour",
    location: "Kabukichō, Shinjuku, Tokyo",
    url: "https://upload.wikimedia.org/wikipedia/commons/transcoded/e/ed/Neo_Tokyo_-_Kabukicho_-TOKYO_-_JAPAN_tour.webm/Neo_Tokyo_-_Kabukicho_-TOKYO_-_JAPAN_tour.webm.240p.vp9.webm",
    credit: {
      creator: "Geisha Tv", license: "CC BY 3.0", licenseUrl: "https://creativecommons.org/licenses/by/3.0/",
      page: "https://commons.wikimedia.org/wiki/File:Neo_Tokyo_-_Kabukicho_-TOKYO_-_JAPAN_tour.webm",
    },
  },
  "tokyo-expressway": {
    title: "Rainbow Bridge winter illumination",
    location: "Rainbow Bridge, Tokyo Bay",
    url: "https://upload.wikimedia.org/wikipedia/commons/4/42/Japan%2C_Tokyo_-_Rainbow_bridge_2014.webm",
    credit: {
      creator: "ContributorQ", license: "CC BY 3.0", licenseUrl: "https://creativecommons.org/licenses/by/3.0/",
      page: "https://commons.wikimedia.org/wiki/File:Japan,_Tokyo_-_Rainbow_bridge_2014.webm",
    },
  },
} satisfies Record<string, Archive>;
