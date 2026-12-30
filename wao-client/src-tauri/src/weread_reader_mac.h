#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct WaoWeReadRect {
    double x;
    double y;
    double width;
    double height;
} WaoWeReadRect;

typedef struct WaoWeReadStatus {
    int32_t open;
    int32_t hidden;
    int32_t pinned;
    int32_t warm_paper;
    int32_t brightness;
    int32_t audio_mode;
} WaoWeReadStatus;

typedef void (*WaoWeReadSyncNotesCallback)(const char *book_id);
typedef void (*WaoWeReadDockRequestCallback)(void);
typedef void (*WaoWeReadPrefsChangedCallback)(
    int32_t warm_paper,
    int32_t brightness,
    int32_t pinned,
    int32_t audio_mode,
    int32_t has_frame,
    WaoWeReadRect frame);
typedef void (*WaoWeReadWindowClosedCallback)(void);
typedef void (*WaoWeReadQuickClipCallback)(
    const char *target,
    const char *selection,
    const char *page_title,
    const char *page_url,
    const char *book_title);

void wao_weread_set_callbacks(
    WaoWeReadSyncNotesCallback sync_notes_cb,
    WaoWeReadDockRequestCallback dock_request_cb,
    WaoWeReadPrefsChangedCallback prefs_changed_cb,
    WaoWeReadWindowClosedCallback window_closed_cb,
    WaoWeReadQuickClipCallback quick_clip_cb);

int32_t wao_weread_open(
    const char *owner_uuid,
    const char *book_id,
    const char *title,
    const char *url,
    int32_t audio_mode,
    int32_t warm_paper,
    int32_t brightness,
    int32_t pinned,
    int32_t has_dock_frame,
    WaoWeReadRect dock_frame);

int32_t wao_weread_toggle_boss_hide(void);
int32_t wao_weread_set_boss_hidden(int32_t hide);
int32_t wao_weread_apply_frame(WaoWeReadRect frame);

int32_t wao_weread_query_main_and_screen_frames(
    void *main_webview_ptr,
    WaoWeReadRect *out_main_frame,
    WaoWeReadRect *out_visible_frame,
    double *out_reader_width);

int32_t wao_weread_query_visible_screens(
    void *main_webview_ptr,
    WaoWeReadRect *out_frames,
    int32_t max_frames);

WaoWeReadStatus wao_weread_get_status(void);
void wao_weread_apply_prefs(int32_t warm_paper, int32_t brightness, int32_t pinned);
void wao_weread_close(void);
int32_t wao_weread_is_allowed_navigation_url(const char *url);

#ifdef __cplusplus
}
#endif
