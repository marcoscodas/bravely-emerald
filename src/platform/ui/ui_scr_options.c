// OPTIONS of the new UI (design/stitch/opciones): the real settings of the current Vita UI
// (vita_ui_options.c): GENERAL / WORLD / BATTLE / MODES / CHEATS tabs, group headers, value with
// left / right (or a tap), EXECUTE actions, button remapping and quit. Settings are saved on exit.

#include <stdio.h>
#include <string.h>
#include "ui_internal.h"
#include "ui_game.h"
#include "platform/vita_extras.h"
#include "platform/vita_nuzlocke.h"
#include "platform/vita_ui.h"
#include "../vita/vita_platform.h"

#include "global.h"
#include "m4a.h"
#include "platform.h"
#include "sound.h"
#include "constants/songs.h"

enum { ROW_CORE, ROW_EXTRA, ROW_REMAP, ROW_QUIT };
typedef struct { uint8_t kind; uint16_t sub; const char *group, *label; const VitaExtra *ex; } OptRow;

#define LIST_X 28
#define LIST_W 904
#define LIST_Y 72
#define ROW_H 40
#define ROWS 9
#define MAX_ROWS 64

#if GAME_LANGUAGE == LANGUAGE_SPANISH
static const char *const sTabs[VITA_TAB_COUNT] = { "GENERAL", "MUNDO", "COMBATE", "MODOS", "TRUCOS" };
static const char *const sCoreNames[6] = { "VELOC. TEXTO", "ANIM. COMBATE", "ESTILO COMBATE", "SONIDO", "VOLUMEN MAESTRO", "MODO BOTONES" };
static const char *const sActions[VITA_ACTION_COUNT] = { "BOTÓN A", "BOTÓN B", "BOTÓN L", "BOTÓN R", "START", "SELECT", "AVANCE RÁPIDO", "OPCIONES RÁPIDAS" };
static const char *const sButtons[16] = { "ARRIBA", "ABAJO", "IZQ.", "DER.", "CRUZ", "CÍRCULO", "CUADRADO", "TRIÁNGULO", "L", "R", "START", "SELECT", "RS ARRIBA", "RS ABAJO", "RS IZQ.", "RS DER." };
#else
static const char *const sTabs[VITA_TAB_COUNT] = { "GENERAL", "WORLD", "BATTLE", "MODES", "CHEATS" };
static const char *const sCoreNames[6] = { "TEXT SPEED", "BATTLE SCENE", "BATTLE STYLE", "SOUND OUTPUT", "MASTER VOLUME", "BUTTON MODE" };
static const char *const sActions[VITA_ACTION_COUNT] = { "A BUTTON", "B BUTTON", "L SHOULDER", "R SHOULDER", "START", "SELECT", "FAST FORWARD", "QUICK OPTIONS" };
static const char *const sButtons[16] = { "UP", "DOWN", "LEFT", "RIGHT", "CROSS", "CIRCLE", "SQUARE", "TRIANGLE", "L", "R", "START", "SELECT", "R-STICK UP", "R-STICK DOWN", "R-STICK LEFT", "R-STICK RIGHT" };
#endif
static const uint8_t sDefaultButtons[VITA_ACTION_COUNT] = { 4, 5, 8, 9, 10, 11, 7, 6 };

static int32_t sTab;
static UiList sList[VITA_TAB_COUNT];
static OptRow sRows[MAX_ROWS];
static int32_t sCount;
static int32_t sTabX[VITA_TAB_COUNT], sTabW[VITA_TAB_COUNT];
// Remap window: 0 closed, 1 list, 2 waiting for a button
static int32_t sRemap, sRemapWaitFor;
static UiList sRemapList;
static bool sQuit;

