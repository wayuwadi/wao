#!/usr/bin/env python3
"""Advertise only committed version numbers. Install locally from a pinned main snapshot."""
from datetime import datetime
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
import time

ROOT = Path(__file__).resolve().parents[2]
HOME = Path.home() / "Library/Application Support/WAO-iPhone"
LSREGISTER = Path("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister")
AGENT = "cn.wayuwa.wao.iphone-build"
PLIST = Path.home() / "Library/LaunchAgents" / (AGENT + ".plist")
DOMAIN = f"gui/{os.getuid()}"
MAIN = "refs/heads/main"
os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:" + os.environ.get("PATH", "")


def output(*args, cwd=ROOT):
    return subprocess.check_output(args, cwd=cwd, text=True).strip()


def unregister_apps(directory):
    if not LSREGISTER.is_file() or not directory.is_dir():
        return
    for bundle in directory.rglob("*.app"):
        if bundle.is_dir():
            subprocess.run([str(LSREGISTER), "-u", str(bundle)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)


def version(root, ref=MAIN):
    config = output("/usr/bin/git", "show", ref + ":wao-ios/project.yml", cwd=root)
    marketing = re.search(r"(?m)^ +MARKETING_VERSION: ([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})$", config)
    build = re.search(r"(?m)^ +CURRENT_PROJECT_VERSION: ([1-9][0-9]{0,8})$", config)
    if not marketing or not build:
        raise ValueError("无法读取 iPhone 版本，请检查 project.yml。")
    return marketing[1], build[1]


def watch(root):
    # Only DNS-SD metadata. No listening socket, HTTP service, package or account information.
    child = current = None
    try:
        while True:
            try:
                latest = version(root)
            except (subprocess.CalledProcessError, OSError, ValueError):
                latest = None
            if latest != current or (child and child.poll() is not None):
                if child and child.poll() is None:
                    child.terminate()
                    child.wait()
                current, child = latest, None
                if latest:
                    child = subprocess.Popen(["/usr/bin/dns-sd", "-R", "WAO iPhone", "_waobuild._udp",
                                              "local.", "9", "version=" + latest[0], "build=" + latest[1]],
                                             stdout=subprocess.DEVNULL)
            time.sleep(30)
    finally:
        if child:
            child.terminate()
            child.wait()


def configure(enable):
    if enable:
        version(ROOT)
    subprocess.run(["launchctl", "bootout", DOMAIN + "/" + AGENT], stderr=subprocess.DEVNULL)
    if not enable:
        PLIST.unlink(missing_ok=True)
        print("已停止局域网版本提示。")
        return
    runner = HOME / "watch.py"
    shutil.copyfile(__file__, runner)
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    PLIST.write_bytes(plistlib.dumps({
        "Label": AGENT, "ProgramArguments": ["/usr/bin/python3", str(runner), "watch", str(ROOT)],
        "RunAtLoad": True, "KeepAlive": True, "ThrottleInterval": 30,
    }))
    subprocess.run(["launchctl", "bootstrap", DOMAIN, str(PLIST)], check=True)
    print("已启用本机 main 的 iPhone 版本提示。")


def devices():
    with tempfile.TemporaryDirectory() as tmp:
        listing = Path(tmp) / "devices.json"
        output("xcrun", "devicectl", "list", "devices", "--json-output", listing)
        entries = json.loads(listing.read_text())["result"]["devices"]
    return [d for d in entries if d["hardwareProperties"].get("deviceType") == "iPhone"
            and d["connectionProperties"].get("pairingState") == "paired"
            and d["deviceProperties"].get("developerModeStatus") == "enabled"]


def bundle():
    path = HOME / "bundle"
    if not path.exists():
        path.write_text("cn.wayuwa.wao.dev." + secrets.token_hex(6))
    value = path.read_text().strip()
    if not re.fullmatch(r"cn\.wayuwa\.wao\.dev\.[a-f0-9]{12}", value):
        raise ValueError("开发版标识无效，请检查本机配置。")
    return value


def prepare(folder, ref):
    from iphone_source import checkout
    checkout(ROOT, folder, ref)
    app = folder / "wao-ios"
    config = app / "project.yml"
    source = config.read_text().replace("cn.wayuwa.wao.iphone", bundle())
    if "PRODUCT_BUNDLE_IDENTIFIER: " + bundle() not in source:
        raise ValueError("无法隔离开发版应用标识。")
    config.write_text(source.replace("CFBundleDisplayName: WAO\n", "CFBundleDisplayName: WAO 开发版\n"))
    subprocess.run(["bash", "scripts/prepare-app-icon.sh"], cwd=app, check=True)
    subprocess.run(["xcodegen", "generate"], cwd=app, check=True)
    return app


def setup(ref):
    # Keep Xcode's selected Personal Team outside the public checkout.
    app = HOME / "Signing/wao-ios"
    project = app / "WAO.xcodeproj"
    if not project.exists():
        prepare(app.parent, ref)
    return project


def signing_team(project):
    settings = output("xcodebuild", "-project", project, "-target", "WAO", "-configuration",
                      "Debug", "-sdk", "iphoneos", "-showBuildSettings")
    match = re.search(r"(?m)^ +DEVELOPMENT_TEAM = ([A-Z0-9]{10})$", settings)
    return match[1] if match else None


def install(ref):
    project = setup(ref)
    team = signing_team(project)
    if not team:
        print("首次安装请在 Xcode 登录 Apple 账号，选择 WAO → Signing & Capabilities → Team → Personal Team。")
        print("请保留开发版标识。保存后再次双击「更新 iPhone 开发版」。")
        subprocess.run(["open", project], check=True)
        return
    phones = devices()
    if not phones:
        raise ValueError("未发现已配对且已打开开发者模式的 iPhone，请解锁后用数据线连接。")
    print("选择需要更新或续签的设备。请先保存编辑并让手机保持解锁。")
    for i, phone in enumerate(phones, 1):
        print(i, phone["deviceProperties"]["name"], phone["hardwareProperties"]["marketingName"])
    selection = input("输入设备序号，多台用空格分隔，回车取消：").split()
    if not selection:
        return
    if any(n not in [str(i + 1) for i in range(len(phones))] for n in selection):
        raise ValueError("设备编号无效，未安装。")
    with tempfile.TemporaryDirectory(dir=HOME) as tmp:
        tmp_path = Path(tmp)
        (tmp_path / ".metadata_never_index").touch(exist_ok=True)
        try:
            app = prepare(tmp_path, ref)
            push = os.environ.get("WAO_IPHONE_PUSH") == "1"
            signing = ["CODE_SIGN_ENTITLEMENTS=Push.entitlements"] if push else []
            for n in dict.fromkeys(selection):
                phone = phones[int(n) - 1]
                dest = phone["hardwareProperties"]["udid"]
                derived = tmp_path / ("Build" + n + ".noindex")
                derived.mkdir(parents=True, exist_ok=True)
                (derived / ".metadata_never_index").touch(exist_ok=True)
                subprocess.run(["xcodebuild", "-quiet", "-project", "WAO.xcodeproj", "-scheme", "WAO",
                                "-configuration", "Debug", "-destination", "platform=iOS,id=" + dest,
                                "-derivedDataPath", derived, "-allowProvisioningUpdates",
                                "-allowProvisioningDeviceRegistration", "DEVELOPMENT_TEAM=" + team,
                                "CODE_SIGN_STYLE=Automatic", *signing, "build"], cwd=app, check=True)
                product = derived / "Build/Products/Debug-iphoneos/WAO.app"
                info = plistlib.loads((product / "Info.plist").read_bytes())
                if (info["CFBundleIdentifier"] != bundle() or
                    (info["CFBundleShortVersionString"], info["CFBundleVersion"]) != version(ROOT, ref)):
                    raise ValueError("应用标识或版本核验失败，已取消安装。")
                subprocess.run(["codesign", "--verify", "--strict", product], check=True)
                profile = plistlib.loads(subprocess.check_output(
                    ["security", "cms", "-D", "-i", product / "embedded.mobileprovision"]))
                if push:
                    rights = plistlib.loads(subprocess.check_output(
                        ["codesign", "-d", "--entitlements", "-", "--xml", product], stderr=subprocess.DEVNULL))
                    if (rights.get("aps-environment") != "development" or
                            profile["Entitlements"].get("aps-environment") != "development"):
                        raise ValueError("未取得开发推送权限，已取消安装。")
                expires = profile["ExpirationDate"]
                if (team not in profile["TeamIdentifier"] or dest not in profile.get("ProvisionedDevices", [])
                        or expires <= datetime.utcnow()):
                    raise ValueError("签名团队、设备或有效期不匹配，已取消安装。")
                if ref != output("git", "rev-parse", MAIN):
                    raise ValueError("本机 main 已更新，请重新运行。")
                subprocess.run(["xcrun", "devicectl", "device", "install", "app", "--device",
                                phone["identifier"], product], check=True)
                print("设备", n, "已安装 WAO 开发版", *version(ROOT, ref))
                print("描述文件到期时间（UTC）", expires)
        finally:
            unregister_apps(tmp_path)


def main():
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    (HOME / ".metadata_never_index").touch(exist_ok=True)
    command = sys.argv[1] if len(sys.argv) > 1 else "install"
    if command == "watch":
        return watch(Path(sys.argv[2]))
    if command in ("enable", "disable"):
        return configure(command == "enable")
    ref = output("git", "rev-parse", MAIN)
    print("本机 main", ref[:8], "iPhone 版本和构建号", *version(ROOT, ref))
    if command == "install":
        install(ref)
    elif command == "setup":
        print("开发版签名工程", setup(ref))
    elif command == "status":
        running = subprocess.run(["launchctl", "print", DOMAIN + "/" + AGENT],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
        print("局域网提示", "已启用" if running else "未启用", "已配对且启用开发者模式的 iPhone", len(devices()))
        project = HOME / "Signing/wao-ios/WAO.xcodeproj"
        print("开发版签名团队", "已选择" if project.exists() and signing_team(project) else "待选择")
    else:
        raise ValueError("操作可选 install、setup、status、enable、disable")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc) if not isinstance(exc, subprocess.CalledProcessError) else "操作失败，请检查上方的 Xcode 或设备提示。")
