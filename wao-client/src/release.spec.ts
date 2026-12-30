import { describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

describe("release artifacts", () => {
  it("requires a signature before creating a manifest and keeps versioned URLs", () => {
    const directory = mkdtempSync(join(tmpdir(), "wao-client-test-"));
    const raw = join(directory, "raw"),
      output = join(directory, "out");
    mkdirSync(raw);
    const installer = join(raw, "WAO_1.0.0_x64-setup.exe");
    writeFileSync(installer, "installer fixture, not an executable");
    const dmg = join(raw, "WAO_1.0.0_universal.dmg");
    const update = join(raw, "WAO.app.tar.gz");
    writeFileSync(dmg, "dmg fixture");
    writeFileSync(update, "universal update fixture");
    const args = [resolve("scripts/prepare-release.mjs"), raw, output, "1.0.0"];
    try {
      expect(spawnSync(process.execPath, args).status).not.toBe(0);
      writeFileSync(`${installer}.sig`, "fixture-signature-not-for-production");
      expect(spawnSync(process.execPath, args).status).not.toBe(0);
      writeFileSync(
        `${update}.sig`,
        "macos-fixture-signature-not-for-production",
      );
      expect(spawnSync(process.execPath, args).status).toBe(0);
      const manifest = JSON.parse(
        readFileSync(join(output, "latest.json"), "utf8"),
      );
      expect(manifest.notes).toContain("系统级快捷键");
      expect(manifest.platforms["windows-x86_64"].url).toBe(
        "https://wao.wayuwa.cn/downloads/desktop/client/WAO_1.0.0_windows-x64-setup.exe",
      );
      expect(Object.keys(manifest.platforms)).toEqual([
        "windows-x86_64",
        "darwin-x86_64",
        "darwin-aarch64",
      ]);
      expect(manifest.platforms["darwin-x86_64"]).toEqual(
        manifest.platforms["darwin-aarch64"],
      );
      expect(manifest.platforms["darwin-aarch64"].url).toMatch(
        /macos-universal\.app\.tar\.gz$/,
      );
      expect(manifest.downloads.macos.url).toMatch(/macos-universal\.dmg$/);
      expect(manifest.downloads.macos.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(manifest.downloads.macos.size).toBe(11);
      expect(
        readFileSync(join(output, "WAO-macos-universal.dmg"), "utf8"),
      ).toBe("dmg fixture");
      expect(readFileSync(join(output, "SHA256-1.0.0.txt"), "utf8")).toMatch(
        /^[a-f0-9]{64}  WAO_1.0.0_windows-x64-setup.exe/,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);
  it("does not grant remote content updater or shell permissions", () => {
    const capability = JSON.parse(
      readFileSync(resolve("src-tauri/capabilities/shell.json"), "utf8"),
    );
    expect(capability.webviews).toEqual(["main"]);
    expect(capability.remote).toBeUndefined();
    expect(capability.windows).toBeUndefined();
    expect(capability.permissions).toContain("core:default");
    expect(capability.permissions).toContain("core:window:allow-start-dragging");
  });
  it("grants overlay titlebar drag and double-click maximize permissions to drawing and floating windows", () => {
    for (const file of ["drawing.json", "floating.json"]) {
      const capability = JSON.parse(
        readFileSync(resolve(`src-tauri/capabilities/${file}`), "utf8"),
      );
      expect(capability.permissions).toContain("core:window:allow-start-dragging");
      expect(capability.permissions).toContain("core:window:allow-internal-toggle-maximize");
    }
  });
  it("starts the bundled Mac workspace in a native window without remote script access", () => {
    const config = JSON.parse(
      readFileSync(resolve("src-tauri/tauri.macos.conf.json"), "utf8"),
    );
    const main = config.app.windows.find((window: { label: string }) => window.label === "main");
    const macDirectives = (config.app.security.csp as string).split(";").map(directive => directive.trim());
    expect(config.app.security.csp).not.toContain("https:");
    expect(macDirectives).toContain("default-src 'self'");
    expect(macDirectives).toContain("script-src 'self'");
    expect(macDirectives).toContain(
      "connect-src 'self' data: blob: ipc: http://ipc.localhost wss://wao.wayuwa.cn wss://*.livekit.cloud wss://windows2.wayuwa.cn:7443",
    );
    const macConnectTokens = macDirectives
      .find(directive => directive.startsWith("connect-src "))!
      .split(/\s+/)
      .slice(1);
    expect(macConnectTokens).toContain("wss://wao.wayuwa.cn");
    expect(macConnectTokens).toContain("wss://*.livekit.cloud");
    expect(macConnectTokens).toContain("wss://windows2.wayuwa.cn:7443");
    expect(macConnectTokens).not.toContain("wss:");
    expect(macConnectTokens).not.toContain("*");
    expect(config.identifier).toBe("cn.wayuwa.wao.mac");
    const dev = JSON.parse(readFileSync(resolve("src-tauri/tauri.dev.conf.json"), "utf8"));
    const devDirectives = (dev.app.security.devCsp as string).split(";").map(directive => directive.trim());
    expect(devDirectives).toContain("default-src 'self'");
    expect(devDirectives).toContain("script-src 'self'");
    const devConnectTokens = devDirectives
      .find(directive => directive.startsWith("connect-src "))!
      .split(/\s+/)
      .slice(1);
    expect(devConnectTokens).toContain("data:");
    expect(devConnectTokens).toContain("blob:");
    expect(devConnectTokens).toContain("wss://wao.wayuwa.cn");
    expect(devConnectTokens).toContain("wss://*.livekit.cloud");
    expect(devConnectTokens).toContain("wss://windows2.wayuwa.cn:7443");
    expect(devConnectTokens).not.toContain("wss:");
    expect(devConnectTokens).not.toContain("*");
    for (const window of [main, dev.app.windows[0]]) {
      expect(window).toMatchObject({
        label: "main", decorations: true, visible: true, titleBarStyle: "Overlay", hiddenTitle: true,
        trafficLightPosition: { x: 7, y: 16 },
      });
    }
  });
  it("allows LiveKit WebSocket origins in base tauri.conf.json CSP while keeping default and script policies tight", () => {
    const config = JSON.parse(readFileSync(resolve("src-tauri/tauri.conf.json"), "utf8"));
    const directives = (config.app.security.csp as string).split(";").map(directive => directive.trim());
    expect(directives).toHaveLength(8);
    expect(directives).toContain("default-src 'self'");
    expect(directives).toContain("script-src 'self'");
    expect(directives).toContain(
      "connect-src ipc: http://ipc.localhost https://wao.wayuwa.cn wss://wao.wayuwa.cn wss://*.livekit.cloud wss://windows2.wayuwa.cn:7443",
    );
    expect(directives).toContain("img-src 'self' data:");
    expect(directives).toContain("style-src 'self' 'unsafe-inline'");
    expect(directives).toContain("object-src 'none'");
    expect(directives).toContain("base-uri 'self'");
    expect(directives).toContain("frame-src 'none'");
    const connectTokens = directives
      .find(directive => directive.startsWith("connect-src "))!
      .split(/\s+/)
      .slice(1);
    expect(connectTokens).toContain("wss://wao.wayuwa.cn");
    expect(connectTokens).toContain("wss://*.livekit.cloud");
    expect(connectTokens).toContain("wss://windows2.wayuwa.cn:7443");
    expect(connectTokens).not.toContain("wss:");
    expect(connectTokens).not.toContain("*");
  });
  it("allows only Feishu and Lark in Windows frames and preserves the local script and IPC policy", () => {
    const config = JSON.parse(readFileSync(resolve("src-tauri/tauri.windows.conf.json"), "utf8"));
    const directives = (config.app.security.csp as string).split(";").map(directive => directive.trim());
    expect(directives.filter(directive => directive.includes("https:"))).toEqual([
      "frame-src 'self' blob: https://feishu.cn https://*.feishu.cn https://larksuite.com https://*.larksuite.com",
    ]);
    expect(directives).toContain("script-src 'self'");
    expect(directives).toContain("connect-src 'self' ipc: http://ipc.localhost");
  });
});