// One line of help per option, shown in the bar under the list
#if GAME_LANGUAGE == LANGUAGE_SPANISH
static const char *const sCoreHelp[6] = {
    "Velocidad a la que aparece el texto de los diálogos.",
    "Muestra las animaciones de los movimientos en combate.",
    "CAMBIAR ofrece cambiar cuando el rival saca un POKéMON.",
    "Sonido mono o estéreo.",
    "Volumen de la música y los efectos de sonido.",
    "L y R para pasar páginas, o L funcionando como el botón A.",
};
static const struct { const char *key, *help; } sExtraHelp[] = {
    { "speed", "Velocidad del juego con el avance rápido activo." },
    { "ff_button", "Mantener pulsado o pulsar una vez para alternar." },
    { "filter", "Cómo se escalan las pantallas 2D." },
    { "ui_theme", "Color y estilo visual de los menús." },
    { "fullscreen", "Ventana o pantalla completa. F11 y ALT+ENTER alternan en cualquier momento." },
    { "resolution", "Tamaño de ventana o modo de pantalla completa. AUTO: 1280x720 o nativo." },
    { "voxel_3d", "Dibuja el mundo como un diorama 3D de vóxeles." },
    { "voxel_blur", "Desenfoca el fondo lejano del diorama." },
    { "voxel_fps", "Tasa de fotogramas del mundo 3D. 60 consume más batería." },
    { "day_night", "La iluminación cambia según el reloj." },
    { "timed_encounters", "Algunos POKéMON aparecen solo de día o de noche." },
    { "clock_speed", "Velocidad a la que avanza el reloj del juego." },
    { "follower", "El primer POKéMON del equipo camina detrás de ti." },
    { "run_indoors", "Permite correr dentro de edificios." },
    { "auto_run", "Corre sin mantener B; mantén B para caminar." },
    { "field_hms", "Usa MO de campo desde la mochila sin abrir el menú POKéMON." },
    { "repel_prompt", "Pregunta si usar otro REPELENTE al agotarse el anterior." },
    { "voxel_battle", "Combate sobre una arena 3D de vóxeles." },
    { "battle_speed", "Velocidad de animaciones y texto en combate." },
    { "move_split", "División físico/especial por movimiento, como en juegos posteriores." },
    { "exp_share", "Todo el equipo POKéMON gana puntos de experiencia." },
    { "exp_catch", "Capturar un POKéMON otorga puntos de experiencia." },
    { "ivs_evs", "Muestra IVs y EVs en los datos del POKéMON." },
    { "nuzlocke", "Una captura por zona; los POKéMON debilitados se pierden." },
    { "level_cap", "Limita el nivel al del líder del siguiente gimnasio." },
    { "save_slot", "Ranura de partida guardada en uso." },
    { "ui_v2", "Usa la nueva interfaz en lugar de los menús de GBA." },
    { "infinite_tms", "Las MT no se gastan al usarlas." },
    { "trade_evo", "Las evoluciones por intercambio ocurren al nivel 40." },
    { "fast_eggs", "Los HUEVOS eclosionan mucho más rápido." },
    { "shiny_odds", "Probabilidad de encontrar un POKéMON variocolor." },
    { "always_catch", "Todas las POKé BALL capturan al instante." },
    { "give_money", "Fija tu dinero en 999.999." },
    { "give_pocket", "Bolsillo del objeto a entregar." },
    { "give_item", "Objeto a entregar." },
    { "give_count", "Cantidad a entregar." },
    { "give_now", "Añade los objetos elegidos a la MOCHILA." },
    { "dex_hoenn", "Marca todos los POKéMON de HOENN como capturados." },
    { "dex_national", "Desbloquea y completa la POKéDEX NACIONAL." },
    { "max_contest", "Sube al máximo las estadísticas de concurso del equipo." },
};
#else
static const char *const sCoreHelp[6] = {
    "How fast the dialogue text is printed.",
    "Show the move animations in battle.",
    "SHIFT offers a switch when the foe sends out a POKEMON.",
    "Mono or stereo sound.",
    "Volume of music and sound effects.",
    "L and R as page keys, or L working as the A button.",
};
static const struct { const char *key, *help; } sExtraHelp[] = {
    { "speed", "Game speed while fast forward is active." },
    { "ff_button", "Hold the button, or press it once to toggle." },
    { "filter", "How the 2D screens are scaled to the Vita display." },
    { "ui_theme", "Colour and style of the menus." },
    { "fullscreen", "Window or full screen. F11 and ALT+ENTER switch at any time." },
    { "resolution", "Window size, or the screen mode in full screen. AUTO: 1280x720 window, native full screen." },
    { "voxel_3d", "Draw the overworld as a 3D voxel diorama." },
    { "voxel_blur", "Blur the far background of the diorama." },
    { "voxel_fps", "Frame rate of the 3D world. 60 uses more battery." },
    { "day_night", "Light changes with the clock." },
    { "timed_encounters", "Some POKEMON appear only by day or by night." },
    { "clock_speed", "How fast the in-game clock runs." },
    { "follower", "The first POKEMON of the party walks behind you." },
    { "run_indoors", "Allow running inside buildings." },
    { "auto_run", "Run without holding B; hold B to walk." },
    { "field_hms", "Use field moves from the bag without the POKEMON menu." },
    { "repel_prompt", "Ask to use another REPEL when one wears off." },
    { "voxel_battle", "Fight on a 3D voxel arena." },
    { "battle_speed", "Speed of battle animations and text." },
    { "move_split", "Physical or special by move, as in later games." },
    { "exp_share", "Every POKEMON in the party gains EXP." },
    { "exp_catch", "Catching a POKEMON gives EXP." },
    { "ivs_evs", "Show IVs and EVs in the POKEMON summary." },
    { "nuzlocke", "One catch per area; fainted POKEMON are lost." },
    { "level_cap", "Limit levels to the next GYM LEADER's ace." },
    { "save_slot", "Which save file is used." },
    { "ui_v2", "Use the new interface instead of the GBA menus." },
    { "infinite_tms", "TMs are not used up." },
    { "trade_evo", "Trade evolutions happen at level 40." },
    { "fast_eggs", "EGGS hatch much sooner." },
    { "shiny_odds", "Chance that a wild POKEMON is shiny." },
    { "always_catch", "Every POKE BALL catches." },
    { "give_money", "Set your money to $999,999." },
    { "give_pocket", "Pocket of the item to give." },
    { "give_item", "Item to give." },
    { "give_count", "How many to give." },
    { "give_now", "Put the chosen items in the BAG." },
    { "dex_hoenn", "Mark every HOENN POKEMON as caught." },
    { "dex_national", "Unlock and complete the NATIONAL POKEDEX." },
    { "max_contest", "Max the contest stats of the party." },
};
#endif

