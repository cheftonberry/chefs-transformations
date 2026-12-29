// Only soften effects whose inner edge is cut against a portrait. Keep
// intentional glyphs, halos, lightning arcs and the floor pass intact.
const edges = new Set([
  "fire-transformation", "black-fire-transformation", "water-transformation", "water-ii-transformation",
  "super-saiyan-1-transformation", "super-saiyan-transformation",
  "necrotic-transformation", "blood-magic-transformation", "phoenix-rebirth",
  "warrior-rising-steel", "werewolf-moonfang", "ice", "barbarian-rage-red-maw",
  "infernal-awakening", "earth-titan", "dragon-ascension"
]);
// Only feather the edge of the foreground video when it is clear of
// solid artwork. The glow underneath stays on, including at the swap.
const impactCover = new Map([
  ["dragon-ascension", [-3.6, .35]], ["earth-titan", [-2.55, .35]],
  ["infernal-awakening", [-2.85, .35]], ["phoenix-rebirth", [-4.25, .35]],
  ["water-ii-transformation", [-.12, .4]],
  ["ice", [-.93, .35]], ["necrotic-transformation", [-.94, 1.35]],
  ["super-saiyan-1-transformation", [-.12, .1]], ["super-saiyan-transformation", [-.12, .1]],
  ["barbarian-rage-red-maw", [-.12, .2]], ["warrior-rising-steel", [-.12, .2]],
  ["werewolf-moonfang", [-.12, .45]]
]);
const profiles = new WeakMap();
const side = 192;

function surface(width) {
  const element = document.createElement("canvas");
  element.width = element.height = width;
  return element;
}

// Sample the actual art once per loaded resource. A portrait with transparent
// corners still fills its inscribed disk. Empty margins alone don't count.
function profile(source) {
  if (profiles.has(source)) return profiles.get(source);
  if (!(source.videoWidth || source.width) || !(source.videoHeight || source.height) || source.readyState < 2) return null;
  try {
    const c = surface(64).getContext("2d", {willReadFrequently:true});
    c.drawImage(source, 0, 0, 64, 64);
    const rgba = c.getImageData(0, 0, 64, 64).data;
    let area = 0, left = 64, right = -1, top = 64, bottom = -1;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      if (rgba[(64*y+x)*4+3] < 120) continue;
      area++;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    const span = Math.max(right-left+1, bottom-top+1);
    const result = area && area < .69 * span * span ? c.canvas : null;
    if (area) profiles.set(source, result);
    return result;
  } catch {
    // Cross-origin art can be displayed but cannot be sampled.
    profiles.set(source, null);
    return null;
  }
}

export function figurineProfile(token, id) {
  if (!edges.has(id) || token?.hasDynamicRing || token?.document?.ring?.enabled) return null;
  const texture = token?.texture ?? token?.mesh?.texture;
  const source = texture?.baseTexture?.resource?.source;
  if (!source) return null;
  const shape = profile(source);
  if (!shape) return null;
  const mesh = token.mesh;
  const width = mesh?.width || token.w || 1, height = mesh?.height || token.h || 1;
  const span = Math.max(width, height);
  return {shape, width:width/span, height:height/span, x:mesh?.anchor?.x ?? .5,
    y:mesh?.anchor?.y ?? .5, angle:mesh?.rotation ?? 0,
    flipX:mesh?.scale?.x < 0 ? -1 : 1, flipY:mesh?.scale?.y < 0 ? -1 : 1};
}

// Draw a small, feathered spill underneath the full-resolution video. Sample
// only the current media clock, with no extra video, file request or GPU readback.
export function createFigurineAura(preset) {
  if (!edges.has(preset.id)) return null;
  const scale = Number(preset.scale) || 1;
  if (scale < 1.34) return null;
  const stop = radius => `${100*radius/scale}%`;
  const mask = strength => `radial-gradient(circle closest-side, black ${stop(.78)}, rgba(0,0,0,${1-.72*strength}) ${stop(.98)}, black ${stop(1.13)})`;
  let ctx, sample, current, lastTime, lastShape, lastAngle;
  function reset() {
    if (current) current.style.maskImage = "";
    current = undefined;
    ctx?.canvas.remove();
    lastTime = undefined;
  }
  return {
    destroy: reset,
    update(video, figure, intro) {
      let feather = 1;
      const cover = intro && impactCover.get(preset.id);
      if (cover) {
        const dt = video.currentTime - (preset.transformAt ?? 5.53);
        feather = Math.min(1, Math.max(0, cover[0] - dt, dt - cover[1]) / .2);
      }
      if (!figure) {
        if (current) reset();
        return;
      }
      const frameReady = video.readyState >= 2 && video.videoWidth > 0;
      if (!current && !frameReady) return;
      if (video !== current) {
        reset();
        ctx ??= surface(side).getContext("2d");
        sample ??= surface(side).getContext("2d");
        if (!ctx || !sample) return;
        current = video;
        video.before(ctx.canvas);
        ctx.canvas.style.cssText = "position:absolute;pointer-events:none;transform:translate(-50%,-50%);max-width:none;max-height:none;";
        ctx.canvas.style.mixBlendMode = video.style.mixBlendMode;
        ctx.canvas.style.maskImage = "radial-gradient(circle closest-side,black 58%,transparent 90%)";
      }
      video.style.maskImage = feather ? mask(feather) : "";
      const style = ctx.canvas.style;
      style.left = video.style.left;
      style.top = video.style.top;
      style.width = style.height = `${parseFloat(video.style.width)*1.48/scale}px`;
      style.filter = `blur(${Math.max(.8,parseFloat(style.width)*.013)}px)`;
      style.opacity = video.style.opacity;
      // A decoder stall must not clear the last painted glow. Position,
      // visibility and fades still follow the token until frames resume.
      if (!frameReady) return;
      const time = video.getVideoPlaybackQuality?.().totalVideoFrames || Math.floor(video.currentTime*30);
      if (time === lastTime && lastShape === figure.shape && lastAngle === figure.angle) return;
      lastTime = time;
      lastShape = figure.shape;
      lastAngle = figure.angle;
      ctx.clearRect(0, 0, side, side);
      ctx.save();
      ctx.translate(side/2, side/2);
      // Sample the inside edge at progressively smaller radii. A soft fade
      // into the negative space replaces the abrupt circular matte.
      const unit = side/1.48;
      const crop = video.videoWidth*1.34/scale;
      const start = (video.videoWidth-crop)/2;
      const height = video.videoHeight || video.videoWidth;

      // One video-to-canvas copy per decoded frame, regardless of zoom.
      sample.clearRect(0, 0, side, side);
      sample.drawImage(video, start, (height-crop)/2, crop, crop, 0, 0, side, side);
      for (let i = 0; i < 7; i++) {
        const width = unit*1.34*(.98-i*.09);
        ctx.globalAlpha = .64-i*.09;
        ctx.drawImage(sample.canvas, -width/2, -width/2, width, width);
      }
      ctx.filter = "blur(3px)";
      ctx.globalCompositeOperation = "destination-out";
      ctx.globalAlpha = .95;
      ctx.rotate(figure.angle);
      ctx.scale(figure.flipX, figure.flipY);
      const w = unit*figure.width, h = unit*figure.height;
      ctx.drawImage(figure.shape, -w*figure.x, -h*figure.y, w, h);
      ctx.restore();
    }
  };
}
