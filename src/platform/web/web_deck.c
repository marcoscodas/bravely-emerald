/*
 * Browser build with the HD-2D layer (WEB_3D=1 in tools/web/build_engine.sh): the browser's side
 * of the Deck platform (src/platform/sdl2.c, deck/, vita/, voxel/, ui/ with PLATFORM_WEB).
 *
 * Threads. The Deck runs the game (AgbMain) on its own thread and draws on the main thread; the
 * two meet at semaphores. A page has one thread, so here they are two Emscripten fibers on it
 * (Asyncify): the main loop of sdl2.c runs on the main fiber and, where the Deck waits for the
 * game's next frame, runs the game fiber until the game reaches VBlankIntrWait and hands back
 * (WebFiber_RunGameFrame / WebFiber_GameFrameDone). Sleeps in the main loop give the browser
 * its turn (emscripten_sleep).
 *
 * The page owns input, speed and pausing (web/src/main.js) and calls the exports below. It also
 * mounts /userdata on IndexedDB (web_pre.js); WebStorage_Sync writes it back after a save.
 *
 * Original code for the web build (MIT).
 */
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

#include <emscripten.h>
#include <emscripten/fiber.h>
#include <GL/gl.h>

#include "web_deck.h"
#include "web_state.h"
#include "voxel/voxel_renderer.h"
#include "gba/gba.h"   // KEYINPUT bits (A_BUTTON...)
#include "vita_input.h"
#include "global.h"
#include "main.h"            // gMain: in battle, the overworld callback
#include "overworld.h"       // CB2_Overworld
#include "script.h"          // a scene or a talk running in the overworld
#include "platform/vita_ui.h"   // VitaUI_IsOpen: the port's menu (Start)

#define GAME_C_STACK_SIZE (4 * 1024 * 1024)
#define GAME_ASYNCIFY_STACK_SIZE (1024 * 1024)
#define MAIN_ASYNCIFY_STACK_SIZE (1024 * 1024)
#define WEB_MIN_SPEED 0.25
#define WEB_MAX_SPEED 16.0

// ------------------------------------------------------------------ fibers

static emscripten_fiber_t sMainFiber;
static emscripten_fiber_t sGameFiber;
static int32_t (*sGameEntry)(void *);
static bool sGameStarted;
static bool sInGame;

static void GameFiberEntry(void *arg)
{
    sGameEntry(arg);
    // AgbMain never returns; should it, the main loop keeps running without new frames.
    for (;;)
        emscripten_fiber_swap(&sGameFiber, &sMainFiber);
}

void WebFiber_StartGame(int32_t (*entry)(void *))
{
    static char sMainAsyncifyStack[MAIN_ASYNCIFY_STACK_SIZE] __attribute__((aligned(16)));
    // 16-byte aligned: compiled code assumes the stack pointer is, and turns additions to it into
    // bit ORs; on malloc's 8-byte alignment those addresses come out wrong.
    void *cStack = aligned_alloc(16, GAME_C_STACK_SIZE);
    void *asyncifyStack = aligned_alloc(16, GAME_ASYNCIFY_STACK_SIZE);

    sGameEntry = entry;
    emscripten_fiber_init_from_current_context(&sMainFiber, sMainAsyncifyStack, sizeof(sMainAsyncifyStack));
    emscripten_fiber_init(&sGameFiber, GameFiberEntry, NULL, cStack, GAME_C_STACK_SIZE,
                          asyncifyStack, GAME_ASYNCIFY_STACK_SIZE);
    sGameStarted = true;
}

void WebFiber_RunGameFrame(void)
{
    if (!sGameStarted || sInGame)
        return;
    sInGame = true;
    emscripten_fiber_swap(&sMainFiber, &sGameFiber);
    sInGame = false;
}

void WebFiber_GameFrameDone(void)
{
    if (sInGame)
        emscripten_fiber_swap(&sGameFiber, &sMainFiber);
}

bool WebFiber_InGame(void)
{
    return sInGame;
}

// ------------------------------------------------------------------ page exports

static uint16_t sPageButtons;
static bool sPaused;
static double sSpeed = 1.0;

/**
 * @brief Sets the GBA buttons held right now (KEYINPUT bits). The page reads the keyboard,
 * gamepads and on-screen controls with the player's bindings (web/src/input.js).
 */
EMSCRIPTEN_KEEPALIVE void WebInput_SetButtons(uint16_t buttons)
{
    sPageButtons = buttons;
}

/** @brief Pauses or resumes the game between frames (settings sheet open, tab hidden). */
EMSCRIPTEN_KEEPALIVE void WebPlatform_SetPaused(int32_t paused)
{
    sPaused = paused != 0;
}

