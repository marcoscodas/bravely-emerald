#ifndef GUARD_WEB_AUDIO_H
#define GUARD_WEB_AUDIO_H

#include <stdbool.h>
#include <stdint.h>
#include <SDL2/SDL.h>

// The game's sound in the browser (web_audio.c), for both web platform layers.
//
// The page plays it from an AudioWorklet (web/src/game_audio.js), on the browser's audio thread:
// the main thread, which runs and draws the game, only hands over each frame. SDL's own output
// plays from the main thread, so on a phone a slow frame left it empty (a stutter); it stays as
// the fallback when the page has no worklet. Either way the output keeps a cushion of a few
// frames, and the frame clock leans a little faster or slower to hold it there, as the native
// builds do with their audio drift skew.

// Samples per block SDL's fallback output asks for: larger blocks ride out a slow frame.
#define WEB_AUDIO_BLOCK_SAMPLES 2048

// True when the page plays the sound; then no SDL audio device is needed. Checked once.
bool WebAudio_UsesPage(void);

// Queues one game frame of audio (stereo floats at 48 kHz), keeping the cushion.
void WebAudio_Queue(SDL_AudioDeviceID device, const float *samples, uint32_t floatCount);

// Drops the queued sound (fast forward, a reset).
void WebAudio_Clear(SDL_AudioDeviceID device);

// What to multiply the frame period by at 1x: a little above 1 when the cushion is too full, a
// little below when it runs low.
double WebAudio_PaceScale(SDL_AudioDeviceID device);

#endif // GUARD_WEB_AUDIO_H
