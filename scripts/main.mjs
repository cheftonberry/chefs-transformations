import { createTransformationAudio, registerAudioSettings } from "./transformation-audio.mjs";
import { actorPresetId, registerActorConfiguration } from "./actor-configuration.mjs";
import {readTransformationPresets, renderTransformationEditor} from "./preset-configuration.mjs";
import {canManageTransformations, canUseTransformations, registerTransformationHud, transformationHostActor} from "./preset-hud.mjs";
import {createPf2eTemporaryActor, cleanupPf2eTemporaryActor, cleanupOrphanedPf2eTemporaryActors} from "./pf2e-temp-form.mjs";
import {registerPackSettings} from "./pack-manager.mjs";
import {getAnimationCatalog} from "./animation-catalog.mjs";
import { centeredResize, configureTokenTransition } from "./token-transition.mjs";
import { EFFECT_RESIZE_MS, createEffectSize, updateEffectSize, tokenEffectSize } from "./effect-size.mjs";
import { crossfadeToken, cancelTokenCrossfades, preparePortrait, releasePortrait } from "./snapshot-crossfade.mjs";
import { createTransformationCue } from "./transformation-cue.mjs";
import { createFigurineAura, figurineProfile } from "./figurine-aura.mjs";
import { createGroundEffect } from "./ground-effect.mjs";

const MODULE_ID = "chefs-transformations";
const SUPPORTED_SYSTEMS = new Set(["dnd5e", "pf2e"]);

const transformingSelections = new Map();
const crossfadeTokens = new Set();
const resizingTokens = new WeakSet();
const revertingUnlinked = new WeakSet();
const revertPresets = new WeakMap();
const unlinkedPresets = new WeakMap();
const pendingUnlinked = new WeakMap();
const activeEffects = new Map();
const formDraws = new WeakMap();
const transformationCues = new Map();
let effectLayer = null;
let transformationAudio;
const EFFECT_FADE_MS = 750;
const REVERT_LEAD_MS = 850;
const PATCHED = Symbol.for(`${MODULE_ID}.patched`);

Hooks.once("init", () => {
  if (!SUPPORTED_SYSTEMS.has(game.system.id)) return;
  if (game.system.id === "pf2e") CONFIG.queries[`${MODULE_ID}.temporaryForm`] = handlePf2eTemporaryFormQuery;
  // Sidebar context options are built before ready, during the first render.
  registerActorConfiguration(openActorConfiguration);
  registerPackSettings();
  registerAudioSettings(game, () => transformationAudio?.refreshVolume());
  game.settings.register(MODULE_ID, "campaignPreset", {
    scope: "world",
    config: false,
    type: String,
    default: ""
  });
  game.settings.register(MODULE_ID, "campaignSustainAura", {
    scope: "world",
    config: false,
    type: Boolean,
    default: true
  });
  game.settings.register(MODULE_ID, "campaignMuteTransformation", {
    scope: "world",
    config: false,
    type: Boolean,
    default: false
  });
  game.settings.register(MODULE_ID, "campaignMuteSustain", {
    scope: "world",
    config: false,
    type: Boolean,
    default: false
  });
});

Hooks.once("ready", async () => {
  if (!SUPPORTED_SYSTEMS.has(game.system.id)) return;
  if (game.system.id === "pf2e" && game.user.isGM)
    cleanupOrphanedPf2eTemporaryActors().catch(error => console.error(`${MODULE_ID} | Temporary form cleanup failed`, error));

  transformationAudio = createTransformationAudio(game);
  registerTransformationHud(activateTransformationPreset, revertTransformationPreset, openActorConfiguration, effectSettingsForTarget);
  registerManualTransformationHooks();
  if (game.system.id === "dnd5e") {
    patchDndTokenResize();
    patchTransformationMethods();
  }
});

Hooks.on("dnd5e.transformActor", (host, source, data) => {
  foundry.utils.setProperty(data, `flags.${MODULE_ID}.transformationsGmOnly`, host.getFlag(MODULE_ID, "transformationsGmOnly") !== false);
  foundry.utils.setProperty(data, `flags.${MODULE_ID}.transformationPresets`, readTransformationPresets(host));
  const selection = transformingSelections.get(host.uuid);
  if ( !transformingSelections.has(host.uuid) ) return;
  foundry.utils.setProperty(data, `flags.${MODULE_ID}.preset`, selection?.presetId ?? "");
  if (selection) {
    foundry.utils.setProperty(data, `flags.${MODULE_ID}.activeSustainAura`, selection.sustainAura);
    foundry.utils.setProperty(data, `flags.${MODULE_ID}.muteRevert`, selection.muteRevert);
  }
});

// Mark transformation token updates so every connected client uses the same
// snapshot crossfade without exposing the live mesh during its resize.
Hooks.on("preUpdateToken", (document, changes, options) => {
  if ( !crossfadeTokens.has(document.uuid) ) return;
  if (!configureTokenTransition(document, changes, options)) return;
  const choice = pendingUnlinked.get(document);
  if (choice) {
    // A synthetic actor can be rebuilt between transform and revert. Keep its
    // one-shot selection on the token so another client can revert it too.
    foundry.utils.setProperty(changes, `flags.${MODULE_ID}.formCue`, choice);
  }
  if (canvas.ready && document.parent === canvas.scene) preparePortrait(document.object);
  // Share IDs and playback flags only. Each client resolves its own installed media.
  const cue = revertPresets.get(document);
  if (cue) {
    const cues = options.ctfxReverts ??= {};
    cues[document.id] = {...cue, size: document.object ? tokenEffectSize(document.object) : undefined};
  }
});

