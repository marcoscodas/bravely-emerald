/*
 * Browser platform layer (Emscripten): the classic 2D GBA game in a canvas.
 *
 * One thread. The game runs AgbMain() on the browser's main thread under Asyncify: each
 * VBlankIntrWait() draws the frame with the software PPU (gba_fast_draw.c, which also runs the
 * per-line VCount/HBlank events and so the m4a mixer), presents it, raises the VBlank interrupt,
 * and sleeps until the next frame is due, which hands control back to the browser. The page sets
 * the speed (WebPlatform_SetSpeed): above 1x frames come sooner, several run between two returns
 * to the browser, and only the latest one of each display refresh is shown. Input comes from the
 * page (WebInput_SetButtons), which owns the player's key, gamepad and touch bindings.
 * Saves (the 128 KB flash) and the platform settings live in /userdata, an IDBFS mount kept in
 * IndexedDB (web_pre.js mounts it and loads it before main()).
 * The HD-2D layer (voxel world, native UI) is not part of this build; web_hooks.c answers its
 * hooks with "off".
 *
 * Original code for the web build (MIT), modelled on src/platform/sdl2.c.
 */
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#include <SDL2/SDL.h>
#include <emscripten.h>

#include "global.h"
#include "main.h"
#include "platform.h"
#include "rtc.h"
#include "gba/defines.h"
#include "gba/m4a_internal.h"
#include "gba/flash_internal.h"
#include "cgb_audio.h"
#include "platform/dma.h"
#include "platform/framedraw.h"
#include "web_state.h"
#include "web_audio.h"

#define WEB_SCALE 3
#define WEB_AUDIO_RATE 48000
#define WEB_FRAME_MS (1000.0 / 60.0)
#define WEB_MAX_LATE_MS 100.0
#define WEB_SAVE_PATH "/userdata/pokeemerald.sav"
#define WEB_SETTINGS_PATH "/userdata/platform_settings.bin"
#define WEB_VOLUME_STEPS 10.0f
#define WEB_DC_BLOCK 0.9995f
#define WEB_MAX_AUDIO_FLOATS 8192
#define VBLANK_INTR_INDEX 4
#define WEB_PAUSE_POLL_MS 50
#define WEB_MIN_SPEED 0.25
#define WEB_MAX_SPEED 16.0
// Above 1x, frames that are already late run back to back for at most this long before the game
// hands control back to the browser (input, painting).
#define WEB_MAX_BURST_MS 12.0

static SDL_Window *sWindow;
static SDL_Renderer *sRenderer;
static SDL_Texture *sTexture;
static SDL_AudioDeviceID sAudioDevice;
static FILE *sSaveFile;
static uint16_t sFrame555[FRAME_LINE_WIDTH * DISPLAY_HEIGHT];
static uint32_t sFrameRgba[FRAME_LINE_WIDTH * DISPLAY_HEIGHT];
static uint16_t sHeldButtons;
static bool sPaused;
static double sNextFrameMs;
static double sSpeed = 1.0;
static double sLastYieldMs;
static double sLastShownMs;

struct SiiRtcInfo internalClock;

// Same defaults as sdl2.c (volume 10, 2D overworld).
static u8 sPlatformSettings[PLATFORM_SETTING_COUNT] = {
    0, 4, 1, 1, 1, 10, 0, 3, 0, 1,
    4, 5, 8, 9, 10, 11, 7, 6,
    2, 0, 0, 0, 0,
    0, 0, 1, 1,
    0, 0
};

// ------------------------------------------------------------------ persistence (IDBFS)

/** Writes /userdata back to IndexedDB (asynchronous; the browser keeps the last copy). */
static void SyncUserData(void)
{
    EM_ASM({ FS.syncfs(false, function(err) { if (err) console.error('save sync failed', err); }); });
}

static void ReadSaveFile(void)
{
    sSaveFile = fopen(WEB_SAVE_PATH, "r+b");
    if (sSaveFile == NULL)
        sSaveFile = fopen(WEB_SAVE_PATH, "w+b");
    memset(FLASH_BASE, 0xFF, sizeof(FLASH_BASE));
    if (sSaveFile == NULL)
        return;
    const size_t bytesRead = fread(FLASH_BASE, 1, sizeof(FLASH_BASE), sSaveFile);
    if (bytesRead < sizeof(FLASH_BASE))
        memset(FLASH_BASE + bytesRead, 0xFF, sizeof(FLASH_BASE) - bytesRead);
}

