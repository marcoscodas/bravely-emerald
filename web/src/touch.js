// On-screen controls of the web build, shown on phones and tablets: a D-pad, the GBA buttons,
// Fast Forward and, when Quick Save is on, a button that opens the quick-save slots. Several fingers work at once and a finger can slide from one
// button to another. The D-pad follows its finger as a floating joystick does. In Edit Layout the player drags the controls where they like and sets their
// size; the layout is kept in localStorage, one for portrait and one for landscape.
//
// The behaviour follows two open-source browser emulators, re-implemented here rather than copied:
// EmulatorJS (GPL-3.0, https://github.com/EmulatorJS/EmulatorJS, data/src/frontend.js) for the
// mobile check, on by default on phones, and the D-pad's dead centre and 35 to 55 degree diagonals;
// gbajs3 (BSD-2-Clause, https://github.com/thenick775/gbajs3, components/controls/) for dragging
// the controls in an edit mode with dashed outlines, and a layout per orientation.
// Runs on the page's main thread. Original code for the web build (MIT).

import { SCENE } from './scene.js';
import { BUTTONS } from './input.js';

const LAYOUT_KEY = 'bravely-emerald.touch-layout.v1';
const BIT = Object.fromEntries(BUTTONS.map((b) => [b.id, b.bit]));
/** A touch this close to the D-pad's centre (as a share of its radius) presses no direction. */
const DPAD_DEAD_ZONE = 0.12;
/** Between these angles from an axis, in degrees, a D-pad touch presses both directions. */
const DIAGONAL_FROM = 35;
const DIAGONAL_TO = 55;
/**
 * How far, as a share of the D-pad's radius, a finger can be from the D-pad's moving centre. A
 * finger that goes farther drags the centre along (as the floating joysticks of mobile games do),
 * so turning back needs only a short slide, and a finger that leaves the circle keeps walking.
 */
export const DPAD_LEASH = 0.4;
/** How far, as a share of its radius, the D-pad is drawn away from its place while it follows. */
const DPAD_SHOWN_DRIFT = 0.35;
/** After this long untouched the D-pad fades almost away, so it hides less of the game. */
export const DPAD_REST_MS = 1000;
export const TOUCH_SIZES = { min: 0.7, max: 1.5, step: 0.05 };

/** The on-screen controls and the text each one shows. */
export const TOUCH_CONTROLS = [
    { id: 'DPAD', label: '' },
    { id: 'A', label: 'A' },
    { id: 'B', label: 'B' },
    { id: 'L', label: 'L' },
    { id: 'R', label: 'R' },
    { id: 'SELECT', label: 'Select' },
    { id: 'START', label: 'Start' },
    { id: 'FAST', label: 'Fast Forward' },
    { id: 'STATE', label: 'Quick Save' },
];

/** Where each control's centre sits, as a share of the play screen's width (x) and height (y). */
export const DEFAULT_LAYOUT = Object.freeze({
    size: 1,
    visible: null,
    fast: true,
    portrait: Object.freeze({
        DPAD: { x: 0.26, y: 0.8 }, A: { x: 0.86, y: 0.72 }, B: { x: 0.68, y: 0.8 },
        L: { x: 0.12, y: 0.57 }, R: { x: 0.88, y: 0.57 }, SELECT: { x: 0.38, y: 0.94 },
        START: { x: 0.62, y: 0.94 }, FAST: { x: 0.5, y: 0.57 }, STATE: { x: 0.5, y: 0.68 },
    }),
    // Fast Forward sits at the bottom centre, in reach of either thumb; Select and Start go under
    // the shoulders, clear of the D-pad and of the toolbar at the top centre.
    landscape: Object.freeze({
        DPAD: { x: 0.14, y: 0.72 }, A: { x: 0.93, y: 0.6 }, B: { x: 0.85, y: 0.76 },
        L: { x: 0.07, y: 0.14 }, R: { x: 0.93, y: 0.14 }, SELECT: { x: 0.07, y: 0.33 },
        START: { x: 0.93, y: 0.33 }, FAST: { x: 0.5, y: 0.92 }, STATE: { x: 0.07, y: 0.95 },
    }),
});

