#!/bin/sh
# Runs the build from its dist folder so relative paths (userdata/, app0/) resolve.
cd "$(dirname "$0")" || exit 1

# NVIDIA's own driver: the game is 32-bit, but the build container only has Mesa, which cannot drive the card with that
# driver, so the game would be drawn on the CPU. Use the computer's 32-bit NVIDIA libraries (they match its kernel
# driver), seen under /run/host from inside the container. The links are made again at each start, so a driver update
# needs no rebuild. DECK_NVIDIA_PROC and DECK_HOST_ROOT are for the tests.

# host_file <path under $host>: follow links, keeping absolute targets inside the host's tree.
host_file() {
    f=$1
    n=0
    while [ -L "$f" ] && [ "$n" -lt 16 ]; do
        t=$(readlink "$f") || return 1
        case $t in
            /*) f=$host$t ;;
            *) f=${f%/*}/$t ;;
        esac
        n=$((n + 1))
    done
    [ -f "$f" ] && printf '%s' "$f"
}

# Only inside the build container: on the computer itself the loader finds the driver's 32-bit libraries, and there
# is no /run/host to read them from. DECK_HOST_ROOT (set by the tests) also turns this on.
in_container() { [ -e /run/.containerenv ] || [ -e /.dockerenv ] || [ -n "${CONTAINER_ID:-}" ]; }

if { in_container || [ -n "${DECK_HOST_ROOT:-}" ]; } && [ -e "${DECK_NVIDIA_PROC:-/proc/driver/nvidia/version}" ]; then
    host=${DECK_HOST_ROOT:-/run/host}
    links=$PWD/nvidia32
    rm -rf "$links"
    # Arch, then Debian and Ubuntu, then Fedora and openSUSE (where usr/lib is the 32-bit folder). On other
    # layouts usr/lib holds 64-bit files, so the ELF class byte (1 = 32-bit) decides, not the folder.
    for dir in "$host/usr/lib32" "$host/usr/lib/i386-linux-gnu" "$host/usr/lib"; do
        for lib in "$dir"/*nvidia*.so*; do
            name=${lib##*/}
            [ -e "$links/$name" ] && continue
            real=$(host_file "$lib") || continue
            [ "$(od -An -tu1 -j4 -N1 "$real" | tr -d ' ')" = 1 ] || continue
            mkdir -p "$links" && ln -s "$real" "$links/$name"
        done
    done
    if [ -e "$links/libGLX_nvidia.so.0" ]; then
        LD_LIBRARY_PATH=$links${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
        export LD_LIBRARY_PATH
    else
        printf '%s\n' "WARNING: NVIDIA driver found, but not its 32-bit NVIDIA libraries; the game may be drawn on the CPU and run slowly. Install them on this computer (Arch: lib32-nvidia-utils; Ubuntu: libnvidia-gl-<driver version>:i386; Fedora: xorg-x11-drv-nvidia-libs.i686)." >&2
    fi
fi

exec ./pokeemerald "$@"