static const char *RowHelp(const OptRow *r)
{
#if GAME_LANGUAGE == LANGUAGE_SPANISH
    if (r->kind == ROW_REMAP) return "Elige el botón de cada acción.";
    if (r->kind == ROW_QUIT) return "Guarda las opciones y sale del juego.";
    if (r->kind == ROW_CORE) return sCoreHelp[r->sub];
    for (size_t i = 0; i < sizeof(sExtraHelp) / sizeof(sExtraHelp[0]); i++)
        if (strcmp(sExtraHelp[i].key, r->ex->key) == 0)
            return sExtraHelp[i].help;
    return r->ex->count == 0 ? "Pulsa X para ejecutarlo." : "Izquierda / derecha o X para cambiar el valor.";
#else
    if (r->kind == ROW_REMAP) return "Choose the Vita button of each action.";
    if (r->kind == ROW_QUIT) return "Save the settings and quit to the LiveArea.";
    if (r->kind == ROW_CORE) return sCoreHelp[r->sub];
    for (size_t i = 0; i < sizeof(sExtraHelp) / sizeof(sExtraHelp[0]); i++)
        if (strcmp(sExtraHelp[i].key, r->ex->key) == 0)
            return sExtraHelp[i].help;
    return r->ex->count == 0 ? "Press X to run it." : "Left / right or X to change the value.";
#endif
}

