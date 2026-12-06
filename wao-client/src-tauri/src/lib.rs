#[cfg(not(target_os = "macos"))]
mod legacy;
#[cfg(not(target_os = "macos"))]
pub use legacy::run;

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
pub use mac::run;
