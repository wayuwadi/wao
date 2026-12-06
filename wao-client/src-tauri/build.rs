fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/unlock.m");
        println!("cargo:rustc-link-lib=framework=LocalAuthentication");
        cc::Build::new().file("src/unlock.m").flag("-fobjc-arc").compile("unlock");
    }
    tauri_build::build()
}
