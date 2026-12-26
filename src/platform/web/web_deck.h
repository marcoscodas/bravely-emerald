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
 *  Resolution setting, on phones): 100 draws as many pixels as the screen shows, less trades
 *  sharpness for speed. 0 when the page never set it (a desktop): the scene keeps its full size. */
int32_t WebPlatform_GetRenderScale(void);

/** Main loop, after it drew: gives the browser the frame and waits for its next display refresh.
 *  The Deck's loop never returns to anyone; a page that is not returned to shows nothing. */
void WebPlatform_WaitForDisplay(void);

/** Running totals for the page's Performance Log (web/src/perf_log.js), which reads them once a
 *  second with WebPerf_Read and works out the rates itself. Times are in milliseconds. */
typedef enum
{
    WEB_PERF_GAME_FRAMES,   // game frames run (VBlankIntrWait)
    WEB_PERF_PICTURES,      // pictures handed to the browser
    WEB_PERF_RUN_MS,        // main thread running the game to its next frame (logic, sound, UI)
    WEB_PERF_LOGIC_MS,      // of the game frame: the game's own code between two VBlanks
    WEB_PERF_MIX_MS,        // of the game frame: the VBlank interrupt, the sound mixer included
    WEB_PERF_DRAW_MS,       // drawing and presenting a picture (the 3D scene or the 2D screen)
    WEB_PERF_WORST_RUN_MS,  // the slowest single game run since the last read
    WEB_PERF_WORST_DRAW_MS, // the slowest single picture since the last read
    WEB_PERF_AUDIO_FRAMES,  // game frames of sound handed to the output
    WEB_PERF_VOXEL,         // 1 while the 3D view is on
    WEB_PERF_LOCK30,        // 1 while the 3D view is held at 30 frames a second
    WEB_PERF_SCENE_W,       // the 3D scene's size, in pixels
    WEB_PERF_SCENE_H,
    WEB_PERF_COUNT
} WebPerfStat;

void WebPerf_Add(WebPerfStat stat, double value);
void WebPerf_Set(WebPerfStat stat, double value);
void WebPerf_Max(WebPerfStat stat, double value);

/** The screen the game shows, as the page's Module.onScene hears it (web/src/scene.js). */
enum
{
    WEB_SCENE_WORLD,    // the overworld: the player walks
    WEB_SCENE_BATTLE,   // a battle, its transitions included
    WEB_SCENE_MENU,     // the port's menu (Start)
    WEB_SCENE_OTHER,    // title, bag, party and the other full screens
    WEB_SCENE_DIALOG,   // the overworld while a talk or a scene runs: the player cannot walk
};
/** Reports the screen to the page when it changes. Once per loop turn. */
void WebScene_Service(void);

/** Writes /userdata back to IndexedDB (asynchronous). */
void WebStorage_Sync(void);
/** Reloads the page: the browser's power cycle. Does not return. */
void WebPlatform_Restart(void);

#endif // GUARD_PLATFORM_WEB_DECK_H