/** Whether the page runs on a phone or tablet (iPadOS reports itself as a Mac with touch). */
export function isMobile(nav = globalThis.navigator) {
    const agent = nav?.userAgent ?? '';
    return /android|iphone|ipod|ipad|mobile|silk|kindle|playbook/i.test(agent)
        || (/Macintosh/.test(agent) && (nav?.maxTouchPoints ?? 0) > 1);
}

/** Whether the device has a touch screen at all (also touch laptops). */
export function hasTouchScreen(nav = globalThis.navigator) {
    return (nav?.maxTouchPoints ?? 0) > 0;
}

/** Whether the on-screen controls show: the player's choice, or on by default on phones and tablets. */
export function controlsVisible(layout, nav = globalThis.navigator) {
    return typeof layout.visible === 'boolean' ? layout.visible : isMobile(nav);
}

function clamp(value, low, high) {
    return Math.min(high, Math.max(low, value));
}

/**
 * Where the D-pad used to sit by default. A saved layout that still has it there (the player never
 * moved it) gets the new place, which is lower and nearer the middle, for the larger D-pad.
 */
const OLD_DPAD = { portrait: { x: 0.23, y: 0.76 }, landscape: { x: 0.1, y: 0.65 } };

function copyLayout(source) {
    return {
        size: source.size,
        visible: source.visible,
        fast: source.fast,
        portrait: Object.fromEntries(Object.entries(source.portrait).map(([id, p]) => [id, { ...p }])),
        landscape: Object.fromEntries(Object.entries(source.landscape).map(([id, p]) => [id, { ...p }])),
    };
}

/** Reads the saved layout, keeping the default for anything missing or out of range. */
export function loadLayout(storage = globalThis.localStorage) {
    const layout = copyLayout(DEFAULT_LAYOUT);
    let saved = null;
    try {
        saved = JSON.parse(storage?.getItem(LAYOUT_KEY) ?? 'null');
    } catch {
        saved = null;
    }
    if (typeof saved?.visible === 'boolean') {
        layout.visible = saved.visible;
    }
    if (typeof saved?.fast === 'boolean') {
        layout.fast = saved.fast;
    }
    if (Number.isFinite(saved?.size)) {
        layout.size = clamp(saved.size, TOUCH_SIZES.min, TOUCH_SIZES.max);
    }
    for (const orientation of ['portrait', 'landscape']) {
        for (const { id } of TOUCH_CONTROLS) {
            const p = saved?.[orientation]?.[id];
            const old = id === 'DPAD' && OLD_DPAD[orientation];
            if (old && Math.abs(p?.x - old.x) < 1e-6 && Math.abs(p?.y - old.y) < 1e-6) {
                continue;
            }
            if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) {
                layout[orientation][id] = { x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1) };
            }
        }
    }
    return layout;
}

export function saveLayout(layout, storage = globalThis.localStorage) {
    storage.setItem(LAYOUT_KEY, JSON.stringify(layout));
}

/**
 * The directions a touch on the D-pad presses, from its offset to the D-pad's centre (dx, dy; y
 * grows downwards) and the D-pad's radius. A touch near an axis presses that direction; one 35 to
 * 55 degrees from the axes presses both, so diagonals need a deliberate touch.
 */
export function dpadMask(dx, dy, radius) {
    if (Math.hypot(dx, dy) < radius * DPAD_DEAD_ZONE) {
        return 0;
    }
    const fromHorizontal = Math.atan2(Math.abs(dy), Math.abs(dx)) * (180 / Math.PI);
    const horizontal = dx < 0 ? BIT.LEFT : BIT.RIGHT;
    const vertical = dy < 0 ? BIT.UP : BIT.DOWN;
    if (fromHorizontal < DIAGONAL_FROM) {
        return horizontal;
    }
    if (fromHorizontal > DIAGONAL_TO) {
        return vertical;
    }
    return horizontal | vertical;
}

/**
 * Where the D-pad's moving centre goes when the finger is at (x, y): it stays put while the finger
 * is within `leash` of it, and otherwise moves straight towards the finger until it is `leash` away.
 */