void Platform_StoreSaveFile(void)
{
    if (sSaveFile == NULL)
        return;
    fseek(sSaveFile, 0, SEEK_SET);
    fwrite(FLASH_BASE, 1, sizeof(FLASH_BASE), sSaveFile);
    fflush(sSaveFile);
    SyncUserData();
}

void Platform_ReadFlash(u16 sectorNum, u32 offset, u8 *dest, u32 size)
{
    const uint32_t start = ((uint32_t)sectorNum << gFlash->sector.shift) + offset;
    if (start + size > sizeof(FLASH_BASE))
        return;
    memcpy(dest, FLASH_BASE + start, size);
}

static void ReadSettings(void)
{
    FILE *file = fopen(WEB_SETTINGS_PATH, "rb");
    if (file == NULL)
        return;
    u8 stored[PLATFORM_SETTING_COUNT];
    if (fread(stored, 1, sizeof(stored), file) == sizeof(stored))
        memcpy(sPlatformSettings, stored, sizeof(stored));
    fclose(file);
    sPlatformSettings[PLATFORM_SETTING_VOXEL_3D] = 0;
}

static void StoreSettings(void)
{
    FILE *file = fopen(WEB_SETTINGS_PATH, "wb");
    if (file == NULL)
        return;
    fwrite(sPlatformSettings, 1, sizeof(sPlatformSettings), file);
    fclose(file);
    SyncUserData();
}

u8 Platform_GetSetting(enum PlatformSetting setting)
{
    return sPlatformSettings[setting];
}

void Platform_SetSetting(enum PlatformSetting setting, u8 value)
{
    if (setting == PLATFORM_SETTING_VOXEL_3D)
        value = 0;
    sPlatformSettings[setting] = value;
    StoreSettings();
}

bool8 Platform_IsVoxelOverworldActive(void)
{
    return FALSE;
}

// ------------------------------------------------------------------ audio

void Platform_QueueAudio(float *audioBuffer, u32 bufferSizeBytes)
{
    if ((sAudioDevice == 0 && !WebAudio_UsesPage()) || audioBuffer == NULL || bufferSizeBytes == 0 || !WebAudio_PlaysAtSpeed(sSpeed))
        return; // too fast for the game's sound: the page plays its Fast Forward music
    static float sOut[WEB_MAX_AUDIO_FLOATS];
    static float sPrevIn[2], sPrevOut[2];
    uint32_t floatCount = bufferSizeBytes / sizeof(float);
    if (floatCount > WEB_MAX_AUDIO_FLOATS)
        floatCount = WEB_MAX_AUDIO_FLOATS;
    const float volume = sPlatformSettings[PLATFORM_SETTING_VOLUME] / WEB_VOLUME_STEPS;
    // DC-blocking high-pass, like the capacitor on the GBA's audio output (as in sdl2.c).
    for (uint32_t i = 0; i < floatCount; i++)
    {
        const uint32_t ch = i & 1;
        const float in = audioBuffer[i] * volume;
        const float out = in - sPrevIn[ch] + WEB_DC_BLOCK * sPrevOut[ch];
        sPrevIn[ch] = in;
        sPrevOut[ch] = out;
        sOut[i] = out;
    }
    WebAudio_Queue(sAudioDevice, sOut, floatCount);
}

static void OpenAudio(void)
{
    SDL_AudioSpec want;
    SDL_zero(want);
    want.freq = WEB_AUDIO_RATE;
    want.format = AUDIO_F32;
    want.channels = 2;
    want.samples = WEB_AUDIO_BLOCK_SAMPLES;
    cgb_audio_init(want.freq);
    if (WebAudio_UsesPage())
        return; // the page plays it from an AudioWorklet (web_audio.h)
    sAudioDevice = SDL_OpenAudioDevice(NULL, 0, &want, NULL, 0);
    if (sAudioDevice != 0)
        SDL_PauseAudioDevice(sAudioDevice, 0);
}

// ------------------------------------------------------------------ input (from the page)

