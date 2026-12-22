import type { Archive } from "@mcp-realtime/video-feed/server";

export const LIVE = { page: "https://www.youtube.com/watch?v=ydYDqZQpim8", location: "Gondwana Namib Park, Namibia" };

// Fixed, verified Wikimedia Commons media URLs avoid depending on live search.
export const archives = {
  "namib-watering-hole": {
    title: "Elephant calf at a Namibian waterhole",
    location: "Namutoni, Etosha National Park",
    url: "https://upload.wikimedia.org/wikipedia/commons/b/b7/African_Elephant_Movie_2019-07-28.webm",
    credit: {
      creator: "Axel Tschentscher", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
      page: "https://commons.wikimedia.org/wiki/File:African_Elephant_Movie_2019-07-28.webm",
    },
  },
  "etosha-elephants": {
    title: "Elephants jostling at the Namutoni waterhole",
    location: "Namutoni, Etosha National Park",
    url: "https://upload.wikimedia.org/wikipedia/commons/transcoded/c/c9/African_Elephant_Waterhole_Pushing_2019-07-28.ogv/African_Elephant_Waterhole_Pushing_2019-07-28.ogv.480p.vp9.webm",
    credit: {
      creator: "Axel Tschentscher", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
      page: "https://commons.wikimedia.org/wiki/File:African_Elephant_Waterhole_Pushing_2019-07-28.ogv",
    },
  },
  "savanna-riverbank": {
    title: "Plains zebras coming to drink",
    location: "Satara, Kruger National Park, South Africa",
    url: "https://upload.wikimedia.org/wikipedia/commons/transcoded/6/61/Plains_Zebra_%28Equus_quagga_burchellii%29_coming_to_drink_....webm/Plains_Zebra_%28Equus_quagga_burchellii%29_coming_to_drink_....webm.480p.vp9.webm",
    credit: {
      creator: "Bernard DUPONT", license: "CC BY-SA 2.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/2.0/",
      page: "https://commons.wikimedia.org/wiki/File:Plains_Zebra_(Equus_quagga_burchellii)_coming_to_drink_....webm",
    },
  },
} satisfies Record<string, Archive>;
