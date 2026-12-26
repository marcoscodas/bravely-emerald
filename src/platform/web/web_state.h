#ifndef GUARD_WEB_STATE_H
#define GUARD_WEB_STATE_H

#include <stdbool.h>

// Quick save and load of the web build (web_state.c): a copy of the engine's whole memory.

// Lets the page take or put back a copy, if it asked for one. Call it from the main loop between
// two frames, outside any sleep, always from the same function.
void WebState_Service(void);

// Each web platform layer defines these (web_deck.c, web_main.c). Before a copy goes back,
// WebState_DropGpu(true) deletes the GPU objects made since power on; after, WebState_DropGpu(false)
// clears the names the copy holds for such objects (they point at nothing now) and
// WebState_RebuildGpu makes them again from the copy's state.
void WebState_DropGpu(bool release);
void WebState_RebuildGpu(void);

// The caches that make GPU objects while the game runs, for WebState_DropGpu. Each one deletes its
// objects when `release` is set and then forgets them, so it builds them again when next needed.
void DeckWindows_WebForgetGpu(bool release);
void DeckUiFx_WebForgetGpu(bool release);
void DeckTitle_WebForgetGpu(bool release);
void DeckFlyShadow_WebForgetGpu(bool release);
void VitaStage_WebForgetGpu(bool release);

#endif // GUARD_WEB_STATE_H
