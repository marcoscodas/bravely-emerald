// Player input of the web build: maps keyboard keys and controller buttons to the GBA's ten buttons
// and to Fast Forward, keeps the player's mapping and speeds in localStorage and feeds the held
// buttons to the engine. The on-screen buttons (touch.js) add theirs through setTouch().
// Keys are named by KeyboardEvent.code and controller buttons by the Gamepad API's standard
// mapping indices. Runs on the page's main thread. Original code for the web build (MIT).

/** The GBA buttons, in the order the settings list shows them, with their KEYINPUT bit. */
export const BUTTONS = [
    { id: 'A', name: 'A', bit: 1 },
    { id: 'B', name: 'B', bit: 2 },
    { id: 'L', name: 'L', bit: 512 },
    { id: 'R', name: 'R', bit: 256 },
    { id: 'START', name: 'Start', bit: 8 },
    { id: 'SELECT', name: 'Select', bit: 4 },
    { id: 'UP', name: 'Up', bit: 64 },
    { id: 'DOWN', name: 'Down', bit: 128 },
    { id: 'LEFT', name: 'Left', bit: 32 },
    { id: 'RIGHT', name: 'Right', bit: 16 },
];

/** Inputs that are not GBA buttons, listed after them. Fast Forward runs the game faster while held. */
export const ACTIONS = [{ id: 'FAST', name: 'Fast Forward' }];

/** Everything the player can bind, in the order the settings list shows it. */
export const BINDABLE = [...BUTTONS, ...ACTIONS];

const BIT = Object.fromEntries(BUTTONS.map((b) => [b.id, b.bit]));

export const DEFAULT_BINDINGS = Object.freeze({
    keyboard: Object.freeze({
        A: 'KeyZ', B: 'KeyX', L: 'KeyA', R: 'KeyS', START: 'Enter', SELECT: 'Backspace',
        UP: 'ArrowUp', DOWN: 'ArrowDown', LEFT: 'ArrowLeft', RIGHT: 'ArrowRight', FAST: 'Space',
    }),
    gamepad: Object.freeze({
        A: 0, B: 1, L: 4, R: 5, START: 9, SELECT: 8, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, FAST: 7,
    }),
});

const STORAGE_KEY = 'bravely-emerald.bindings.v1';
const SPEED_KEY = 'bravely-emerald.speed.v1';

/** The game speeds offered, as multiples of the GBA's 60 frames a second. */
// Fast Forward's choices and its 3x default follow EmulatorJS's "Fast Forward Ratio".
export const GAME_SPEEDS = [0.5, 1, 1.5, 2, 3];
export const FAST_SPEEDS = [1.5, 2, 3, 4, 6, 8];
export const DEFAULT_SPEEDS = Object.freeze({ game: 1, fast: 3 });

/** Reads the saved speeds: `game` all the time, `fast` while Fast Forward is held. */
export function loadSpeeds(storage = globalThis.localStorage) {
    let saved = null;
    try {
        saved = JSON.parse(storage?.getItem(SPEED_KEY) ?? 'null');
    } catch {
        saved = null;
    }
    return {
        game: GAME_SPEEDS.includes(saved?.game) ? saved.game : DEFAULT_SPEEDS.game,
        fast: FAST_SPEEDS.includes(saved?.fast) ? saved.fast : DEFAULT_SPEEDS.fast,
    };
}

export function saveSpeeds(speeds, storage = globalThis.localStorage) {
    storage.setItem(SPEED_KEY, JSON.stringify(speeds));
}

/** The speed the game runs at now. */
export function currentSpeed(speeds, fastHeld) {
    return fastHeld ? Math.max(speeds.fast, speeds.game) : speeds.game;
}

/** "1.5×" */
export function speedLabel(speed) {
    return `${speed}\u00d7`;
}
const STICK_THRESHOLD = 0.5;

/** Keys that never reach the game: Escape opens the controls, Tab moves focus. */
export const RESERVED_KEYS = new Set(['Escape', 'Tab']);

