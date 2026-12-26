/*
 * Quick save and load of the web build: a copy of the engine's whole WebAssembly memory, taken
 * and put back by the page (web/src/quick_state.js) between two frames.
 *
 * Where. The page acts only inside WebState_Service, which the main loop calls between two frames
 * outside any sleep. There the stack holds the same frames each time (a copy goes back only at
 * the stack depth it was taken at), the game (a fiber in the 3D build) is parked in memory that
 * is part of the copy, and Asyncify has no sleep in progress: it allocates the data of each sleep
 * with malloc and frees it on waking, so a copy taken during a sleep could not be put back.
 *
 * What is not memory. GPU objects live in WebGL, outside the copy. Those made at power on are the
 * same in every copy: power on runs the same steps each time, and WebGL numbers objects in the
 * order they are made. Those made later (the 3D world, caches) are deleted before a copy goes
 * back and made again from the copy's state after (WebState_DropGpu, WebState_RebuildGpu). As
 * they were all deleted first, the copy's names for them, from this page or an earlier one,
 * cannot name a live object.
 *
 * Original code for the web build (MIT).
 */
#include <stdint.h>
#include <unistd.h>

#include <emscripten.h>
#include <emscripten/heap.h>
#include <emscripten/stack.h>

#include "web_state.h"

/** @brief The end of the memory in use: a copy covers 0 to here. */
EMSCRIPTEN_KEEPALIVE uintptr_t WebState_HeapTop(void)
{
    return (uintptr_t)sbrk(0);
}

/**
 * @brief Grows the memory to at least `bytes`, for a copy taken when it was larger.
 * @return 1 when the memory is that large now.
 */
EMSCRIPTEN_KEEPALIVE int32_t WebState_Reserve(uintptr_t bytes)
{
    if (emscripten_get_heap_size() >= bytes)
        return 1;
    return emscripten_resize_heap(bytes) ? 1 : 0;
}

/** @brief Before a copy is put back: lets the GPU objects of the state being left go. */
EMSCRIPTEN_KEEPALIVE void WebState_BeforeRestore(void)
{
    WebState_DropGpu(true);
}

/** @brief After a copy is put back: rebuilds the GPU objects from the copy's state. */
EMSCRIPTEN_KEEPALIVE void WebState_AfterRestore(void)
{
    WebState_DropGpu(false);
    WebState_RebuildGpu();
}

// `stack` is the stack pointer here. A copy goes back only where the stack was the same, so a
// caller deeper or shallower than the one that took it (the 2D game waits for VBlank from more
// than one place) leaves the load for the next frame.
EM_JS(void, WebState_CallPage, (uintptr_t stack), {
    if (Module.webStateService) Module.webStateService(stack);
});

void WebState_Service(void)
{
    WebState_CallPage(emscripten_stack_get_current());
}
