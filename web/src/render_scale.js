// The 3D Resolution setting of the HD-2D web build: the share of the screen's resolution the 3D
// scene is drawn at (web_deck.c, WebPlatform_SetRenderScale). Lower draws fewer pixels, which a
// phone's GPU needs, for a softer picture. Runs on the page's main thread. Original code (MIT).

// v2: the default went from Screen to 75%, and a v1 choice was mostly the old default kept by Done.
const SCALE_KEY = 'bravely-emerald.render-scale.v2';

/** The choices, in percent: 100 draws as many pixels as the screen shows. */
export const RENDER_SCALES = [100, 75, 50];
// Open areas at 60 frames a second are too much for many phones at the full screen resolution.
export const DEFAULT_RENDER_SCALE = 75;

export function loadRenderScale(storage = globalThis.localStorage) {
    const saved = Number(storage?.getItem(SCALE_KEY));
    return RENDER_SCALES.includes(saved) ? saved : DEFAULT_RENDER_SCALE;
}

export function saveRenderScale(scale, storage = globalThis.localStorage) {
    storage.setItem(SCALE_KEY, String(scale));
}

/** "Screen" for the full resolution, else "75%". */
export function renderScaleLabel(scale) {
    return scale === 100 ? 'Screen' : `${scale}%`;
}