export function followCentre(centre, x, y, leash) {
    const dx = x - centre.x;
    const dy = y - centre.y;
    const distance = Math.hypot(dx, dy);
    if (distance <= leash) {
        return centre;
    }
    const pull = (distance - leash) / distance;
    return { x: centre.x + dx * pull, y: centre.y + dy * pull };
}

export class TouchControls {
    /**
     * @param {object} options
     * @param {HTMLElement} options.root the overlay that holds the controls
     * @param {import('./input.js').Input} options.input
     * @param {(editing: boolean) => void} options.onEditChange
     * @param {() => void} [options.onQuickSave] called when the Quick Save button is tapped
     */
    constructor({ root, input, onEditChange, onQuickSave = () => {} }) {
        this.root = root;
        this.input = input;
        this.onEditChange = onEditChange;
        this.onQuickSave = onQuickSave;
        this.layout = loadLayout();
        this.editing = false;
        this.pointers = new Map();
        /** The finger that holds the D-pad, from its first touch until it lifts, or null. */
        this.stick = null;
        this.portrait = matchMedia('(orientation: portrait)');
        this.controls = new Map();
        this.editBar = document.getElementById('touch-edit');
        this.sizeInput = document.getElementById('touch-size');

        for (const { id, label } of TOUCH_CONTROLS) {
            const control = document.createElement('div');
            control.className = `touch-control touch-control--${id.toLowerCase()}`;
            control.dataset.control = id;
            control.setAttribute('aria-hidden', 'true');
            if (id === 'DPAD') {
                for (const arm of ['up', 'right', 'down', 'left']) {
                    const span = document.createElement('span');
                    span.className = `dpad-arm dpad-arm--${arm}`;
                    control.append(span);
                }
                const knob = document.createElement('span');
                knob.className = 'dpad-knob';
                control.append(knob);
            } else if (id === 'FAST') {
                control.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 6l7 6-7 6zM13 6l7 6-7 6z"/></svg>';
            } else if (id === 'STATE') {
                control.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4.5L6 21z"/></svg>';
                control.hidden = true;
            } else {
                control.textContent = label;
            }
            this.controls.set(id, control);
            root.append(control);
        }
        this.restTimer = 0;
        /** Whether the game shows the overworld (or says nothing): only there does a touch wake the D-pad. */
        this.inWorld = true;
        this.restDpad();

        for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
            root.addEventListener(type, (event) => this.onPointer(event));
        }
        root.addEventListener('contextmenu', (event) => event.preventDefault());
        // A finger held on a control: Chrome on Android starts a long press (and vibrates for it)
        // unless the touch itself is cancelled; cancelling the pointer events is not enough. The
        // controls read pointer events, which still arrive.
        root.addEventListener('touchstart', (event) => {
            if (event.cancelable) {
                event.preventDefault();
            }
        }, { passive: false });
        this.portrait.addEventListener('change', () => this.place());
        addEventListener('resize', () => this.place());

