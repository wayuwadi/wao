fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rustc-link-lib=framework=WebKit");
        println!("cargo:rerun-if-changed=src/lookup_mac.m");
        println!("cargo:rerun-if-changed=src/quick_note_mac.m");
        println!("cargo:rerun-if-changed=src/orca_picker_mac.m");
        println!("cargo:rerun-if-changed=src/chat_clipboard_mac.m");
        println!("cargo:rustc-link-lib=framework=Carbon");
        println!("cargo:rerun-if-changed=src/presence_mac.m");
        println!("cargo:rerun-if-changed=src/unlock.m");
        println!("cargo:rustc-link-lib=framework=LocalAuthentication");
        println!("cargo:rerun-if-changed=src/drawing_navigation.m");
        println!("cargo:rerun-if-changed=src/fullscreen_layout.m");
        println!("cargo:rerun-if-changed=src/window_appearance_mac.m");
        println!("cargo:rerun-if-changed=src/app_icon_mac.h");
        println!("cargo:rerun-if-changed=src/app_icon_mac.m");
        println!("cargo:rerun-if-changed=src/window_focus_mac.m");
        println!("cargo:rerun-if-changed=src/close_tab_mac.m");
        println!("cargo:rerun-if-changed=src/drawing-frame.html");
        println!("cargo:rerun-if-changed=src/task_alarm.m");
        println!("cargo:rerun-if-changed=src/notification_sound_mac.m");
        println!("cargo:rerun-if-changed=resources/sounds/bloop.aiff");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
        println!("cargo:rerun-if-changed=src/eventkit_mac.m");
        println!("cargo:rustc-link-lib=framework=EventKit");
        println!("cargo:rerun-if-changed=src/screenshot_mac.m");
        println!("cargo:rerun-if-changed=src/screenshot_region.m");
        println!("cargo:rerun-if-changed=src/screenshot_movie.m");
        println!("cargo:rerun-if-changed=src/direct_media_mac.m");
        println!("cargo:rerun-if-changed=src/direct_media_overlay_mac.h");
        println!("cargo:rerun-if-changed=src/direct_media_overlay_mac.m");
        println!("cargo:rerun-if-changed=src/weread_reader_mac.h");
        println!("cargo:rerun-if-changed=src/weread_reader_mac.m");
        for name in ["AVFoundation","CoreMedia","CoreVideo"] {
            println!("cargo:rustc-link-lib=framework={name}");
        }
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rustc-link-lib=framework=QuartzCore");
        println!("cargo:rustc-link-lib=framework=ApplicationServices");
        println!("cargo:rustc-link-lib=framework=Vision");
        println!("cargo:rustc-link-lib=framework=ImageIO");
        println!("cargo:rustc-link-lib=framework=UniformTypeIdentifiers");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=CoreFoundation");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
        cc::Build::new()
            .file("src/task_alarm.m")
            .file("src/notification_sound_mac.m")
            .file("src/eventkit_mac.m")
            .file("src/unlock.m")
            .file("src/presence_mac.m")
            .file("src/lookup_mac.m")
            .file("src/quick_note_mac.m")
            .file("src/orca_picker_mac.m")
            .file("src/chat_clipboard_mac.m")
            .file("src/drawing_navigation.m")
            .file("src/fullscreen_layout.m")
            .file("src/window_appearance_mac.m")
            .file("src/app_icon_mac.m")
            .file("src/window_focus_mac.m")
            .file("src/close_tab_mac.m")
            .file("src/screenshot_mac.m")
            .file("src/direct_media_mac.m")
            .file("src/direct_media_overlay_mac.m")
            .file("src/weread_reader_mac.m")
            .flag("-fobjc-arc")
            .compile("unlock");


        println!("cargo:rerun-if-changed=src/chat_helper_macos.m");
        let out_dir = std::path::PathBuf::from(std::env::var("OUT_DIR").expect("missing OUT_DIR"));
        let helper_out = out_dir.join("wao-chat-helper");
        let mut clang = std::process::Command::new("xcrun");
        clang.arg("clang");
        match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
            Ok("aarch64") => { clang.args(["-arch", "arm64"]); }
            Ok("x86_64") => { clang.args(["-arch", "x86_64"]); }
            _ => {}
        }
        let status = clang
            .args([
                "-fobjc-arc",
                "-O2",
                "-Wall",
                "-Wextra",
                "-mmacosx-version-min=11.3",
                "src/chat_helper_macos.m",
                "-framework",
                "Cocoa",
                "-framework",
                "WebKit",
                "-o",
            ])
            .arg(&helper_out)
            .status()
            .expect("failed to launch xcrun clang for chat_helper_macos.m");
        assert!(status.success(), "chat_helper_macos.m compilation failed");
    }
    tauri_build::build()
}
