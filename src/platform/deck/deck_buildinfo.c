#include "deck_buildinfo.h"
#include <string.h>
#include "deck_version.h" // made by CMake from the VERSION file and the source's commit

const char *DeckBuild_Version(void)
{
    return DECK_GAME_VERSION " (commit " DECK_GAME_COMMIT ")";
}

const char *DeckBuild_Platform(void)
{
#ifdef _WIN32
    return "Windows";
#else
    return "Linux";
#endif
}

int DeckBuild_IsSoftwareRenderer(const char *renderer)
{
    // Mesa's CPU drivers, then the two Windows fallbacks used when there is no graphics driver.
    static const char *const names[] = {
        "llvmpipe", "softpipe", "Software Rasterizer", "SWR (", "GDI Generic", "Microsoft Basic Render",
    };
    size_t i;

    if (renderer == NULL)
        return 0;
    for (i = 0; i < sizeof(names) / sizeof(names[0]); i++)
        if (strstr(renderer, names[i]) != NULL)
            return 1;
    return 0;
}

#ifndef DECK_GAME_LANG
#define DECK_GAME_LANG "en"
#endif

void DeckBuild_WriteSummaryHeader(FILE *f, int cpuThreads)
{
    fprintf(f, "================================================================================\n");
    fprintf(f, "  BRAVELY EMERALD - TELEMETRY & PROFILER LOG\n");
    fprintf(f, "  Game version: %s | Language: %s\n", DeckBuild_Version(), DECK_GAME_LANG);
    fprintf(f, "  Platform: %s | CPU threads: %d\n", DeckBuild_Platform(), cpuThreads);
    fprintf(f, "  frame = Core 0 wall time from frame start to after the swap; other = frame minus\n");
    fprintf(f, "  the named stages. Events: M map reset, X map crossing, L live tile, S sun moved,\n");
    fprintf(f, "  W warm-up, F faded (sync builds), A atlas extended, C atlas slot recomposed.\n");
    fprintf(f, "================================================================================\n\n");
}

void DeckBuild_WriteGpu(FILE *f, const char *vendor, const char *renderer, const char *glVersion)
{
    fprintf(f, "[GPU] vendor=%s | renderer=%s | OpenGL %s\n", vendor != NULL ? vendor : "unknown",
            renderer != NULL ? renderer : "unknown", glVersion != NULL ? glVersion : "unknown");
    if (DeckBuild_IsSoftwareRenderer(renderer))
        fprintf(f, "[GPU] WARNING: SOFTWARE RENDERER. The CPU is drawing the game; the graphics card is not in use.\n");
}
