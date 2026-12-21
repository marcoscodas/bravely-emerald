/*
 * Browser build: answers for the hooks the game keeps for the HD-2D layer (native UI, day/night,
 * encounter extras, voxel world). That layer is not part of the web build yet, so every hook says
 * "off" and the game takes its original GBA path. Runs on the game thread (the only thread).
 *
 * Original code for the web build (MIT). The declarations come from the real headers, so a hook
 * whose signature changes fails to compile here instead of trapping at run time in wasm.
 */
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

#include "platform/ui.h"
#include "platform/vita_daynight.h"
#include "platform/vita_encounters.h"
#include "platform/vita_extras.h"
#include "platform/vita_ui.h"

bool gUiVoxelFrame;

bool Ui_IsEnabled(void) { return false; }
bool Ui_IsOpen(void) { return false; }
bool Ui_OpenBattleBag(void) { return false; }
bool Ui_OpenBattleParty(void) { return false; }
bool Ui_OpenChooseMon(int kind) { (void)kind; return false; }
bool Ui_OpenMart(uint8_t shopTaskId, bool sell, const uint16_t *items, uint16_t count)
{
    (void)shopTaskId;
    (void)sell;
    (void)items;
    (void)count;
    return false;
}
void Ui_ShowZoneSign(uint16_t mapSec) { (void)mapSec; }
void Ui_HideZoneSign(void) {}

bool VitaUI_IsOpen(void) { return false; }
void VitaUI_Open(enum VitaUiSection section) { (void)section; }
void VitaUI_OpenShopSell(uint8_t shopTaskId) { (void)shopTaskId; }

bool VitaDayNight_Active(void) { return false; }
bool VitaDayNight_BerryDue(void) { return false; }
bool VitaDayNight_IsShifted(void) { return false; }
void VitaDayNight_Reset(void) {}
unsigned VitaDayNight_TakeBerryMinutes(void) { return 0; }
bool VitaDayNight_Time(unsigned *seconds, unsigned *rate)
{
    (void)seconds;
    (void)rate;
    return false;
}

const struct WildPokemonInfo *VitaEncounters_Land(const struct WildPokemonInfo *original,
                                                  const unsigned mapGroup, const unsigned mapNum)
{
    (void)mapGroup;
    (void)mapNum;
    return original;
}

int VitaExtras_GetFast(FastExtraId id)
{
    (void)id;
    return 0;
}

// voxel_renderer.h pulls in OpenGL, so this one is declared here.
void VoxelRenderer_NotifyTilesetAnimWrite(const void *dest, uint32_t bytes);
void VoxelRenderer_NotifyTilesetAnimWrite(const void *dest, uint32_t bytes)
{
    (void)dest;
    (void)bytes;
}

// crt0.h declares the GBA interrupt handler as data (main.c copies it to IWRAM like the cartridge
// does); stub.c's function version is left out of the web build, where data and functions differ.
uint32_t IntrMain[0x200];
