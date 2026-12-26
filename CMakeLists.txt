# Steam Deck and Windows builds of pokeemerald (the PLATFORM_VITA code lineage on the SDL2 backend).
#
# Prerequisites (from the repository root, see docs/BUILD.md):
#   make -f make_tools.mk
#   make -f vita/assets.mk -j8
# tools/deck/build_deck.sh and tools/windows/build.sh configure and build this file.

cmake_minimum_required(VERSION 3.16)

# The Steam Deck build (32-bit x86 Linux) is the base; WINDOWS switches it to Windows. The PS Vita
# build (VitaSDK, VPK) is gone from this fork; the Vita code lineage stays, see docs/VITA.md.
set(DECK ON)
option(WINDOWS "Build for Windows (32-bit MinGW, see docs/WINDOWS_BUILD.md): the Deck build on desktop OpenGL" OFF)
# With WINDOWS every PLATFORM_DECK code path (post chain, shaders, UI polish) is kept; the pieces
# that differ on Windows are marked PLATFORM_WINDOWS / _WIN32 in the sources.

if(DECK)
    # 32-bit x86: the game data is assembled with 4-byte pointers (.4byte).
    if(WINDOWS)
        # i686-w64-mingw32 is 32-bit already; the compiler comes from the MSYS2 /mingw32 folder.
        project(pokeemerald_win C)
    else()
        set(CMAKE_C_FLAGS_INIT "-m32")
        set(CMAKE_EXE_LINKER_FLAGS_INIT "-m32")
        project(pokeemerald_deck C)
    endif()
endif()

set(ROOT "${CMAKE_CURRENT_SOURCE_DIR}")
if(CMAKE_HOST_WIN32)
    set(HOST_EXE ".exe")
else()
    set(HOST_EXE "")
endif()
set(PREPROC "${ROOT}/tools/preproc/preproc${HOST_EXE}")

if(NOT EXISTS "${PREPROC}" OR NOT EXISTS "${ROOT}/include/constants/map_groups.h")
    message(FATAL_ERROR "Host tools or generated assets are missing. Run:\n"
                        "  make -f make_tools.mk\n  make -f vita/assets.mk -j8")
endif()

if(DECK)
    if(WINDOWS)
        set(DECK_DEPS32 "${CMAKE_CURRENT_SOURCE_DIR}/build-win/deps" CACHE PATH "Prefix of the 32-bit static SDL2/SDL2_image build (tools/windows/build_deps.sh)")
        get_filename_component(WIN_TOOLS_HINT "${CMAKE_C_COMPILER}" DIRECTORY)
        find_program(VITA_CPP     cpp     HINTS "${WIN_TOOLS_HINT}" NO_DEFAULT_PATH REQUIRED)
        find_program(VITA_AS      as      HINTS "${WIN_TOOLS_HINT}" NO_DEFAULT_PATH REQUIRED)
        find_program(VITA_LD      ld      HINTS "${WIN_TOOLS_HINT}" NO_DEFAULT_PATH REQUIRED)
        find_program(VITA_OBJCOPY objcopy HINTS "${WIN_TOOLS_HINT}" NO_DEFAULT_PATH REQUIRED)
    else()
        set(DECK_DEPS32 "/run/media/deck/SD512/emerald-deck/deps32" CACHE PATH "Prefix of the 32-bit static SDL2/SDL2_image build")
        find_program(VITA_CPP     cpp     REQUIRED)
        find_program(VITA_AS      as      REQUIRED)
        find_program(VITA_LD      ld      REQUIRED)
        find_program(VITA_OBJCOPY objcopy REQUIRED)
    endif()
endif()
# Aliases so shared pipeline code reads the same on both targets.
set(DECK_CPP "${VITA_CPP}")
set(DECK_AS "${VITA_AS}")
set(DECK_LD "${VITA_LD}")
set(DECK_OBJCOPY "${VITA_OBJCOPY}")

set(GAME_DEFINES -DNONMATCHING -DPORTABLE -DPLATFORM_SDL2 -DPLATFORM_VITA -DRENDERER_FAST_DRAW -DVOXEL_SUPPORTED -DMODERN=1 -DUBFIX)