Hooks.on("deleteToken", document => {
  if (game.system.id !== "pf2e" || !game.user.isGM) return;
  const actorId = document.getFlag(MODULE_ID, "manualTransformation")?.temporaryActorId;
  if (actorId) setTimeout(() => cleanupPf2eTemporaryActor(actorId, document.uuid)
    .catch(error => console.error(`${MODULE_ID} | Temporary form cleanup failed`, error)), 0);
});

// D&D5e supplies its own token updates. Foundry computes movement waypoints
// inside _preUpdate, before the preUpdateToken hook, so adjust the same update
// before those calculations. Only the current form swap can opt a token in.
function patchDndTokenResize() {
  const proto = CONFIG.Token.documentClass?.prototype;
  const patched = Symbol.for(`${MODULE_ID}.centerResize`);
  if (!proto?._preUpdate || proto[patched]) return;
  const preUpdate = proto._preUpdate;
  proto._preUpdate = function(changes, ...args) {
    if (resizingTokens.has(this) && ("width" in changes || "height" in changes)) {
      Object.assign(changes, centeredResize(this, changes));
    }
    return preUpdate.call(this, changes, ...args);
  };

  // D&D5e uses recursive:false to restore a linked token. Foundry v14 then
  // wraps even x/y in ForcedReplacement before checking scene regions.
  // Give geometry a plain snapshot, preserving the actual database operation.
  const identifyRegions = proto._identifyRegions;
  const Replacement = foundry.data?.operators?.ForcedReplacement;
  const movementFields = CONFIG.Token.documentClass.MOVEMENT_FIELDS;
  if (identifyRegions && Replacement?.get && movementFields) {
    proto._identifyRegions = function(changes, ...args) {
      if (changes && resizingTokens.has(this) && movementFields.some(k => changes[k] instanceof Replacement)) {
        changes = {...changes};
        for (const key of movementFields) {
          if (changes[key] instanceof Replacement) changes[key] = Replacement.get(changes[key]);
        }
      }
      return identifyRegions.call(this, changes, ...args);
    };
  }
  Object.defineProperty(proto, patched, {value: true});

  // D&D5e reverts synthetic actors by creating a replacement from the old
  // token's data before deleting it. Match that exact scene and source token.
  Hooks.on("preCreateToken", (replacement, data, options = {}) => {
    const current = replacement.parent?.tokens?.get(data._id);
    if (!revertingUnlinked.has(current)) return;
    const cue = revertPresets.get(current);
    options.animate = false;
    options.ctfxReplacedForm = {
      ...cue, sourceId: current.id, size: current.object ? tokenEffectSize(current.object) : undefined
    };
    if (replacement.getFlag?.(MODULE_ID, "formCue"))
      replacement.updateSource({[`flags.${MODULE_ID}.formCue`]: null});
    const position = centeredResize(current, replacement);
    if (position) replacement.updateSource(position);
  });
}

// The document already holds the new form, but the canvas still has the old
// portrait until the next render pass. Capture it now, before any async work.
function showFormChange(document, aura, source = document.object) {
  const token = document.object;
  if (!canvas.ready || document.parent !== canvas.scene || !token || !source || token.destroyed) return;
  // Foundry temporarily hides the live object and clears its texture
  // while our snapshots are visible. Keep the outgoing profile until draw
  // finishes, subject to the same sight check as the portraits.
  const draw = {};
  formDraws.set(token, draw);
  void crossfadeToken(token, {
    source,
    duration: EFFECT_RESIZE_MS,
    beforeFade: aura ? () => {
      if (activeEffects.get(document.uuid) !== aura) return 0;
      const lead = Math.max(0, aura.holdUntil - performance.now());
      scheduleRevertFade(document.uuid, aura, lead + EFFECT_RESIZE_MS);
      return lead;
    } : undefined
  }).catch(error => console.error(MODULE_ID, "Form redraw failed", error))
    .finally(() => { if (formDraws.get(token) === draw) formDraws.delete(token); });
}

Hooks.on("canvasReady", () => {
  if (!SUPPORTED_SYSTEMS.has(game.system.id)) return;
  const presets = getAnimationCatalog();
  for ( const token of canvas.tokens?.placeables ?? [] ) {
    const presetId = token.actor?.getFlag(MODULE_ID, "preset");
    if ( token.actor?.isPolymorphed && presets[presetId] ) {
      const sustainAura = token.actor.getFlag(MODULE_ID, "activeSustainAura")
        ?? token.actor.getFlag(MODULE_ID, "sustainAura") ?? (presets[presetId].sustainAura !== false);
      if ( sustainAura ) attachEffect(token, { ...presets[presetId], sustainAura }, { resumeLoop: true });
    }
  }
});

function isActorTransformed(actor, token) {
  return Boolean(token?.document?.getFlag(MODULE_ID, "manualTransformation") || actor?.isPolymorphed);
}

function animationForTarget(actor, requestedId) {
  const presets = getAnimationCatalog();
  const fallbackId = actorPresetId(actor, game.actors, game.settings.get(MODULE_ID, "campaignPreset"));
  const id = requestedId === "" ? "" : (requestedId && presets[requestedId] ? requestedId : fallbackId);
  return {id, preset: presets[id]};
}

