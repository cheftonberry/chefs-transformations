import {galleryThumbnail, openAnimationGallery} from "./animation-gallery.mjs";
import {getAnimationCatalog} from "./animation-catalog.mjs";
const MODULE_ID = "chefs-transformations";

// Fit transparent token silhouettes inside a circle, independent of the padding
// in the source file. Sample a small square matching CSS object-fit: contain.
function portraitTransform(img) {
  const size = 96;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d", {willReadFrequently: true});
  if (!ctx) return "";
  const ratio = size / Math.max(img.naturalWidth, img.naturalHeight);
  const w = img.naturalWidth * ratio, h = img.naturalHeight * ratio;
  ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
  let pixels;
  try { pixels = ctx.getImageData(0, 0, size, size).data; }
  catch { return ""; } // Cross-origin artwork can still use the CSS fit.
  let left = size, top = size, right = -1, bottom = -1, count = 0;
  const edges = [];
  for (let y = 0; y < size; y++) {
    let start = size, end = -1;
    for (let x = 0; x < size; x++) {
      if (pixels[(y * size + x) * 4 + 3] < 28) continue;
      start = Math.min(start, x);
      end = x;
      count++;
    }
    if (end < 0) continue;
    edges.push([start, end, y]);
    left = Math.min(left, start);
    right = Math.max(right, end);
    top = Math.min(top, y);
    bottom = y;
  }
  // Full portraits should keep filling the frame.
  if (!count || count >= w * h * 0.97) return "";
  const cx = (left + right) / 2, cy = (top + bottom) / 2;
  let radius = 0;
  for (const [start, end, y] of edges) {
    radius = Math.max(radius, Math.hypot(Math.max(cx - start, end - cx), y - cy));
  }
  const scale = Math.min(5, size * 0.455 / (radius + 0.7));
  const shift = center => ((size - 1) / 2 - center) * scale * 100 / size;
  return `translate(${shift(cx)}%, ${shift(cy)}%) scale(${scale})`;
}

// Share measurements across duplicate forms and redraws within this dialog.
export function createPortraitFitter() {
  const cache = new Map();
  return img => {
    const fit = () => {
      if (!img.isConnected || !img.naturalWidth) return;
      const src = img.currentSrc || img.src;
      if (!cache.has(src)) cache.set(src, portraitTransform(img));
      img.style.transform = cache.get(src);
    };
    const fallback = () => {
      img.onerror = null;
      img.src = "icons/svg/mystery-man.svg";
    };
    img.onload = fit;
    img.onerror = fallback;
    if (img.complete && img.hasAttribute("src")) {
      if (img.naturalWidth) fit();
      else fallback();
    }
  };
}

export function readTransformationPresets(actor) {
  const entries = actor?.getFlag(MODULE_ID, "transformationPresets");
  return Array.isArray(entries) ? entries.filter(entry => entry?.id && entry?.actorUuid)
    .map(({id, actorUuid, name, settings, animationPresetId, sustainAura, muteTransformation, muteSustain}) =>
      ({id, actorUuid, name, settings, animationPresetId, sustainAura, muteTransformation, muteSustain})) : [];
}

export function escapePresetText(value) {
  return String(value ?? "").replace(/[&<>'"]/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"
  })[char]);
}

async function configureNativeDndPreset(host, source) {
  const api = globalThis.dnd5e ?? game.dnd5e;
  const dialog = api?.applications?.actor?.TransformDialog;
  if (!dialog?.promptSettings) throw new Error("D&D5e's transformation settings dialog is unavailable.");
  const Setting = api?.dataModels?.settings?.TransformationSetting;
  const systemDefaults = game.settings.get("dnd5e", "transformationSettings");
  const settings = Setting ? new Setting(systemDefaults?.toObject?.() ?? systemDefaults ?? {}) : undefined;
  // Foundry concatenates array options, so passing one button to promptSettings
  // leaves D&D5e's built-in Transform button visible beside Save Preset.
  class PresetTransformDialog extends dialog {
    _initializeApplicationOptions(options) {
      const configured = super._initializeApplicationOptions(options);
      configured.buttons = options.buttons.map(button => ({...button}));
      return configured;
    }
  }
  const chosen = await PresetTransformDialog.promptSettings(host, source, {
    transform: {settings},
    window: {title: "Configure Transformation Preset"},
    buttons: [{action: "submit", icon: "fa-solid fa-check", label: "Save Preset", type: "submit", default: true}]
  });
  return chosen?.toObject() ?? null;
}

