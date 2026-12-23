import type { Policy } from "./gateway.js";

const REFUSED = "A shell is turned off for ChatGPT, because it could run any command on the user's computer. "
  + "Use another preset. To allow it, the user has to start the demos with --allow-shell.";

/**
 * ChatGPT reaches the demos through a public address, and the terminal demo can run a shell. So ChatGPT may not
 * start one, and may not type into one that the user started in the App.
 */
export const withoutShell: Policy = async (tool, args, call) => {
  if (tool === "pty_start") return args.preset === "shell" ? REFUSED : undefined;
  if (tool !== "pty_send_input") return undefined;
  const { structuredContent } = await call("pty_get_screen");
  return (structuredContent as { preset?: string } | undefined)?.preset === "shell" ? REFUSED : undefined;
};
