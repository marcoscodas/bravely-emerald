// Chooses how the browser scales the game's canvas to the screen's own pixels. Pixelated scaling
// copies each canvas pixel to a block of screen pixels: at a whole ratio (1, 2, 3) every block is
// the same size, but at a ratio such as 2.625 (a common phone) some rows get 2 screen pixels and
// others 3, which shows as horizontal and vertical lines across fine textures. Then the browser's
// smooth scaling is used instead.
// Runs on the page's main thread. Original code for the web build (MIT).

/** How far from a whole number the ratio may be and still count as whole. */
const WHOLE_SLACK = 0.02;

/**
 * @param {number} cssWidth the canvas's width on the page, in CSS pixels
 * @param {number} bufferWidth the canvas's drawing buffer width (canvas.width)
 * @param {number} pixelRatio window.devicePixelRatio
 * @returns {'pixelated' | 'auto'} the image-rendering value
 */
export function canvasRendering(cssWidth, bufferWidth, pixelRatio) {
    if (!(cssWidth > 0 && bufferWidth > 0 && pixelRatio > 0))
        return 'pixelated';
    const ratio = cssWidth * pixelRatio / bufferWidth;
    return Math.abs(ratio - Math.round(ratio)) <= WHOLE_SLACK && ratio >= 1 - WHOLE_SLACK ? 'pixelated' : 'auto';
}

/**
 * Keeps the canvas's image-rendering in step with its size, the buffer's size and the zoom.
 * @param {HTMLCanvasElement} canvas
 * @param {Window} [win]
 */
export function bindCanvasScaling(canvas, win = globalThis.window) {
    const update = () => {
        const rendering = canvasRendering(canvas.getBoundingClientRect().width, canvas.width, win.devicePixelRatio);
        if (canvas.style.imageRendering !== rendering)
            canvas.style.imageRendering = rendering;
    };
    new ResizeObserver(update).observe(canvas);
    new MutationObserver(update).observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });
    win.addEventListener('resize', update);
    update();
}