/** @brief Sets how fast the game runs: 1 is 60 frames a second. Clamped to 0.25..16. */
EMSCRIPTEN_KEEPALIVE void WebPlatform_SetSpeed(double speed)
{
    if (!(speed >= WEB_MIN_SPEED))
        speed = WEB_MIN_SPEED;
    if (speed > WEB_MAX_SPEED)
        speed = WEB_MAX_SPEED;
    sSpeed = speed;
}

#define WEB_MIN_RENDER_SCALE 25
static int32_t sRenderScale = 0;   // 0 until the page sets it: desktops keep the full scene

/** @brief Sets the 3D scene's resolution as a percentage of the screen's (25..100). The page
 *  calls it on phones only. */
EMSCRIPTEN_KEEPALIVE void WebPlatform_SetRenderScale(int32_t percent)
{
    if (percent < WEB_MIN_RENDER_SCALE)
        percent = WEB_MIN_RENDER_SCALE;
    if (percent > 100)
        percent = 100;
    sRenderScale = percent;
}

int32_t WebPlatform_GetRenderScale(void)
{
    return sRenderScale;
}

static double sWebPerf[WEB_PERF_COUNT];

void WebPerf_Add(WebPerfStat stat, double value)
{
    sWebPerf[stat] += value;
}

void WebPerf_Set(WebPerfStat stat, double value)
{
    sWebPerf[stat] = value;
}

void WebPerf_Max(WebPerfStat stat, double value)
{
    if (value > sWebPerf[stat])
        sWebPerf[stat] = value;
}

/** @brief One of the Performance Log's totals (WebPerfStat); a worst-time one starts over. */
EMSCRIPTEN_KEEPALIVE double WebPerf_Read(int32_t which)
{
    if (which < 0 || which >= WEB_PERF_COUNT)
        return 0;
    const double value = sWebPerf[which];
    if (which == WEB_PERF_WORST_RUN_MS || which == WEB_PERF_WORST_DRAW_MS)
        sWebPerf[which] = 0;
    return value;
}

bool WebPlatform_IsPaused(void)
{
    return sPaused;
}

double WebPlatform_GetSpeed(void)
{
    return sSpeed;
}

uint32_t WebInput_VitaButtons(void)
{
    // The same correspondence as the Deck's keyboard (deck_input.c): Z is A, X is B, A is L...
    static const struct { uint16_t gba; uint32_t vita; } kMap[] = {
        { A_BUTTON, VITA_BTN_A }, { B_BUTTON, VITA_BTN_B }, { L_BUTTON, VITA_BTN_L }, { R_BUTTON, VITA_BTN_R },
        { START_BUTTON, VITA_BTN_START }, { SELECT_BUTTON, VITA_BTN_SELECT }, { DPAD_UP, VITA_BTN_UP },
        { DPAD_DOWN, VITA_BTN_DOWN }, { DPAD_LEFT, VITA_BTN_LEFT }, { DPAD_RIGHT, VITA_BTN_RIGHT },
    };
    uint32_t vita = 0;

    if (sPaused)
        return 0;
    for (size_t i = 0; i < sizeof(kMap) / sizeof(kMap[0]); i++)
    {
        if (sPageButtons & kMap[i].gba)
            vita |= kMap[i].vita;
    }
    return vita;
}

// ------------------------------------------------------------------ the screen the game shows

static int32_t sScene = -1;

/** Called once per loop turn (sdl2.c). Tells the page (Module.onScene) when the game moves between
 *  the overworld, a talk or scene in it, a battle, the port's menu and anything else, so the on-screen controls can follow:
 *  the D-pad shows in the overworld, a battle's menus take taps. */
void WebScene_Service(void)
{
    int32_t scene = WEB_SCENE_OTHER;

    if (VitaUI_IsOpen())
        scene = WEB_SCENE_MENU;
    else if (gMain.inBattle)
        scene = WEB_SCENE_BATTLE;
    else if (gMain.callback2 == CB2_Overworld)
        scene = (ScriptContext_IsEnabled() || ArePlayerFieldControlsLocked()) ? WEB_SCENE_DIALOG : WEB_SCENE_WORLD;
    if (scene == sScene)
        return;
    sScene = scene;
    EM_ASM({ if (Module['onScene']) Module['onScene']($0); }, scene);
}

// ------------------------------------------------------------------ storage and power

EM_ASYNC_JS(void, WebWaitAnimationFrame, (void), {
    await new Promise((resolve) => requestAnimationFrame(resolve));
});

void WebPlatform_WaitForDisplay(void)
{
    WebWaitAnimationFrame();
}

