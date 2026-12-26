// The quick-save slots on a touch screen: the Quick Save button (touch.js) opens this small sheet,
// one row per slot with its date, Save and Load. The game waits while it is open.
// Runs on the page's main thread. Original code for the web build (MIT).

import { formatDate } from './saves.js';
import { slotRow } from './settings.js';

export class QuickMenu {
    /**
     * @param {object} options
     * @param {() => Promise<Map<number, {savedAt: number}>>} options.list the filled slots
     * @param {(kind: 'save' | 'load', slot: number) => void} options.onAction runs after the sheet closes
     * @param {(open: boolean) => void} options.onOpenChange
     */
    constructor({ list, onAction, onOpenChange }) {
        this.list = list;
        this.onAction = onAction;
        this.onOpenChange = onOpenChange;
        this.dialog = document.getElementById('quick-menu');
        this.rows = document.getElementById('quick-menu-slots');
        document.getElementById('quick-menu-close').addEventListener('click', () => this.close());
        this.dialog.addEventListener('cancel', (event) => {
            event.preventDefault();
            this.close();
        });
    }

    get isOpen() {
        return this.dialog.open;
    }

    async open() {
        if (this.dialog.open) {
            return;
        }
        const slots = await this.list();
        this.rows.replaceChildren(...[1, 2, 3].map((n) => slotRow({
            name: `Slot ${n}`,
            detail: formatDate(slots.get(n)?.savedAt),
            actions: [
                { label: 'Save', onClick: () => this.pick('save', n) },
                { label: 'Load', disabled: !slots.has(n), onClick: () => this.pick('load', n) },
            ],
        })));
        this.onOpenChange(true);
        this.dialog.showModal();
    }

    close() {
        if (!this.dialog.open) {
            return;
        }
        this.dialog.close();
        this.onOpenChange(false);
    }

    pick(kind, slot) {
        this.close();
        this.onAction(kind, slot);
    }
}
