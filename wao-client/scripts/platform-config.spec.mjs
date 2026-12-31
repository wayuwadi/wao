import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("macOS transparent-window feature matches Tauri config on every build platform", () => {
  const base = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url)));
  const cargo = readFileSync(new URL("../src-tauri/Cargo.toml", import.meta.url), "utf8");
  const features = cargo.match(/^tauri\s*=\s*\{[^\n]*features\s*=\s*\[([^\]]*)\]/m)?.[1];
  assert(features, "Tauri dependency must declare its native features");
  const privateApi = features.includes('"macos-private-api"');
  for (const platform of ["windows", "macos"]) {
    const override = JSON.parse(readFileSync(new URL(`../src-tauri/tauri.${platform}.conf.json`, import.meta.url)));
    const app = { ...base.app, ...override.app };
    assert.equal(privateApi, app.macOSPrivateApi === true, `${platform}: feature/config mismatch breaks cargo test before compilation`);
  }
});

test("macOS icon override keeps a PNG for Tauri compile-time metadata and the dedicated ICNS bundle", () => {
  const config = JSON.parse(
    readFileSync(new URL("../src-tauri/tauri.macos.conf.json", import.meta.url)),
  );
  assert.deepEqual(config.bundle.icon, ["icons/icon-macos.png", "icons/icon-macos.icns"]);
});

test("macOS 正式版显示名为 WAO 且保留原 Bundle ID 与开发版隔离", () => {
  const macos = JSON.parse(
    readFileSync(new URL("../src-tauri/tauri.macos.conf.json", import.meta.url)),
  );
  const dev = JSON.parse(
    readFileSync(new URL("../src-tauri/tauri.dev.conf.json", import.meta.url)),
  );
  const plist = readFileSync(new URL("../src-tauri/Info.plist", import.meta.url), "utf8");
  assert.equal(macos.productName, "WAO");
  assert.equal(macos.identifier, "cn.wayuwa.wao.mac");
  assert.equal(dev.productName, "WAO 开发版");
  assert.equal(dev.identifier, "cn.wayuwa.wao.livedev");
  assert.match(plist, /<key>LSHasLocalizedDisplayName<\/key><true\/>/);
  assert.match(plist, /<key>NSMicrophoneUsageDescription<\/key><string>[^<]+<\/string>/);
  assert.match(plist, /<key>NSCameraUsageDescription<\/key><string>在你主动开启私聊伴随摄像头时使用摄像头<\/string>/);
  assert.equal(macos.bundle.resources["resources/l10n/Base.lproj/InfoPlist.strings"], "Base.lproj/InfoPlist.strings");
  assert.equal(macos.bundle.resources["resources/l10n/en.lproj/InfoPlist.strings"], "en.lproj/InfoPlist.strings");
  assert.equal(macos.bundle.resources["resources/l10n/zh-Hans.lproj/InfoPlist.strings"], "zh-Hans.lproj/InfoPlist.strings");
  const entitlements = readFileSync(new URL("../src-tauri/Entitlements.plist", import.meta.url), "utf8");
  assert.equal(macos.bundle.macOS?.entitlements, "Entitlements.plist");
  assert.match(entitlements, /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/);
  assert.match(entitlements, /<key>com\.apple\.security\.device\.camera<\/key>\s*<true\/>/);
  assert.doesNotMatch(entitlements, /com\.apple\.security\.app-sandbox/);
  for (const locale of ["Base.lproj", "en.lproj", "zh-Hans.lproj"]) {
    const strings = readFileSync(
      new URL(`../src-tauri/resources/l10n/${locale}/InfoPlist.strings`, import.meta.url),
      "utf8",
    );
    assert.match(strings, /^"CFBundleDisplayName" = "WAO";$/m);
    assert.match(strings, /^"CFBundleName" = "WAO";$/m);
    assert.match(strings, /^"NSCameraUsageDescription" = "[^"]+";$/m);
    assert.match(strings, /^"NSMicrophoneUsageDescription" = "[^"]+";$/m);
  }
  const buildScript = readFileSync(new URL("./build-mac.sh", import.meta.url), "utf8");
  assert.match(buildScript, /\(umask 022 && npm run tauri build/);
  assert.match(buildScript, /normalize_bundle_permissions/);
  assert.match(buildScript, /verify_bundle_display_name/);
  assert.match(buildScript, /cleanup_bundled_macos_apps/);
  assert.match(buildScript, /lsregister/);
  const watchScript = readFileSync(new URL("./mac-main-watch.sh", import.meta.url), "utf8");
  assert.match(watchScript, /\.metadata_never_index/);
  assert.match(watchScript, /lsregister/);
});

test("JavaScript and Rust Tauri plugins keep matching major and minor versions", () => {
  const packageLock = JSON.parse(
    readFileSync(new URL("../package-lock.json", import.meta.url)),
  );
  const cargoLock = readFileSync(new URL("../src-tauri/Cargo.lock", import.meta.url), "utf8");
  for (const name of ["global-shortcut", "opener", "process", "updater"]) {
    const javascript = packageLock.packages[`node_modules/@tauri-apps/plugin-${name}`]?.version;
    const native = cargoLock.match(
      new RegExp(`name = "tauri-plugin-${name}"\\nversion = "(\\d+\\.\\d+)\\.`),
    )?.[1];
    assert(javascript && native, `${name}: both plugin locks must exist`);
    assert.equal(javascript.split(".").slice(0, 2).join("."), native, `${name}: plugin versions differ`);
  }
});

import { pcVersion } from "./pc-version.mjs";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

test("PC 版本必须成对更新，保留各平台标识和更新地址，禁止降级", () => {
  assert.ok(pcVersion());
  const root = mkdtempSync(join(tmpdir(), "wao-pc-"));
  const dir = pathToFileURL(root + "/");
  const paths = ["macos", "windows"].map(os => new URL(`tauri.${os}.conf.json`, dir));
  try {
    const originals = paths.map((path, i) => {
      const source = readFileSync(new URL("../src-tauri/" + path.pathname.split("/").pop(), import.meta.url), "utf8");
      const config = { ...JSON.parse(source), version: "2.0.0-alpha." + (i ? 8 : 34) };
      writeFileSync(path, JSON.stringify(config, null, 2));
      return config;
    });
    assert.throws(() => pcVersion(undefined, dir), /版本不同/);
    assert.throws(() => pcVersion("2.0.0-alpha.9", dir), /降低/);
    const version = "2.0.0-alpha.35";
    pcVersion(version, dir);
    assert.equal(pcVersion(undefined, dir), version);
    paths.forEach((path, i) => assert.deepEqual(JSON.parse(readFileSync(path)), { ...originals[i], version }));
  } finally {
    rmSync(root, { recursive: true });
  }
});