static void BuildRows(void)
{
    sCount = 0;
    if (sTab == VITA_TAB_GENERAL)
    {
#if GAME_LANGUAGE == LANGUAGE_SPANISH
        for (uint16_t i = 0; i < 6; i++)
            sRows[sCount++] = (OptRow){ ROW_CORE, i, i < 3 ? "JUEGO" : i < 5 ? "AUDIO" : "INTERFAZ", sCoreNames[i], NULL };
        sRows[sCount++] = (OptRow){ ROW_REMAP, 0, "CONTROLES", "ASIGNAR BOTONES", NULL };
#else
        for (uint16_t i = 0; i < 6; i++)
            sRows[sCount++] = (OptRow){ ROW_CORE, i, i < 3 ? "GAMEPLAY" : i < 5 ? "AUDIO" : "INTERFACE", sCoreNames[i], NULL };
        sRows[sCount++] = (OptRow){ ROW_REMAP, 0, "CONTROLS", "BUTTON REMAPPING", NULL };
#endif
    }
    const unsigned n = VitaExtras_GetTabExtraCount((uint8_t)sTab);
    for (unsigned i = 0; i < n && sCount < MAX_ROWS - 1; i++)
    {
        const VitaExtra *ex = VitaExtras_GetTabExtra((uint8_t)sTab, i);
        if (ex != NULL)
            sRows[sCount++] = (OptRow){ ROW_EXTRA, (uint16_t)i, ex->group, ex->name, ex };
    }
    if (sTab == VITA_TAB_MODES)
#if GAME_LANGUAGE == LANGUAGE_SPANISH
        sRows[sCount++] = (OptRow){ ROW_QUIT, 0, "SISTEMA", "SALIR DEL JUEGO", NULL };
#else
        sRows[sCount++] = (OptRow){ ROW_QUIT, 0, "SYSTEM", "QUIT TO LIVEAREA", NULL };
#endif
    UiList_Reset(&sList[sTab], sCount, ROWS);
}

static void CoreValue(uint16_t id, char *out, size_t cap)
{
#if GAME_LANGUAGE == LANGUAGE_SPANISH
    static const char *const spd[3] = { "LENTO", "MEDIO", "RÁPIDO" }, *const mode[3] = { "NORMAL", "LR", "L=A" };
    switch (id)
    {
    case 0: snprintf(out, cap, "%s", spd[gSaveBlock2Ptr->optionsTextSpeed % 3]); break;
    case 1: snprintf(out, cap, "%s", gSaveBlock2Ptr->optionsBattleSceneOff ? "NO" : "SÍ"); break;
    case 2: snprintf(out, cap, "%s", gSaveBlock2Ptr->optionsBattleStyle ? "MANT." : "CAMBIAR"); break;
    case 3: snprintf(out, cap, "%s", gSaveBlock2Ptr->optionsSound ? "ESTÉREO" : "MONO"); break;
    case 4: snprintf(out, cap, "%u%%", (unsigned)Platform_GetSetting(PLATFORM_SETTING_VOLUME) * 10); break;
    default: snprintf(out, cap, "%s", mode[gSaveBlock2Ptr->optionsButtonMode % 3]); break;
    }
#else
    static const char *const spd[3] = { "SLOW", "MID", "FAST" }, *const mode[3] = { "NORMAL", "LR", "L=A" };
    switch (id)
    {
    case 0: snprintf(out, cap, "%s", spd[gSaveBlock2Ptr->optionsTextSpeed % 3]); break;
    case 1: snprintf(out, cap, "%s", gSaveBlock2Ptr->optionsBattleSceneOff ? "OFF" : "ON"); break;
    case 2: snprintf(out, cap, "%s", gSaveBlock2Ptr->optionsBattleStyle ? "SET" : "SHIFT"); break;
    case 3: snprintf(out, cap, "%s", gSaveBlock2Ptr->optionsSound ? "STEREO" : "MONO"); break;
    case 4: snprintf(out, cap, "%u%%", (unsigned)Platform_GetSetting(PLATFORM_SETTING_VOLUME) * 10); break;
    default: snprintf(out, cap, "%s", mode[gSaveBlock2Ptr->optionsButtonMode % 3]); break;
    }
#endif
}