async function configurePf2ePreset(host, source) {
  const state = {artwork: true, size: true, tokenName: true, vision: true, lighting: true};
  let saved = false;
  const content = `<div class="ctfx-pf2e-form">
    <div class="ctfx-pf2e-heading"><strong>${escapePresetText(host.name)} → ${escapePresetText(source.name)}</strong><p>The transformed token uses a temporary copy of ${escapePresetText(source.name)}'s complete actor sheet, including attacks, abilities, AC, saves, items, and spells. Reverting restores ${escapePresetText(host.name)}'s sheet.</p></div>
    <fieldset class="ctfx-pf2e-token-options"><legend>Token appearance</legend>
      <label><input type="checkbox" data-transfer="artwork" checked><span>Use target token artwork</span></label>
      <label><input type="checkbox" data-transfer="size" checked><span>Use target token dimensions</span></label>
      <label><input type="checkbox" data-transfer="tokenName" checked><span>Use target token name</span></label>
      <label><input type="checkbox" data-transfer="vision" checked><span>Use target vision and detection</span></label>
      <label><input type="checkbox" data-transfer="lighting" checked><span>Use target token light</span></label>
    </fieldset>
  </div>`;
  const dialog = new foundry.applications.api.DialogV2({
    window: {title: "Configure PF2e Transformation"}, classes: ["ctfx-configuration"],
    position: {width: 540}, content,
    buttons: [
      {action: "save", label: "Save Preset", icon: "fa-solid fa-check", default: true,
        callback: () => { saved = true; }},
      {action: "cancel", label: "Cancel", type: "button"}
    ]
  });
  dialog.addEventListener("render", () => {
    for (const input of dialog.element.querySelectorAll("[data-transfer]"))
      input.addEventListener("change", () => { state[input.dataset.transfer] = input.checked; });
  });
  return new Promise(resolve => {
    dialog.addEventListener("close", () => resolve(saved ? state : null), {once: true});
    dialog.render({force: true});
  });
}

export async function configureTransformationTarget(host, source) {
  if (game.system.id === "dnd5e") return configureNativeDndPreset(host, source);
  if (game.system.id === "pf2e") return configurePf2ePreset(host, source);
  throw new Error("Transformation presets are supported only in D&D5e and PF2e.");
}

