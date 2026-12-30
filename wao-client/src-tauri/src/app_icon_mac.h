#ifndef WAO_APP_ICON_MAC_H
#define WAO_APP_ICON_MAC_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Applies PNG bytes as the running application's Dock / Cmd+Tab icon.
// Returns 1 on success, 0 on invalid input or decode failure.
int wao_set_application_icon_png(const uint8_t *bytes, size_t len);

// Restores the running application's default signed .app bundle icon.
void wao_reset_application_icon(void);

#ifdef __cplusplus
}
#endif

#endif // WAO_APP_ICON_MAC_H
