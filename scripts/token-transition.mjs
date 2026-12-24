// Foundry stores a token's top-left corner in whole scene pixels. Measure each
// footprint with the scene's own grid rules (including hex shape offsets).
export function centeredResize(document, changes) {
  const {width = document.width, height = document.height, shape = document.shape} = changes;
  if (width === document.width && height === document.height && shape === document.shape) return null;
  const before = document.getCenterPoint({x: 0, y: 0});
  const after = document.getCenterPoint({x: 0, y: 0, width, height, shape});
  // Round the displacement symmetrically so a half-pixel tie reverses cleanly.
  const pixels = delta => Math.sign(delta) * Math.round(Math.abs(delta));
  return {
    x: document.x + pixels(before.x - after.x),
    y: document.y + pixels(before.y - after.y)
  };
}

function read(object, path) {
  if ( Object.hasOwn(object, path) ) return object[path];
  return path.split(".").reduce((value, key) => value?.[key], object);
}

export function configureTokenTransition(document, changes, options) {
  const appearanceChanged = [
    "actorId", "width", "height", "texture.src", "texture.scaleX", "texture.scaleY",
    "ring.enabled", "ring.subject.texture", "ring.subject.scale"
  ].some(path => read(changes, path) !== undefined);
  if (!appearanceChanged) return false;
  // A zero-duration animation can still prepare a texture transition filter.
  // Skip it entirely. The update hook draws the two portraits at their own sizes.
  options.animate = false;
  (options.ctfxCrossfades ??= {})[document.id] = true;
  return true;
}