# --- Localization (optional Spanish BPES overlay, out-of-source) ---
set(GAME_LANG "en" CACHE STRING "Game language: en (default) or es (Spanish BPES)")
set_property(CACHE GAME_LANG PROPERTY STRINGS en es)
string(TOLOWER "${GAME_LANG}" GAME_LANG_LOWER)
if(NOT GAME_LANG_LOWER STREQUAL "en" AND NOT GAME_LANG_LOWER STREQUAL "es")
    message(FATAL_ERROR "Unsupported GAME_LANG '${GAME_LANG}'. Supported values: en, es")
endif()
set(L10N_OVERLAY_DIR "" CACHE PATH "Localization overlay directory (defaults to <build>/l10n when GAME_LANG=es)")
set(BPES_ROM "" CACHE FILEPATH "Path to clean Spanish Pokemon Emerald (BPES) ROM for GAME_LANG=es")
set(ASM_L10N_CPP_FLAGS "")
set(PREPROC_OVERLAY_ARGS "")
set(L10N_INCLUDE_FLAGS "")
set(L10N_DEPENDS "")
set(DECK_GAME_LANG "en")
if(GAME_LANG_LOWER STREQUAL "es")
    if(L10N_OVERLAY_DIR STREQUAL "")
        set(L10N_OVERLAY_DIR "${CMAKE_BINARY_DIR}/l10n")
    endif()
    set(L10N_MARKER "${L10N_OVERLAY_DIR}/.l10n_ok")
    if(NOT EXISTS "${L10N_MARKER}")
        if(BPES_ROM STREQUAL "")
            message(FATAL_ERROR "GAME_LANG=es requires either a staged L10N_OVERLAY_DIR or -DBPES_ROM=/path/to/esmeralda.gba")
        endif()
        find_package(Python3 REQUIRED COMPONENTS Interpreter)
        execute_process(
            COMMAND "${Python3_EXECUTABLE}" "${ROOT}/tools/l10n/stage_spanish.py"
                --root "${ROOT}" --out "${L10N_OVERLAY_DIR}" --rom "${BPES_ROM}"
            RESULT_VARIABLE L10N_STAGE_RESULT)
        if(NOT L10N_STAGE_RESULT EQUAL 0)
            message(FATAL_ERROR "Spanish localization staging failed (exit ${L10N_STAGE_RESULT})")
        endif()
    endif()
    list(APPEND GAME_DEFINES -DGAME_LANGUAGE_OVERRIDE=LANGUAGE_SPANISH)
    set(ASM_L10N_CPP_FLAGS "-DGAME_LANGUAGE_OVERRIDE=LANGUAGE_SPANISH")
    set(PREPROC_OVERLAY_ARGS "-O '${L10N_OVERLAY_DIR}'")
    set(L10N_INCLUDE_FLAGS "-iquote '${L10N_OVERLAY_DIR}/include' -iquote '${L10N_OVERLAY_DIR}/src' -iquote '${L10N_OVERLAY_DIR}' -iquote '${ROOT}/src'")
    set(L10N_DEPENDS "${L10N_MARKER}")
    set(DECK_GAME_LANG "es")
    message(STATUS "Localization: Spanish (BPES) overlay at ${L10N_OVERLAY_DIR}")
endif()
option(VITA_LOGGING "Write VITA_LOG output to ux0:data/POKEVITA/debug.log" OFF)
if(VITA_LOGGING)
    list(APPEND GAME_DEFINES -DVITA_LOGGING)
endif()
option(VITA_PARALLEL_DRAW "Draw each frame on three cores" ON)
if(VITA_PARALLEL_DRAW)
    list(APPEND GAME_DEFINES -DVITA_PARALLEL_DRAW)
endif()
option(VITA_DRAW_SELFCHECK "Periodically compare parallel drawing against sequential (testing)" OFF)
if(VITA_DRAW_SELFCHECK)
    list(APPEND GAME_DEFINES -DVITA_DRAW_SELFCHECK)
