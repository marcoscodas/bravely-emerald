// The screen the game shows, as the HD-2D engine reports it through Module.onScene
// (src/platform/web/web_deck.c, WebScene_Service). The 2D build never reports one.
// Original code for the web build (MIT).

export const SCENE = Object.freeze({ WORLD: 0, BATTLE: 1, MENU: 2, OTHER: 3, DIALOG: 4 });
