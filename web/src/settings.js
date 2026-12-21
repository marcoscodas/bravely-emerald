// The Controls sheet: lists the GBA buttons with the key or controller button each one uses and
// lets the player change them. Changes apply on Done and are dropped on Cancel.
// Runs on the page's main thread. Original code for the web build (MIT).

import { BUTTONS, DEFAULT_BINDINGS, keyLabel, padLabel, rebind, saveBindings } from './input.js';

export class ControlsSheet {
    /**
     * @param {object} options
     * @param {import('./input.js').Input} options.input
     * @param {(open: boolean) => void} options.onOpenChange
     * @param {() => Promise<void>} options.onRemoveFiles
     */
    constructor({ input, onOpenChange, onRemoveFiles }) {
        this.input = input;
        this.onOpenChange = onOpenChange;
        this.onRemoveFiles = onRemoveFiles;
        this.dialog = document.getElementById('settings');
        this.list = document.getElementById('bindings');
        this.note = document.getElementById('device-note');
        this.segments = [...this.dialog.querySelectorAll('[data-device]')];
        this.device = 'keyboard';
        this.draft = null;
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
            this.draft[this.device] = { ...DEFAULT_BINDINGS[this.device] };
            this.render();
        });
        document.getElementById('remove-files').addEventListener('click', async () => {
            if (confirm('Remove the game files from this browser? Your save stays. You will need the ROM again to play.')) {
                await this.onRemoveFiles();
            }
        });
        addEventListener('gamepadconnected', () => this.dialog.open && this.render());
        addEventListener('gamepaddisconnected', () => this.dialog.open && this.render());
    }

    get isOpen() {
        return this.dialog.open;
    }

    open() {
        if (this.dialog.open) {
            return;
        }
        this.draft = { keyboard: { ...this.input.bindings.keyboard }, gamepad: { ...this.input.bindings.gamepad } };
        this.device = this.input.pad() ? 'gamepad' : 'keyboard';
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
        const pad = this.input.pad();
        if (this.device === 'gamepad') {
            this.note.hidden = false;
            this.note.textContent = pad
                ? 'The left stick also moves.'
                : 'Connect a controller and press any of its buttons.';
        } else {
            this.note.hidden = true;
        }
        const map = this.draft[this.device];
        this.list.replaceChildren(...BUTTONS.map(({ id, name }) => {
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