endif()
if(DECK)
    # Keep PLATFORM_VITA: the port's UI and renderer code is guarded by it. PLATFORM_DECK marks
    # the places where the Deck differs.
    list(APPEND GAME_DEFINES -DPLATFORM_DECK)
    # Telemetry: perf_summary.txt / perf_frames.csv are always written to userdata/; this adds debug.log.
    option(DECK_LOGGING "Deck: write VITA_LOG output to userdata/debug.log" ON)
    if(DECK_LOGGING AND NOT VITA_LOGGING)
        list(APPEND GAME_DEFINES -DVITA_LOGGING)
    endif()
    set(ASM_ARCH --32)
    set(ASM_WORD ".long")
    if(WINDOWS)
        # SDL_MAIN_HANDLED: sdl2.c keeps its own main(); the exe is a console-less program
        # unless WINDOWS_CONSOLE is ON.
        list(APPEND GAME_DEFINES -DPLATFORM_WINDOWS -DSDL_MAIN_HANDLED)
        set(LD_EMULATION -m i386pe)
    else()
        set(LD_EMULATION -m elf_i386)
    endif()
endif()
string(REPLACE ";" " " GAME_DEFINES_STR "${GAME_DEFINES}")

# --- C sources: cpp -> preproc (charmap strings, INCBIN) -> compiled below ---
file(GLOB_RECURSE GAME_C CONFIGURE_DEPENDS "${ROOT}/src/*.c" "${ROOT}/gflib/*.c")
list(FILTER GAME_C EXCLUDE REGEX "\\.inc\\.c$")
list(FILTER GAME_C EXCLUDE REGEX "/src/platform/web/")
# the Deck versions of these two replace the Vita SDK files
list(FILTER GAME_C EXCLUDE REGEX "/src/platform/vita/(vita_platform|vita_input)\\.c$")


# Lets IMPLICIT_DEPENDS follow #include into these folders, so header edits
# regenerate the preprocessed sources that use them.
include_directories("${ROOT}/include" "${ROOT}/gflib" "${ROOT}/src")

# --- Version shown in the logs (deck_buildinfo.c) ---
# VERSION holds the release number. The commit comes from git in a clone, or from the marker the Builder
# writes into the source it unpacks; it is read at configure time, which every builder run repeats.
file(STRINGS "${ROOT}/VERSION" DECK_GAME_VERSION LIMIT_COUNT 1)
string(STRIP "${DECK_GAME_VERSION}" DECK_GAME_VERSION)
set(DECK_GAME_COMMIT "unknown")
if(EXISTS "${ROOT}/.bravely-source.json")
    file(READ "${ROOT}/.bravely-source.json" SOURCE_MARKER)
    if(SOURCE_MARKER MATCHES "\"commit\"[ 	]*:[ 	]*\"([0-9a-f]+)\"")
        string(SUBSTRING "${CMAKE_MATCH_1}" 0 10 DECK_GAME_COMMIT)
    endif()
elseif(EXISTS "${ROOT}/.git")
    find_package(Git QUIET)
    if(GIT_FOUND)
        execute_process(COMMAND "${GIT_EXECUTABLE}" -C "${ROOT}" rev-parse --short=10 HEAD
            OUTPUT_VARIABLE GIT_HEAD OUTPUT_STRIP_TRAILING_WHITESPACE RESULT_VARIABLE GIT_RESULT ERROR_QUIET)
        if(GIT_RESULT EQUAL 0)
            set(DECK_GAME_COMMIT "${GIT_HEAD}")
        endif()
    endif()