function copyBindings(source) {
    return { keyboard: { ...source.keyboard }, gamepad: { ...source.gamepad } };
}

/**
 * Reads the saved mapping, filling any button it lacks with the default.
 * @param {Storage} storage
 */
export function loadBindings(storage = globalThis.localStorage) {
    const bindings = copyBindings(DEFAULT_BINDINGS);
    let saved = null;
    try {
        saved = JSON.parse(storage?.getItem(STORAGE_KEY) ?? 'null');
    } catch {
        saved = null;
    }
    for (const { id } of BINDABLE) {
        if (typeof saved?.keyboard?.[id] === 'string' && !RESERVED_KEYS.has(saved.keyboard[id])) {
            bindings.keyboard[id] = saved.keyboard[id];
        }
        if (Number.isInteger(saved?.gamepad?.[id])) {
            bindings.gamepad[id] = saved.gamepad[id];
        }
    }
    return bindings;
}

export function saveBindings(bindings, storage = globalThis.localStorage) {
    storage.setItem(STORAGE_KEY, JSON.stringify(bindings));
}

/**
 * Returns a copy of one device's mapping with `button` set to `value`. A button that already had
 * `value` takes the old value of `button`, so no input ever drives two buttons.
 */
export function rebind(map, button, value) {
    const next = { ...map };
    const previous = next[button];
    for (const id of Object.keys(next)) {
        if (id !== button && next[id] === value) {
            next[id] = previous;
        }
    }
    next[button] = value;
    return next;
}

/** @param {Set<string>} held KeyboardEvent.code values held down */
export function maskFromKeys(held, keyboardMap) {
    let mask = 0;
    for (const [id, code] of Object.entries(keyboardMap)) {
        if (BIT[id] && held.has(code)) {
            mask |= BIT[id];
        }
    }
    return mask;
}

/** @param {{buttons: {pressed: boolean}[], axes: number[]}} pad */
export function maskFromPad(pad, gamepadMap) {
    let mask = 0;
    for (const [id, index] of Object.entries(gamepadMap)) {
        if (BIT[id] && pad.buttons[index]?.pressed) {
            mask |= BIT[id];
        }
    }
    const [x = 0, y = 0] = pad.axes;
    if (x <= -STICK_THRESHOLD) mask |= BIT.LEFT;
    if (x >= STICK_THRESHOLD) mask |= BIT.RIGHT;
    if (y <= -STICK_THRESHOLD) mask |= BIT.UP;
    if (y >= STICK_THRESHOLD) mask |= BIT.DOWN;
    return mask;
}