/**
 * @brief Sets the GBA buttons held right now. The page reads the keyboard and gamepads with the
 * player's own bindings (web/src/input.js) and calls this whenever the held set changes.
 * @param buttons KEYINPUT bits (A_BUTTON, DPAD_UP, ...) that are down.
 */
EMSCRIPTEN_KEEPALIVE void WebInput_SetButtons(uint16_t buttons)
{
    sHeldButtons = buttons;
}

/**
 * @brief Pauses or resumes the game between frames (settings sheet open, tab hidden).
 * @param paused nonzero to pause.
 */
EMSCRIPTEN_KEEPALIVE void WebPlatform_SetPaused(int32_t paused)
{
    sPaused = paused != 0;
}

/**
 * @brief Sets how fast the game runs: 1 is the GBA's 60 frames a second, 2 twice that.
 * @param speed multiplier, clamped to 0.25..16. The game sound plays up to WEB_GAME_SOUND_MAX_SPEED.
 */
EMSCRIPTEN_KEEPALIVE void WebPlatform_SetSpeed(double speed)
{
    if (!(speed >= WEB_MIN_SPEED))
        speed = WEB_MIN_SPEED;
    if (speed > WEB_MAX_SPEED)
        speed = WEB_MAX_SPEED;
    sSpeed = speed;
    sNextFrameMs = 0;
    if (!WebAudio_PlaysAtSpeed(speed))
        WebAudio_Clear(sAudioDevice);
    WebAudio_SetSpeed(speed);
}

static void DrainEvents(void)
{
    SDL_Event event;
    while (SDL_PollEvent(&event))
    {
    }
}

u16 Platform_GetKeyInput(void)
{
    return sPaused ? 0 : sHeldButtons;
}

// ------------------------------------------------------------------ video and frame pacing

static void PresentFrame(void)
{
    DrawFrame(sFrame555); // also runs this frame's VCount (audio mixing) and HBlank events
    const double now = emscripten_get_now();
    if (sSpeed > 1.0 && now - sLastShownMs < WEB_FRAME_MS)
        return; // the display shows one frame per refresh; the others only need to run
    sLastShownMs = now;
    for (uint32_t i = 0; i < FRAME_LINE_WIDTH * DISPLAY_HEIGHT; i++)
    {
        const uint16_t c = sFrame555[i];
        const uint32_t r = (c & 0x1F) << 3, g = ((c >> 5) & 0x1F) << 3, b = ((c >> 10) & 0x1F) << 3;
        sFrameRgba[i] = 0xFF000000u | (b << 16) | (g << 8) | r;
    }
    SDL_UpdateTexture(sTexture, NULL, sFrameRgba, FRAME_LINE_WIDTH * sizeof(uint32_t));
    SDL_RenderClear(sRenderer);
    SDL_RenderCopy(sRenderer, sTexture, NULL, NULL);
    SDL_RenderPresent(sRenderer);
}

/**
 * Waits until the next frame is due; a sleep is where the browser gets control back. A frame that
 * is already due (above 1x) runs at once, unless the game has kept the browser waiting for
 * WEB_MAX_BURST_MS.
 */
static void WaitForNextFrame(void)
{
    const double now = emscripten_get_now();
    if (sNextFrameMs == 0 || now - sNextFrameMs > WEB_MAX_LATE_MS)
        sNextFrameMs = now; // first frame, or the tab was in the background: don't race to catch up
    // At 1x the clock leans with the audio queue (web_audio.h), so the browser never runs it dry.
    sNextFrameMs += WEB_FRAME_MS / sSpeed * (WebAudio_PlaysAtSpeed(sSpeed) ? WebAudio_PaceScale(sAudioDevice) : 1.0);
    const double delay = sNextFrameMs - now;
    if (delay > 0 || now - sLastYieldMs >= WEB_MAX_BURST_MS)
    {
        emscripten_sleep(delay > 0 ? (unsigned int)delay : 0);
        sLastYieldMs = emscripten_get_now();
    }
    while (sPaused)
    {
        emscripten_sleep(WEB_PAUSE_POLL_MS);
        sNextFrameMs = 0;
        sLastYieldMs = emscripten_get_now();
    }
}