function effectSettingsForTarget(actor, saved = {}) {
  const {id, preset} = animationForTarget(actor, saved.animationPresetId);
  const originalId = game.system.id === "dnd5e" ? actor.getFlag("dnd5e", "originalActor") : null;
  const settingsActor = (originalId && game.actors.get(originalId)) || actor;
  const override = settingsActor.getFlag(MODULE_ID, "defaultPreset");
  return {
    id, preset,
    muteTransformation: saved.muteTransformation ?? settingsActor.getFlag(MODULE_ID, "muteTransformation")
      ?? (override == null && game.settings.get(MODULE_ID, "campaignMuteTransformation")),
    muteSustain: saved.muteSustain ?? settingsActor.getFlag(MODULE_ID, "muteSustain")
      ?? (override == null && game.settings.get(MODULE_ID, "campaignMuteSustain")),
    sustainAura: saved.sustainAura ?? settingsActor.getFlag(MODULE_ID, "sustainAura")
      ?? (override == null ? game.settings.get(MODULE_ID, "campaignSustainAura") : preset?.sustainAura !== false),
  };
}

const manualVisuals = new Map();
function syncManualTransformation(token, {resume = false} = {}) {
  if (!token?.document || !canvas.ready) return;
  const key = token.document.uuid;
  const state = token.document.getFlag(MODULE_ID, "manualTransformation");
  const previous = manualVisuals.get(key);
  if (previous === state?.id) return;
  if (previous) {
    manualVisuals.delete(key);
    fadeEffect(key);
  }
  if (!state) return;
  const actor = token.actor;
  const {preset, sustainAura, muteTransformation, muteSustain} = effectSettingsForTarget(actor, state);
  // Remember one-shot forms after reload too. Their next update is not a new intro.
  manualVisuals.set(key, state.id);
  if (resume && !sustainAura) return;
  if (preset) attachEffect(token, {...preset, sustainAura, muteTransformation, muteSustain}, {resumeLoop: resume});
  const effect = activeEffects.get(key);
  if (!resume && effect && (preset?.introAudioSrc || preset?.sustainAudioSrc)) {
    const authority = game.users.activeGM ?? game.users.find(user => user.active && actor.testUserPermission(user, "OWNER"));
    if (authority?.id === game.user.id) transformationAudio.bind(effect);
  }
}

function registerManualTransformationHooks() {
  Hooks.on("updateToken", (document, changes, options) => {
    const cue = options?.ctfxReverts?.[document.id];
    const aura = cue && playRevertAura(document, cue);
    if (options?.ctfxCrossfades?.[document.id]) showFormChange(document, aura);
    if (!cue) syncManualTransformation(document.object);
  });
  Hooks.on("createToken", (document, options) => {
    const cue = options?.ctfxReplacedForm;
    if (!cue || game.system.id !== "dnd5e" || !canvas.ready || document.parent !== canvas.scene) return;
    // The old token still exists, but Foundry is drawing the new one. Grab
    // the former synchronously, before D&D5e deletes it on the next await.
    const source = document.parent.tokens.get(cue.sourceId)?.object;
    if (!source || source.destroyed || source === document.object || !document.object) {
      playRevertAura(document, cue);
      return;
    }
    const figure = figurineProfile(source, cue.id);
    // D&D creates a new document for unlinked tokens. Carry the playing
    // media and the already uploaded floor texture across that ID change.
    const oldKey = source.document.uuid;
    const running = activeEffects.get(oldKey);
    if (running && !running.introVideo && running.preset.id === cue.id &&
        !running.reverting && !activeEffects.has(document.uuid) &&
        (!document.hidden || game.user.isGM)) {
      running.retarget(document.object);
    } else removeEffect(oldKey);
    const aura = playRevertAura(document, cue);
    if (aura) aura.outgoingFigure = figure;
    showFormChange(document, aura, source);
  });
  Hooks.on("canvasReady", () => {
    manualVisuals.clear();
    for (const token of canvas.tokens?.placeables ?? []) syncManualTransformation(token, {resume: true});
  });
  if (canvas.ready) for (const token of canvas.tokens?.placeables ?? []) syncManualTransformation(token, {resume: true});
}

async function handlePf2eTemporaryFormQuery({sceneId, tokenId, action, presetId, actorId}, {user}) {
  if (game.system.id !== "pf2e" || !game.user.isGM) throw new Error("A PF2e GM must prepare the transformation form.");
  const document = game.scenes.get(sceneId)?.tokens.get(tokenId);
  if (!document) throw new Error("The transformation token is unavailable.");
  const state = document.getFlag(MODULE_ID, "manualTransformation");
  const host = game.actors.get(state?.original?.actorId ?? document.actorId);
  if (!host) throw new Error("The original actor is unavailable.");
  if (action === "create") {
    if (!canUseTransformations(host, user)) throw new Error("You cannot use this character's transformations.");
    if (state) throw new Error("Revert this form before choosing another.");
    const entry = readTransformationPresets(host).find(saved => saved.id === presetId);
    if (!entry) throw new Error("This transformation preset is no longer saved.");
    const source = await fromUuid(entry.actorUuid);
    if (!source || source.documentName !== "Actor") throw new Error("The preset's target actor is unavailable.");
    const temporary = await createPf2eTemporaryActor(host, source, document);
    return {actorId: temporary.id, sourceName: source.name, token: temporary.prototypeToken.toObject()};
  }
  if (action === "cleanup") {
    const allowed = user.isGM || (host.getFlag(MODULE_ID, "transformationsGmOnly") === false
      && host.testUserPermission(user, "OWNER"));
    if (!allowed) throw new Error("You cannot clean up this character's transformation.");
    const temporary = game.actors.get(actorId)?.getFlag(MODULE_ID, "temporaryForm");
    if (temporary?.hostActorId !== host.id || temporary?.tokenUuid !== document.uuid)
      throw new Error("The temporary transformation actor does not match this token.");
    return {cleaned: await cleanupPf2eTemporaryActor(actorId, document.uuid)};
  }
  throw new Error("Unknown transformation action.");
}

