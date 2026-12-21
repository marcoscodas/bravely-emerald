#ifndef GUARD_WEB_AUDIO_H
#define GUARD_WEB_AUDIO_H

#include <stdint.h>
#include <SDL2/SDL.h>

// The game's sound in the browser (web_audio.c), for both web platform layers.
//
// The browser takes the queue from the page's main thread, the same thread that runs and draws the
// game, so a slow frame (a phone drawing the 3D view) can leave it empty: a click. The queue keeps
// a cushion of a few frames, and the frame clock leans a little faster or slower to hold it there,
// as the native builds do with their audio drift skew.

// Samples per block the browser asks for: larger blocks ride out a slow frame.
#define WEB_AUDIO_BLOCK_SAMPLES 2048

// Queues one game frame of audio (stereo floats at 48 kHz), keeping the cushion.
void WebAudio_Queue(SDL_AudioDeviceID device, const float *samples, uint32_t floatCount);

// What to multiply the frame period by at 1x: a little above 1 when the cushion is too full, a
// little below when it runs low.
double WebAudio_PaceScale(SDL_AudioDeviceID device);

#endif // GUARD_WEB_AUDIO_H
