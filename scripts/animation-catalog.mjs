import {BUILTIN_PRESETS} from "./builtin-presets.mjs";

// The gallery versions its flattened samples independently of gameplay audio.
export const MEDIA_REVISION = "1c73a1c945c6";

// Only module-authored tracks are played. Resolve by stable animation ID so
// existing saved forms and previously installed packs pick up new sounds.
const soundtracks = new Map([
  ["fire-transformation", "fire"],
  ["water-transformation", "water"],
  ["yellow-lightning-transformation", "yellow-lightning"],
  ["smoke-transformation", "smoke"],
  ["lightning-transformation", "lightning"],
  ["lightning-cyan-violet-transformation", "lightning-cyan-violet"],
  ["black-fire-transformation", "black-fire"],
  ["radiant-transformation", "radiant"],
  ["water-ii-transformation", "water-ii"],
  ["ice", "ice"],
  ["werewolf-moonfang", "moonfang"],
  ["arcane-bloom", "arcane"],
  ["eldritch-awakening", "eldritch-awakening"],
  ["super-saiyan-1-transformation", "golden"],
  ["super-saiyan-transformation", "golden-ii"],
  ["necrotic-transformation", "necrotic"],
  ["druid-fey-transformation", "druid-fey"],
  ["blood-magic-transformation", "blood-magic"]
]);

// These effects contain solid artwork. Resolve defaults here so saved packs
// without tokenBlend pick them up without reimporting or changing world data.
const normalTokenEffects = new Set([
  "water-transformation",
  "smoke-transformation",
  "black-fire-transformation",
  "necrotic-transformation",
  "druid-fey-transformation",
  "blood-magic-transformation"
]);

// Original Sous Chef installations store the released labels in world settings.
const goldenNames = new Map([
  ["super-saiyan-1-transformation", "Golden"],
  ["super-saiyan-transformation", "Golden II"]
]);
export function animationLabel(id, name) {
  return goldenNames.get(id) ?? name;
}

export function getAnimationCatalog(packs = game.settings.get("chefs-transformations", "installedPacks") ?? {}) {
  const catalog = Object.fromEntries(BUILTIN_PRESETS.map(effect => [effect.id, {...effect}]));
  for (const pack of Object.values(packs)) for (const effect of pack.animations ?? []) {
    if (!catalog[effect.id]) {
      const {introAudioSrc, sustainAudioSrc, ...visual} = effect;
      // Updated videos reuse their storage paths. Refresh gameplay media after a replacement.
      if (pack.installedAt) {
        for (const key of ["introSrc", "src", "groundIntroSrc", "groundSrc"]) {
          if (visual[key]?.startsWith("chefs-transformations/animation-packs/"))
            visual[key] += `?v=${encodeURIComponent(pack.installedAt)}`;
        }
      }
      visual.name = animationLabel(effect.id, visual.name);
      catalog[effect.id] = visual;
    }
  }
  for (const animation of Object.values(catalog)) {
    if (normalTokenEffects.has(animation.id)) animation.tokenBlend ??= "normal";
    const stem = soundtracks.get(animation.id);
    if (!stem) continue;
    const base = `modules/chefs-transformations/assets/audio/${stem}`;
    animation.introAudioSrc = `${base}-intro.ogg?v=${MEDIA_REVISION}`;
    animation.sustainAudioSrc = `${base}-sustain.ogg?v=${MEDIA_REVISION}`;
  }
  return catalog;
}

export function validatePack(source) {
  if (source?.format !== "chefs-transformations-pack" || source.schemaVersion !== 1)
    throw new Error("This is not a supported Chef's Transformations pack.");
  const id = value => {
    if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(value)) throw new Error("Invalid pack or animation ID.");
    return value;
  };
  const text = value => {
    if (typeof value !== "string" || !value.trim() || value.length > 160) throw new Error("Missing or invalid pack name/version.");
    return value.trim();
  };
  const path = value => {
    if (typeof value !== "string" || !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.webm$/.test(value))
      throw new Error("Pack videos must use safe relative .webm paths.");
    return value;
  };
  const number = (value, fallback, min, max) => {
    const n = value ?? fallback;
    if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) throw new Error("Invalid animation timing or display setting.");
    return n;
  };
  if (!Array.isArray(source.animations) || !source.animations.length || source.animations.length > 50)
    throw new Error("A pack must contain 1–50 animations.");
  const ids = new Set(BUILTIN_PRESETS.map(p => p.id));
  const animations = source.animations.map(p => {
    const effectId = id(p.id);
    if (ids.has(effectId)) throw new Error(`Duplicate or stock animation ID: ${effectId}`);
    ids.add(effectId);
    if (p.groundIntroSrc && !p.groundSrc) throw new Error("A ground intro requires a ground loop video.");
    if (p.groundBlend != null && !["normal", "screen"].includes(p.groundBlend)) throw new Error("Unsupported ground blend mode.");
    if (p.tokenBlend != null && !["normal", "screen"].includes(p.tokenBlend)) throw new Error("Unsupported token blend mode.");
    return {id: effectId, name: animationLabel(effectId, text(p.name)), introSrc: path(p.introSrc), src: path(p.src),
      ...(p.tokenBlend ? {tokenBlend: p.tokenBlend} : {}),
      ...(p.groundSrc ? {groundSrc: path(p.groundSrc), groundScale: number(p.groundScale, p.scale ?? 2.1, .1, 10)} : {}),
      ...(p.groundIntroSrc ? {groundIntroSrc: path(p.groundIntroSrc)} : {}),
      ...(p.groundSrc && p.groundBlend ? {groundBlend: p.groundBlend} : {}),
      loopStart: number(p.loopStart, 0, 0, 3.99), transformAt: number(p.transformAt, 5 + 16 / 30, 0, 8),
      scale: number(p.scale, 2.1, .1, 10), opacity: number(p.opacity, 1, 0, 1), sustainAura: p.sustainAura !== false};
  });
  return {format: source.format, schemaVersion: 1, id: id(source.id), title: text(source.title), version: text(source.version), animations};
}