// The actor default and each form have their own animation and aura settings.
// Keep the editor in memory until the outer dialog saves the whole draft.
export function renderTransformationEditor(panel, actor, state) {
  const esc = escapePresetText;
  const campaignId = () => game.settings.get(MODULE_ID, "campaignPreset") ?? "";
  const defaultAnimationId = () => state.selected === "__campaign__" ? campaignId() : state.selected;
  const entries = state.transformationPresets;
  const active = () => entries.find(entry => entry.id === state.editing);
  const animationId = entry => entry?.animationPresetId ?? defaultAnimationId();
  const snapshot = entry => ({
    animationPresetId: animationId(entry),
    sustainAura: entry?.sustainAura ?? state.sustainAura,
    muteTransformation: entry?.muteTransformation ?? state.muteTransformation,
    muteSustain: entry?.muteSustain ?? state.muteSustain
  });
  const portraits = new Map();
  const fitPortrait = createPortraitFitter();
  let removed;
  const fallback = "icons/svg/mystery-man.svg";
  function updatePortraits() {
    for (const img of panel.querySelectorAll("[data-portrait]")) {
      const uuid = img.dataset.portrait;
      fitPortrait(img);
      if (!uuid) { img.src = actor.img || fallback; continue; }
      if (!portraits.has(uuid)) portraits.set(uuid, fromUuid(uuid).then(a => a?.img || fallback).catch(() => fallback));
      portraits.get(uuid).then(src => { if (img.isConnected) img.src = src; });
    }
  }

  function draw() {
    const catalog = getAnimationCatalog();
    const nameOf = id => !id ? "No animation" : catalog[id]?.name ?? "Pack unavailable";
    const entry = active();
    const id = animationId(entry);
    const settings = snapshot(entry);
    const thumb = galleryThumbnail(id);
    const inherits = state.selected === "__campaign__";
    const scroll = panel.querySelector(".ctfx-forms")?.scrollTop ?? 0;
    function row(form) {
      const selected = form === entry;
      return `<button type="button" class="ctfx-form-row" data-form="${esc(form?.id)}" aria-pressed="${selected}">
        <span class="ctfx-form-icon"><img alt="" data-portrait="${esc(form?.actorUuid)}" draggable="false"></span>
        <span><strong>${form ? esc(form.name) : "Actor default"}</strong>
        <small>${esc(nameOf(animationId(form)))}</small></span>
        ${selected ? '<i class="fa-solid fa-chevron-right" aria-hidden="true"></i>' : ""}
      </button>`;
    }
    function toggle(key, label, hint, checked, disabled = false) {
      return `<label class="ctfx-switch">
        <span><strong>${label}</strong><small>${hint}</small></span>
        <input type="checkbox" role="switch" data-ctfx="${key}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""}>
      </label>`;
    }
    panel.innerHTML = `<div class="ctfx-workspace">
      <aside class="ctfx-sidebar">
        ${row()}
        <div class="ctfx-section-title">Form presets <span>${entries.length}</span></div>
        ${removed ? '<button type="button" class="ctfx-undo"><i class="fa-solid fa-rotate-left"></i> Undo removal</button>' : ""}
        <div class="ctfx-forms">${entries.map(row).join("")}</div>
        <div class="ctfx-drop-actor" data-ctfx="drop-actor">
          <i class="fa-solid fa-user-plus" aria-hidden="true"></i>
          <strong>Drop an actor here</strong>
          <small>Drag from the Actors directory to copy these settings to a new form.</small>
        </div>
        ${toggle("gm-only", "GM only", state.transformationsGmOnly ? "Only GMs can transform." : "Owners can transform too.", state.transformationsGmOnly)}
      </aside>
      <section class="ctfx-inspector">
        <div class="ctfx-section-title">${entry ? "Form name" : "Actor default"}</div>
        ${entry ? `<div class="ctfx-name-row">
          <input type="text" data-ctfx="preset-name" aria-label="Form name" value="${esc(entry.name)}">
          <button type="button" data-ctfx="remove-preset" aria-label="Remove form" title="Remove form"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>
        </div>` : `<strong class="ctfx-actor-name">${esc(actor.name)}</strong>`}
        <div class="ctfx-pick">
          <div class="ctfx-current">
            ${thumb ? `<img src="${thumb}" alt="" draggable="false">` : '<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>'}
            <div><small>${!entry && inherits ? "Campaign animation" : "Animation"}</small>
            <strong>${esc(nameOf(id))}</strong></div>
            ${id || (!entry && inherits && campaignId()) ? '<button type="button" data-ctfx="clear" aria-label="Use no animation" title="Use no animation"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>' : ""}
          </div>
          <button type="button" class="ctfx-open-gallery"><i class="fa-solid fa-film" aria-hidden="true"></i> Animation Gallery</button>
        </div>
        ${toggle("sustainAura", "Sustain aura", "Keep the effect until this form reverts.", settings.sustainAura, !id)}
        ${toggle("muteTransformation", "Mute transformation", "Silence the intro, sustain and revert for everyone.", settings.muteTransformation, !id)}
        ${toggle("muteSustain", "Mute sustain", "Fade out after the intro and keep the revert silent.", settings.muteSustain, !id || !settings.sustainAura || settings.muteTransformation)}
        <div class="ctfx-defaults">
          <button type="button" data-ctfx="reset"><i class="fa-solid fa-arrow-rotate-left" aria-hidden="true"></i>
            ${entry ? "Copy actor default" : "Use campaign default"}</button>
          ${entry ? "" : `<small>${esc(nameOf(campaignId()))}</small>`}
        </div>
        ${entry && state.setCampaign ? `<small class="ctfx-pending">Saving will also set the campaign default to ${esc(nameOf(defaultAnimationId()))}.</small>` : ""}
        ${entry ? "" : `<label class="ctfx-publish"><input type="checkbox" data-ctfx="campaign" ${state.setCampaign ? "checked" : ""}> Set as campaign default on save</label>`}
      </section>
    </div>`;
    const get = key => panel.querySelector(`[data-ctfx="${key}"]`);
    const forms = panel.querySelector(".ctfx-forms");
    forms.scrollTop = scroll;
    updatePortraits();
    const undo = panel.querySelector(".ctfx-undo");
    if (undo) undo.onclick = () => {
      entries.splice(removed.index, 0, removed.entry);
      state.editing = removed.entry.id;
      removed = null;
      draw();
    };
    for (const item of panel.querySelectorAll("[data-form]")) item.onclick = () => {
      state.editing = item.dataset.form;
      draw();
      panel.querySelector('[data-form][aria-pressed="true"]').focus({preventScroll:true});
    };
    get("gm-only").onchange = event => {
      state.transformationsGmOnly = event.target.checked;
      event.target.closest("label").querySelector("small").textContent = state.transformationsGmOnly
        ? "Only GMs can transform." : "Owners can transform too.";
    };
    if (entry) {
      const name = get("preset-name");
      name.oninput = () => {
        if (name.value.trim()) entry.name = name.value.trim();
        forms.querySelector('[aria-pressed="true"] strong').textContent = entry.name;
      };
      name.onblur = () => { name.value = entry.name; };
      name.onkeydown = event => { if (event.key === "Enter") { event.preventDefault(); name.blur(); } };
      get("remove-preset").onclick = () => {
        const index = entries.indexOf(entry);
        if (index < 0) return;
        removed = {entry, index};
        entries.splice(index, 1);
        state.editing = entries[index]?.id ?? entries.at(-1)?.id;
        draw();
      };
    } else get("campaign").onchange = event => { state.setCampaign = event.target.checked; };

    const change = value => {
      if (!panel.isConnected || (entry && !entries.includes(entry))) {
        return ui.notifications.warn("Reopen the form to choose an animation.");
      }
      if (entry) entry.animationPresetId = value;
      else state.selected = value;
      state.editing = entry?.id;
      draw();
    };
    panel.querySelector(".ctfx-open-gallery").onclick = () => openAnimationGallery({
      initialId: id, onChoose: change, targetName: entry?.name ?? actor.name
    });
    const clear = get("clear");
    if (clear) clear.onclick = () => change("");
    get("reset").onclick = () => {
      if (entry) Object.assign(entry, snapshot());
      else {
        state.selected = "__campaign__";
        state.sustainAura = game.settings.get(MODULE_ID, "campaignSustainAura");
        state.muteTransformation = game.settings.get(MODULE_ID, "campaignMuteTransformation");
        state.muteSustain = game.settings.get(MODULE_ID, "campaignMuteSustain");
      }
      draw();
    };
    for (const key of ["sustainAura", "muteTransformation", "muteSustain"]) {
      get(key).onchange = event => {
        (entry ?? state)[key] = event.target.checked;
        // Preserve the loop preference when the whole transformation is muted.
        get("muteSustain").disabled = !id || !get("sustainAura").checked || get("muteTransformation").checked;
      };
    }
    const drop = get("drop-actor");
    drop.ondragover = event => { event.preventDefault(); drop.classList.add("is-over"); };
    drop.ondragleave = () => drop.classList.remove("is-over");
    drop.ondrop = async event => {
      event.preventDefault();
      event.stopPropagation();
      drop.classList.remove("is-over");
      if (!game.user.isGM || state.adding) return;
      const captured = snapshot(entry);
      state.adding = true;
      try {
        const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
        if (data?.type !== "Actor") return;
        const source = (data.uuid ? await fromUuid(data.uuid).catch(() => null) : null) ?? game.actors.get(data.id);
        if (!source || source.documentName !== "Actor" || source.uuid === actor.uuid || source.getFlag(MODULE_ID, "temporaryForm")) {
          return ui.notifications.warn("Drop a different, permanent actor to create a form.");
        }
        const settings = await configureTransformationTarget(actor, source);
        if (!settings || !panel.isConnected || !game.user.isGM) return;
        state.editing = foundry.utils.randomID();
        entries.push({id: state.editing, actorUuid: source.uuid, name: source.name, settings, ...captured});
        draw();
        panel.querySelector(".ctfx-forms").scrollTop = panel.querySelector(".ctfx-forms").scrollHeight;
        panel.querySelector('[data-ctfx="preset-name"]').select();
      } catch (error) { ui.notifications.error(error.message); console.error(error); }
      finally { state.adding = false; }
    };
  }
  draw();
}

