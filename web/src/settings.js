// The Settings sheet: the game speed, the key or controller button each GBA button and Fast
// Forward use, on phones and tablets the on-screen controls' layout, the saved games, Quick Save
// and the higher-quality instruments. Settings apply on Done and are dropped on Cancel; downloads and imports happen at once.
// Runs on the page's main thread. Original code for the web build (MIT).

import { DEFAULT_RENDER_SCALE, RENDER_SCALES, renderScaleLabel } from './render_scale.js';
import {
    BINDABLE, DEFAULT_BINDINGS, FAST_SPEEDS, GAME_SPEEDS, keyLabel, padLabel, rebind, saveBindings,
    saveSpeeds, speedLabel,
} from './input.js';
import { formatDate } from './saves.js';

/** Whether shortcuts should be shown with Mac symbols. */
export function isApple(nav = globalThis.navigator) {
    return /Mac|iPhone|iPad/.test(nav?.platform || nav?.userAgent || '');
}

/** How the quick-save shortcuts read on this computer: Shift+Option+1 saves, Shift+1 loads. */
export function quickKeys(apple = isApple()) {
    return apple ? { save: '\u21e7\u2325', load: '\u21e7' } : { save: 'Shift+Alt+', load: 'Shift+' };
}

/**
 * One saved game or slot: its name and date, and buttons such as Download and Import.
 * @param {{name: string, detail: string, actions: {label: string, onClick: () => void, disabled?: boolean}[]}} row
 */
export function slotRow({ name, detail, actions }) {
    const row = document.createElement('div');
    row.className = 'list-row slot-row';
    row.setAttribute('role', 'listitem');
    const text = document.createElement('span');
    text.className = 'slot-text';
    const title = document.createElement('span');
    title.textContent = name;
    const date = document.createElement('span');
    date.className = 'slot-detail';
    date.textContent = detail;
    text.append(title, date);
    const buttons = document.createElement('span');
    buttons.className = 'slot-actions';
    for (const { label, onClick, disabled = false } of actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn--plain';
        button.textContent = label;
        button.disabled = disabled;
        button.setAttribute('aria-label', `${label} ${name}`);
        button.addEventListener('click', onClick);
        buttons.append(button);
    }
    row.append(text, buttons);
    return row;
}

const QUICK_WARNING = 'Quick Save lets you save and load at any moment, even in a battle. In a Nuzlocke run that '
    + 'undoes the rules: loading brings back a fainted Pokémon.\n\nTurn on Quick Save?';

