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

#ifdef __cplusplus
}
#endif

#endif // WAO_DIRECT_MEDIA_OVERLAY_MAC_H