        this.sizeInput.min = String(TOUCH_SIZES.min);
        this.sizeInput.max = String(TOUCH_SIZES.max);
        this.sizeInput.step = String(TOUCH_SIZES.step);
        this.sizeInput.addEventListener('input', () => {
            this.layout.size = clamp(Number(this.sizeInput.value), TOUCH_SIZES.min, TOUCH_SIZES.max);
            this.place();
        });
        document.getElementById('touch-reset').addEventListener('click', () => {
            this.layout = copyLayout(DEFAULT_LAYOUT);
            this.sizeInput.value = String(this.layout.size);
            this.place();
        });
        document.getElementById('touch-done').addEventListener('click', () => this.stopEditing());
        this.place();
    }

    get orientation() {
        return this.portrait.matches ? 'portrait' : 'landscape';
    }

    show(visible) {
        this.root.hidden = !visible;
        this.controls.get('FAST').hidden = !this.layout.fast;
        document.body.classList.toggle('has-touch-controls', visible);
        this.place();
    }

    get visible() {
        return controlsVisible(this.layout);
    }

    /** Whether the controls show when the player has not chosen: on phones and tablets. */
    get defaultVisible() {
        return isMobile();
    }

    /** Shows or hides the Quick Save button (Quick Save is off until the player turns it on). */
    setQuickSave(on) {
        this.controls.get('STATE').hidden = !on;
    }

    /** Whether the Fast Forward button shows with the other controls. */
    get fastVisible() {
        return this.layout.fast;
    }

    /**
     * Applies the settings' choices: whether the controls show, whether Fast Forward's button
     * does, and maybe the default layout.
     */
    apply({ visible, fast = this.layout.fast, restore }) {
        if (restore) {
            this.layout = copyLayout(DEFAULT_LAYOUT);
        }
        this.layout.visible = visible;
        this.layout.fast = restore ? DEFAULT_LAYOUT.fast : fast;
        saveLayout(this.layout);
        this.release();
        this.show(this.visible);
    }

    place() {
        this.root.style.setProperty('--touch-scale', String(this.layout.size));
        const spots = this.layout[this.orientation];
        for (const [id, control] of this.controls) {
            control.style.left = `${spots[id].x * 100}%`;
            control.style.top = `${spots[id].y * 100}%`;
        }
    }

    startEditing() {
        this.release();
        this.editing = true;
        this.sizeInput.value = String(this.layout.size);
        this.root.classList.add('touch--editing');
        this.editBar.hidden = false;
        this.onEditChange(true);
    }

    stopEditing() {
        this.editing = false;
        this.pointers.clear();
        this.root.classList.remove('touch--editing');
        this.editBar.hidden = true;
        saveLayout(this.layout);
        this.onEditChange(false);
    }

    /** Lets go of every held control. */
    release() {
        this.pointers.clear();
        this.dropStick();
        this.input.setTouch(0, false);
    }

    controlAt(x, y) {
        const element = document.elementFromPoint(x, y);
        return element instanceof Element ? element.closest('[data-control]') : null;
    }

    onPointer(event) {
        if (event.pointerType === 'mouse' && !this.editing) {
            return;
        }
        event.preventDefault();
        if (this.editing) {
            this.onEditPointer(event);
            return;
        }
        if (event.type === 'pointerdown' && this.controlAt(event.clientX, event.clientY)?.dataset.control === 'STATE') {
            this.onQuickSave();
            return;
        }
        if (this.stick?.pointerId === event.pointerId) {
            if (event.type === 'pointerup' || event.type === 'pointercancel') {
                this.dropStick();
            } else {
                this.moveStick(event.clientX, event.clientY);
            }
        } else if (event.type === 'pointerdown' && !this.stick
            && this.controlAt(event.clientX, event.clientY)?.dataset.control === 'DPAD') {
            this.grabStick(event);
        } else if (event.type === 'pointerup' || event.type === 'pointercancel') {
            this.pointers.delete(event.pointerId);
        } else if (event.type === 'pointerdown' || this.pointers.has(event.pointerId)) {
            this.pointers.set(event.pointerId, this.controlAt(event.clientX, event.clientY) ? event : null);
            if (event.type === 'pointerdown') {
                this.root.setPointerCapture?.(event.pointerId);
            }
        }
        this.update();
    }

    /** A finger lands on the D-pad: it holds it until it lifts, wherever it slides. */
    grabStick(event) {
        const box = this.controls.get('DPAD').getBoundingClientRect();
        const home = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        this.stick = { pointerId: event.pointerId, home, centre: home, radius: box.width / 2, x: home.x, y: home.y };
        this.root.setPointerCapture?.(event.pointerId);
        this.moveStick(event.clientX, event.clientY);
    }

    moveStick(x, y) {
        const stick = this.stick;
        const area = this.root.getBoundingClientRect();
        const centre = followCentre(stick.centre, x, y, stick.radius * DPAD_LEASH);
        // The D-pad follows the finger but stays on the screen.
        stick.centre = {
            x: clamp(centre.x, area.left, area.right),
            y: clamp(centre.y, area.top, area.bottom),
        };
        stick.x = x;
        stick.y = y;
        // On screen the D-pad leans only a little after the finger, so it never covers the buttons.
        const dpad = this.controls.get('DPAD');
        const driftX = stick.centre.x - stick.home.x;
        const driftY = stick.centre.y - stick.home.y;
        const lean = Math.min(1, (stick.radius * DPAD_SHOWN_DRIFT) / (Math.hypot(driftX, driftY) || 1));
        dpad.style.translate = `${driftX * lean}px ${driftY * lean}px`;
        const reach = stick.radius * DPAD_LEASH;
        const dx = x - stick.centre.x;
        const dy = y - stick.centre.y;
        const scale = Math.min(1, reach / (Math.hypot(dx, dy) || 1));
        dpad.style.setProperty('--knob-x', `${dx * scale}px`);
        dpad.style.setProperty('--knob-y', `${dy * scale}px`);
    }

    /** The D-pad's finger lifts: the D-pad goes back to its place. */
    dropStick() {
        this.stick = null;
        const dpad = this.controls.get('DPAD');
        dpad.style.translate = '';
        dpad.style.removeProperty('--knob-x');
        dpad.style.removeProperty('--knob-y');
    }

    /**
     * Follows the screen the game shows (scene.js): out of the overworld (a battle, the Start
     * menu) the D-pad stays faded, as it still works there but is not the way to play.
     * @param {number} scene
     */
    setScene(scene) {
        this.inWorld = scene === SCENE.WORLD;
        if (!this.inWorld) {
            clearTimeout(this.restTimer);
            this.controls.get('DPAD').classList.add('touch-control--rest');
        }
    }

    /** Fades the D-pad once it has gone DPAD_REST_MS without a finger. */
    restDpad() {
        clearTimeout(this.restTimer);
        this.restTimer = setTimeout(() => {
            this.controls.get('DPAD').classList.add('touch-control--rest');
        }, DPAD_REST_MS);
    }

    /** Works out the held buttons from where each finger is now. */
    update() {
        let mask = 0;
        let fast = false;
        if (this.stick) {
            const { x, y, centre, radius } = this.stick;
            mask |= dpadMask(x - centre.x, y - centre.y, radius);
        }
        for (const point of this.pointers.values()) {
            const control = point && this.controlAt(point.clientX, point.clientY);
            const id = control?.dataset.control;
            if (id === 'DPAD') {
                // Another finger slid onto the D-pad: only the finger that landed on it steers it.
            } else if (id === 'FAST') {
                fast = true;
            } else if (id && BIT[id]) {
                mask |= BIT[id];
            }
        }
        for (const [id, control] of this.controls) {
            const held = id === 'DPAD' ? this.stick !== null
                : id === 'FAST' ? fast : (mask & BIT[id]) !== 0;
            control.classList.toggle('touch-control--held', held);
        }
        const dpad = this.controls.get('DPAD');
        if (this.stick && this.inWorld) {
            clearTimeout(this.restTimer);
            dpad.classList.remove('touch-control--rest');
        } else if (!dpad.classList.contains('touch-control--rest')) {
            this.restDpad();
        }
        this.input.setTouch(mask, fast);
    }

    onEditPointer(event) {
        if (event.type === 'pointerdown') {
            const control = this.controlAt(event.clientX, event.clientY);
            if (!control) {
                return;
            }
            const box = control.getBoundingClientRect();
            this.pointers.set(event.pointerId, {
                id: control.dataset.control,
                grabX: event.clientX - (box.left + box.width / 2),
                grabY: event.clientY - (box.top + box.height / 2),
            });
            this.root.setPointerCapture?.(event.pointerId);
            return;
        }
        const drag = this.pointers.get(event.pointerId);
        if (!drag) {
            return;
        }
        if (event.type === 'pointermove') {
            const area = this.root.getBoundingClientRect();
            this.layout[this.orientation][drag.id] = {
                x: clamp((event.clientX - drag.grabX - area.left) / area.width, 0, 1),
                y: clamp((event.clientY - drag.grabY - area.top) / area.height, 0, 1),
            };
            this.place();
        } else {
            this.pointers.delete(event.pointerId);
        }
    }
}
