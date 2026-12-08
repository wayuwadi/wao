fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/unlock.m");
        println!("cargo:rustc-link-lib=framework=LocalAuthentication");
        println!("cargo:rerun-if-changed=src/drawing_navigation.m");
        println!("cargo:rerun-if-changed=src/drawing-frame.html");
        println!("cargo:rerun-if-changed=src/task_alarm.m");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
        cc::Build::new().file("src/task_alarm.m").file("src/unlock.m").file("src/drawing_navigation.m").flag("-fobjc-arc").compile("unlock");
    }
    tauri_build::build()
}