const KEY_NAMES = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: 'Return', Backspace: 'Delete',
    Space: 'Space', ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', ControlLeft: 'Left Control',
    ControlRight: 'Right Control', AltLeft: 'Left Option', AltRight: 'Right Option', MetaLeft: 'Left Command',
    MetaRight: 'Right Command', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
    Backslash: '\\', BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`',
};

/** A short name for a KeyboardEvent.code, as printed on a US keyboard. */
export function keyLabel(code) {
    if (KEY_NAMES[code]) return KEY_NAMES[code];
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit\d$/.test(code)) return code.slice(5);
    if (/^Numpad/.test(code)) return `Keypad ${code.slice(6)}`;
    return code;
}

const XBOX = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'Left Stick', 'Right Stick',
    'D-pad Up', 'D-pad Down', 'D-pad Left', 'D-pad Right', 'Guide'];
const PLAYSTATION = ['Cross', 'Circle', 'Square', 'Triangle', 'L1', 'R1', 'L2', 'R2', 'Create', 'Options',
    'L3', 'R3', 'D-pad Up', 'D-pad Down', 'D-pad Left', 'D-pad Right', 'PS'];

/** Whether a Gamepad.id names a Sony controller (USB vendor 054c). */
export function isPlayStation(padId = '') {
    return /054c|playstation|dualsense|dualshock/i.test(padId);
}

/** The name the connected controller prints on a standard-mapping button. */
export function padLabel(index, padId) {
    const names = isPlayStation(padId) ? PLAYSTATION : XBOX;
    return names[index] ?? `Button ${index + 1}`;
}

/** Whether the Fast Forward key or controller button is held. */
export function fastHeld(held, pad, bindings) {
    return held.has(bindings.keyboard.FAST) || Boolean(pad?.buttons[bindings.gamepad.FAST]?.pressed);
}

/**
 * Reads the keyboard and controllers once a frame and calls `onMask` when the held set changes
 * and `onFast` when Fast Forward is pressed or let go.
 * While `capture` is set, the next key or controller button goes to it instead of the game.
 */
export class Input {
    constructor({ onMask, onFast = () => {}, bindings = loadBindings() }) {
        this.onMask = onMask;
        this.onFast = onFast;
        this.fast = false;
        this.touch = { mask: 0, fast: false };
        this.bindings = bindings;
        this.held = new Set();
        this.mask = -1;
        this.capture = null;
        this.padWasPressed = new Set();
        this.frame = 0;
        this.onKeyDown = this.onKeyDown.bind(this);
        this.onKeyUp = this.onKeyUp.bind(this);
        this.onBlur = () => this.held.clear();
        this.tick = this.tick.bind(this);
    }

    start() {
        addEventListener('keydown', this.onKeyDown);
        addEventListener('keyup', this.onKeyUp);
        addEventListener('blur', this.onBlur);
        this.frame = requestAnimationFrame(this.tick);
    }

    /** The controller in use: the first connected one. */
    /** The buttons held on the screen (touch.js). */
    setTouch(mask, fast) {
        this.touch = { mask, fast };
    }

    pad() {
        return [...(navigator.getGamepads?.() ?? [])].find((p) => p?.connected) ?? null;
    }

    isBound(code) {
        return Object.values(this.bindings.keyboard).includes(code);
    }

    onKeyDown(event) {
        if (this.capture?.device === 'keyboard') {
            event.preventDefault();
            event.stopPropagation();
            const take = this.capture;
            this.capture = null;
            take.resolve(event.code === 'Escape' ? null : event.code);
            return;
        }
        if (event.metaKey || event.ctrlKey || RESERVED_KEYS.has(event.code) || !this.isBound(event.code)) {
            return;
        }
        if (event.target instanceof Element && event.target.closest('dialog, input')) {
            return;
        }
        event.preventDefault();
        this.held.add(event.code);
    }

    onKeyUp(event) {
        this.held.delete(event.code);
    }

    /**
     * Waits for the next key (`device` 'keyboard') or controller button ('gamepad').
     * Resolves to the code or index, or to null when cancelled.
     */
    captureNext(device) {
        this.cancelCapture();
        this.held.clear();
        return new Promise((resolve) => {
            this.capture = { device, resolve };
        });
    }

    cancelCapture() {
        const take = this.capture;
        this.capture = null;
        take?.resolve(null);
    }

    tick() {
        this.frame = requestAnimationFrame(this.tick);
        const pad = this.pad();
        const pressed = new Set();
        pad?.buttons.forEach((button, index) => button.pressed && pressed.add(index));
        if (this.capture?.device === 'gamepad') {
            const fresh = [...pressed].find((index) => !this.padWasPressed.has(index));
            if (fresh !== undefined) {
                const take = this.capture;
                this.capture = null;
                take.resolve(fresh);
            }
        }
        this.padWasPressed = pressed;
        let mask = 0;
        let fast = false;
        if (!this.capture) {
            const standard = pad?.mapping === 'standard' ? pad : null;
            mask = maskFromKeys(this.held, this.bindings.keyboard) | this.touch.mask;
            if (standard) {
                mask |= maskFromPad(standard, this.bindings.gamepad);
            }
            fast = this.touch.fast || fastHeld(this.held, standard, this.bindings);
        }
        if (mask !== this.mask) {
            this.mask = mask;
            this.onMask(mask);
        }
        if (fast !== this.fast) {
            this.fast = fast;
            this.onFast(fast);
        }
    }
}
