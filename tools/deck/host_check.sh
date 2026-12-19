# Can this computer run the 32-bit game without the build container? Sourced by the launcher that
# tools/deck/build_deck.sh writes and by build_deck.sh itself (for its final summary). Run it from the folder
# that holds ./pokeemerald. Returns 0 when the game can start on this computer; otherwise returns 1 and
# puts a short reason in DECK_HOST_WHY. EMERALD_CONTAINER=1 forces the container.
deck_host_can_run() {
    DECK_HOST_WHY=""
    if [ "${EMERALD_CONTAINER:-0}" = 1 ]; then
        DECK_HOST_WHY="EMERALD_CONTAINER=1 is set"
        return 1
    fi
    if ! _deck_out=$(ldd ./pokeemerald 2>&1); then
        DECK_HOST_WHY="the 32-bit program loader or libc is missing on this computer"
        return 1
    fi
    case $_deck_out in
        *'not found'*)
            DECK_HOST_WHY="a 32-bit library the game needs is missing or too old on this computer (for example glibc)"
            return 1 ;;
    esac
    _deck_libs=$(PATH="$PATH:/sbin:/usr/sbin" ldconfig -p 2>/dev/null) || {
        DECK_HOST_WHY="the library list (ldconfig -p) could not be read"
        return 1
    }
    # "(libc6)" marks a 32-bit entry on a 64-bit system
    _deck_has() { printf '%s\n' "$_deck_libs" | grep -q "^[[:space:]]*$1 (libc6)"; }
    if ! { { _deck_has libX11.so.6 && _deck_has libXext.so.6; } || { _deck_has libwayland-client.so.0 && _deck_has libxkbcommon.so.0; }; }; then
        DECK_HOST_WHY="no 32-bit X11 or Wayland libraries on this computer"
        return 1
    fi
    if ! { _deck_has libpipewire-0.3.so.0 || _deck_has libpulse.so.0 || _deck_has libasound.so.2; }; then
        DECK_HOST_WHY="no 32-bit audio library (PipeWire, PulseAudio or ALSA) on this computer"
        return 1
    fi
    return 0
}
