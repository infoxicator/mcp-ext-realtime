import { spawn, spawnSync, type ChildProcess } from "node:child_process";

const installed = (command: string) => !spawnSync(command, ["--version"], { stdio: "ignore" }).error;

/** Opens a public tunnel to a port with `cloudflared`, or else `ngrok`. Resolves with its address. */
export function openTunnel(port: number | string, started: (child: ChildProcess) => void): Promise<string> {
  const [command, args, address] = installed("cloudflared")
    ? ["cloudflared", ["tunnel", "--url", `http://localhost:${port}`], /https:\/\/[a-z0-9-]+\.trycloudflare\.com/] as const
    : ["ngrok", ["http", String(port), "--log", "stdout", "--log-format", "logfmt"], /(?<=\burl=)https:\/\/\S+/] as const;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    started(child);
    let output = "";
    const read = (chunk: Buffer) => {
      output = (output + chunk).slice(-8_000);
      const url = output.match(address)?.[0];
      if (url) resolve(url);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", () => reject(new Error("Install cloudflared or ngrok, or pass the address of your own tunnel.")));
    child.on("exit", () => reject(new Error(`${command} stopped:\n${output.trim()}`)));
    setTimeout(() => reject(new Error(`${command} gave no address:\n${output.trim()}`)), 20_000).unref();
  });
}
