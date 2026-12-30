import {getAnimationCatalog} from "./animation-catalog.mjs";
import {BUILTIN_PRESETS} from "./builtin-presets.mjs";

const MODULE_ID = "chefs-transformations";
const PREVIEW_REVISION = "131-eldritch";
const {ApplicationV2, HandlebarsApplicationMixin} = foundry.applications.api;

// Deliberately separate from the playable catalog. These are flattened samples,
// never pack assets. Only released packs with public previews belong here.
const groups = [
  {name: "Core", items: BUILTIN_PRESETS.map(({id, name}) => [id, name])},
  {packId: "patreon-free", version: "1.0.1", name: "Patreon Free Pack", url: "https://www.patreon.com/ChefsCauldron/posts/gift-for-free-2-173876408",
    items: [
      ["lightning-transformation", "Lightning Blue"],
      ["lightning-cyan-violet-transformation", "Lightning Colorful"],
      ["black-fire-transformation", "Black Fire"],
      ["radiant-transformation", "Radiant"]
    ]},
  {packId: "patreon-free-2", version: "1.0.0", name: "Patreon Free Pack 2", url: "https://www.patreon.com/ChefsCauldron/posts/179727523",
    items: [
      ["water-ii-transformation", "Water II", "water-ii"],
      ["ice", "Ice", "ice"],
      ["werewolf-moonfang", "Werewolf", "moonfang"],
      ["arcane-bloom", "Arcane", "arcane"],
      ["eldritch-awakening", "Eldritch Awakening", "eldritch-awakening"]
    ]},
  {packId: "patreon-paid", version: "1.1.0", name: "Sous Chef Pack", url: "https://www.patreon.com/ChefsCauldron/posts/gift-for-sous-1-173873566",
    items: [
      ["super-saiyan-1-transformation", "Golden", "golden"],
      ["super-saiyan-transformation", "Golden II", "golden-ii"],
      ["necrotic-transformation", "Necrotic"],
      ["druid-fey-transformation", "Druid Fey"],
      ["blood-magic-transformation", "Blood Magic"]
    ]}
];

// Keep these versions in sync with the pack ZIPs for this module build.
// Only flag known packs with comparable numeric releases, never custom tags.
export function packUpdate(id, installedVersion) {
  const pack = groups.find(group => group.packId === id && group.version);
  if (!pack?.url || typeof installedVersion !== "string") return null;
  const installed = installedVersion.trim().replace(/^v/i, "");
  if (!/^\d{1,9}(?:\.\d{1,9}){0,2}$/.test(installed)) return null;
  const parts = installed.split(".").map(Number);
  const latest = pack.version.split(".").map(Number);
  for (let i = 0; i < latest.length; i++) {
    const current = parts[i] ?? 0;
    if (current === latest[i]) continue;
    if (current > latest[i]) return null;
    return {installed, version: pack.version, url: pack.url};
  }
  return null;
}

// Resolve media only from this module's preview list. Pack data determines
// availability, never the player source, even after an import or removal.
const previews = new Map(groups.flatMap(({items}) => items.map(([id, , fileStem]) => {
  const base = `modules/${MODULE_ID}/assets/gallery/${fileStem ?? id.replace(/-transformation$/, "")}`;
  return [id, {
    thumbnail: `${base}.webp?v=${PREVIEW_REVISION}`,
    video: `${base}.webm?v=${PREVIEW_REVISION}`
  }];
})));

export function galleryThumbnail(id) {
  return previews.get(id)?.thumbnail ?? null;
}