static void StepCore(uint16_t id, int32_t dir)
{
    switch (id)
    {
    case 0: gSaveBlock2Ptr->optionsTextSpeed = (u8)((3 + gSaveBlock2Ptr->optionsTextSpeed + dir) % 3); break;
    case 1: gSaveBlock2Ptr->optionsBattleSceneOff ^= 1; break;
    case 2: gSaveBlock2Ptr->optionsBattleStyle ^= 1; break;
    case 3: gSaveBlock2Ptr->optionsSound ^= 1; SetPokemonCryStereo(gSaveBlock2Ptr->optionsSound); break;
    case 4:
    {
        int32_t v = (int32_t)Platform_GetSetting(PLATFORM_SETTING_VOLUME) + dir;
        Platform_SetSetting(PLATFORM_SETTING_VOLUME, (u8)(v < 0 ? 10 : v > 10 ? 0 : v));
        break;
    }
    default: gSaveBlock2Ptr->optionsButtonMode = (u8)((3 + gSaveBlock2Ptr->optionsButtonMode + dir) % 3); break;
    }
}

static void ExtraValue(const VitaExtra *ex, char *out, size_t cap)
{
    if (ex->text != NULL)
        UiGame_Text(ex->text(), out, cap);
    else if (ex->count == 0)
#if GAME_LANGUAGE == LANGUAGE_SPANISH
        snprintf(out, cap, "EJECUTAR");
#else
        snprintf(out, cap, "EXECUTE");
#endif
    else
    {
        const int v = VitaExtras_Get(ex->key);
        snprintf(out, cap, "%s", (v >= 0 && v < ex->count && ex->values) ? ex->values[v] : "?");
    }
}

static void ResetAfterSlotChange(void)
{
    VitaPlatform_RequestReset();
}

static void Enter(void)
{
    sTab = VITA_TAB_GENERAL;
    sRemap = 0;
    sQuit = false;
    BuildRows();
}

static void Step(const OptRow *r, int32_t dir)
{
    PlaySE(SE_SELECT);
    if (r->kind == ROW_CORE) StepCore(r->sub, dir);
    else if (r->kind == ROW_REMAP) { sRemap = 1; UiList_Reset(&sRemapList, VITA_ACTION_COUNT + 1, VITA_ACTION_COUNT + 1); }
    else if (r->kind == ROW_QUIT) sQuit = true;
    else if (r->ex != NULL)
    {
        const int prevSlot = VitaExtras_Get("save_slot");
        VitaExtras_Step(r->ex, dir);
        if (r->ex->count == 0)
#if GAME_LANGUAGE == LANGUAGE_SPANISH
            UiKit_Toast("Hecho.");
#else
            UiKit_Toast("Done.");
#endif
        if (strcmp(r->ex->key, "save_slot") == 0 && VitaExtras_Get("save_slot") != prevSlot)
        {
            VitaExtras_Save();
            VitaNuzlocke_LoadForSlot(VitaExtras_Get("save_slot") + 1);
            UiNav_Close(ResetAfterSlotChange);          // loads the other save slot
        }
    }
}

