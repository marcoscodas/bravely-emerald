// The Settings sheet: the game speed, the key or controller button each GBA button and Fast
// Forward use, and on phones and tablets the on-screen controls' layout. Changes apply on Done and
// are dropped on Cancel.
// Runs on the page's main thread. Original code for the web build (MIT).

import {
    BINDABLE, DEFAULT_BINDINGS, FAST_SPEEDS, GAME_SPEEDS, keyLabel, padLabel, rebind, saveBindings,
    saveSpeeds, speedLabel,
} from './input.js';

export class ControlsSheet {
    /**
     * @param {object} options
     * @param {import('./input.js').Input} options.input
     * @param {(open: boolean) => void} options.onOpenChange
     * @param {() => Promise<void>} options.onRemoveFiles
     * @param {{game: number, fast: number}} options.speeds
     * @param {(speeds: {game: number, fast: number}) => void} options.onSpeeds
     * @param {import('./touch.js').TouchControls | null} options.touch
     */
    constructor({ input, onOpenChange, onRemoveFiles, speeds, onSpeeds, touch = null }) {
        this.input = input;
        this.onOpenChange = onOpenChange;
        this.onRemoveFiles = onRemoveFiles;
        this.speeds = { ...speeds };
        this.onSpeeds = onSpeeds;
        this.touch = touch;
        this.touchPane = document.getElementById('touch-pane');
        this.touchVisible = document.getElementById('touch-visible');
        this.editLayout = document.getElementById('edit-layout');
        this.speedRows = {
            game: this.speedSegments(document.getElementById('game-speed'), GAME_SPEEDS, 'game'),
            fast: this.speedSegments(document.getElementById('fast-speed'), FAST_SPEEDS, 'fast'),
        };
        this.dialog = document.getElementById('settings');
        this.list = document.getElementById('bindings');
        this.note = document.getElementById('device-note');
        this.segments = [...this.dialog.querySelectorAll('[data-device]')];
        this.device = 'keyboard';
        this.draft = null;
        this.speedDraft = null;
        this.touchDraft = null;
        const touchSegment = this.dialog.querySelector('[data-device="touch"]');
        touchSegment.hidden = !touch;
        this.listening = null;

        document.getElementById('settings-cancel').addEventListener('click', () => this.close(false));
        document.getElementById('settings-done').addEventListener('click', () => this.close(true));
        this.dialog.addEventListener('cancel', (event) => {
            event.preventDefault();
            this.close(false);
        });
        for (const segment of this.segments) {
            segment.addEventListener('click', () => this.showDevice(segment.dataset.device));
        }
        document.getElementById('restore').addEventListener('click', () => {
            this.stopListening();
            if (this.device === 'touch') {
                this.touchDraft = { visible: null, restore: true };
            } else {
                this.draft[this.device] = { ...DEFAULT_BINDINGS[this.device] };
            }
            this.render();
        });
        this.touchVisible.addEventListener('change', () => {
            this.touchDraft.visible = this.touchVisible.checked;
            this.render();
        });
        this.editLayout.addEventListener('click', () => {
            this.touchDraft.visible = true;
            this.close(true);
            this.touch?.startEditing();
        });
        document.getElementById('remove-files').addEventListener('click', async () => {
            if (confirm('Remove the game files from this browser? Your save stays. You will need the ROM again to play.')) {
                await this.onRemoveFiles();
            }
        });
        addEventListener('gamepadconnected', () => this.dialog.open && this.render());
        addEventListener('gamepaddisconnected', () => this.dialog.open && this.render());
    }

    /** Builds one segmented control of speeds; `key` is the speed it sets in the draft. */
    speedSegments(group, speeds, key) {
        const buttons = speeds.map((speed) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.speed = String(speed);
            button.textContent = speedLabel(speed);
            button.addEventListener('click', () => {
                this.speedDraft[key] = speed;
                this.render();
            });
            return button;
        });
        group.replaceChildren(...buttons);
        return buttons;
    }

    get isOpen() {
        return this.dialog.open;
    }

    open() {
        if (this.dialog.open) {
            return;
        }
        this.draft = { keyboard: { ...this.input.bindings.keyboard }, gamepad: { ...this.input.bindings.gamepad } };
        this.speedDraft = { ...this.speeds };
        this.touchDraft = { visible: this.touch?.visible ?? false, restore: false };
        this.device = this.input.pad() ? 'gamepad' : this.touch?.visible ? 'touch' : 'keyboard';
        this.render();
        this.onOpenChange(true);
        this.dialog.showModal();
    }

    stopListening() {
        this.listening = null;
        this.input.cancelCapture();
    }

    close(keep) {
        this.stopListening();
        if (keep) {
            this.input.bindings = this.draft;
            saveBindings(this.draft);
            this.speeds = { ...this.speedDraft };
            saveSpeeds(this.speeds);
            this.onSpeeds(this.speeds);
            if (this.touch) {
                const { visible, restore } = this.touchDraft;
                this.touch.apply({ visible: visible ?? this.touch.defaultVisible, restore });
            }
        }
        this.dialog.close();
        this.onOpenChange(false);
    }

    showDevice(device) {
        this.stopListening();
        this.device = device;
        this.render();
    }

    label(value) {
        return this.device === 'keyboard' ? keyLabel(value) : padLabel(value, this.input.pad()?.id);
    }

    render() {
        for (const segment of this.segments) {
            segment.setAttribute('aria-pressed', String(segment.dataset.device === this.device));
        }
        for (const [key, buttons] of Object.entries(this.speedRows)) {
            for (const button of buttons) {
                button.setAttribute('aria-pressed', String(Number(button.dataset.speed) === this.speedDraft[key]));
            }
        }
        const touch = this.device === 'touch';
        this.touchPane.hidden = !touch;
        this.list.hidden = touch;
        const pad = this.input.pad();
        if (touch) {
            const visible = this.touchDraft.visible ?? this.touch.defaultVisible;
            this.touchVisible.checked = visible;
            this.editLayout.hidden = !visible;
            this.note.hidden = !this.touchDraft.restore;
            this.note.textContent = 'The on-screen controls go back to their places when you tap Done.';
            return;
        }
        if (this.device === 'gamepad') {
            this.note.hidden = false;
            this.note.textContent = pad
                ? 'The left stick also moves.'
                : 'Connect a controller and press any of its buttons.';
        } else {
            this.note.hidden = true;
        }
        const map = this.draft[this.device];
        this.list.replaceChildren(...BINDABLE.map(({ id, name }) => {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'list-row';
            row.setAttribute('role', 'listitem');
            row.dataset.button = id;
            const title = document.createElement('span');
            title.textContent = name;
            const value = document.createElement('span');
            value.className = 'binding';
            const listening = this.listening === id;
            value.textContent = listening
                ? (this.device === 'keyboard' ? 'Press a key…' : 'Press a button…')
                : this.label(map[id]);
            value.classList.toggle('binding--listening', listening);
            row.setAttribute('aria-label', `${name}: ${value.textContent}`);
            row.append(title, value);
            row.addEventListener('click', () => this.listen(id));
            return row;
        }));
    }

    async listen(id) {
        const device = this.device;
        this.listening = id;
        this.render();
        this.list.querySelector(`[data-button="${id}"]`)?.focus();
        const value = await this.input.captureNext(device);
        if (this.listening !== id) {
            return;
        }
        this.listening = null;
        if (value !== null && this.draft) {
            this.draft[device] = rebind(this.draft[device], id, value);
        }
        if (this.dialog.open) {
            this.render();
            this.list.querySelector(`[data-button="${id}"]`)?.focus();
        }
    }
}