async function requestPf2eTemporaryForm(document, action, {presetId, actorId} = {}) {
  const payload = {sceneId: document.parent?.id, tokenId: document.id, action, presetId, actorId};
  if (game.user.isGM) return handlePf2eTemporaryFormQuery(payload, {user: game.user});
  const gm = game.users.activeGM;
  if (!gm) throw new Error("A GM must be online to prepare PF2e transformation forms.");
  const result = await gm.query(`${MODULE_ID}.temporaryForm`, payload, {timeout: 30000});
  if (action === "create") {
    for (let attempt = 0; attempt < 50 && !game.actors.get(result.actorId); attempt++)
      await new Promise(resolve => setTimeout(resolve, 100));
    if (!game.actors.get(result.actorId)) {
      try { await gm.query(`${MODULE_ID}.temporaryForm`, {...payload, action: "cleanup", actorId: result.actorId}); }
      catch (error) { console.warn(`${MODULE_ID} | Temporary form cleanup deferred`, error); }
      throw new Error("The temporary PF2e form did not reach this client.");
    }
  }
  return result;
}

async function releasePf2eTemporaryForm(document, actorId) {
  if (!actorId) return;
  try { await requestPf2eTemporaryForm(document, "cleanup", {actorId}); }
  catch (error) { console.warn(`${MODULE_ID} | Temporary form cleanup deferred`, error); }
}

function updateFormToken(document, changes) {
  Object.assign(changes, centeredResize(document, changes));
  return document.update(changes, {animate: false});
}

async function activateTransformationPreset(token, entry) {
  if (!SUPPORTED_SYSTEMS.has(game.system.id)) throw new Error("Transformation presets are supported only in D&D5e and PF2e.");
  if (!canUseTransformations(token.actor)) throw new Error("You cannot use this character's transformations.");
  if (!readTransformationPresets(token.actor).some(saved => saved.id === entry.id)) throw new Error("This transformation preset is no longer saved.");
  if (game.system.id === "dnd5e") {
    const source = await fromUuid(entry.actorUuid);
    if (!source || source.documentName !== "Actor") throw new Error("The preset's source actor is unavailable.");
    const Setting = (globalThis.dnd5e ?? game.dnd5e)?.dataModels?.settings?.TransformationSetting;
    if (!Setting) throw new Error("D&D5e transformation settings are unavailable.");
    await token.actor.transformInto(source, new Setting(entry.settings), {ctfxPresetSettings: entry});
    return;
  }
  const document = token.document;
  if (document.getFlag(MODULE_ID, "manualTransformation")) throw new Error("Revert this form before choosing another.");
  const settings = entry.settings ?? {};
  const {id: animationPresetId, preset: animation, sustainAura, muteTransformation, muteSustain} = effectSettingsForTarget(token.actor, entry);
  const originalToken = document.toObject();
  const temporary = await requestPf2eTemporaryForm(document, "create", {presetId: entry.id});
  const targetToken = temporary.token;
  const state = {
    id: foundry.utils.randomID(), presetId: entry.id, animationPresetId,
    temporaryActorId: temporary.actorId,
    sustainAura, muteTransformation, muteSustain,
    original: {
      actorId: document.actorId, actorLink: document.actorLink,
      texture: document.texture.src, width: document.width, height: document.height,
      name: originalToken.name, sight: originalToken.sight,
      detectionModes: originalToken.detectionModes, light: originalToken.light,
      bar1: originalToken.bar1, bar2: originalToken.bar2
    }
  };
  let cue;
  try {
    if (settings.artwork !== false && !targetToken?.texture?.src)
      throw new Error("The target actor has no token artwork.");
    await document.setFlag(MODULE_ID, "manualTransformation", state);
    const effect = activeEffects.get(document.uuid);
    cue = animation ? createTransformationCue(effect?.introVideo ?? effect?.video, animation.transformAt) : null;
    if (cue) await cue.ready;
    const changes = {actorId: temporary.actorId, actorLink: state.original.actorLink};
    if (settings.artwork !== false) changes["texture.src"] = targetToken.texture.src;
    if (settings.size !== false) {
      changes.width = targetToken.width;
      changes.height = targetToken.height;
    }
    if (settings.tokenName !== false) changes.name = targetToken.name || temporary.sourceName;
    if (settings.vision !== false) {
      changes.sight = foundry.utils.deepClone(targetToken.sight);
      changes.detectionModes = foundry.utils.deepClone(targetToken.detectionModes);
    }
    if (settings.lighting !== false) changes.light = foundry.utils.deepClone(targetToken.light);
    changes.bar1 = foundry.utils.deepClone(targetToken.bar1);
    changes.bar2 = foundry.utils.deepClone(targetToken.bar2);
    crossfadeTokens.add(document.uuid);
    try { await updateFormToken(document, changes); }
    finally { releasePortrait(token); crossfadeTokens.delete(document.uuid); }
  } catch (error) {
    try {
      await updateFormToken(document, {
        actorId: state.original.actorId, actorLink: state.original.actorLink,
        "texture.src": state.original.texture, width: state.original.width, height: state.original.height,
        name: state.original.name, sight: state.original.sight,
        detectionModes: state.original.detectionModes, light: state.original.light,
        bar1: state.original.bar1, bar2: state.original.bar2
      });
    } catch (rollbackError) { console.error(`${MODULE_ID} | Token rollback failed`, rollbackError); }
    if (document.actorId === state.original.actorId) {
      try { await document.unsetFlag(MODULE_ID, "manualTransformation"); }
      catch (rollbackError) { console.error(`${MODULE_ID} | Transformation flag rollback failed`, rollbackError); }
      await releasePf2eTemporaryForm(document, temporary.actorId);
    }
    throw error;
  } finally { cue?.release(); }
}

