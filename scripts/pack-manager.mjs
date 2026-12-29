import "../libs/jszip.min.js";
import {galleryThumbnail, openAnimationGallery, packUpdate, refreshAnimationGallery} from "./animation-gallery.mjs";
import {animationLabel, getAnimationCatalog, validatePack} from "./animation-catalog.mjs";
const MODULE_ID = "chefs-transformations";
export const PACK_IMPORTS_ENABLED = true;
const STORAGE_ROOT = "chefs-transformations/animation-packs";
let busy = false;

const VIDEO_KEYS = ["introSrc", "src", "groundIntroSrc", "groundSrc"];
const SAFE_VIDEO = /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.webm$/;
const picker = () => foundry.applications.apps.FilePicker.implementation;
const currentPacks = () => game.settings.get(MODULE_ID, "installedPacks") ?? {};
const pathsOf = pack => [...new Set(pack.animations.flatMap(a => VIDEO_KEYS.map(k => a[k]).filter(Boolean)))];

const managedFiles = pack => [...new Set([...pathsOf(pack), ...(pack.retired ?? [])])];

function storagePath(id, pack) {
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(id) || !/^[a-zA-Z0-9_-]+$/.test(game.world.id))
    throw new Error("Invalid pack or world ID.");
  const parent = `${STORAGE_ROOT}/${id}/`;
  const target = parent + "world-" + game.world.id;
  if (!pack) return target;
  const files = managedFiles(pack);
  const folder = files[0]?.slice(parent.length).split("/")[0];
  const path = parent + folder;
  // Previous releases used Foundry's 16-character installation IDs.
  if (pack.id !== id || !files.length || (path !== target && !/^[A-Za-z0-9]{16}$/.test(folder))
    || files.some(f => !f.startsWith(path + "/") || !SAFE_VIDEO.test(f.slice(path.length + 1))))
    throw new Error("This installation has an unexpected storage path. Check its files on the host.");
  return path;
}

async function directory(path, create) {
  const api = picker();
  let current = "", listing;
  if (!create) listing = await api.browse("data", "", {extensions:[".webm"]});
  for (const part of path.split("/")) {
    if (listing && !listing.dirs.includes(current ? current + "/" + part : part) && !create) return null;
    current = current ? current + "/" + part : part;
    if (create && !listing?.dirs.includes(current)) {
      try { await api.createDirectory("data", current, {notify:false}); }
      catch { /* The browse below checks whether the directory already exists. */ }
    }
    listing = await api.browse("data", current, {extensions:[".webm"]});
    if (listing.target?.replace(/\/$/, "") !== current) throw new Error(`Cannot verify Data/${current}.`);
  }
  return listing;
}