void WebStorage_Sync(void)
{
    EM_ASM({ FS.syncfs(false, function(err) { if (err) console.error('save sync failed', err); }); });
}

void WebPlatform_Restart(void)
{
    // A power cycle: the page starts over with the same save (already in IndexedDB).
    WebStorage_Sync();
    EM_ASM({ setTimeout(function() { location.reload(); }, 300); });
    for (;;)
        emscripten_sleep(1000);
}

// The Deck restores the game's memory from a copy taken at power on (vita_reset.c, through linker
// sections WebAssembly does not have); here SoftReset restarts the page instead.
void VitaReset_TakeBootSnapshot(void)
{
}

bool VitaReset_RestoreBootSnapshot(void)
{
    return false;
}

// ------------------------------------------------------------------ quick save (web_state.c)

// The voxel renderer holds the GPU objects that follow the game (map atlases, chunk buffers,
// building and sprite pages, the post chain); the caches below make theirs as the game runs. The
// rest (game picture, UI atlas, shader programs) are made at power on, the same in every copy.
void WebState_DropGpu(bool release)
{
    DeckWindows_WebForgetGpu(release);
    DeckUiFx_WebForgetGpu(release);
    DeckTitle_WebForgetGpu(release);
    DeckFlyShadow_WebForgetGpu(release);
    VitaStage_WebForgetGpu(release);
    // Deleting the copy's names too is safe: every object made since power on is gone by now.
    VoxelRenderer_Shutdown();
}

void WebState_RebuildGpu(void)
{
    VoxelRenderer_Init();
}

// crt0.h declares the GBA interrupt handler as data (main.c copies it to IWRAM like the cartridge
// does); stub.c's function version is left out of the web build, where data and functions differ.
uint32_t IntrMain[0x200];

// ------------------------------------------------------------------ OpenGL attribute stack

// Emscripten's legacy GL emulation has no attribute stack; deck_uifx.c brackets its passes with
// glPushAttrib(GL_ALL_ATTRIB_BITS). This keeps the state those passes change.
#define ATTRIB_DEPTH 4
static const GLenum kCaps[] = { GL_DEPTH_TEST, GL_BLEND, GL_ALPHA_TEST, GL_CULL_FACE, GL_TEXTURE_2D, GL_SCISSOR_TEST };
static struct
{
    GLboolean caps[sizeof(kCaps) / sizeof(kCaps[0])];
    GLint blendSrc, blendDst, texture, viewport[4];
    GLboolean depthMask;
} sAttribStack[ATTRIB_DEPTH];
static int sAttribTop;

void glPushAttrib(GLbitfield mask)
{
    (void)mask;
    if (sAttribTop >= ATTRIB_DEPTH)
    {
        sAttribTop++;
        return;
    }
    for (size_t i = 0; i < sizeof(kCaps) / sizeof(kCaps[0]); i++)
        sAttribStack[sAttribTop].caps[i] = glIsEnabled(kCaps[i]);
    glGetIntegerv(GL_BLEND_SRC, &sAttribStack[sAttribTop].blendSrc);
    glGetIntegerv(GL_BLEND_DST, &sAttribStack[sAttribTop].blendDst);
    glGetIntegerv(GL_TEXTURE_BINDING_2D, &sAttribStack[sAttribTop].texture);
    glGetIntegerv(GL_VIEWPORT, sAttribStack[sAttribTop].viewport);
    glGetBooleanv(GL_DEPTH_WRITEMASK, &sAttribStack[sAttribTop].depthMask);
    sAttribTop++;
}

void glPopAttrib(void)
{
    if (sAttribTop == 0)
        return;
    sAttribTop--;
    if (sAttribTop >= ATTRIB_DEPTH)
        return;
    for (size_t i = 0; i < sizeof(kCaps) / sizeof(kCaps[0]); i++)
    {
        if (sAttribStack[sAttribTop].caps[i])
            glEnable(kCaps[i]);
        else
            glDisable(kCaps[i]);
    }
    glBlendFunc(sAttribStack[sAttribTop].blendSrc, sAttribStack[sAttribTop].blendDst);
    glBindTexture(GL_TEXTURE_2D, sAttribStack[sAttribTop].texture);
    glViewport(sAttribStack[sAttribTop].viewport[0], sAttribStack[sAttribTop].viewport[1],
               sAttribStack[sAttribTop].viewport[2], sAttribStack[sAttribTop].viewport[3]);
    glDepthMask(sAttribStack[sAttribTop].depthMask);
}

// Each pass after these sets the client arrays it uses, so nothing needs keeping.
void glPushClientAttrib(GLbitfield mask)
{
    (void)mask;
}

void glPopClientAttrib(void)
{
}
