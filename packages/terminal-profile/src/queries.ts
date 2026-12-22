// Programs ask a terminal things, such as its type or where the cursor is, and it answers as if someone typed.
// With several views of one program, or none, that needs care.

/** Questions that a view's terminal would answer. */
const QUERY = new RegExp([
  "\\x1b\\[[>=]?0*c", // device attributes
  "\\x1b\\[\\??[56]n", // status, cursor position
  "\\x1b\\[>0*q", // name and version
  "\\x1b\\[\\??\\d+\\$p", // mode
  "\\x1b\\[\\?u", // keyboard protocol
  "\\x1b\\][\\d;]+;\\?(?:\\x07|\\x1b\\\\)", // colors
  "\\x1bP[+$]q[^\\x1b]*\\x1b\\\\", // capabilities, settings
].join("|"), "g");

/** One or more answers and nothing else. */
const REPLY = /^(?:\x1b\[[?>]?[\d;]*[cnRu]|\x1b\[\??[\d;]+\$y|\x1b\][\d;]+;rgba?:[\da-fA-F/]+(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)+$/;

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");

export function isReply(bytes: Uint8Array): boolean {
  return bytes[0] === 0x1b && bytes.byteLength < 4_096 && REPLY.test(latin1(bytes));
}

/** For old output: the program that asked has had its answer. Zero bytes draw nothing and keep positions right. */
export function withoutQueries(bytes: Uint8Array): Uint8Array {
  return Buffer.from(latin1(bytes).replace(QUERY, (query) => "\0".repeat(query.length)), "latin1");
}
