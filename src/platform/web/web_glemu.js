// Calls the Deck's renderer makes that Emscripten's GL emulation (-sLEGACY_GL_EMULATION) leaves
// out, written the way the emulation writes their neighbours. Original code for the web build (MIT).

addToLibrary({
  // Immediate mode: the HD-2D title (deck_title.c) carries a third value in each texture
  // coordinate. The emulation has glTexCoord2f and glNormal3f; this is the first with three parts.
  // Numbers, not the emulation's internal names (a user library may not name them): 3 is its
  // GL_IMMEDIATE_TEXTURE0 (texture unit 0), 0x1406 is GL_FLOAT.
  glTexCoord3f__deps: ['$GLImmediate'],
  glTexCoord3f: (u, v, w) => {
    GLImmediate.vertexData[GLImmediate.vertexCounter++] = u;
    GLImmediate.vertexData[GLImmediate.vertexCounter++] = v;
    GLImmediate.vertexData[GLImmediate.vertexCounter++] = w;
    GLImmediate.addRendererComponent(3, 3, 0x1406);
  },
});
