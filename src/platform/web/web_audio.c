// The game's sound in the browser: the page's AudioWorklet, or SDL's queue with a cushion. See
// web_audio.h. Original code for the web build (MIT).

#include <emscripten.h>
#include "web_audio.h"

#define WEB_AUDIO_RATE 48000
#define FRAME_FLOATS ((WEB_AUDIO_RATE / 60) * 2)
#define FRAME_BYTES (FRAME_FLOATS * (uint32_t)sizeof(float))
// The cushion the clock aims for, and the most the queue may hold before a frame is dropped
// (web/src/audio_ring.js keeps the same numbers for the page's output).
#define TARGET_FRAMES 5
#define MAX_FRAMES 12
// How far the clock may lean: 1% is below what an ear notices in pitch or tempo.
#define MAX_LEAN 0.01

EM_JS(int, web_audio_has_page, (void), {
    return Module.gameAudio ? 1 : 0;
});

EM_JS(void, web_audio_page_push, (const float *samples, int floatCount), {
    Module.gameAudio.push(HEAPF32.slice(samples >> 2, (samples >> 2) + floatCount));
});

EM_JS(double, web_audio_page_queued, (void), {
    return Module.gameAudio.queuedFloats();
});

EM_JS(void, web_audio_page_clear, (void), {
    Module.gameAudio.clear();
});

EM_JS(void, web_audio_page_speed, (double speed), {
    Module.gameAudio.setSpeed?.(speed);
});

bool WebAudio_UsesPage(void)
{
    static int sUsesPage = -1;
    if (sUsesPage < 0)
        sUsesPage = web_audio_has_page();
    return sUsesPage != 0;
}

bool WebAudio_PlaysAtSpeed(double speed)
{
    if (WebAudio_UsesPage())
        return speed <= WEB_GAME_SOUND_MAX_SPEED;
    return speed == 1.0;
}

void WebAudio_SetSpeed(double speed)
{
    static double sLastSpeed = 1.0;
    if (speed == sLastSpeed)
        return;
    sLastSpeed = speed;
    if (WebAudio_UsesPage())
        web_audio_page_speed(speed);
}

void WebAudio_Queue(SDL_AudioDeviceID device, const float *samples, uint32_t floatCount)
{
    if (WebAudio_UsesPage())
    {
        web_audio_page_push(samples, (int)floatCount); // the worklet keeps the cushion
        return;
    }
    if (device == 0)
        return;

    static const float sSilence[FRAME_FLOATS * TARGET_FRAMES];
    const uint32_t queued = SDL_GetQueuedAudioSize(device);

    if (queued > MAX_FRAMES * FRAME_BYTES)
        return; // far behind after a long stall: drop this frame rather than add delay
    if (queued == 0)
    {
        // At the start, or after the browser ran the queue dry: one short silence to rebuild the
        // cushion, instead of running dry again at every block.
        SDL_QueueAudio(device, sSilence, sizeof(sSilence));
    }
    SDL_QueueAudio(device, samples, floatCount * sizeof(float));
}

void WebAudio_Clear(SDL_AudioDeviceID device)
{
    if (WebAudio_UsesPage())
        web_audio_page_clear();
    else if (device != 0)
        SDL_ClearQueuedAudio(device);
}

double WebAudio_PaceScale(SDL_AudioDeviceID device)
{
    double frames;
    if (WebAudio_UsesPage())
        frames = web_audio_page_queued() / FRAME_FLOATS;
    else if (device != 0)
        frames = (double)SDL_GetQueuedAudioSize(device) / FRAME_BYTES;
    else
        return 1.0;
    double lean = (frames - TARGET_FRAMES) / TARGET_FRAMES;
    if (lean > 1.0)
        lean = 1.0;
    if (lean < -1.0)
        lean = -1.0;
    return 1.0 + MAX_LEAN * lean;
}
