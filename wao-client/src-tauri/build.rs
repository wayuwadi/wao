fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/unlock.m");
        println!("cargo:rustc-link-lib=framework=LocalAuthentication");
        println!("cargo:rerun-if-changed=src/drawing_navigation.m");
        println!("cargo:rerun-if-changed=src/drawing-frame.html");
        println!("cargo:rerun-if-changed=src/task_alarm.m");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
        println!("cargo:rerun-if-changed=src/screenshot_mac.m");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rustc-link-lib=framework=ApplicationServices");
        println!("cargo:rustc-link-lib=framework=Vision");
        println!("cargo:rustc-link-lib=framework=ImageIO");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=CoreFoundation");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
        cc::Build::new()
            .file("src/task_alarm.m")
            .file("src/unlock.m")
            .file("src/drawing_navigation.m")
            .file("src/screenshot_mac.m")
            .flag("-fobjc-arc")
            .compile("unlock");
    }
    tauri_build::build()
}