async function revertTransformationPreset(token) {
  if (!SUPPORTED_SYSTEMS.has(game.system.id)) throw new Error("Transformation presets are supported only in D&D5e and PF2e.");
  if (!canManageTransformations(transformationHostActor(token))) throw new Error("You cannot revert this character's transformation.");
  if (game.system.id === "dnd5e") {
    if (!token.actor.isPolymorphed) return;
    await token.actor.revertOriginalForm();
    return;
  }
  const document = token.document;
  const state = document.getFlag(MODULE_ID, "manualTransformation");
  if (!state) return;
  const original = state.original ?? {};
  const changes = {width: original.width, height: original.height};
  if (original.texture) changes["texture.src"] = original.texture;
  if (state.temporaryActorId) {
    changes.actorId = original.actorId;
    changes.actorLink = original.actorLink;
    changes.bar1 = original.bar1;
    changes.bar2 = original.bar2;
  }
  if (state.temporaryActorId) {
    changes.name = original.name;
    changes.sight = original.sight;
    changes.detectionModes = original.detectionModes;
    changes.light = original.light;
  }
  crossfadeTokens.add(document.uuid);
  try {
    if (state.animationPresetId) {
      const {muteTransformation} = effectSettingsForTarget(token.actor, state);
      revertPresets.set(document, {id: state.animationPresetId, audio: !muteTransformation});
    }
    await updateFormToken(document, changes);
    await document.unsetFlag(MODULE_ID, "manualTransformation");
  } finally {
    releasePortrait(token);
    revertPresets.delete(document);
    crossfadeTokens.delete(document.uuid);
  }
  if (state.temporaryActorId) await releasePf2eTemporaryForm(document, state.temporaryActorId);
}

function openActorConfiguration(actor) {
  if (!SUPPORTED_SYSTEMS.has(game.system.id)) return;
  const originalId = game.system?.id === "dnd5e" ? actor?.getFlag("dnd5e", "originalActor") : null;
  actor = (originalId && game.actors.get(originalId)) || actor;
  if (!game.user.isGM || !actor) return;
  const selected = actor.getFlag(MODULE_ID, "defaultPreset") ?? "__campaign__";
  const campaign = game.settings.get(MODULE_ID, "campaignPreset") ?? "";
  const presets = getAnimationCatalog();
  const initialPreset = presets[selected === "__campaign__" ? campaign : selected];
  const state = {
    editing: null, setCampaign: false, adding: false,
    transformationsGmOnly: actor.getFlag(MODULE_ID, "transformationsGmOnly") !== false,
    transformationPresets: structuredClone(readTransformationPresets(actor)),
    selected,
    muteTransformation: actor.getFlag(MODULE_ID, "muteTransformation")
      ?? (selected === "__campaign__" && game.settings.get(MODULE_ID, "campaignMuteTransformation")),
    muteSustain: actor.getFlag(MODULE_ID, "muteSustain")
      ?? (selected === "__campaign__" && game.settings.get(MODULE_ID, "campaignMuteSustain")),
    sustainAura: actor.getFlag(MODULE_ID, "sustainAura")
      ?? (selected === "__campaign__"
        ? game.settings.get(MODULE_ID, "campaignSustainAura")
        : initialPreset?.sustainAura !== false)
  };
  const dialog = new foundry.applications.api.DialogV2({
    window: { title: `Configure Transformations: ${actor.name}` },
    classes: ["ctfx-configuration", "ctfx-studio"],
    position: { width: 730 },
    content: '<div class="ctfx-panel"></div>',
    buttons: [{ action: "save", label: "Save changes", icon: "fa-solid fa-check", default: true,
      callback: async () => {
        if (!game.user.isGM) return;
        if (state.setCampaign) {
          const id = state.selected === "__campaign__" ? game.settings.get(MODULE_ID, "campaignPreset") : state.selected;
          await game.settings.set(MODULE_ID, "campaignPreset", id ?? "");
          await game.settings.set(MODULE_ID, "campaignSustainAura", state.sustainAura);
          await game.settings.set(MODULE_ID, "campaignMuteTransformation", state.muteTransformation);
          await game.settings.set(MODULE_ID, "campaignMuteSustain", state.muteSustain);
          state.selected = "__campaign__";
        }
        if (state.selected === "__campaign__") await actor.unsetFlag(MODULE_ID, "defaultPreset");
        else await actor.setFlag(MODULE_ID, "defaultPreset", state.selected);
        for (const [flag, setting] of [
          ["sustainAura", "campaignSustainAura"],
          ["muteTransformation", "campaignMuteTransformation"],
          ["muteSustain", "campaignMuteSustain"]
        ]) {
          if (state.selected === "__campaign__" && state[flag] === game.settings.get(MODULE_ID, setting)) {
            await actor.unsetFlag(MODULE_ID, flag);
          } else await actor.setFlag(MODULE_ID, flag, state[flag]);
        }
        await actor.setFlag(MODULE_ID, "transformationsGmOnly", state.transformationsGmOnly);
        await actor.setFlag(MODULE_ID, "transformationPresets", state.transformationPresets);
        ui.notifications.info(`Transformations saved for ${actor.name}.`);
      }
    }, { action: "cancel", label: "Cancel", icon: "fa-solid fa-xmark", type: "button" }]
  });
  dialog.addEventListener("render", () => {
    renderTransformationEditor(dialog.element.querySelector(".ctfx-panel"), actor, state);
  });
  dialog.render({ force: true });
}