endif()
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${ROOT}/VERSION")
set(DECK_VERSION_H "${CMAKE_BINARY_DIR}/generated/deck_version.h")
# configure_file rewrites the header only when its text changes
file(WRITE "${DECK_VERSION_H}.in" "#define DECK_GAME_VERSION \"@DECK_GAME_VERSION@\"
#define DECK_GAME_COMMIT \"@DECK_GAME_COMMIT@\"
#define DECK_GAME_LANG \"@DECK_GAME_LANG@\"
")
configure_file("${DECK_VERSION_H}.in" "${DECK_VERSION_H}" @ONLY)
message(STATUS "Game version ${DECK_GAME_VERSION} (commit ${DECK_GAME_COMMIT}, lang ${DECK_GAME_LANG})")

set(GENERATED_C)
# (-Wno-trigraphs: "??" in game text, strings.c, is never meant as a trigraph)
foreach(SOURCE IN LISTS GAME_C)
    file(RELATIVE_PATH RELATIVE_SOURCE "${ROOT}" "${SOURCE}")
    set(OUTPUT "${CMAKE_BINARY_DIR}/generated/${RELATIVE_SOURCE}")
    get_filename_component(OUTPUT_DIR "${OUTPUT}" DIRECTORY)
    set(EXTRA_PREPROC_FLAGS "")
    if(DECK)
        # the cpp step also sees platform files that include SDL and the vitaGL/psp2 compat headers
        if(WINDOWS)
            set(EXTRA_PREPROC_FLAGS "-msse2 -include stddef.h -I'${ROOT}/src/platform/deck/compat/win' -I'${DECK_DEPS32}/include' -I'${ROOT}/src/platform/deck/compat' -I'${ROOT}/src/platform/vita'")
        else()
            set(EXTRA_PREPROC_FLAGS "-m32 -march=znver2 -msse2 -include stddef.h -DGL_GLEXT_PROTOTYPES -I'${DECK_DEPS32}/include' -I'${ROOT}/src/platform/deck/compat' -I'${ROOT}/src/platform/vita'")
        endif()
    endif()
    # Stage scenes (one whole GBA picture each): their VBlank callbacks are reported to
    # vita_stage.c through a forced include, so the platform knows a stage is on screen without
    # editing the scene code (the approach of Emerald 3DS, compat/ctr_gba_stage.h).
    if(RELATIVE_SOURCE MATCHES "src/(intro|title_screen|credits|cable_car|rayquaza_scene)\\.c$")
        set(EXTRA_PREPROC_FLAGS "${EXTRA_PREPROC_FLAGS} -DCTR_GBA_STAGE -include '${ROOT}/src/platform/vita/compat/ctr_gba_stage.h'")
    endif()
    set(EXTRA_DEPENDS "")
    if(RELATIVE_SOURCE STREQUAL "src/platform/deck/deck_buildinfo.c")
        set(EXTRA_PREPROC_FLAGS "${EXTRA_PREPROC_FLAGS} -I'${CMAKE_BINARY_DIR}/generated'")
        set(EXTRA_DEPENDS "${DECK_VERSION_H}")
    endif()
    set(CPP_INPUT "${RELATIVE_SOURCE}")
    set(DEP_SOURCE "${SOURCE}")
    if(GAME_LANG_LOWER STREQUAL "es" AND EXISTS "${L10N_OVERLAY_DIR}/${RELATIVE_SOURCE}")
        set(CPP_INPUT "${L10N_OVERLAY_DIR}/${RELATIVE_SOURCE}")
        set(DEP_SOURCE "${L10N_OVERLAY_DIR}/${RELATIVE_SOURCE}")
    endif()
    if(L10N_DEPENDS)
        list(APPEND EXTRA_DEPENDS "${L10N_DEPENDS}")
    endif()
    add_custom_command(
        OUTPUT "${OUTPUT}"
        COMMAND "${CMAKE_COMMAND}" -E make_directory "${OUTPUT_DIR}"
        COMMAND /bin/sh -c "cd '${ROOT}' && '${CMAKE_C_COMPILER}' -E -std=gnu99 -Wno-trigraphs ${L10N_INCLUDE_FLAGS} -iquote include -iquote gflib ${GAME_DEFINES_STR} ${EXTRA_PREPROC_FLAGS} '${CPP_INPUT}' -o '${OUTPUT}.i' && '${PREPROC}' ${PREPROC_OVERLAY_ARGS} '${OUTPUT}.i' charmap.txt > '${OUTPUT}'"
        DEPENDS "${DEP_SOURCE}" "${PREPROC}" "${ROOT}/charmap.txt" ${EXTRA_DEPENDS}
        IMPLICIT_DEPENDS C "${DEP_SOURCE}"
        VERBATIM)
    list(APPEND GENERATED_C "${OUTPUT}")
endforeach()

# --- Data and song assembly, relinked into one object ---
file(GLOB DATA_ASM CONFIGURE_DEPENDS "${ROOT}/data/*.s")
file(GLOB SONG_ASM CONFIGURE_DEPENDS "${ROOT}/sound/songs/*.s" "${ROOT}/sound/songs/midi/*.s")
set(SPECIAL_IDS "${CMAKE_BINARY_DIR}/generated/special_ids.inc")
add_custom_command(
    OUTPUT "${SPECIAL_IDS}"
    COMMAND "${CMAKE_COMMAND}" -E make_directory "${CMAKE_BINARY_DIR}/generated"
    COMMAND /bin/sh -c "awk '/^[[:space:]]+def_special[[:space:]]/ { printf \".set SPECIAL_%s, %d\\n\", $2, id++ }' '${ROOT}/data/specials.inc' > '${SPECIAL_IDS}'"
    DEPENDS "${ROOT}/data/specials.inc"
    VERBATIM)

set(GENERATED_ASM)
foreach(SOURCE IN LISTS DATA_ASM SONG_ASM)
    file(RELATIVE_PATH RELATIVE_SOURCE "${ROOT}" "${SOURCE}")
    set(OUTPUT "${CMAKE_BINARY_DIR}/generated/${RELATIVE_SOURCE}.o")
    get_filename_component(OUTPUT_DIR "${OUTPUT}" DIRECTORY)
    if(SOURCE MATCHES "/sound/songs/")
        add_custom_command(
            OUTPUT "${OUTPUT}"
            COMMAND "${CMAKE_COMMAND}" -E make_directory "${OUTPUT_DIR}"
            COMMAND /bin/sh -c "cd '${ROOT}' && sed -e 's/\\.4byte/${ASM_WORD}/g;s/\\.2byte/\\.short/g' '${RELATIVE_SOURCE}' > '${OUTPUT}.s' && '${VITA_AS}' ${ASM_ARCH} -I sound -o '${OUTPUT}' '${OUTPUT}.s'"
            DEPENDS "${SOURCE}"
            VERBATIM)
    else()
        set(ASM_INPUT "${RELATIVE_SOURCE}")
        set(DEP_SOURCE "${SOURCE}")
        if(GAME_LANG_LOWER STREQUAL "es" AND EXISTS "${L10N_OVERLAY_DIR}/${RELATIVE_SOURCE}")
            set(ASM_INPUT "${L10N_OVERLAY_DIR}/${RELATIVE_SOURCE}")
            set(DEP_SOURCE "${L10N_OVERLAY_DIR}/${RELATIVE_SOURCE}")
        endif()
        add_custom_command(
            OUTPUT "${OUTPUT}"
            COMMAND "${CMAKE_COMMAND}" -E make_directory "${OUTPUT_DIR}"
            # special_ids.inc is found through -I: an absolute path written inside the .s
            # would not be translated for a native assembler under MSYS2.
            COMMAND /bin/sh -c "cd '${ROOT}' && { printf '.include \"special_ids.inc\"\\n'; '${PREPROC}' ${PREPROC_OVERLAY_ARGS} '${ASM_INPUT}' charmap.txt | '${VITA_CPP}' -I include ${ASM_L10N_CPP_FLAGS} -DMODERN=1 -DPORTABLE -DUBFIX | '${PREPROC}' -ie '${ASM_INPUT}' charmap.txt; } > '${OUTPUT}.s' && '${VITA_AS}' ${ASM_ARCH} -I . -I sound -I '${CMAKE_BINARY_DIR}/generated' -o '${OUTPUT}' '${OUTPUT}.s'"
            DEPENDS "${DEP_SOURCE}" "${PREPROC}" "${ROOT}/charmap.txt" "${SPECIAL_IDS}" ${L10N_DEPENDS}
            VERBATIM)
    endif()
    list(APPEND GENERATED_ASM "${OUTPUT}")
endforeach()

# Game data holds pointers, so it goes to a writable section.
# The object list goes through a response file with relative paths: the full command line
# exceeds the Windows limit, and paths inside the file are not translated under MSYS2.
set(GAME_DATA_OBJCOPY_EXTRA "")
if(WINDOWS)
    # 32-bit COFF puts "_" in front of every C symbol; the assembly data names them bare.
    set(GAME_DATA_OBJCOPY_EXTRA --prefix-symbols=_)
endif()
set(GAME_DATA_OBJECT "${CMAKE_BINARY_DIR}/generated/game_data.o")
set(GAME_DATA_RSP "${CMAKE_BINARY_DIR}/generated/game_data.rsp")
set(GAME_DATA_RSP_CONTENT "")
foreach(OBJECT IN LISTS GENERATED_ASM)
    file(RELATIVE_PATH RELATIVE_OBJECT "${CMAKE_BINARY_DIR}/generated" "${OBJECT}")
    string(APPEND GAME_DATA_RSP_CONTENT "${RELATIVE_OBJECT}\n")
endforeach()
file(WRITE "${GAME_DATA_RSP}" "${GAME_DATA_RSP_CONTENT}")
add_custom_command(
    OUTPUT "${GAME_DATA_OBJECT}"
    COMMAND "${VITA_LD}" ${LD_EMULATION} -r -o game_data.o.tmp @game_data.rsp
    COMMAND "${VITA_OBJCOPY}" --rename-section .rodata=.data,alloc,load,data,contents ${GAME_DATA_OBJCOPY_EXTRA} game_data.o.tmp game_data.o
    DEPENDS ${GENERATED_ASM} "${GAME_DATA_RSP}"
    WORKING_DIRECTORY "${CMAKE_BINARY_DIR}/generated"
    VERBATIM)
set_source_files_properties("${GAME_DATA_OBJECT}" PROPERTIES GENERATED TRUE EXTERNAL_OBJECT TRUE)

# --- Game side and platform side ---
# All game state (RAM, emulated VRAM/OAM/palette/IO registers in bios.c, sound, the save in
# flash) is linked first into one object whose .data/.bss become "gamedata"/"gamebss", so the
# platform layer can copy it through the linker's __start_/__stop_ symbols: its power-on state
# restarts the game (src/platform/vita/vita_reset.c). The platform side (SDL, the parallel
# renderer with its threads, widescreen, the port menu) stays outside, as does game_data.o: ROM
# data, read only.
set(PLATFORM_SIDE_REGEX "/src/platform/(sdl2|widescreen|gba_fast_draw|gba_fast_draw_b|gba_fast_draw_c)\\.c$|/src/platform/(vita|voxel|ui|deck)/")
set(GAME_SIDE_C)
set(PLATFORM_SIDE_C)
foreach(OUTPUT IN LISTS GENERATED_C)
    if(OUTPUT MATCHES "${PLATFORM_SIDE_REGEX}")
        list(APPEND PLATFORM_SIDE_C "${OUTPUT}")
    else()
        list(APPEND GAME_SIDE_C "${OUTPUT}")
    endif()
endforeach()

# -fno-strict-aliasing / -fwrapv: the decomp relies on type punning and signed overflow
# that the GBA tolerates; without them GCC 15 may optimise that code away.
if(WINDOWS)
    # Any PC of the last 20 years: SSE2 baseline, no Zen 2 instructions.
    set(VITA_CPU_TUNING_OPTIONS -msse2 -mtune=generic)
    set(OPT_LEVEL -O3)
elseif(DECK)
    # Deck CPU is Zen 2. SSE2 is the baseline for the PPU conversion (Task 6).
    set(VITA_CPU_TUNING_OPTIONS -march=znver2 -mtune=znver2 -msse2)
    set(OPT_LEVEL -O3)
endif()

# Options shared by both sides.
set(COMMON_COMPILE_OPTIONS
    -std=gnu99
    ${OPT_LEVEL}
    ${VITA_CPU_TUNING_OPTIONS}
    -fno-strict-aliasing
    -fwrapv
    -fno-builtin
    -fcommon
    "SHELL:-iquote '${ROOT}/include'"
    "SHELL:-iquote '${ROOT}/gflib'")

# The decompiled game keeps the leniency it was written for.
set(GAME_COMPILE_OPTIONS
    ${COMMON_COMPILE_OPTIONS}
    -Wno-implicit-function-declaration
    -Wno-error=incompatible-pointer-types
    -Wno-error=int-conversion
    -Wno-error=implicit-int)

# The port's own code (src/platform) builds with the warnings on.
set(PLATFORM_COMPILE_OPTIONS
    ${COMMON_COMPILE_OPTIONS}
    -Wall
    -Wextra
    -Wno-unused-parameter
    -Wno-sign-compare
    -Wno-missing-field-initializers
    -fno-math-errno)

add_library(game_side OBJECT ${GAME_SIDE_C})
target_include_directories(game_side PRIVATE "${ROOT}" "${ROOT}/sound")
target_compile_options(game_side PRIVATE ${GAME_COMPILE_OPTIONS})

# ld -r -d gives common symbols (-fcommon) their space in .bss. The object list goes through a
# response file with paths relative to the build folder (see game_data.o above).
set(GAME_COMBINED_OBJECT "${CMAKE_BINARY_DIR}/game_combined.o")
file(GENERATE OUTPUT "${CMAKE_BINARY_DIR}/game_side.abs.rsp"
     CONTENT "$<JOIN:$<TARGET_OBJECTS:game_side>,\n>\n")
add_custom_command(
    OUTPUT "${GAME_COMBINED_OBJECT}"
    COMMAND /bin/sh -c "sed -e 's|^${CMAKE_BINARY_DIR}/||' game_side.abs.rsp > game_side.rsp"
    COMMAND "${VITA_LD}" ${LD_EMULATION} -r -d -o game_combined.o.tmp @game_side.rsp
    COMMAND "${VITA_OBJCOPY}" --rename-section .data=gamedata --rename-section .bss=gamebss game_combined.o.tmp game_combined.o
    DEPENDS game_side $<TARGET_OBJECTS:game_side> "${CMAKE_BINARY_DIR}/game_side.abs.rsp"
    WORKING_DIRECTORY "${CMAKE_BINARY_DIR}"
    COMMENT "Linking the game side (game_combined.o)"
    VERBATIM)
set_source_files_properties("${GAME_COMBINED_OBJECT}" PROPERTIES GENERATED TRUE EXTERNAL_OBJECT TRUE)

# --- Executable ---
add_executable(pokeemerald ${PLATFORM_SIDE_C} "${GAME_COMBINED_OBJECT}" "${GAME_DATA_OBJECT}")
target_include_directories(pokeemerald PRIVATE "${ROOT}" "${ROOT}/sound")
target_compile_options(pokeemerald PRIVATE ${PLATFORM_COMPILE_OPTIONS})
if(WINDOWS)
    option(WINDOWS_CONSOLE "Windows: keep a console window next to the game (stdout / stderr visible)" OFF)
    # tools/windows/build_deps.sh puts the static SDL2 and SDL2_image under DECK_DEPS32. The system
    # libraries are the ones SDL2.pc lists for a static link; SDL2main is not used (SDL_MAIN_HANDLED).
    target_include_directories(pokeemerald PRIVATE "${ROOT}/src/platform/deck/compat/win" "${ROOT}/src/platform/deck/compat" "${ROOT}/src/platform/vita" "${DECK_DEPS32}/include")
    target_link_libraries(pokeemerald PRIVATE
        "${DECK_DEPS32}/lib/libSDL2_image.a" "${DECK_DEPS32}/lib/libSDL2.a"
        -lopengl32 -lm -ldinput8 -ldxguid -luser32 -lgdi32 -lwinmm -limm32 -lole32 -loleaut32
        -lshell32 -lsetupapi -lversion -luuid -static)
    if(NOT WINDOWS_CONSOLE)
        target_link_options(pokeemerald PRIVATE -mwindows)
    endif()
    target_link_options(pokeemerald PRIVATE -Wl,--wrap=fopen)
elseif(DECK)
    # Static 32-bit SDL2 + SDL2_image live under DECK_DEPS32 (built on the Deck, see docs/DECK_NOTES.md).
    list(PREPEND CMAKE_PREFIX_PATH "${DECK_DEPS32}")
    set(ENV{PKG_CONFIG_PATH} "${DECK_DEPS32}/lib/pkgconfig:$ENV{PKG_CONFIG_PATH}")
    find_package(PkgConfig REQUIRED)
    pkg_check_modules(DECK_LIBS REQUIRED sdl2 SDL2_image gl)
    target_include_directories(pokeemerald PRIVATE "${ROOT}/src/platform/deck/compat" "${ROOT}/src/platform/vita" "${DECK_DEPS32}/include" ${DECK_LIBS_STATIC_INCLUDE_DIRS})
    target_compile_options(pokeemerald PRIVATE ${DECK_LIBS_STATIC_CFLAGS_OTHER})
    target_link_libraries(pokeemerald PRIVATE ${DECK_LIBS_STATIC_LDFLAGS} -lm -ldl -pthread)
    # Map Vita asset path prefixes (app0:, ux0:data/POKEVITA/) onto the dist layout; see __wrap_fopen in deck_platform.c.
    target_link_options(pokeemerald PRIVATE -Wl,--wrap=fopen)
endif()

if(DECK)
    # Platform-side sources: Vita-SDK files are swapped for the Deck versions by the source filter above.
    set(DECK_DIST "${CMAKE_BINARY_DIR}/dist")
    if(WINDOWS)
        set(DECK_EXE_NAME "pokeemerald.exe")
    else()
        set(DECK_EXE_NAME "pokeemerald")
    endif()
    add_custom_command(TARGET pokeemerald POST_BUILD
        COMMAND "${CMAKE_COMMAND}" -E make_directory "${DECK_DIST}/app0"
        COMMAND "${CMAKE_COMMAND}" -E copy_directory "${ROOT}/assets/voxel" "${DECK_DIST}/app0/voxel"
        COMMAND "${CMAKE_COMMAND}" -E copy_directory "${ROOT}/assets/ui" "${DECK_DIST}/app0/ui"
        COMMAND "${CMAKE_COMMAND}" -E make_directory "${DECK_DIST}/userdata"
        # Stage 1 runs 2D only: seed settings.txt (voxel_3d=0) unless one already exists.
        COMMAND sh "${ROOT}/tools/deck/seed.sh" "${ROOT}/tools/deck/settings.txt" "${DECK_DIST}/userdata/settings.txt"
        COMMAND "${CMAKE_COMMAND}" -E copy "$<TARGET_FILE:pokeemerald>" "${DECK_DIST}/${DECK_EXE_NAME}")
    if(WINDOWS)
        add_custom_command(TARGET pokeemerald POST_BUILD
            COMMAND "${CMAKE_COMMAND}" -E copy "${ROOT}/tools/windows/run.bat" "${DECK_DIST}/run.bat")
    else()
        add_custom_command(TARGET pokeemerald POST_BUILD
            COMMAND "${CMAKE_COMMAND}" -E copy "${ROOT}/tools/deck/run.sh" "${DECK_DIST}/run.sh"
            COMMAND chmod +x "${DECK_DIST}/run.sh")
    endif()
    # followers/ and ui2/ are copied only when present.
    if(EXISTS "${ROOT}/assets/followers")
        add_custom_command(TARGET pokeemerald POST_BUILD
            COMMAND "${CMAKE_COMMAND}" -E copy_directory "${ROOT}/assets/followers" "${DECK_DIST}/app0/followers")
    endif()
    if(EXISTS "${ROOT}/assets/ui2")
        add_custom_command(TARGET pokeemerald POST_BUILD
            COMMAND "${CMAKE_COMMAND}" -E copy_directory "${ROOT}/assets/ui2" "${DECK_DIST}/app0/ui2")
        if(GAME_LANG_LOWER STREQUAL "es" AND EXISTS "${L10N_OVERLAY_DIR}/graphics/interface/status_icons.4bpp")
            find_package(Python3 QUIET COMPONENTS Interpreter)
            if(Python3_FOUND)
                add_custom_command(TARGET pokeemerald POST_BUILD
                    COMMAND "${Python3_EXECUTABLE}" "${ROOT}/tools/ui2/build_atlas.py"
                        --overlay "${L10N_OVERLAY_DIR}"
                        --output "${DECK_DIST}/app0/ui2/ui_atlas.bin"
                        --no-header
                    COMMENT "Building localized Spanish UI2 atlas (ui_atlas.bin)")
            endif()
        endif()
    endif()
endif()
