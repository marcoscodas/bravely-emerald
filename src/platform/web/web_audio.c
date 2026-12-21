// The game's sound in the browser: a cushion in the audio queue. See web_audio.h.
// Original code for the web build (MIT).

#include "web_audio.h"

#define WEB_AUDIO_RATE 48000
#define FRAME_FLOATS ((WEB_AUDIO_RATE / 60) * 2)
#define FRAME_BYTES (FRAME_FLOATS * (uint32_t)sizeof(float))
// The cushion the clock aims for, and the most the queue may hold before a frame is dropped.
#define TARGET_FRAMES 5
#define MAX_FRAMES 12
// How far the clock may lean: 1% is below what an ear notices in pitch or tempo.
#define MAX_LEAN 0.01

void WebAudio_Queue(SDL_AudioDeviceID device, const float *samples, uint32_t floatCount)
{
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

double WebAudio_PaceScale(SDL_AudioDeviceID device)
{
    if (device == 0)
        return 1.0;
    const double frames = (double)SDL_GetQueuedAudioSize(device) / FRAME_BYTES;
    double lean = (frames - TARGET_FRAMES) / TARGET_FRAMES;
    if (lean > 1.0)
        lean = 1.0;
    if (lean < -1.0)
        lean = -1.0;
    return 1.0 + MAX_LEAN * lean;
}
