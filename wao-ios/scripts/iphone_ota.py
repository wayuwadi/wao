#!/usr/bin/env python3
"""Prepare a private static OTA directory. No credentials or packages are uploaded."""
import argparse
from datetime import datetime, timezone
import hashlib
import html
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import zipfile

from iphone_source import checkout

ROOT = Path(__file__).resolve().parents[2]
HOME = Path.home() / "Library/Application Support/WAO-iPhone/OTA"
BUNDLE = "cn.wayuwa.wao.iphone"
LSREGISTER = Path("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister")


def unregister_apps(directory):
    if not LSREGISTER.is_file() or not directory.is_dir():
        return
    for bundle in directory.rglob("*.app"):
        if bundle.is_dir():
            subprocess.run([str(LSREGISTER), "-u", str(bundle)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)


def run(*args, **kwargs):
    return subprocess.check_output(args, stderr=subprocess.DEVNULL, **kwargs)


def profile_info(profile, bundle):
    devices = set(profile.get("ProvisionedDevices", []))
    if not devices or "iOS" not in profile["Platform"] or profile.get("ProvisionsAllDevices"):
        raise ValueError("需要包含已注册 iPhone 的 iOS 开发或 Ad Hoc 描述文件。")
    expiry = profile["ExpirationDate"].replace(tzinfo=timezone.utc)
    if expiry <= datetime.now(timezone.utc):
        raise ValueError("描述文件已过期。")
    team = profile["TeamIdentifier"][0]
    app_id = profile["ApplicationIdentifierPrefix"][0] + "." + bundle
    allowed = profile["Entitlements"]["application-identifier"]
    if not (app_id == allowed or (allowed.endswith(".*") and app_id.startswith(allowed[:-1]))):
        raise ValueError("应用标识与描述文件不匹配。")
    return team, app_id, int(expiry.timestamp()), len(devices)


def read_profile(path):
    if not path.is_file():
        raise ValueError("没有找到描述文件，请使用已签名的 IPA 或指定 .mobileprovision。")
    return plistlib.loads(run("security", "cms", "-D", "-i", path))


def signing_rights(profile, team, app_id):
    allowed = profile["Entitlements"]
    rights = {"application-identifier": app_id, "com.apple.developer.team-identifier": team,
              "get-task-allow": allowed.get("get-task-allow", False)}
    if "aps-environment" in allowed:
        if allowed["aps-environment"] not in ("development", "production"):
            raise ValueError("描述文件的推送环境无效。")
        rights["aps-environment"] = allowed["aps-environment"]
    return rights


def sign_main(tmp, path, bundle):
    profile = read_profile(path)
    team, app_id, _, _ = profile_info(profile, bundle)
    available = run("security", "find-identity", "-v", "-p", "codesigning").decode()
    ids = [hashlib.sha1(cert).hexdigest().upper() for cert in profile["DeveloperCertificates"]]
    identity = next((key for key in ids if key in available), None)
    if not identity:
        raise ValueError("钥匙串中没有匹配的签名身份。请在本机导入有权使用的 P12。")
    ref = run("git", "rev-parse", "refs/heads/main", cwd=ROOT).strip().decode()
    remote = run("git", "ls-remote", "https://github.com/wayuwadi/wao.git", "refs/heads/main", cwd=ROOT)
    if remote.split()[0].decode() != ref:
        raise ValueError("本机 main 与官方 main 不一致，请先同步。")
    checkout(ROOT, tmp, ref)
    ios = tmp / "wao-ios"
    project = ios / "project.yml"
    project.write_text(project.read_text().replace("PRODUCT_BUNDLE_IDENTIFIER: " + BUNDLE,
                                                   "PRODUCT_BUNDLE_IDENTIFIER: " + bundle))
    subprocess.run(["bash", "scripts/build-iphone.sh", "package"], cwd=ios, check=True)
    ipas = sorted((ios / "build").glob("WAO-iPhone-*-unsigned.ipa"))
    if len(ipas) != 1:
        raise ValueError("未找到唯一的未签名 iPhone 安装包。")
    app = unpack(ipas[0], tmp)
    shutil.copyfile(path, app / "embedded.mobileprovision")
    entitlements = signing_rights(profile, team, app_id)
    rights = tmp / "rights.plist"
    rights.write_bytes(plistlib.dumps(entitlements))
    for framework in (app / "Frameworks").glob("*.framework"):
        subprocess.run(["codesign", "--force", "--sign", identity, "--timestamp=none", framework], check=True)
    subprocess.run(["codesign", "--sign", identity, "--entitlements", rights, "--generate-entitlement-der",
                    "--timestamp=none", app], check=True)
    print("已签名 main", ref[:10])
    return app


def unpack(ipa, tmp):
    with zipfile.ZipFile(ipa) as archive:
        if sum(entry.file_size for entry in archive.infolist()) > 100 * 1024 * 1024:
            raise ValueError("此安装包超过 WAO 测试包大小上限。")
        for entry in archive.infolist():
            parts = Path(entry.filename).parts
            if not parts or parts[0] != "Payload" or entry.is_dir():
                continue
            if ".." in parts or len(parts) < 3 or not parts[1].endswith(".app"):
                raise ValueError("安装包目录异常。")
            target = tmp.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as src, target.open("xb") as dst:
                shutil.copyfileobj(src, dst)
    apps = list((tmp / "Payload").glob("*.app"))
    if len(apps) != 1 or not (apps[0] / "WAO").is_file():
        raise ValueError("未找到唯一的 WAO 应用。")
    (apps[0] / "WAO").chmod(0o755)
    for framework in (apps[0] / "Frameworks").glob("*.framework"):
        (framework / framework.stem).chmod(0o755)
    return apps[0]


def verify(app, tmp, bundle):
    info = plistlib.loads((app / "Info.plist").read_bytes())
    version, build = info["CFBundleShortVersionString"], info["CFBundleVersion"]
    if (info["CFBundleIdentifier"] != bundle or info["CFBundleExecutable"] != "WAO"
            or "iPhoneOS" not in info["CFBundleSupportedPlatforms"]
            or not re.fullmatch(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", version)
            or not re.fullmatch(r"[1-9][0-9]{0,8}", build)):
        raise ValueError("请核对应用标识、设备平台和版本号。")
    profile = read_profile(app / "embedded.mobileprovision")
    team, app_id, expiry, count = profile_info(profile, bundle)
    run("codesign", "--verify", "--deep", "--strict", "-R=anchor apple generic", app)
    rights = plistlib.loads(run("codesign", "-d", "--entitlements", "-", "--xml",
                                "--extract-certificates=" + str(tmp / "leaf"), app))
    leaf = (tmp / "leaf0").read_bytes()
    if (leaf not in profile["DeveloperCertificates"] or rights.get("application-identifier") != app_id
            or rights.get("com.apple.developer.team-identifier") != team
            or (rights.get("get-task-allow") and not profile["Entitlements"].get("get-task-allow"))):
        raise ValueError("签名证书、应用标识或团队与描述文件不匹配。")
    end = run("/usr/bin/openssl", "x509", "-inform", "DER", "-noout", "-enddate", input=leaf)
    date = datetime.strptime(end.decode().strip(), "notAfter=%b %d %H:%M:%S %Y GMT").replace(tzinfo=timezone.utc)
    if date <= datetime.now(timezone.utc):
        raise ValueError("签名证书已过期。")
    if rights.get("aps-environment") != profile["Entitlements"].get("aps-environment"):
        raise ValueError("应用签名和描述文件的推送权限不一致，请重新签名。")
    print("Apple 推送环境", rights.get("aps-environment", "无，仅支持应用内提醒"))
    print("描述文件登记设备数", count)
    return dict(version=version, build=build, bundle=bundle, expires=min(expiry, int(date.timestamp()))), team, app_id


def files(folder, address, item, app, icon):
    base = address + "/" + item["build"] + "/"
    ipa = folder / "WAO.ipa"
    with zipfile.ZipFile(ipa, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in app.rglob("*"):
            if path.is_file():
                archive.write(path, "Payload/WAO.app/" + str(path.relative_to(app)))
    item["size"] = ipa.stat().st_size
    shutil.copyfile(icon, folder / "icon.png")
    assets = [{"kind": "software-package", "url": base + "WAO.ipa"}]
    for kind in ["display-image", "full-size-image"]:
        assets.append({"kind": kind, "url": base + "icon.png"})
    metadata = {"kind": "software", "title": "WAO", "bundle-identifier": item["bundle"],
                "bundle-version": item["build"], "bundle-short-version-string": item["version"]}
    (folder / "manifest.plist").write_bytes(plistlib.dumps({"items": [{"assets": assets, "metadata": metadata}]}))
    (folder / "index.html").write_text(f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>WAO 测试版</title><style>body{{margin:12vh auto;padding:24px;max-width:28em;font:17px/1.6 system-ui;
color-scheme:light dark}}a{{display:block;text-align:center;padding:12px;border-radius:14px;background:#4051d5;
color:white;text-decoration:none}}p{{white-space:pre-wrap}}</style>
<h1>WAO {item['version']} ({item['build']})</h1><p>{html.escape(item['notes'])}</p>
<p>请先保存编辑，保留原应用。在 Safari 中打开此页，按系统提示确认安装。</p>
<a href="itms-services://?action=download-manifest&amp;url={base}manifest.plist">安装 WAO · {item['size']/1e6:.1f} MB</a>
</html>""")


def stage(home, base, item, team, app_id, app, icon):
    # Bind each private channel to one signing team and application, independently of certificate rotation.
    base = base.rstrip("/")
    if not re.fullmatch(r"https://(?:[A-Za-z0-9-]+\.)+[A-Za-z0-9-]+(?:/[A-Za-z0-9_-]+)*", base):
        raise ValueError("请提供不带查询参数的 HTTPS 目录。")
    key = hashlib.sha256((base + "\n" + team + "\n" + app_id).encode()).hexdigest()
    state = home / key
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    token = state / "channel"
    if not token.exists():
        with token.open("x") as stream:
            stream.write(secrets.token_hex(16))
    channel = token.read_text().strip()
    if not re.fullmatch("[a-f0-9]{32}", channel):
        raise ValueError("本机更新目录配置损坏。")
    root = state / "site" / channel
    root.mkdir(parents=True, exist_ok=True)
    latest = root / "latest.json"
    if latest.exists():
        previous = json.loads(latest.read_text())
        if (int(item["build"]) <= int(previous["build"]) or
                tuple(map(int, item["version"].split("."))) < tuple(map(int, previous["version"].split(".")))):
            raise ValueError("请增加构建号并确认版本未回退。")
    address = base + "/" + channel
    with tempfile.TemporaryDirectory(dir=state) as tmp:
        release = Path(tmp) / "release"
        release.mkdir()
        files(release, address, item, app, icon)
        record = Path(tmp) / "latest.json"
        record.write_text(json.dumps(item, ensure_ascii=False))
        release.rename(root / item["build"])
        record.replace(latest)
    return root, address


def main():
    os.umask(0o077)
    cli = argparse.ArgumentParser(description="本机检查签名或准备 WAO iPhone 在线更新文件，不上传。")
    source = cli.add_mutually_exclusive_group(required=True)
    source.add_argument("--profile", type=Path, help="使用钥匙串与描述文件签名 main")
    source.add_argument("--ipa", type=Path, help="使用轻松签导出的已签名 IPA")
    cli.add_argument("--bundle", default=BUNDLE, help="保持与手机上已安装的应用标识一致")
    cli.add_argument("--base", help="HTTPS 发布目录，省略时只检查")
    cli.add_argument("--notes", default="", help="更新说明，最多 500 字")
    args = cli.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+", args.bundle) or len(args.notes) > 500:
        cli.error("请检查应用标识或更新说明。")
    if args.profile and not args.base:
        _, _, expires, count = profile_info(read_profile(args.profile), args.bundle)
        print("描述文件登记设备数", count, "到期日期", datetime.fromtimestamp(expires).date())
        return
    with tempfile.TemporaryDirectory() as name:
        tmp = Path(name)
        (tmp / ".metadata_never_index").touch(exist_ok=True)
        try:
            app = sign_main(tmp, args.profile, args.bundle) if args.profile else unpack(args.ipa, tmp)
            item, team, app_id = verify(app, tmp, args.bundle)
            print("核验通过", item["version"], item["build"], "最早到期日期", datetime.fromtimestamp(item["expires"]).date())
            if not args.base:
                return
            item["notes"] = args.notes
            root, address = stage(HOME, args.base, item, team, app_id, app,
                                  ROOT / "wao-web/public/brand/wao-soft-loop-512-v4.png")
            link = root.parent.parent / "address.txt"
            link.write_text(address + "\n")
            print("仅生成本地文件。发布目录", root.parent)
            print("私有更新地址保存在同级的 address.txt，请勿公开。")
        finally:
            unregister_apps(tmp)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(f"{error.cmd[0]} 执行失败，请检查签名、描述文件、网络或构建记录。")
    except (KeyError, TypeError, IndexError, plistlib.InvalidFileException, zipfile.BadZipFile):
        sys.exit("安装包或描述文件格式不正确。")
    except (OSError, ValueError) as error:
        sys.exit(str(error))
