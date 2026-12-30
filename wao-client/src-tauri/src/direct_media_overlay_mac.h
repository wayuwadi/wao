#ifndef WAO_DIRECT_MEDIA_OVERLAY_MAC_H
#define WAO_DIRECT_MEDIA_OVERLAY_MAC_H

#include <CoreGraphics/CoreGraphics.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// ---------------------------------------------------------------------------
// Share Border Overlay (Display & Single-Window Green Frame)
// ---------------------------------------------------------------------------

// Shows the click-through green share border around the given display.
// Returns the border panel's windowNumber (> 0) on success, or 0 on failure.
int64_t wao_dm_border_show_display(CGDirectDisplayID display_id);

// Shows the click-through green share border tracking a single window.
// `initial_quartz_bounds` is in Quartz global display coordinates (top-left origin).
// Returns the border panel's windowNumber (> 0) on success, or 0 on failure.
int64_t wao_dm_border_show_window(CGWindowID window_id, CGRect initial_quartz_bounds);

// Immediately hides and releases any active share border overlay.
void wao_dm_border_hide(void);

// ---------------------------------------------------------------------------
// Auxiliary Excluded Window Registry (for SCContentFilter excludingWindows)
// ---------------------------------------------------------------------------

// Registers or clears the native floating PiP panel's windowNumber for exclusion.
void wao_dm_overlay_set_pip_window_number(int64_t window_number);

// Copies currently active auxiliary overlay windowNumbers (share border,
// native floating PiP panel, etc.) into `out_numbers` (up to `max_count`).
// Returns the number of windowNumbers written.
size_t wao_dm_overlay_get_excluded_window_numbers(int64_t *out_numbers, size_t max_count);

// Implemented in direct_media_mac.m: dynamically updates the active display
// SCStream's SCContentFilter(excludingWindows) when an overlay panel opens/hides.
void wao_direct_media_update_excluded_windows(void);

// ---------------------------------------------------------------------------
// Native Non-Activating Floating PiP Panel
// ---------------------------------------------------------------------------

typedef void (*WaoPipActionCallback)(const char *action);

// Registers the callback invoked when the user clicks a control in the native PiP panel.
void wao_dm_pip_set_action_callback(WaoPipActionCallback callback);

// Syncs native floating PiP panel state (JSON UTF-8 payload).
// Returns 1 if the panel is visible, 0 if hidden/closed.
int wao_dm_pip_sync_json(const char *state_json);

// Pushes a low-resolution JPEG frame to slot 0 (main) or slot 1 (thumb).
// Returns 1 on acceptance, 0 if dropped/invalid.
int wao_dm_pip_push_jpeg_frame(int slot, const uint8_t *jpeg_bytes, size_t jpeg_len);

// Epoch-guarded variant: silently drops frames when epoch > 0 && epoch <= closedEpoch
// or when the panel is currently minimized into the 1-line privacy micro-pill.
int wao_dm_pip_push_jpeg_frame_epoch(
    int slot, const uint8_t *jpeg_bytes, size_t jpeg_len, uint64_t epoch);

// Zero-copy local screen frame delivery directly from SCStream's sample handler.
// Accepts CVPixelBufferRef (passed as void* to keep this header lightweight).
void wao_dm_pip_present_local_screen_pixel_buffer(void *cv_pixel_buffer);

// Marks whether a local SCStream is currently allowed to deliver frames to the PiP panel.
void wao_dm_pip_set_local_stream_active(int active);

// Releases any retained local screen CVPixelBuffer when screen capture stops.
void wao_dm_pip_clear_local_screen(void);

// Immediately hides and destroys the native floating PiP panel.
void wao_dm_pip_close(void);

// Epoch-guarded close: advances closedEpoch = max(closedEpoch, epoch) (if epoch > 0),
// clears gWaoPipWindowNumber, and immediately destroys the panel.
void wao_dm_pip_close_epoch(uint64_t epoch);

// Returns the highest closed epoch recorded natively.
uint64_t wao_dm_pip_get_closed_epoch(void);

// Computes an in-bounds frame for the thumbnail hover hint pill without covering
// the thumbnail video or overflowing the PiP video canvas.
CGRect wao_dm_pip_compute_thumb_hint_frame(
    CGSize canvas_size,
    CGRect thumb_frame,
    CGSize hint_size,
    CGFloat reserved_top_height);

// Returns 1 when connection_state/connection_error represents a user-actionable
// failure/disconnect state that should display the error surface and retry button.
int wao_dm_pip_is_failure_state(
    const char *connection_state,
    const char *connection_error);

// Holds or releases a main-process NSProcessInfo App Nap prevention activity token.
void wao_dm_set_app_activity_active(int active);

#ifdef __cplusplus
}
#endif

#endif // WAO_DIRECT_MEDIA_OVERLAY_MAC_H
