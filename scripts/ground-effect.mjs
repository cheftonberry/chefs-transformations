// Optional floor videos share the foreground media clock, but render in world
// space between tiles and tokens at the transforming token's elevation.
export function createGroundEffect(preset, {PIXI = globalThis.PIXI, document = globalThis.document} = {}) {
  if (!preset.groundSrc && !preset.groundIntroSrc) return null;
  const media = new Map();
  let destroyed = false;
  function get(src) {
    if (!src) return null;
    if (media.has(src)) return media.get(src);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = src;
    // Do not let PIXI independently start or loop the slave video.
    const texture = PIXI.Texture.from(video, {resourceOptions: {autoPlay: false}});
    const sprite = new PIXI.Sprite(texture);
    sprite.anchor.set(.5);
    sprite.eventMode = "none";
    sprite.blendMode = preset.groundBlend === "normal" ? PIXI.BLEND_MODES.NORMAL : PIXI.BLEND_MODES.SCREEN;
    sprite.visible = false;
    const entry = {video, texture, sprite, pending: false, failed: false};
    video.addEventListener("error", () => { entry.failed = true; sprite.visible = false; });
    media.set(src, entry);
    return entry;
  }
  get(preset.groundSrc);
  get(preset.groundIntroSrc);
  return {
    update({token, clock, intro, size, opacity}) {
      if (destroyed) return;
      const active = get(intro ? preset.groundIntroSrc : preset.groundSrc);
      for (const entry of media.values()) if (entry !== active) {
        entry.sprite.visible = false;
        entry.video.pause();
      }
      if (!active || active.failed) return;
      const {video, sprite} = active;
      const parent = token.mesh?.parent;
      if (!parent || parent.destroyed || sprite.destroyed) return;
      if (sprite.parent !== parent) parent.addChild(sprite);
      const elevation = Number(token.mesh?.elevation ?? token.document?.elevation) || 0;
      if (sprite.elevation !== elevation) {
        sprite.elevation = elevation;
        parent.sortDirty = true;
      }
      sprite.sortLayer = 600;
      sprite.sort = 0;
      sprite.zIndex = 0;
      // Match the token mesh's canvas parent rather than screen coordinates.
      sprite.position.set(token.center.x, token.center.y);
      sprite.width = sprite.height = size * (Number(preset.groundScale) || Number(preset.scale) || 1);
      sprite.alpha = opacity;
      sprite.visible = token.isVisible !== false && !token.destroyed && video.readyState >= 2;
      if (video.readyState >= 1 && Number.isFinite(clock?.currentTime)) {
        const end = Number.isFinite(video.duration) ? Math.max(0, video.duration - .001) : Infinity;
        const target = Math.min(clock.currentTime, end);
        if (Math.abs(video.currentTime - target) > .10) video.currentTime = target;
      }
      if (!clock || clock.paused || clock.ended) video.pause();
      else if (video.paused && !active.pending) {
        active.pending = true;
        Promise.resolve(video.play()).catch(() => {}).finally(() => { active.pending = false; });
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const {video, sprite, texture} of media.values()) {
        video.pause();
        sprite.parent?.removeChild(sprite);
        if (!sprite.destroyed) sprite.destroy();
        texture.destroy(true);
        video.removeAttribute("src");
        video.load();
      }
      media.clear();
    }
  };
}
