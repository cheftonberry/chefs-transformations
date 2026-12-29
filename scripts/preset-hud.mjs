import {readTransformationPresets, escapePresetText, createPortraitFitter} from "./preset-configuration.mjs";

const MODULE_ID = "chefs-transformations";

export function canManageTransformations(actor, user = game.user) {
  if (!["dnd5e", "pf2e"].includes(game.system.id)) return false;
  if (!actor) return false;
  if (!user.isGM && actor.getFlag(MODULE_ID, "transformationsGmOnly") !== false) return false;
  return user.isGM || actor.testUserPermission(user, "OWNER");
}

export function canUseTransformations(actor, user = game.user) {
  return canManageTransformations(actor, user) && readTransformationPresets(actor).length > 0;
}

export function transformationHostActor(token) {
  const state = token?.document?.getFlag(MODULE_ID, "manualTransformation");
  if (state?.temporaryActorId && state.original?.actorId)
    return game.actors.get(state.original.actorId) ?? token.actor;
  return token?.actor;
}

function canOpenList(actor, token) {
  if (!canManageTransformations(actor)) return false;
  return game.user.isGM || canUseTransformations(actor) || Boolean(token.document.getFlag(MODULE_ID, "manualTransformation")
    || (game.system.id === "dnd5e" && actor.isPolymorphed));
}

export function registerTransformationHud(activate, revert, configure, resolveEffect) {
  Hooks.on("renderTokenHUD", (hud, html) => {
    const token = hud.object;
    const actor = transformationHostActor(token);
    if (!canOpenList(actor, token)) return;
    const button = $(`<div class="control-icon ctfx-hud-button" title="Transformations" role="button" tabindex="0" aria-label="Transformations"><i class="fa-solid fa-hurricane"></i></div>`);
    const open = event => {
      event.preventDefault(); event.stopPropagation();
      openTransformationList(token, activate, revert, configure, resolveEffect);
    };
    button.on("click", open);
    button.on("keydown", event => { if (["Enter", " "].includes(event.key)) open(event); });
    const root = $(html);
    const right = root.find(".col.right");
    if (right.length) right.append(button);
    else root.append(button);
  });
}

async function openTransformationList(token, activate, revert, configure, resolveEffect) {
  const actor = transformationHostActor(token);
  const current = token.document.getFlag(MODULE_ID, "manualTransformation") || (game.system.id === "dnd5e" && actor?.isPolymorphed);
  if (!canOpenList(actor, token)) return;
  const entries = readTransformationPresets(actor);
  const artwork = await Promise.all(entries.map(async entry => {
    try {
      const target = await fromUuid(entry.actorUuid);
      return target?.img || "icons/svg/mystery-man.svg";
    } catch { return "icons/svg/mystery-man.svg"; }
  }));
  const esc = escapePresetText;
  const rows = entries.map((entry, index) => {
    const {preset, muteTransformation} = resolveEffect(actor, entry);
    const name = preset?.name ?? "No animation";
    const muted = preset && muteTransformation;
    return `<button type="button" data-ctfx-preset="${esc(entry.id)}" ${current ? "disabled" : ""}>
      <span class="ctfx-form-icon"><img src="${esc(artwork[index])}" alt="" draggable="false"></span>
      <span><strong>${esc(entry.name)}</strong><small>${esc(name)}</small></span>
      ${muted ? '<i class="fa-solid fa-volume-xmark" title="Muted" aria-label="Muted"></i>' : ""}
      <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
    </button>`;
  }).join("");
  const content = `<div class="ctfx-hud-list">
    <div class="ctfx-hud-top">
      <span class="ctfx-form-icon"><img src="${esc(actor.img || "icons/svg/mystery-man.svg")}" alt="" draggable="false"></span>
      <strong>${esc(actor.name)}</strong>
      ${game.user.isGM ? '<button type="button" data-ctfx-configure title="Configure transformations" aria-label="Configure transformations"><i class="fa-solid fa-gear" aria-hidden="true"></i></button>' : ""}
    </div>
    <div class="ctfx-hud-body">
      ${current ? '<button type="button" data-ctfx-revert="true"><i class="fa-solid fa-rotate-left" aria-hidden="true"></i> Revert to original form</button>' : ""}
      ${!current && !entries.length ? '<p class="ctfx-empty-hud"><strong>No saved forms yet</strong>Use the gear to add your first form.</p>' : ""}
      ${entries.length ? `<div class="ctfx-hud-caption">Saved forms <span>${entries.length}</span></div>
        ${entries.length > 6 && !current ? '<input type="search" data-ctfx-search placeholder="Find a form or animation…" aria-label="Find a form or animation"><p class="ctfx-no-results" hidden>No matching forms.</p>' : ""}
        <div class="ctfx-hud-forms">${rows}</div>` : ""}
    </div>
  </div>`;
  const dialog = new foundry.applications.api.DialogV2({
    window: {title: "Transformations", icon: "fa-solid fa-hurricane"},
    classes: ["ctfx-configuration", "ctfx-form-menu"], position: {width: 380}, content,
    buttons: [{action: "close", label: "Close", type: "button"}]
  });
  dialog.addEventListener("render", () => {
    const search = dialog.element.querySelector("[data-ctfx-search]");
    if (search) {
      search.addEventListener("keydown", event => {
        if (event.key === "Enter") event.preventDefault();
      });
      search.addEventListener("input", () => {
        const query = search.value.trim().toLocaleLowerCase();
        let visible = 0;
        for (const choice of dialog.element.querySelectorAll("[data-ctfx-preset]")) {
          choice.hidden = !choice.textContent.toLocaleLowerCase().includes(query);
          if (!choice.hidden) visible++;
        }
        dialog.element.querySelector(".ctfx-no-results").hidden = visible > 0;
      });
    }
    dialog.element.querySelector("[data-ctfx-configure]")?.addEventListener("click", async () => {
      if (!game.user.isGM) return;
      // PF2e validates presets on the world actor, including for unlinked tokens.
      const currentActor = transformationHostActor(token);
      const host = game.system.id === "pf2e" && currentActor?.isToken
        ? game.actors.get(currentActor.id) : currentActor;
      if (!host || host.getFlag(MODULE_ID, "temporaryForm")) return;
      await dialog.close();
      configure(host);
    });
    const fitPortrait = createPortraitFitter();
    dialog.element.querySelectorAll(".ctfx-form-icon img").forEach(fitPortrait);
    dialog.element.querySelector('[data-ctfx-revert]')?.addEventListener("click", async () => {
      dialog.close();
      try { await revert(token); } catch (error) { ui.notifications.error(error.message); console.error(error); }
    });
    for (const button of dialog.element.querySelectorAll("[data-ctfx-preset]")) {
      button.addEventListener("click", async () => {
        const entry = entries.find(item => item.id === button.dataset.ctfxPreset);
        if (!entry || !canUseTransformations(transformationHostActor(token))) return;
        dialog.close();
        try { await activate(token, entry); } catch (error) { ui.notifications.error(error.message); console.error(error); }
      });
    }
  });
  dialog.render({force: true});
}
