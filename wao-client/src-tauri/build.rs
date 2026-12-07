fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/unlock.m");
        println!("cargo:rustc-link-lib=framework=LocalAuthentication");
        println!("cargo:rerun-if-changed=src/drawing_navigation.m");
        println!("cargo:rerun-if-changed=src/drawing-frame.html");
        cc::Build::new().file("src/unlock.m").file("src/drawing_navigation.m").flag("-fobjc-arc").compile("unlock");
    }
    tauri_build::build()
}
