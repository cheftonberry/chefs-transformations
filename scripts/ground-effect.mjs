// Hold the last uploaded frame across the handoff and loop seeks.
// PIXI's VideoResource can recurse if play starts before dimensions exist.
export function createGroundEffect(preset, {PIXI = globalThis.PIXI, document = globalThis.document} = {}) {
  if (!preset.groundSrc && !preset.groundIntroSrc) return null;
  const media = new Map();
  let sprite, destroyed = false;
  function get(src) {
    if (!src) return null;
    if (media.has(src)) return media.get(src);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.loop = src === preset.groundSrc && !preset.loopStart;
    const entry = {video, pending:false, failed:false, frame:-1, texture:null, nextSeek:0};
    // Presentation timestamps and currentTime can advance on different
    // ticks. Invalidate the texture as soon as the decoder presents a frame.
    const presented = () => {
      if (destroyed || entry.failed) return;
      entry.lastPresentation = performance.now();
      if (entry.texture && video.readyState >= 2 && !video.seeking) {
        entry.texture.baseTexture.update();
      }
      entry.callback = video.requestVideoFrameCallback(presented);
    };
    if (video.requestVideoFrameCallback) entry.callback = video.requestVideoFrameCallback(presented);
    video.addEventListener("error", () => { entry.failed = true; }, {once:true});
    video.src = src;
    media.set(src, entry);
    return entry;
  }
  get(preset.groundSrc);
  get(preset.groundIntroSrc);
  function paint(entry) {
    const video = entry.video;
    if (video.readyState < 2 || video.seeking || !video.videoWidth || !video.videoHeight) return;
    // Fall back to polling only on engines that omit or throttle callbacks.
    // Do not quantize to 30 FPS: an early poll can otherwise repeat the
    // previous picture and skip the actual frame between two clock ticks.
    if (entry.texture && (performance.now() - entry.lastPresentation < 100 ||
        entry.frame === video.currentTime)) return;
    entry.frame = video.currentTime;
    if (!entry.texture) {
      // Let the browser handle loading and playback. Creating a PIXI resource
      // only after decoding avoids the early play/canplay recursion.
      entry.texture = PIXI.Texture.from(video, {resourceOptions:{autoLoad:false, autoPlay:false}});
      entry.texture.baseTexture.resource.autoUpdate = false;
    }
    entry.texture.baseTexture.update();
    if (sprite) {
      if (sprite.texture !== entry.texture) sprite.texture = entry.texture;
    } else {
      sprite = new PIXI.Sprite(entry.texture);
      sprite.anchor.set(.5);
      sprite.eventMode = "none";
      sprite.blendMode = preset.groundBlend === "normal" ? PIXI.BLEND_MODES.NORMAL : PIXI.BLEND_MODES.SCREEN;
      sprite.sortLayer = 600;
      sprite.sort = 0;
      sprite.zIndex = 0;
    }
  }
  return {
    update({token, clock, intro, size, opacity}) {
      if (destroyed) return;
      const active = get(intro ? preset.groundIntroSrc : preset.groundSrc);
      for (const entry of media.values()) {
        if (entry !== active && !entry.video.paused) entry.video.pause();
      }
      if (active && !active.failed) {
        const {video} = active;
        if (video.readyState >= 2 && !video.seeking && !clock?.seeking && Number.isFinite(clock?.currentTime)) {
          const end = video.duration;
          const target = Math.min(clock.currentTime, Number.isFinite(end) ? Math.max(0, end - .001) : Infinity);
          let drift = target - video.currentTime;
          // Compare phase across the wrap and steer small offsets instead of
          // repeatedly seeking through a long VP9 keyframe interval.
          if (video.loop && end > 0 && Number.isFinite(end)) drift -= Math.round(drift/end)*end;
          const now = performance.now();
          if (Math.abs(drift) > .35 && !clock.ended && now >= active.nextSeek && !video.paused) {
            video.currentTime = target;
            active.nextSeek = now + 1000;
          } else {
            // Give ordinary decoder jitter a dead band. Avoid continually
            // switching rates when the two media clocks straddle a frame.
            const rate = Math.abs(drift) > .08 ? (drift > 0 ? 1.04 : .96)
              : Math.abs(drift) < .03 ? 1 : video.playbackRate;
            if (video.playbackRate !== rate) video.playbackRate = rate;
            paint(active);
          }
        }
        if (!clock || clock.paused || clock.ended) {
          if (!video.paused) video.pause();
        } else if (video.paused && !active.pending && !video.ended) {
          active.pending = true;
          Promise.resolve(video.play()).catch(() => {}).finally(() => { active.pending = false; });
        }
      }
      if (!sprite || sprite.destroyed) return;
      const parent = token.mesh?.parent;
      sprite.visible = !!active && !active.failed && token.isVisible !== false && !token.destroyed;
      sprite.alpha = opacity;
      if (!parent || parent.destroyed) return;
      if (sprite.parent !== parent) parent.addChild(sprite);
      const elevation = Number(token.mesh?.elevation ?? token.document?.elevation) || 0;
      if (sprite.elevation !== elevation) {
        sprite.elevation = elevation;
        parent.sortDirty = true;
      }
      sprite.position.set(token.center.x, token.center.y);
      sprite.width = sprite.height = size * (Number(preset.groundScale) || Number(preset.scale) || 1);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      sprite?.parent?.removeChild(sprite);
      if (sprite && !sprite.destroyed) sprite.destroy();
      for (const {video, texture, callback} of media.values()) {
        if (callback != null) video.cancelVideoFrameCallback?.(callback);
        video.pause();
        texture?.destroy(true);
        video.removeAttribute("src");
        video.load();
      }
      media.clear();
    }
  };
}