function galleryGroups() {
  const packs = game.settings.get(MODULE_ID, "installedPacks") ?? {};
  const catalog = getAnimationCatalog(packs);
  const result = groups.map(({items, ...group}) => {
    const clips = items.map(([id,name]) => ({
      id, name, installed: Object.hasOwn(catalog, id),
      thumbnail: galleryThumbnail(id)
    }));
    const count = clips.filter(clip => clip.installed).length;
    const complete = count === clips.length;
    const status = !group.packId ? "Included" : complete ? "Installed"
      : count ? `${count} of ${clips.length} installed` : "Not installed";
    const update = packUpdate(group.packId, packs[group.packId]?.version);
    // An older installed pack may lack clips shown in the current gallery.
    const url = complete || Object.hasOwn(packs, group.packId) ? null : group.url;
    return {...group, url, clips, status, complete, update};
  });
  // Packs without published previews remain selectable by name alone.
  const extra = Object.values(catalog).filter(({id}) => !previews.has(id));
  if (extra.length) result.push({name: "Other installed animations", status: "Installed", complete: true,
    clips: extra.map(({id, name}) => ({id, name, installed: true}))});
  return result;
}

// Browser UI restrictions are only a convenience. Keep this player on the
// flattened public samples, including for installed packs.
function setupGalleryPlayer(root, video) {
  const viewer = root.querySelector(".ctfx-viewer");
  const play = viewer.querySelector("[data-toggle-play]");
  const mute = viewer.querySelector("[data-toggle-mute]");
  const seek = viewer.querySelector("[data-seek]");
  const volume = viewer.querySelector("[data-volume]");
  const clock = viewer.querySelector("[data-clock]");
  const label = (button, text, icon) => {
    button.title = text;
    button.setAttribute("aria-label", text);
    button.firstElementChild.className = "fa-solid fa-" + icon;
  };
  const time = seconds => Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
  function updateTime() {
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    seek.disabled = !duration;
    seek.max = duration || 1;
    seek.value = video.currentTime;
    clock.textContent = time(video.currentTime) + " / " + time(duration);
    seek.setAttribute("aria-valuetext", clock.textContent);
  }
  function updatePlayback() {
    if (video.ended) label(play, "Replay preview", "rotate-right");
    else if (video.paused) label(play, "Play preview", "play");
    else label(play, "Pause preview", "pause");
  }
  function updateVolume() {
    const silent = video.muted || !video.volume;
    volume.value = video.muted ? 0 : video.volume;
    label(mute, silent ? "Unmute preview" : "Mute preview", silent ? "volume-xmark" : "volume-high");
  }
  function toggle() {
    if (video.paused || video.ended) video.play().catch(updatePlayback);
    else video.pause();
  }
  play.addEventListener("click", toggle);
  viewer.querySelector("[data-surface]").addEventListener("click", toggle);
  seek.addEventListener("input", () => {
    if (Number.isFinite(video.duration)) video.currentTime = seek.valueAsNumber;
  });
  mute.addEventListener("click", () => {
    const silent = video.muted || !video.volume;
    if (!video.volume) video.volume = 1;
    video.muted = !silent;
  });
  volume.addEventListener("input", () => {
    video.volume = volume.valueAsNumber;
    video.muted = !video.volume;
  });
  for (const event of ["loadedmetadata", "durationchange", "timeupdate", "seeking", "emptied"]) {
    video.addEventListener(event, updateTime);
  }
  for (const event of ["play", "pause", "ended", "emptied"]) video.addEventListener(event, updatePlayback);
  video.addEventListener("volumechange", updateVolume);
  for (const event of ["contextmenu", "dragstart"]) {
    root.addEventListener(event, e => {
      if (e.target.closest(".ctfx-viewer, [data-clip]")) e.preventDefault();
    });
  }
  updateTime();
  updatePlayback();
  updateVolume();
}

let gallery;
export function openAnimationGallery(options = {}) {
  if (!game.user.isGM) return;
  gallery ??= new AnimationGallery();
  gallery.selection = options;
  gallery.clipId = options.initialId;
  return gallery.render({force:true});
}

export function refreshAnimationGallery() {
  if (gallery?.rendered) gallery.render();
}