async function readVideo(path) {
  const response = await fetch(foundry.utils.getRoute(path), {cache:"no-store", redirect:"error"});
  if (!response.ok) throw new Error(`Could not verify ${path} on the server.`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  checkVideo(bytes, path);
  return bytes;
}

function checkVideo(bytes, name) {
  if (bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3)
    throw new Error(`Not a WebM video: ${name}`);
}

function sameVideo(a,b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function uploadVideo(path, bytes) {
  const split = path.lastIndexOf("/");
  const file = new File([bytes], path.slice(split + 1), {type:"video/webm"});
  const result = await picker().upload("data", path.slice(0, split), file, {}, {notify:false});
  if (result?.path !== path) throw new Error(`Could not save the expected file ${file.name}.`);
}

async function restoreFiles(backups) {
  let failed = false;
  for (const [path, bytes] of backups) {
    try { await uploadVideo(path, bytes); }
    catch { failed = true; }
  }
  if (failed) throw new Error("Could not restore all files. Reimport the pack ZIP to repair this installation.");
}

function unchanged(snapshot) {
  if (!game.user.isGM || JSON.stringify(currentPacks()) !== snapshot)
    throw new Error("The pack library changed. Reopen the manager and try again.");
}

// Foundry can upload and list files, but has no file-delete operation.
// Limit the host's folder grant to animation-packs and never delete recursively.
async function locateVideo(root, path) {
  const parts = path.slice(STORAGE_ROOT.length + 1).split("/");
  const name = parts.pop();
  let dir = root;
  const parents = [];
  try {
    for (const part of parts) {
      parents.push([dir, part]);
      dir = await dir.getDirectoryHandle(part);
    }
    const handle = await dir.getFileHandle(name);
    return {dir, name, parents, handle};
  } catch (error) {
    if (error.name !== "NotFoundError") throw error;
    return null;
  }
}

async function existingFiles(paths) {
  const directories = new Map();
  const files = [];
  for (const path of paths) {
    const parent = path.slice(0, path.lastIndexOf("/"));
    if (!directories.has(parent)) directories.set(parent, await directory(parent, false));
    if (directories.get(parent)?.files.includes(path)) {
      files.push(path);
      continue;
    }
    // A filtered or stale FilePicker listing alone cannot prove deletion.
    const check = await fetch(foundry.utils.getRoute(path), {method:"HEAD", cache:"no-store", redirect:"error"});
    if (check.ok) files.push(path);
    else if (check.status !== 404 && check.status !== 410) throw new Error(`Cannot verify removal of ${path}.`);
  }
  return files;
}

async function deleteVideos(root, paths, snapshot, installed) {
  if (root && root.name !== "animation-packs") throw new Error(`Choose Data/${STORAGE_ROOT}.`);
  const present = await existingFiles(paths);
  if (!root && present.length) throw new Error("The host still has pack videos. Delete the listed files first and retry.");
  const plans = [];
  for (const path of present) {
    const file = await locateVideo(root, path);
    if (!file) throw new Error("Folder mismatch. Select the animation-packs folder for this Foundry server.");
    const local = await file.handle.getFile();
    const remote = await readVideo(path);
    if (local.size !== remote.length || !sameVideo(new Uint8Array(await local.arrayBuffer()), remote))
      throw new Error("The selected files do not match the server. Nothing was deleted.");
    plans.push({...file, path, local, remote});
  }
  const backups = new Map();
  try {
    for (const {dir, name, handle, path, local, remote} of plans) {
      unchanged(snapshot);
      const check = await handle.getFile();
      if (check.lastModified !== local.lastModified || check.size !== local.size ||
          !await handle.isSameEntry(await dir.getFileHandle(name))) throw new Error("Files changed. Retry removal.");
      await dir.removeEntry(name);
      backups.set(path, remote);
    }
    if ((await existingFiles(paths)).length) throw new Error("The server still reports these files. Check the selected folder.");
    unchanged(snapshot);
    await game.settings.set(MODULE_ID, "installedPacks", installed);
  } catch (error) {
    // Restore the actual selected directory if the wrong server copy was chosen.
    let restoreFailed = false;
    for (const {dir, name, path} of plans) {
      if (!backups.has(path)) continue;
      try {
        // Never overwrite a new file that appeared during rollback.
        try {
          await dir.getFileHandle(name);
          restoreFailed = true;
          continue;
        } catch (err) { if (err.name !== "NotFoundError") throw err; }
        const handle = await dir.getFileHandle(name, {create:true});
        const writer = await handle.createWritable();
        await writer.write(backups.get(path));
        await writer.close();
      } catch { restoreFailed = true; }
    }
    if (restoreFailed) throw new Error("Cleanup interrupted. Reimport the ZIP to restore missing videos.");
    throw error;
  }
  // Only prune empty subfolders. Other installs and user files are left intact.
  const pruned = new Set();
  for (const {parents, path} of plans) {
    let folder = path.slice(0, path.lastIndexOf("/"));
    for (const [dir,name] of parents.slice(1).reverse()) {
      if (pruned.has(folder)) break;
      pruned.add(folder);
      folder = folder.slice(0, folder.lastIndexOf("/"));
      try { await dir.removeEntry(name, {recursive:false}); }
      catch { break; }
    }
  }
}

export async function importTransformationPack(file, {onProgress = () => {}} = {}) {
  if (!PACK_IMPORTS_ENABLED) throw new Error("Animation pack importing is currently unavailable.");
  if (!game.user.isGM) throw new Error("Only a GM can install transformation packs.");
  if (busy) throw new Error("Another pack operation is in progress.");
  busy = true;
  try {
    if (!file?.name?.toLowerCase().endsWith(".zip") || file.size > 512 * 1024 * 1024)
      throw new Error("Choose a transformation pack ZIP smaller than 512 MB.");
    onProgress("Reading and validating the ZIP…");
    const zip = await globalThis.JSZip.loadAsync(await file.arrayBuffer());
    const entries = Object.values(zip.files).filter(e => !e.dir && /(^|\/)transformation-pack\.json$/.test(e.name));
    if (entries.length !== 1) throw new Error("The ZIP must contain exactly one transformation-pack.json.");
    const entry = entries[0], prefix = entry.name.slice(0, -"transformation-pack.json".length);
    if (entry._data?.uncompressedSize > 1024 * 1024) throw new Error("Pack manifest is too large.");
    const manifest = validatePack(JSON.parse(await entry.async("string")));
    const installed = structuredClone(currentPacks());
    const otherIds = new Set(Object.values(installed).filter(p => p.id !== manifest.id).flatMap(p => p.animations.map(a => a.id)));
    if (manifest.animations.some(a => otherIds.has(a.id))) throw new Error("An animation ID is already supplied by another pack.");
    const required = [...new Set(manifest.animations.flatMap(a => [a.introSrc, a.src, a.groundIntroSrc, a.groundSrc].filter(Boolean)))];
    let total = 0;
    for (const relative of required) {
      const asset = zip.file(prefix + relative);
      if (!asset || asset.dir || (asset.unsafeOriginalName && asset.unsafeOriginalName !== asset.name)) throw new Error(`Missing or unsafe asset: ${relative}`);
      const size = asset._data?.uncompressedSize;
      if (!Number.isFinite(size) || size > 64 * 1024 * 1024) throw new Error(`Video is too large: ${relative}`);
      total += size;
    }
    if (total > 512 * 1024 * 1024) throw new Error("Expanded pack exceeds 512 MB.");
    const snapshot = JSON.stringify(installed);
    const previous = Object.hasOwn(installed, manifest.id) ? installed[manifest.id] : null;
    const target = storagePath(manifest.id, previous);
    const paths = new Map(required.map(relative => [relative, target + "/" + relative]));
    if (new Set(required.map(s => s.toLowerCase())).size !== required.length)
      throw new Error("Two video names differ only by case.");
    // Reuse only the four known Golden file slots when switching pack versions.
    // Fresh installs use the filenames from the archive.
    if (previous && manifest.id === "patreon-paid") {
      for (const [oldStem, newStem] of [["super-saiyan-1", "golden"], ["super-saiyan", "golden-ii"]]) {
        const id = oldStem + "-transformation";
        const prior = previous.animations.find(a => a.id === id);
        const next = manifest.animations.find(a => a.id === id);
        if (!prior || !next) continue;
        for (const [key, suffix] of [["introSrc", "-transformation.webm"], ["src", "-powered.webm"]]) {
          const slots = [oldStem, newStem].map(stem => "assets/" + stem + suffix);
          if (slots.includes(next[key]) && slots.some(slot => prior[key] === target + "/" + slot))
            paths.set(next[key], prior[key]);
        }
      }
      if (new Set(paths.values()).size !== paths.size) throw new Error("Conflicting pack video paths.");
    }
    // Validate the complete archive before modifying any installed video.
    const videos = new Map();
    for (const relative of required) {
      const bytes = await zip.file(prefix + relative).async("uint8array");
      checkVideo(bytes, relative);
      videos.set(paths.get(relative), bytes);
    }
    const listings = new Map();
    const backups = new Map();
    let changed = 0, index = 0;
    try {
      for (const [path, bytes] of videos) {
        onProgress(`Checking video ${++index} of ${videos.size}…`);
        const parent = path.slice(0, path.lastIndexOf("/"));
        if (!listings.has(parent)) listings.set(parent, await directory(parent, true));
        const listing = listings.get(parent);
        if (listing.files.includes(path)) {
          const original = await readVideo(path);
          if (sameVideo(bytes, original)) continue;
          if (!previous || !managedFiles(previous).includes(path))
            throw new Error("A different file already exists outside this pack's catalog. Check the installation folder.");
          backups.set(path, original);
        }
        unchanged(snapshot);
        await uploadVideo(path, bytes);
        if (!sameVideo(bytes, await readVideo(path))) throw new Error("The server did not store the expected video.");
        changed++;
      }
      for (const animation of manifest.animations) {
        for (const key of VIDEO_KEYS) if (animation[key]) animation[key] = paths.get(animation[key]);
      }
      // Retain ownership of files retired by a newer manifest for later uninstall.
      const retired = previous ? managedFiles(previous).filter(path => !videos.has(path)) : [];
      const installedAt = changed || !previous ? new Date().toISOString() : previous.installedAt;
      installed[manifest.id] = {...manifest, installedAt, retired};
      onProgress("Saving the animation catalog…");
      unchanged(snapshot);
      await game.settings.set(MODULE_ID, "installedPacks", installed);
    } catch (error) {
      await restoreFiles(backups);
      throw error;
    }
    return manifest;
  } finally { busy = false; }
}

export async function removeTransformationPack(id, root, expectedPack) {
  if (!game.user.isGM) throw new Error("Only a GM can remove packs.");
  if (busy) throw new Error("Another pack operation is in progress.");
  busy = true;
  try {
    const installed = structuredClone(currentPacks());
    const pack = installed[id];
    if (!Object.hasOwn(installed, id) || !pack || (expectedPack && JSON.stringify(pack) !== expectedPack))
      throw new Error("Pack changed. Reopen the manager and try again.");
    storagePath(id, pack);
    const snapshot = JSON.stringify(installed);
    const paths = managedFiles(pack);
    delete installed[id];
    if (Object.values(installed).some(p => managedFiles(p).some(path => paths.includes(path))))
      throw new Error("Another installed pack uses these files.");
    await deleteVideos(root, paths, snapshot, installed);
  } finally { busy = false; }
}

async function confirmRemoval(pack, label) {
  const target = storagePath(pack.id, pack);
  const paths = managedFiles(pack);
  const present = await existingFiles(paths);
  const local = present.length > 0 && typeof globalThis.showDirectoryPicker === "function";
  const list = present.map(path => `<li>${foundry.utils.escapeHTML(path.slice(target.length + 1))}</li>`).join("");
  const content = !present.length
    ? `<p>The videos for <strong>${label}</strong> are already gone. Remove this pack from the world?</p>`
    : `<p>Uninstall <strong>${label}</strong> and permanently delete its ${present.length} installed videos? Keep your ZIP to reinstall.</p>
    <p>${local ? "Select the host’s <strong>animation-packs</strong> folder and allow changes. If access is blocked, delete the listed videos on the host and retry." : "Folder access is unavailable here. Open Foundry in Chrome on the host, or delete the listed videos on the server first."}</p>
    <p><code style="overflow-wrap:anywhere">Data/${STORAGE_ROOT}</code></p>
    <details><summary>Files in ${foundry.utils.escapeHTML(target.slice(STORAGE_ROOT.length + 1))}</summary>
    <ul style="max-height:160px;overflow:auto;overflow-wrap:anywhere">${list}</ul></details>
    <p>If another world shares this exact installation folder, deleting these videos will affect it too.</p>`;
  const result = await foundry.applications.api.DialogV2.confirm({
    window: {title: "Uninstall pack"}, content,
    yes: {label: local ? "Choose folder and delete" : "Verify removal", icon:"fa-solid fa-trash-can",
      callback: async () => {
        if (!local) return {root:null};
        try {
          const root = await globalThis.showDirectoryPicker({id:"ctfx-packs", mode:"readwrite"});
          return {root};
        } catch (error) {
          return error.name === "AbortError" ? false : {error};
        }
      }},
    no: {label:"Cancel", default:true}
  });
  if (result?.error) throw new Error("Folder access denied. Use Chrome on the host or remove the listed videos manually and retry.");
  return result;
}

const {ApplicationV2, HandlebarsApplicationMixin} = foundry.applications.api;

export class TransformationPackManager extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "chefs-transformations-pack-manager",
    classes: ["chefs-transformations-pack-manager-window"],
    window: {
      title: "Chef's Transformations — Manage Transformation Packs",
      icon: "fa-solid fa-box-open"
    },
    position: {width: 570},
    actions: {
      gallery: () => openAnimationGallery(),
      import: TransformationPackManager._onImport,
      remove: TransformationPackManager._onRemove
    }
  };

  static PARTS = {
    manager: {
      template: `modules/${MODULE_ID}/templates/pack-manager.hbs`
    }
  };

  async _prepareContext() {
    const titles = new Map([["patreon-paid", "Patreon Sous Chef Pack"], ["patreon-free", "Patreon Free Pack"]]);
    const installed = game.settings.get(MODULE_ID, "installedPacks") ?? {};
    const packs = Object.values(installed).map(({id, title, version, animations}) => ({
      id, title: titles.get(id) ?? title, version, count: animations.length, single: animations.length === 1,
      update: packUpdate(id, version),
      previews: animations.map(({id, name}) => ({src: galleryThumbnail(id), name: animationLabel(id, name)})).filter(p => p.src).slice(0, 5)
    }));
    return {packs, total: Object.keys(getAnimationCatalog(installed)).length};
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    const root = this.element.querySelector(".chefs-transformations-manager");
    const input = root.querySelector('input[name="transformationPack"]');
    const drop = root.querySelector("[data-drop]");
    const browse = root.querySelector("[data-browse]");
    browse.onclick = () => input.click();
    input.onchange = () => {
      if (input.files.length) this._selectPack(input.files[0]);
      input.value = "";
    };
    root.querySelector("[data-clear]").onclick = () => {
      this._selectPack(null);
      browse.focus();
    };
    drop.ondragover = event => {
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = this._pending ? "none" : "copy";
      drop.classList.toggle("dragging", !this._pending);
    };
    drop.ondragleave = event => {
      if (!drop.contains(event.relatedTarget)) drop.classList.remove("dragging");
    };
    drop.ondrop = event => {
      event.preventDefault();
      event.stopPropagation();
      drop.classList.remove("dragging");
      if (this._pending) return;
      const files = event.dataTransfer.files;
      if (files.length === 1) this._selectPack(files[0]);
      else this._selectPack(null, "Drop one pack ZIP at a time.");
    };
    this._selectPack(this._packFile);
  }

  _selectPack(file, error = "") {
    if (file && (!file.name.toLowerCase().endsWith(".zip") || file.size > 512 * 1024 * 1024)) {
      error = "Choose a transformation pack ZIP up to 512 MB.";
      file = null;
    }
    this._packFile = file;
    const drop = this.element.querySelector("[data-drop]");
    drop.classList.toggle("selected", !!file);
    drop.querySelector("[data-filename]").textContent = file?.name ?? "Drop a pack ZIP here or click to browse";
    drop.querySelector("[data-filesize]").textContent = file
      ? `${(file.size / 1048576).toFixed(1)} MB · Click to choose another file`
      : "Choose the ZIP from Patreon without extracting it.";
    drop.querySelector("[data-clear]").hidden = !file;
    this.element.querySelector('[data-action="import"]').disabled = !file || !!this._pending;
    this._status(error, !!error);
  }

  _status(message, error = false) {
    const status = this.element?.querySelector("[data-import-status]");
    if (!status?.isConnected) {
      if (error) ui.notifications.error(foundry.utils.escapeHTML(message));
      return;
    }
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle("error", error);
    requestAnimationFrame(() => {
      if (status.isConnected) this.setPosition({height: "auto"});
    });
  }

  _setPending(pending, button) {
    this._pending = pending;
    for (const control of this.element?.querySelectorAll(".chefs-transformations-manager :is(button,input)") ?? []) {
      control.disabled = pending || (control.dataset.action === "import" && !this._packFile);
    }
    button.setAttribute("aria-busy", String(pending));
    const importing = button.dataset.action === "import";
    button.querySelector("i").className = pending ? "fa-solid fa-spinner fa-spin"
      : importing ? "fa-solid fa-file-import" : "fa-solid fa-trash-can";
    if (importing) button.querySelector("span").textContent = pending ? "Importing…" : "Import pack";
  }

  async _offerReload(title, message) {
    const reload = await foundry.applications.api.DialogV2.confirm({
      window: {title},
      content: message,
      yes: {label: "Reload Foundry", icon: "fa-solid fa-arrows-rotate"},
      no: {label: "Later", icon: "fa-solid fa-clock"},
      defaultYes: true
    });
    if (reload) window.location.reload();
  }

  static async _onImport(_event, button) {
    if (this._pending || !this._packFile) return;
    this._setPending(true, button);
    let manifest;
    try {
      manifest = await importTransformationPack(this._packFile, {onProgress: message => this._status(message)});
      this._packFile = null;
    } catch (error) {
      this._status(`Import failed: ${error.message}`, true);
      return;
    } finally {
      this._setPending(false, button);
    }
    if (this.rendered) await this.render();
    const label = foundry.utils.escapeHTML(`${manifest.title} ${manifest.version}`);
    await this._offerReload("Pack installed",
      `<p><strong>${label}</strong> is installed. Reload Foundry now to use its animations?</p>`);
  }

  static async _onRemove(_event, button) {
    if (this._pending) return;
    this._setPending(true, button);
    const label = foundry.utils.escapeHTML(button.dataset.packName);
    try {
      const id = button.dataset.packId;
      const pack = currentPacks()[id];
      if (!pack || pack.id !== id) throw new Error("Pack is no longer installed.");
      const expected = JSON.stringify(pack);
      const confirmed = await confirmRemoval(pack, label);
      if (!confirmed) return;
      this._status(`Verifying and deleting ${button.dataset.packName}…`);
      await removeTransformationPack(id, confirmed.root, expected);
    } catch (error) {
      this._status(`Removal failed: ${error.message}`, true);
      return;
    } finally {
      this._setPending(false, button);
    }
    if (this.rendered) await this.render();
    await this._offerReload("Pack removed",
      `<p><strong>${label}</strong> was uninstalled and its videos are gone. Reload Foundry now to clear its animations from active tokens?</p>`);
  }
}

export function registerPackSettings() {
  game.settings.register(MODULE_ID, "installedPacks", {
    scope: "world", config: false, type: Object, default: {}, onChange: refreshAnimationGallery
  });
  if (!PACK_IMPORTS_ENABLED) return;
  game.settings.registerMenu(MODULE_ID, "transformationPackManager", {
    name: "Animation library", label: "Manage Transformation Packs", hint: "Preview animations, import Patreon ZIPs, or update packs for this world.",
    icon: "fa-solid fa-box-open", type: TransformationPackManager, restricted: true
  });
}
