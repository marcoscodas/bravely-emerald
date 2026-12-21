#ifndef GUARD_PLATFORM_WEB_DECK_H
#define GUARD_PLATFORM_WEB_DECK_H

// The browser's side of the Deck platform (web_deck.c). Original code for the web build (MIT).

#include <stdbool.h>
#include <stdint.h>

/** Makes `entry` (sdl2.c's DoMain) the game fiber; it starts on the first WebFiber_RunGameFrame. */
void WebFiber_StartGame(int32_t (*entry)(void *));
/** Main loop: runs the game until it finishes its next frame (WebFiber_GameFrameDone). */
void WebFiber_RunGameFrame(void);
/** Game, at the end of VBlankIntrWait: hands back to the main loop. */
void WebFiber_GameFrameDone(void);
/** Whether the code runs on the game fiber now. */
bool WebFiber_InGame(void);

/** The page's held buttons as the Deck's VITA_BTN_* bits. 0 while paused. */
uint32_t WebInput_VitaButtons(void);
bool WebPlatform_IsPaused(void);
double WebPlatform_GetSpeed(void);
/** The share of the screen's resolution the 3D scene is drawn at, in percent (the page's
 *  Resolution setting): 100 draws as many pixels as the screen shows, less trades sharpness for
 *  speed on phones. */
int32_t WebPlatform_GetRenderScale(void);

/** Main loop, after it drew: gives the browser the frame and waits for its next display refresh.
 *  The Deck's loop never returns to anyone; a page that is not returned to shows nothing. */
void WebPlatform_WaitForDisplay(void);

/** Writes /userdata back to IndexedDB (asynchronous). */
void WebStorage_Sync(void);
/** Reloads the page: the browser's power cycle. Does not return. */
void WebPlatform_Restart(void);

#endif // GUARD_PLATFORM_WEB_DECK_H