static bool Update(const UiInput *in)
{
    if (sQuit)
    {
        if (in->pressed & VITA_BTN_CROSS) { VitaExtras_Save(); VitaPlatform_RequestQuit(); }
        if (in->pressed & VITA_BTN_CIRCLE || in->tap) { PlaySE(SE_SELECT); sQuit = false; }
        return true;
    }
    if (sRemap == 2)
    {
        // The next face / shoulder / START / SELECT button pressed becomes the action's button
        for (int32_t bit = 4; bit < 16; bit++)
            if (in->pressed & (1u << bit))
            {
                Platform_SetSetting((enum PlatformSetting)(PLATFORM_SETTING_BUTTON_FIRST + sRemapWaitFor), (u8)bit);
                PlaySE(SE_SELECT);
                sRemap = 1;
                break;
            }
        return true;
    }
    if (sRemap == 1)
    {
        if (in->pressed & VITA_BTN_CIRCLE) { PlaySE(SE_SELECT); sRemap = 0; return true; }
        // Triangle: the action keeps no button (unbind)
        if ((in->pressed & VITA_BTN_TRIANGLE) && sRemapList.sel < VITA_ACTION_COUNT)
        {
            Platform_SetSetting((enum PlatformSetting)(PLATFORM_SETTING_BUTTON_FIRST + sRemapList.sel), VITA_BTN_UNBOUND);
            PlaySE(SE_SELECT);
#if GAME_LANGUAGE == LANGUAGE_SPANISH
            UiKit_Toast("%s ya no tiene botón.", sActions[sRemapList.sel]);
#else
            UiKit_Toast("%s has no button now.", sActions[sRemapList.sel]);
#endif
            return true;
        }
        const int32_t a = UiList_Update(&sRemapList, in, 220, 150, 520, 36, true);
        if (a == VITA_ACTION_COUNT)
        {
            for (int32_t i = 0; i < VITA_ACTION_COUNT; i++)
                Platform_SetSetting((enum PlatformSetting)(PLATFORM_SETTING_BUTTON_FIRST + i), sDefaultButtons[i]);
            PlaySE(SE_SUCCESS);
#if GAME_LANGUAGE == LANGUAGE_SPANISH
            UiKit_Toast("Botones restablecidos.");
#else
            UiKit_Toast("Buttons reset to the defaults.");
#endif
        }
        else if (a >= 0)
        {
            PlaySE(SE_SELECT);
            sRemapWaitFor = a;
            sRemap = 2;
        }
        return true;
    }
    if (in->pressed & VITA_BTN_CIRCLE)
    {
        PlaySE(SE_SELECT);
        VitaExtras_Save();
        return false;
    }
    if (in->pressed & VITA_BTN_START) { PlaySE(SE_SELECT); sQuit = true; return true; }
    if (in->pressed & VITA_BTN_SELECT) { PlaySE(SE_SELECT); sRemap = 1; UiList_Reset(&sRemapList, VITA_ACTION_COUNT + 1, VITA_ACTION_COUNT + 1); return true; }
    int32_t t = UiKit_TabHit(in, sTabX, sTabW, VITA_TAB_COUNT);
    if (in->pressed & VITA_BTN_L) t = (sTab + VITA_TAB_COUNT - 1) % VITA_TAB_COUNT;
    if (in->pressed & VITA_BTN_R) t = (sTab + 1) % VITA_TAB_COUNT;
    if (t >= 0 && t != sTab) { sTab = t; PlaySE(SE_SELECT); BuildRows(); return true; }
    UiList *l = &sList[sTab];
    const int32_t a = UiList_Update(l, in, LIST_X, LIST_Y, LIST_W, ROW_H, false);
    if (in->repeat & VITA_BTN_LEFT) Step(&sRows[l->sel], -1);
    else if (in->repeat & VITA_BTN_RIGHT) Step(&sRows[l->sel], 1);
    else if (a >= 0) Step(&sRows[a], 1);
    return true;
}