void VBlankIntrWait(void)
{
    DrainEvents();
    PresentFrame();
    REG_DISPSTAT |= INTR_FLAG_VBLANK;
    RunDMAs(DMA_VBLANK);
    if (REG_IE & INTR_FLAG_VBLANK)
        gIntrTable[VBLANK_INTR_INDEX]();
    REG_DISPSTAT &= ~INTR_FLAG_VBLANK;
    WebState_Service();   // quick save and load, between two frames
    WaitForNextFrame();
}

// The 2D picture is drawn into memory and uploaded whole every frame: nothing on the GPU to keep.
void WebState_DropGpu(bool release)
{
    (void)release;
}

void WebState_RebuildGpu(void)
{
}

void SoftReset(u32 resetFlags)
{
    (void)resetFlags;
    // A power cycle: the page starts over with the same save (already in IndexedDB).
    EM_ASM({ location.reload(); });
    for (;;)
        emscripten_sleep(1000);
}

// ------------------------------------------------------------------ real-time clock

static u8 BinToBcd(u8 bin)
{
    return (u8)(((bin / 10) << 4) | (bin % 10));
}

static void UpdateInternalClock(void)
{
    const time_t rawTime = time(NULL);
    const struct tm *now = localtime(&rawTime);
    internalClock.year = BinToBcd((u8)(now->tm_year - 100));
    internalClock.month = BinToBcd((u8)(now->tm_mon + 1));
    internalClock.day = BinToBcd((u8)now->tm_mday);
    internalClock.dayOfWeek = BinToBcd((u8)now->tm_wday);
    internalClock.hour = BinToBcd((u8)now->tm_hour);
    internalClock.minute = BinToBcd((u8)now->tm_min);
    internalClock.second = BinToBcd((u8)now->tm_sec);
}

void Platform_GetStatus(struct SiiRtcInfo *rtc)
{
    rtc->status = internalClock.status;
}

void Platform_SetStatus(struct SiiRtcInfo *rtc)
{
    internalClock.status = rtc->status;
}

void Platform_GetDateTime(struct SiiRtcInfo *rtc)
{
    UpdateInternalClock();
    rtc->year = internalClock.year;
    rtc->month = internalClock.month;
    rtc->day = internalClock.day;
    rtc->dayOfWeek = internalClock.dayOfWeek;
    rtc->hour = internalClock.hour;
    rtc->minute = internalClock.minute;
    rtc->second = internalClock.second;
}

void Platform_SetDateTime(struct SiiRtcInfo *rtc)
{
    (void)rtc; // the browser's clock is the source of truth
}

void Platform_GetTime(struct SiiRtcInfo *rtc)
{
    UpdateInternalClock();
    rtc->hour = internalClock.hour;
    rtc->minute = internalClock.minute;
    rtc->second = internalClock.second;
}

void Platform_SetTime(struct SiiRtcInfo *rtc)
{
    (void)rtc;
}

void Platform_SetAlarm(u8 *alarmData)
{
    (void)alarmData;
}

// ------------------------------------------------------------------ entry point

int main(void)
{
    // Keys and gamepads are read by the page with the player's bindings; SDL listens on the canvas
    // only (which never takes focus), so it neither sees nor swallows the page's key presses.
    SDL_SetHint(SDL_HINT_EMSCRIPTEN_KEYBOARD_ELEMENT, "#canvas");
    if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_AUDIO) < 0)
    {
        fprintf(stderr, "SDL_Init: %s\n", SDL_GetError());
        return 1;
    }
    sWindow = SDL_CreateWindow("Bravely Emerald", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED,
                               FRAME_LINE_WIDTH * WEB_SCALE, DISPLAY_HEIGHT * WEB_SCALE, 0);
    sRenderer = SDL_CreateRenderer(sWindow, -1, SDL_RENDERER_ACCELERATED);
    SDL_SetHint(SDL_HINT_RENDER_SCALE_QUALITY, "nearest");
    SDL_RenderSetLogicalSize(sRenderer, FRAME_LINE_WIDTH, DISPLAY_HEIGHT);
    sTexture = SDL_CreateTexture(sRenderer, SDL_PIXELFORMAT_ABGR8888, SDL_TEXTUREACCESS_STREAMING,
                                 FRAME_LINE_WIDTH, DISPLAY_HEIGHT);
    ReadSettings();
    ReadSaveFile();
    OpenAudio();
    AgbMain();
    return 0;
}
