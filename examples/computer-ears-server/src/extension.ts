import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The ID that Chrome gives this repository's extension. Chrome makes the ID of an unpacked extension from its folder, so
 * it is the same after each reload. `CHATGPT_EXTENSION_ID` is for one that was loaded from somewhere else.
 */
export function extensionId(folder = fileURLToPath(new URL("../../../extensions/chatgpt-channels-polyfill", import.meta.url))): string {
  const given = process.env.CHATGPT_EXTENSION_ID?.trim();
  if (given) return given;
  return createHash("sha256").update(realpathSync(folder)).digest("hex").slice(0, 32)
    .replace(/./g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
}