function patchTransformationMethods() {
  const proto = CONFIG.Actor.documentClass?.prototype;
  if ( !proto?.transformInto || proto[PATCHED] ) return;
  const transformInto = proto.transformInto;
  const revertOriginalForm = proto.revertOriginalForm;

  proto.transformInto = async function(source, settings, options) {
    const {ctfxPresetSettings, ...nativeOptions} = options ?? {};
    const {id: presetId, preset, sustainAura, muteTransformation, muteSustain} = effectSettingsForTarget(this, ctfxPresetSettings);
    const muteRevert = !!muteTransformation;
    transformingSelections.set(this.uuid, preset ? {presetId, sustainAura, muteRevert} : null);
    const tokens = this.isToken ? [this.token?.object] : this.getActiveTokens?.(true) ?? [];
    if ( preset ) for ( const token of tokens.filter(Boolean) ) attachEffect(token, { ...preset, sustainAura, muteTransformation, muteSustain });
    const primary = tokens.find(Boolean);
    if (primary && (preset?.introAudioSrc || preset?.sustainAudioSrc)) transformationAudio.bind(activeEffects.get(primary.document.uuid));
    const cues = [];
    if ( preset ) {
      // Warm the same texture cache used by Token.draw during the buildup.
      const paths = [source.prototypeToken?.texture?.src, source.prototypeToken?.ring?.subject?.texture];
      for ( const path of new Set(paths.filter(Boolean)) ) {
        foundry.canvas.loadTexture(path).catch(error => console.warn(`${MODULE_ID} | Texture preload failed`, error));
      }
      for ( const token of tokens.filter(Boolean) ) {
        const effect = activeEffects.get(token.document.uuid);
        const cue = createTransformationCue(effect?.introVideo ?? effect?.video, preset.transformAt);
        transformationCues.set(token.document.uuid, cue);
        cues.push(cue);
      }
    }
    try {
      await Promise.all(cues.map(cue => cue.ready));
      for (const token of tokens.filter(Boolean)) {
        resizingTokens.add(token.document);
        crossfadeTokens.add(token.document.uuid);
      }
      if (this.isToken && this.token) pendingUnlinked.set(this.token, {id: preset?.id ?? "", muteRevert});
      const result = await transformInto.call(this, source, settings, nativeOptions);
      // Unlinked D&D actors skip dnd5e.transformActor, so remember the choice
      // even after a one-shot intro has been removed.
      if (this.isToken && this.token && result != null) unlinkedPresets.set(this.token, {id: preset?.id ?? "", muteRevert});
      if ( preset && result == null ) for ( const token of tokens.filter(Boolean) ) removeEffect(token.document.uuid);
      return result;
    } catch (error) {
      for ( const token of tokens.filter(Boolean) ) removeEffect(token.document.uuid);
      throw error;
    } finally {
      for ( const cue of cues ) cue.release();
      for ( const token of tokens.filter(Boolean) ) transformationCues.delete(token.document.uuid);
      for (const token of tokens.filter(Boolean)) {
        releasePortrait(token);
        pendingUnlinked.delete(token.document);
        resizingTokens.delete(token.document);
        crossfadeTokens.delete(token.document.uuid);
      }
      transformingSelections.delete(this.uuid);
    }
  };

  if ( revertOriginalForm ) proto.revertOriginalForm = async function(options) {
    const tokens = this.isToken ? [this.token?.object] : this.getActiveTokens?.(true) ?? [];
    const saved = this.getFlag(MODULE_ID, "preset");
    let audioAssigned = false;
    for ( const token of tokens.filter(Boolean) ) {
      const doc = token.document;
      const running = activeEffects.get(doc.uuid)?.preset;
      const local = this.isToken ? doc.getFlag(MODULE_ID, "formCue") ?? unlinkedPresets.get(doc) : null;
      const id = running?.id ?? local?.id ?? saved;
      resizingTokens.add(doc);
      crossfadeTokens.add(doc.uuid);
      if (id) {
        const muted = local?.muteRevert ?? this.getFlag(MODULE_ID, "muteRevert")
          ?? running?.muteTransformation ?? this.getFlag(MODULE_ID, "muteTransformation");
        revertPresets.set(doc, {id, audio: !muted && !audioAssigned});
        audioAssigned = true;
      }
    }
    const unlinked = this.isToken ? this.token : null;
    if (unlinked) revertingUnlinked.add(unlinked);
    try {
      return await revertOriginalForm.call(this, options);
    } finally {
      if (unlinked) revertingUnlinked.delete(unlinked);
      for (const token of tokens.filter(Boolean)) {
        revertPresets.delete(token.document);
        releasePortrait(token);
        resizingTokens.delete(token.document);
        crossfadeTokens.delete(token.document.uuid);
      }
    }
  };
  Object.defineProperty(proto, PATCHED, { value: true });
}

function createEffectVideo(tokenBlend) {
  if ( !effectLayer?.isConnected ) {
    effectLayer = document.createElement("div");
    effectLayer.id = "ctfx-effect-layer";
    effectLayer.setAttribute("aria-hidden", "true");
    // Runtime positioning must not depend on a newly registered stylesheet.
    // Clip oversized auras so camera zoom cannot enlarge the document or HUD.
    effectLayer.style.cssText = "position:fixed;inset:0;width:100%;height:100%;overflow:hidden;pointer-events:none;z-index:50;contain:strict;margin:0;padding:0;border:0;";
    document.body.append(effectLayer);
  }
  const video = document.createElement("video");
  video.className = "ctfx-token-effect";
  video.style.cssText = "position:absolute;display:block;width:0;height:0;max-width:none;max-height:none;margin:0;padding:0;border:0;object-fit:contain;pointer-events:none;transform:translate(-50%,-50%);mix-blend-mode:screen;";
  // Transparent silhouette effects need to darken the portrait beneath them.
  if (tokenBlend === "normal") video.style.mixBlendMode = "normal";
  effectLayer.append(video);
  return video;
}

