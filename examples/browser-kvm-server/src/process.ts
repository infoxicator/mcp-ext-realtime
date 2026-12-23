import { spawn, type SpawnOptions } from "node:child_process";

export function managedProcess(command: string, args: string[], options: SpawnOptions, group = false) {
  const processGroup = group && process.platform !== "win32";
  const child = spawn(command, args, { ...options, detached: processGroup });
  let failure: Error | undefined;
  let exited = false;
  let closing: Promise<void> | undefined;
  child.on("error", (error) => { failure = error; });
  const done = new Promise<string>((resolve) => {
    child.once("close", (code, signal) => {
      exited = true;
      resolve(failure?.message ?? String(code ?? signal));
    });
  });

  function kill(signal: NodeJS.Signals) {
    if (child.pid && processGroup) {
      try { process.kill(-child.pid, signal); } catch (error) {
        // The group is this process's own. macOS answers EPERM when all of it has ended, and is not cleaned up yet.
        if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code!)) throw error;
      }
    } else if (!exited) {
      child.kill(signal);
    }
  }

  return {
    child, done,
    close() {
      closing ??= (async () => {
        kill("SIGTERM");
        const timer = setTimeout(() => kill("SIGKILL"), 1200);
        try {
          await done;
        } finally {
          clearTimeout(timer);
          if (processGroup) kill("SIGKILL");
        }
      })();
      return closing;
    },
  };
}