class AnimationGallery extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "ctfx-animation-gallery",
    classes: ["ctfx-gallery"],
    window: {title: "Chef’s Transformations — Animation Gallery", icon: "fa-solid fa-film", minimizable: false},
    position: {width: 924}
  };

  static PARTS = {
    gallery: {template: `modules/${MODULE_ID}/templates/animation-gallery.hbs`}
  };

  async _prepareContext() {
    return {groups: galleryGroups(), canChoose: Boolean(this.selection.onChoose)};
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    const root = this.element.querySelector(".ctfx-library");
    const video = root.querySelector("video");
    setupGalleryPlayer(root, video);
    const cards = Array.from(root.querySelectorAll("[data-clip]"));
    const apply = root.querySelector("[data-use]");
    const noPreview = root.querySelector("[data-no-preview]");
    const player = root.querySelector(".ctfx-viewer");
    const target = root.querySelector("[data-target]");
    if (target) {
      target.hidden = !this.selection.targetName;
      target.textContent = "Choosing for " + (this.selection.targetName ?? "");
    }
    const error = root.querySelector("[data-error]");
    const packLink = root.querySelector("[data-pack-link]");
    const clips = context.groups.flatMap(group => group.clips.map(clip => ({...clip, group})));
    const select = (clip, play) => {
      this.clipId = clip.id;
      const {group} = clip;
      for (const card of cards) card.setAttribute("aria-pressed", String(card.dataset.clip === clip.id));
      root.querySelector("[data-title]").textContent = clip.name;
      const source = clip.installed && group.update
        ? `Preview v${group.update.version} · Installed v${group.update.installed}`
        : clip.installed ? "Ready to use" : "Preview only";
      root.querySelector("[data-source]").textContent = group.name + " · " + source;
      if (apply) apply.hidden = !clip.installed;
      packLink.hidden = !group.url || clip.installed;
      if (!packLink.hidden) packLink.href = group.url;
      else packLink.removeAttribute("href");
      error.hidden = true;
      const preview = previews.get(clip.id);
      player.hidden = !preview;
      noPreview.hidden = !!preview;
      if (!preview) return this.stopPlayer();
      video.setAttribute("aria-label", clip.name + " preview");
      // Keep thumbnails on the cards. A poster flashes mid-animation art before frame zero.
      if (video.getAttribute("src") === preview.video && !video.error) {
        video.currentTime = 0;
      } else {
        video.src = preview.video;
      }
      if (play) video.play().catch(() => {});
    };
    video.addEventListener("error", () => { if (video.hasAttribute("src")) error.hidden = false; });
    cards.forEach(card => card.addEventListener("click", () => {
      select(clips.find(clip => clip.id === card.dataset.clip), true);
    }));
    apply?.addEventListener("click", () => {
      if (!game.user.isGM || !Object.hasOwn(getAnimationCatalog(), this.clipId)) {
        ui.notifications.warn("This animation is no longer available.");
        return refreshAnimationGallery();
      }
      this.selection.onChoose(this.clipId);
      this.close();
    });
    select(clips.find(clip => clip.id === this.clipId) ?? clips[0], false);
    // Reveal the saved choice within the pack list without moving the window.
    const list = root.querySelector(".ctfx-collections");
    const current = cards.find(card => card.dataset.clip === this.clipId);
    if (current && list.scrollHeight > list.clientHeight) {
      const row = current.closest("section");
      const anchor = row && row.offsetHeight <= list.clientHeight ? row : current;
      const bounds = list.getBoundingClientRect();
      const box = anchor.getBoundingClientRect();
      if (box.bottom > bounds.bottom || box.top < bounds.top)
        list.scrollTop += box.top - bounds.top;
    }
  }

  stopPlayer() {
    const video = this.element?.querySelector("video");
    if (!video) return;
    video.pause();
    video.removeAttribute("src");
    video.load();
  }

  async _preRender(context, options) {
    this.stopPlayer();
    return super._preRender(context, options);
  }

  async _preClose(options) {
    this.stopPlayer();
    if (gallery === this) gallery = null;
    return super._preClose(options);
  }
}
