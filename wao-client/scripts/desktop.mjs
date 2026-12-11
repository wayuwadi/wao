import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, resolve } from "node:path";

// A fresh Windows shell may not have the Rust path yet. Keep this scoped to the child.
const env = {
  ...process.env,
  PATH: `${resolve(homedir(), ".cargo/bin")}${delimiter}${process.env.PATH}`,
};
const args = process.argv.slice(2);
let vite;
if (args[0] === "dev") {
  const { startWorkspaceDevServer } = await import("./workspace-dev.mjs");
  const cargoSeparator = args.indexOf("--");
  const flags = args.slice(1, cargoSeparator < 0 ? undefined : cargoSeparator);
  const offline = flags.includes("--offline");
  if (offline && flags.includes("--online")) throw Error("--offline 和 --online 不能同时使用");
  for (const flag of ["--offline", "--online"]) {
    if (flags.includes(flag)) args.splice(args.indexOf(flag), 1);
  }
  env.WAO_DESKTOP_DEV_ONLINE = offline ? "0" : "1";
  console.log(offline ? "WAO 开发版 · 独立本地空间" : "WAO 开发版 · 联网 https://wao.wayuwa.cn");
  if (process.platform === "darwin") {
    const runner = "bash ../scripts/mac-dev-runner.sh";
    env.CARGO_TARGET_AARCH64_APPLE_DARWIN_RUNNER = runner;
    env.CARGO_TARGET_X86_64_APPLE_DARWIN_RUNNER = runner;
  }
  vite = await startWorkspaceDevServer();
  args.splice(1, 0, "--no-dev-server", "--config", "src-tauri/tauri.dev.conf.json");
}
if (args[0] === "build" && !env.TAURI_SIGNING_PRIVATE_KEY) {
  args.push(
    "--config",
    JSON.stringify({ bundle: { createUpdaterArtifacts: false } }),
  );
}
const child = spawn(
  process.execPath,
  ["node_modules/@tauri-apps/cli/tauri.js", ...args],
  { cwd: new URL("..", import.meta.url), env, stdio: "inherit" },
);
async function finish(code) {
  await vite?.close();
  process.exitCode = code;
}
if (vite) {
  process.on("SIGINT", () => child.kill("SIGINT"));
  process.on("SIGTERM", () => child.kill("SIGTERM"));
}
child.on("exit", (code, signal) => void finish(code ?? (signal === "SIGINT" ? 130 : 1)));
child.on("error", (error) => {
  console.error(error.message);
  void finish(1);
});
