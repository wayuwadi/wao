#[cfg(not(any(target_os = "macos", windows)))]
mod legacy;
#[cfg(not(any(target_os = "macos", windows)))]
pub use legacy::run;

#[cfg(any(target_os = "macos", windows))]
mod mac;
#[cfg(any(target_os = "macos", windows))]
pub use mac::run;