// Start only once the token update succeeds. Keep an existing loop on its
// current frame, or borrow just the loop visual for a non-sustained form.
function playRevertAura(document, {id, audio, size}) {
  if (!canvas.ready || document.parent !== canvas.scene || typeof id !== "string") return;
  const token = document.object;
  if (!token || token.destroyed || (document.hidden && !game.user.isGM)) return;
  const key = document.uuid;
  let effect = activeEffects.get(key);
  if (effect?.reverting) return effect;
  const continuing = effect && !effect.introVideo && effect.preset.id === id && !effect.video.error;
  if (!continuing) {
    const catalog = getAnimationCatalog();
    if (!Object.hasOwn(catalog, id) || !catalog[id].src) return;
    attachEffect(token, {...catalog[id], sustainAura: true}, {resumeLoop: true});
    effect = activeEffects.get(key);
    effect.video.style.opacity = "0";
  }
  effect.outgoingFigure = effect.figure ?? figurineProfile(token, id);
  effect.reverting = true;
  effect.fadeIn = !continuing;
  effect.holdUntil = performance.now() + REVERT_LEAD_MS;
  if (Number.isFinite(size) && size > 0) effect.size = createEffectSize(size, performance.now());
  if (audio) effect.endRevertAudio = transformationAudio.revert(effect);
  scheduleRevertFade(key, effect, REVERT_LEAD_MS + EFFECT_RESIZE_MS);
  return effect;
}

function scheduleRevertFade(key, effect, delay) {
  clearTimeout(effect.fadeTimer);
  clearTimeout(effect.audioTimer);
  effect.fadingAt = undefined;
  fadeEffect(key, delay);
}