static void Build(void)
{
    char buf[48];
#if GAME_LANGUAGE == LANGUAGE_SPANISH
    UiKit_Header("OPCIONES", sTabs, VITA_TAB_COUNT, sTab, sTabX, sTabW, 12);
#else
    UiKit_Header("OPTIONS", sTabs, VITA_TAB_COUNT, sTab, sTabX, sTabW, 12);
#endif
    UiW_Panel(16, 60, 928, 376);
    const UiList *l = &sList[sTab];
    UiDraw_PushClip(LIST_X, LIST_Y, LIST_W, ROWS * ROW_H);
    const char *prevGroup = l->first > 0 ? sRows[l->first - 1].group : NULL;
    for (int32_t r = 0; r < ROWS && l->first + r < sCount; r++)
    {
        const int32_t i = l->first + r, y = LIST_Y + r * ROW_H;
        const OptRow *row = &sRows[i];
        const bool on = i == l->sel;
        UiW_Row(LIST_X, y, LIST_W - 12, ROW_H, on, i);
        const uint32_t ink = on ? UI_COL_SELECT_INK : UI_COL_INK;
        // Group name on the first row of each group
        if (row->group && (prevGroup == NULL || strcmp(prevGroup, row->group) != 0))
            UiText_Draw(UI_FACE_PS2P, 16, LIST_X + 28, y + 12, row->group, UI_COL_MONEY);
        prevGroup = row->group;
        UiText_Draw(UI_FACE_VT323, UI_BODY_PX, LIST_X + 220, y + 4, row->label, ink);
        if (row->kind == ROW_CORE) CoreValue(row->sub, buf, sizeof(buf));
        else if (row->kind == ROW_EXTRA) ExtraValue(row->ex, buf, sizeof(buf));
#if GAME_LANGUAGE == LANGUAGE_SPANISH
        else snprintf(buf, sizeof(buf), row->kind == ROW_REMAP ? "ABRIR" : "EJECUTAR");
#else
        else snprintf(buf, sizeof(buf), row->kind == ROW_REMAP ? "OPEN" : "EXECUTE");
#endif
        const int32_t vw = UiText_Width(UI_FACE_VT323, UI_BODY_PX, buf);
        const int32_t vx = LIST_X + LIST_W - 60 - vw;
        UiW_Capsule(vx - 12, y + 4, vw + 24, 32);
        UiText_Draw(UI_FACE_VT323, UI_BODY_PX, vx, y + 4, buf, UI_COL_TITLE);
        if (on && (row->kind == ROW_CORE || (row->kind == ROW_EXTRA && row->ex->count > 1)))
        {
            UiText_Draw(UI_FACE_VT323, UI_BODY_PX, vx - 40, y + 4, "<", ink);
            UiText_Draw(UI_FACE_VT323, UI_BODY_PX, LIST_X + LIST_W - 40, y + 4, ">", ink);
        }
    }
    UiDraw_PopClip();
    UiW_ScrollBar(LIST_X + LIST_W - 9, LIST_Y, ROWS * ROW_H, l->first, ROWS, sCount);
    UiW_PanelDark(16, 444, 928, 48);
    const OptRow *sel = &sRows[l->sel];
    UiText_Draw(UI_FACE_VT323, UI_BODY_PX, 32, 450, RowHelp(sel), UI_COL_ON_FRAME);

    int32_t fx = 16;
#if GAME_LANGUAGE == LANGUAGE_SPANISH
    UiW_FooterGlyph(&fx, UI_GLYPH_CROSS, "Cambiar");
    UiW_FooterGlyph(&fx, UI_GLYPH_CIRCLE, "Guardar");
    UiW_FooterKey(&fx, "SELECT", "Botones");
    UiW_FooterKey(&fx, "START", "Salir");
#else
    UiW_FooterGlyph(&fx, UI_GLYPH_CROSS, "Change");
    UiW_FooterGlyph(&fx, UI_GLYPH_CIRCLE, "Save");
    UiW_FooterKey(&fx, "SELECT", "Remap");
    UiW_FooterKey(&fx, "START", "Quit");
#endif
    UiKit_FooterClock();

    if (sRemap)
    {
        UiDraw_Rect(0, 0, UI_SCREEN_W, UI_SCREEN_H, UI_COL_DIM);
#if GAME_LANGUAGE == LANGUAGE_SPANISH
        UiW_Window(200, 100, 560, 400, sRemap == 2 ? "PULSA UN BOTÓN" : "ASIGNAR BOTONES");
        UiText_Draw(UI_FACE_PS2P, 16, 220, 482, UiFx_GlyphMode() == 2 ? "A: cambiar  Y: quitar" : "X: cambiar  TRIÁNG.: quitar", UI_COL_INK_SOFT);
#else
        UiW_Window(200, 100, 560, 400, sRemap == 2 ? "PRESS A BUTTON" : "BUTTON REMAPPING");
        UiText_Draw(UI_FACE_PS2P, 16, 220, 482, UiFx_GlyphMode() == 2 ? "A: change  Y: no button" : "X: change  TRIANGLE: no button", UI_COL_INK_SOFT);
#endif
        for (int32_t i = 0; i <= VITA_ACTION_COUNT; i++)
        {
            const int32_t y = 150 + i * 36;
            const bool on = i == sRemapList.sel;
            UiW_Row(220, y, 520, 36, on, i);
            const uint32_t ink = on ? UI_COL_SELECT_INK : UI_COL_INK;
#if GAME_LANGUAGE == LANGUAGE_SPANISH
            if (i == VITA_ACTION_COUNT) { UiText_Draw(UI_FACE_VT323, UI_BODY_PX, 248, y + 2, "RESTABLECER VALORES", ink); continue; }
            UiText_Draw(UI_FACE_VT323, UI_BODY_PX, 248, y + 2, sActions[i], ink);
            const uint8_t bit = (uint8_t)Platform_GetSetting((enum PlatformSetting)(PLATFORM_SETTING_BUTTON_FIRST + i));
            const char *b = (sRemap == 2 && i == sRemapWaitFor) ? "PULSA..." : bit < 16 ? sButtons[bit] : "NINGUNO";
#else
            if (i == VITA_ACTION_COUNT) { UiText_Draw(UI_FACE_VT323, UI_BODY_PX, 248, y + 2, "RESET TO DEFAULTS", ink); continue; }
            UiText_Draw(UI_FACE_VT323, UI_BODY_PX, 248, y + 2, sActions[i], ink);
            const uint8_t bit = (uint8_t)Platform_GetSetting((enum PlatformSetting)(PLATFORM_SETTING_BUTTON_FIRST + i));
            const char *b = (sRemap == 2 && i == sRemapWaitFor) ? "PRESS..." : bit < 16 ? sButtons[bit] : "NONE";
#endif
            UiText_Draw(UI_FACE_VT323, UI_BODY_PX, 720 - UiText_Width(UI_FACE_VT323, UI_BODY_PX, b), y + 2, b, ink);
        }
    }
    if (sQuit)
    {
        UiDraw_Rect(0, 0, UI_SCREEN_W, UI_SCREEN_H, UI_COL_DIM);
#if GAME_LANGUAGE == LANGUAGE_SPANISH
        UiW_Window(280, 200, 400, 140, "SALIR");
        UiText_Draw(UI_FACE_VT323, UI_BODY_PX, 300, 250, "¿Salir del juego?", UI_COL_INK);
        UiText_Draw(UI_FACE_VT323, UI_BODY_PX, 300, 286, "X: salir   O: cancelar", UI_COL_INK_SOFT);
#else
        UiW_Window(280, 200, 400, 140, "QUIT");
        UiText_Draw(UI_FACE_VT323, UI_BODY_PX, 300, 250, "Quit to the LiveArea?", UI_COL_INK);
        UiText_Draw(UI_FACE_VT323, UI_BODY_PX, 300, 286, "X: quit   O: cancel", UI_COL_INK_SOFT);
#endif
    }
}

const UiScreen gUiOptionsScreen = { Enter, Update, Build, NULL };
