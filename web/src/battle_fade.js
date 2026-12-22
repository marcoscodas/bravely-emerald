// A white flash that fades into the overworld when a battle ends, so the frames the engine shows
// while it rebuilds the field (a short flicker) are not seen. It follows Module.onScene: the
// battle's own menus (MENU) do not end the battle, the first other scene after one does. The
// picture stays white until the overworld is back (or a short wait runs out), then fades.
// Original code for the web build (MIT).

import { SCENE } from './scene.js';

export const FADE_MS = 1200;
export const HOLD_MAX_MS = 1500;

// The pure part: what a new scene does to the flash. Returns the next state and the action.
// state: { inBattle, held }; action: 'flash' (go white), 'fade' (fade out), or '' (nothing).
export function nextFade(state, scene) {
    if (scene === SCENE.BATTLE) return { state: { inBattle: true, held: false }, action: '' };
    if (scene === SCENE.MENU) return { state, action: '' };
    const settled = scene === SCENE.WORLD || scene === SCENE.DIALOG;
    if (state.inBattle) {
        return settled
            ? { state: { inBattle: false, held: false }, action: 'flash-fade' }
            : { state: { inBattle: false, held: true }, action: 'flash' };
    }
    if (state.held && settled) return { state: { inBattle: false, held: false }, action: 'fade' };
    return { state, action: '' };
}

export class BattleFade {
    constructor(element) {
        this.element = element;
        this.state = { inBattle: false, held: false };
        this.timer = 0;
    }

    onScene(scene) {
        const { state, action } = nextFade(this.state, scene);
        this.state = state;
        if (action === 'flash' || action === 'flash-fade') this.flash();
        if (action === 'fade' || action === 'flash-fade') this.fade();
        if (action === 'flash') {
            this.timer = setTimeout(() => {
                this.state = { ...this.state, held: false };
                this.fade();
            }, HOLD_MAX_MS);
        }
    }

    flash() {
        const el = this.element;
        el.style.transition = 'none';
        el.style.opacity = '1';
        el.hidden = false;
    }

    fade() {
        clearTimeout(this.timer);
        const el = this.element;
        // Commit the white first, so the transition starts from it.
        void el.offsetWidth;
        el.style.transition = `opacity ${FADE_MS}ms ease-out`;
        el.style.opacity = '0';
        this.timer = setTimeout(() => { el.hidden = true; }, FADE_MS + 50);
    }
}