function attachEffect(token, preset, { resumeLoop = false } = {}) {
  let key = token.document.uuid;
  removeEffect(key);
  const video = createEffectVideo(preset.tokenBlend);
  video.preload = "auto";
  video.src = preset.src;
  // In Free Pack 2 the Eldritch sustain foreground contains only a teal
  // outline. Keep its media clock for the floor, audio and reversion.
  const hideOutline = preset.id === "eldritch-awakening" && !!preset.groundSrc;
  if (hideOutline) video.style.visibility = "hidden";
  const loopStart = Number(preset.loopStart) || 0;
  const sustainAura = preset.sustainAura !== false;
  video.loop = sustainAura && loopStart <= 0;
  video.muted = true;
  video.autoplay = !preset.introSrc || resumeLoop;
  video.playsInline = true;
  video.style.opacity = String(preset.introSrc && !resumeLoop ? 0 : preset.opacity ?? 1);
  let introVideo = null;
  const playPoweredLoop = () => {
    if ( loopStart > 0 ) {
      if ( video.readyState >= HTMLMediaElement.HAVE_METADATA ) video.currentTime = loopStart;
      else video.addEventListener("loadedmetadata", () => { video.currentTime = loopStart; video.play().catch(() => {}); }, { once: true });
    }
    video.play().catch(() => {
      if (activeEffects.get(key)?.video === video) removeEffect(key);
    });
  };
  if ( !preset.introSrc || resumeLoop ) playPoweredLoop();
  video.addEventListener("error", () => {
    if (activeEffects.get(key)?.video === video && !introVideo) removeEffect(key);
  }, {once: true});
  if ( loopStart > 0 && sustainAura ) video.addEventListener("ended", playPoweredLoop);
  if ( !sustainAura && !preset.introSrc ) video.addEventListener("ended", () => removeEffect(key), { once: true });

  if ( preset.introSrc && !resumeLoop ) {
    introVideo = createEffectVideo(preset.tokenBlend);
    introVideo.className = "ctfx-token-effect ctfx-token-intro";
    introVideo.src = preset.introSrc;
    introVideo.muted = true;
    introVideo.autoplay = true;
    introVideo.playsInline = true;
    introVideo.style.opacity = String(preset.opacity ?? 1);
    const beginLoop = () => {
      const current = activeEffects.get(key);
      if (!introVideo || current?.introVideo !== introVideo || current.fadingAt !== undefined) return;
      introVideo.remove();
      introVideo = null;
      current.introVideo = null;
      if (!sustainAura || video.error) {
        removeEffect(key);
        return;
      }
      video.style.opacity = String(preset.opacity ?? 1);
      playPoweredLoop();
    };
    introVideo.addEventListener("ended", beginLoop, { once: true });
    introVideo.addEventListener("error", beginLoop, { once: true });
    introVideo.play().catch(beginLoop);
  }

  const createdAt = performance.now();
  const effect = {
    video, introVideo, token, preset, frame: null, createdAt,
    audioTokenUuid: key,
    retarget(next) {
      activeEffects.delete(key);
      key = next.document.uuid;
      token = effect.token = next;
      activeEffects.set(key, effect);
    },
    ground: createGroundEffect(preset),
    spill: createFigurineAura(preset),
    size: createEffectSize(tokenEffectSize(token), createdAt)
  };
  const update = () => {
    // Actor changes may replace the placeable while retaining the token ID.
    token = canvas.tokens?.get?.(token.document.id) ?? token;
    effect.token = token;
    const transformationPending = performance.now() - effect.createdAt < (Math.max(0, Number(preset.transformAt) || 0) * 1000 + 5000);
    if ( !video.isConnected || !canvas?.ready || token.destroyed ) {
      removeEffect(key);
      return;
    }
    if (!effect.reverting && !transformationPending && !isActorTransformed(token.document?.actor, token)) fadeEffect(key);
    let opacityFactor = 1;
    if (effect.fadingAt !== undefined) {
      const now = performance.now();
      const t = Math.min(1, Math.max(0, (now - effect.fadingAt) / EFFECT_FADE_MS));
      opacityFactor = effect.reverting ? 1 - t * t * (3 - 2 * t) : 1 - t;
      if (effect.fadeIn) opacityFactor *= Math.min(1, (now - effect.createdAt) / 140);
    } else if (!sustainAura) {
      const animation = introVideo ?? video;
      if (Number.isFinite(animation.duration) && animation.duration > 0) {
        const remaining = Math.max(0, animation.duration - animation.currentTime);
        opacityFactor = Math.min(1, remaining * 1000 / EFFECT_FADE_MS);
        if (opacityFactor < 1) effect.stopAudio?.();
      }
    }
    const drawing = formDraws.has(token);
    // A replacement placeable can be invisible until its first draw. Use
    // the same sight gate as the portrait snapshots throughout the handoff.
    const visible = drawing ? token.isVisible !== false : token.visible !== false;
    const opacity = visible ? (preset.opacity ?? 1) * opacityFactor : 0;
    video.style.opacity = String(introVideo ? 0 : opacity);
    if (introVideo) {
      introVideo.style.opacity = String(opacity);
      if (hideOutline) {
        // Trim only the baked outline when it is exposed. The portal and
        // the impact flash use the same pixels during the windup.
        const t = introVideo.currentTime;
        introVideo.style.maskImage = t < 2.55 || t >= 5.70
          ? "radial-gradient(circle closest-side, transparent 26%, black 29%)" : "";
        if (t >= 6.17) introVideo.style.opacity = "0";
      }
    }
    const point = canvas.stage.worldTransform.apply(token.center);
    const zoom = canvas.stage.scale.x;
    const now = performance.now();
    const worldSize = now < effect.holdUntil ? effect.size.from
      : updateEffectSize(effect.size, tokenEffectSize(token), now);
    if (effect.ground) {
      try {
        effect.ground.update({token, clock: introVideo ?? video, intro: !!introVideo, size: worldSize, opacity});
      } catch (error) {
        console.warn(MODULE_ID, "Floor playback failed", error);
        effect.ground.destroy();
        effect.ground = null;
      }
    }
    const size = worldSize * zoom * (Number(preset.scale) || 1);
    video.style.width = `${size}px`;
    video.style.height = `${size}px`;
    video.style.left = `${point.x}px`;
    video.style.top = `${point.y}px`;
    if ( introVideo ) {
      introVideo.style.width = `${size}px`;
      introVideo.style.height = `${size}px`;
      introVideo.style.left = `${point.x}px`;
      introVideo.style.top = `${point.y}px`;
    }
    if (effect.spill) {
      const hold = effect.reverting && now < effect.holdUntil + EFFECT_RESIZE_MS/2;
      if (hold) effect.figure = effect.outgoingFigure;
      else if (!drawing) {
        // The texture can disappear before draw() hides the placeable, or
        // resolve to a temporary blank while the snapshots are crossfading.
        // Keep sampling the moving effect with the last usable silhouette.
        const figure = figurineProfile(token, preset.id);
        const swapping = crossfadeTokens.has(key) || formDraws.has(token);
        if (figure || !swapping) effect.figure = figure;
      }
      try {
        effect.spill.update(introVideo ?? video, effect.figure, !!introVideo);
      } catch (error) {
        // If a browser rejects canvas sampling, keep normal playback and cleanup intact.
        effect.spill.destroy();
        effect.spill = null;
        console.warn(MODULE_ID, "Using the original aura for this token", error);
      }
    }
    effect.frame = requestAnimationFrame(update);
  };
  activeEffects.set(key, effect);
  effect.frame = requestAnimationFrame(update);
}

function fadeEffect(key, holdMs = 0) {
  const effect = activeEffects.get(key);
  if (!effect || effect.fadingAt !== undefined) return;
  effect.fadingAt = performance.now() + holdMs;
  if (effect.reverting) {
    effect.audioTimer = setTimeout(() => {
      effect.endRevertAudio?.();
      effect.stopAudio?.();
    }, holdMs);
  } else effect.stopAudio?.();
  effect.fadeTimer = setTimeout(() => {
    if (activeEffects.get(key) === effect) removeEffect(key);
  }, holdMs + EFFECT_FADE_MS);
}

function removeEffect(key) {
  transformationCues.get(key)?.release();
  const effect = activeEffects.get(key);
  if ( !effect ) return;
  clearTimeout(effect.audioTimer);
  effect.endRevertAudio?.();
  effect.stopAudio?.();
  clearTimeout(effect.fadeTimer);
  cancelAnimationFrame(effect.frame);
  effect.spill?.destroy();
  effect.video.remove();
  effect.ground?.destroy();
  effect.introVideo?.remove();
  activeEffects.delete(key);
  if ( !activeEffects.size ) {
    effectLayer?.remove();
    effectLayer = null;
  }
}

function asElement(value) {
  if ( value instanceof HTMLElement ) return value;
  if ( value?.[0] instanceof HTMLElement ) return value[0];
  return null;
}

Hooks.on("canvasTearDown", () => {
  manualVisuals.clear();
  cancelTokenCrossfades();
  for ( const key of [...activeEffects.keys()] ) removeEffect(key);
  transformationAudio?.stopAll();
});