export class ControlsSheet {
    /**
     * @param {object} options
     * @param {import('./input.js').Input} options.input
     * @param {(open: boolean) => void} options.onOpenChange
     * @param {() => Promise<void>} options.onRemoveFiles
     * @param {{game: number, fast: number}} options.speeds
     * @param {(speeds: {game: number, fast: number}) => void} options.onSpeeds
     * @param {import('./touch.js').TouchControls | null} options.touch
     * @param {object} [options.savedGames] the game's save files (main.js): available, list,
     *     download, check (a picked file, to its flash) and import
     * @param {object} [options.quickSave] the quick-save slots (main.js): enabled, setEnabled, list,
     *     download, import
     * @param {object} [options.music] the higher-quality instruments (main.js): size, stored,
     *     download, remove, restart
     * @param {object} [options.graphics] the 3D Resolution (main.js): available, scale, setScale
     */
    constructor({
        input, onOpenChange, onRemoveFiles, speeds, onSpeeds, touch = null, savedGames = null, quickSave = null,
        music = null, graphics = null,
    }) {
        this.music = music;
        this.graphics = graphics;
        this.graphicsGroup = document.getElementById('graphics-group');
        this.scaleDraft = graphics?.scale() ?? DEFAULT_RENDER_SCALE;
        this.scaleButtons = RENDER_SCALES.map((scale) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.scale = String(scale);
            button.textContent = renderScaleLabel(scale);
            button.addEventListener('click', () => {
                this.scaleDraft = scale;
                this.render();
            });
            return button;
        });
        document.getElementById('render-scale').replaceChildren(...this.scaleButtons);
        this.musicGroup = document.getElementById('music-group');
        this.musicRow = document.getElementById('music-row');
        this.musicNote = document.getElementById('music-note');
        this.musicNoteText = this.musicNote?.textContent ?? '';
        this.musicBusy = false;
        this.savedGames = savedGames;
        this.quickSave = quickSave;
        this.savesList = document.getElementById('saved-games');
        this.savesNote = document.getElementById('saves-note');
        this.savesNoteText = this.savesNote.textContent;
        this.saveImport = document.getElementById('save-import');
        this.quickEnabled = document.getElementById('quick-enabled');
        this.quickSlots = document.getElementById('quick-slots');
        this.quickNote = document.getElementById('quick-note');
        this.quickImport = document.getElementById('quick-import');
        this.quickDraft = false;
        this.importTarget = null;
        this.input = input;
        this.onOpenChange = onOpenChange;
        this.onRemoveFiles = onRemoveFiles;
        this.speeds = { ...speeds };
        this.onSpeeds = onSpeeds;
        this.touch = touch;
        this.touchPane = document.getElementById('touch-pane');
        this.touchVisible = document.getElementById('touch-visible');
        this.touchFast = document.getElementById('touch-fast');
        this.touchFastRow = document.getElementById('touch-fast-row');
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
                this.touchDraft = { visible: null, fast: true, restore: true };
            } else {
                this.draft[this.device] = { ...DEFAULT_BINDINGS[this.device] };
            }
            this.render();
        });
        this.touchVisible.addEventListener('change', () => {
            this.touchDraft.visible = this.touchVisible.checked;
            this.render();
        });
        this.touchFast.addEventListener('change', () => {
            this.touchDraft.fast = this.touchFast.checked;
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
        this.quickEnabled.addEventListener('change', () => {
            if (this.quickEnabled.checked && !confirm(QUICK_WARNING)) {
                this.quickEnabled.checked = false;
            }
            this.quickDraft = this.quickEnabled.checked;
            this.renderQuick();
        });
        this.saveImport.addEventListener('change', () => this.takeImport(this.saveImport, 'saves'));
        this.quickImport.addEventListener('change', () => this.takeImport(this.quickImport, 'quick'));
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
        this.scaleDraft = this.graphics?.scale() ?? DEFAULT_RENDER_SCALE;
        this.graphicsGroup.hidden = !this.graphics?.available();
        this.touchDraft = { visible: this.touch?.visible ?? false, fast: this.touch?.fastVisible ?? true, restore: false };
        this.device = this.input.pad() ? 'gamepad' : this.touch?.visible ? 'touch' : 'keyboard';
        this.quickDraft = this.quickSave?.enabled() ?? false;
        this.render();
        this.renderSaves();
        this.renderQuick();
        this.renderMusic();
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
            if (this.graphics?.available()) {
                this.graphics.setScale(this.scaleDraft);
            }
            if (this.touch) {
                const { visible, fast, restore } = this.touchDraft;
                this.touch.apply({ visible: visible ?? this.touch.defaultVisible, fast, restore });
            }
            this.quickSave?.setEnabled(this.quickDraft);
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
        for (const button of this.scaleButtons) {
            button.setAttribute('aria-pressed', String(Number(button.dataset.scale) === this.scaleDraft));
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
            this.touchFast.checked = this.touchDraft.fast;
            this.touchFastRow.hidden = !visible;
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

    /** Shows a message under a group, or its usual text again when `message` is null. */
    groupNote(element, message, usual = '') {
        element.textContent = message ?? usual;
        element.dataset.state = message ? 'error' : '';
    }

    renderMusic(progress = null) {
        if (!this.musicGroup) {
            return;
        }
        this.musicGroup.hidden = !this.music;
        if (!this.music) {
            return;
        }
        const stored = this.music.stored();
        const size = `${(this.music.size / 1e6).toFixed(1)} MB`;
        this.musicRow.replaceChildren(slotRow({
            name: 'Higher-Quality Instruments',
            detail: progress ?? (stored ? 'Downloaded' : `${size} from GitHub`),
            actions: [stored
                ? { label: 'Remove', disabled: this.musicBusy, onClick: () => this.musicAction('remove') }
                : { label: 'Download', disabled: this.musicBusy, onClick: () => this.musicAction('download') }],
        }));
    }

    async musicAction(kind) {
        this.musicBusy = true;
        this.groupNote(this.musicNote, null, this.musicNoteText);
        try {
            if (kind === 'download') {
                await this.music.download((done, total) => this.renderMusic(
                    `Downloading… ${Math.floor((100 * done) / Math.max(total, 1))}%`));
            } else {
                await this.music.remove();
            }
        } catch (error) {
            this.musicBusy = false;
            this.renderMusic();
            this.groupNote(this.musicNote, error.message);
            return;
        }
        this.musicBusy = false;
        this.renderMusic();
        const change = kind === 'download' ? 'play the new instruments' : 'go back to your ROM’s instruments';
        if (confirm(`The game restarts to ${change}. Progress since your last save is lost.\n\nRestart now?`)) {
            this.music.restart();
        } else {
            this.groupNote(this.musicNote, null, 'The change applies the next time the game starts.');
        }
    }

    async renderSaves() {
        this.groupNote(this.savesNote, null, this.savesNoteText);
        if (!this.savedGames?.available()) {
            this.savesList.replaceChildren();
            this.savesList.hidden = true;
            this.groupNote(this.savesNote, null, 'Your saved games show here once the game is running.');
            return;
        }
        this.savesList.hidden = false;
        this.savesList.replaceChildren(...this.savedGames.list().map((save) => slotRow({
            name: save.label,
            detail: formatDate(save.savedAt),
            actions: [
                { label: 'Download', disabled: !save.savedAt, onClick: () => this.savedGames.download(save) },
                { label: 'Import', onClick: () => this.pickImport(this.saveImport, 'saves', save) },
            ],
        })));
    }

    async renderQuick() {
        if (!this.quickSave) {
            return;
        }
        const on = this.quickDraft;
        this.quickEnabled.checked = on;
        this.quickSlots.hidden = !on;
        const keys = quickKeys();
        this.groupNote(this.quickNote, null, on
            ? `${keys.save}1, 2 or 3 saves to that slot and ${keys.load}1, 2 or 3 loads it.${
                this.touch ? ' On the touch screen, the bookmark button opens the slots.' : ''}`
            : 'Off by default. In a Nuzlocke run, loading a quick save brings back a fainted Pokémon.');
        if (!on) {
            return;
        }
        const slots = await this.quickSave.list();
        this.quickSlots.replaceChildren(...[1, 2, 3].map((n) => {
            const record = slots.get(n);
            return slotRow({
                name: `Slot ${n}`,
                detail: `${formatDate(record?.savedAt)} \u00b7 ${keys.save}${n} save, ${keys.load}${n} load`,
                actions: [
                    { label: 'Download', disabled: !record, onClick: () => this.quickSave.download(n) },
                    { label: 'Import', onClick: () => this.pickImport(this.quickImport, 'quick', n) },
                ],
            });
        }));
    }

    pickImport(fileInput, kind, target) {
        this.importTarget = { kind, target };
        fileInput.value = '';
        fileInput.click();
    }

    async takeImport(fileInput, kind) {
        const file = fileInput.files?.[0];
        const target = this.importTarget;
        fileInput.value = '';
        this.importTarget = null;
        if (!file || target?.kind !== kind) {
            return;
        }
        try {
            if (kind === 'saves') {
                const flash = await this.savedGames.check(file);
                if (confirm(`Replace ${target.target.label} with ${file.name}? The game restarts to load it.`)) {
                    await this.savedGames.import(target.target, flash);
                }
            } else {
                const filled = (await this.quickSave.list()).has(target.target);
                if (!filled || confirm(`Replace quick-save Slot ${target.target} with ${file.name}?`)) {
                    await this.quickSave.import(target.target, file);
                    await this.renderQuick();
                }
            }
        } catch (error) {
            this.groupNote(kind === 'saves' ? this.savesNote : this.quickNote, error.message);
        }
    }
}
