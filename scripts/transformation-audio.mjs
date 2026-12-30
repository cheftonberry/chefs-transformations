import {getAnimationCatalog} from "./animation-catalog.mjs";

const MODULE_ID = "chefs-transformations";
const CHANNEL = `module.${MODULE_ID}`;
const INTRO_DEFAULT = 50;
const SUSTAIN_DEFAULT = 35;

export function registerAudioSettings(game, onChange) {
  // Older Foundry clients have device settings but no per-user storage.
  const scope = globalThis.CONST?.SETTING_SCOPES?.USER ?? "client";
  for (const [key, name, hint, level] of [
    ["introVolume", "Transformation volume", "Controls the intro and revert for you. Set to 0 to silence it.", INTRO_DEFAULT],
    ["sustainVolume", "Transformation sustain volume", "Sets the level after the intro. Overlapping auras play more quietly.", SUSTAIN_DEFAULT]
  ]) {
    game.settings.register(MODULE_ID, key, {
      name, hint, scope, config: true, type: Number, default: level,
      range: {min: 0, max: 100, step: 1}, onChange
    });
  }
}

function readGain(game, key, fallback) {
  const value = game.settings.get(MODULE_ID, key);
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) / 100 : fallback / 100;
}

export const SETTLE_MS = 2000;
const REBALANCE_MS = 900;
const warn = error => console.warn("chefs-transformations | Audio playback failed", error);

// Socket messages identify the animation. Every client resolves its own catalog
// and preloads both phases while the initiating client waits for the video.
export function createTransformationAudio(game) {
  const active = new Map();
  let introGain = readGain(game, "introVolume", INTRO_DEFAULT);
  let sustainGain = readGain(game, "sustainVolume", SUSTAIN_DEFAULT);

  function adjustIntro(track) {
    if (track.target === introGain) return;
    track.target = introGain;
    track.sound.fade(introGain, {from: track.sound.volume, duration: 150}).catch(warn);
  }

  // Read this listener's values even when a setting update came from another user.
  function refreshVolume() {
    introGain = readGain(game, "introVolume", INTRO_DEFAULT);
    sustainGain = readGain(game, "sustainVolume", SUSTAIN_DEFAULT);
    for (const entry of active.values()) {
      if ((entry.phase === "intro" || entry.phase === "revert") && entry.current?.playing) adjustIntro(entry.current);
    }
    balanceSustains();
  }

  // Count only playing sustain tracks, once per transformation on this client.
  // Reduce stacked ambience more than equal-power mixing for similar sounds.
  function balanceSustains() {
    const tracks = Array.from(active.values(), entry => entry.current).filter(track => track?.looping);
    if (!tracks.length) return;
    const target = sustainGain / (tracks.length ** 0.7);
    for (const track of tracks) {
      if (track.target === target) continue;
      const duration = track.target === undefined ? SETTLE_MS : REBALANCE_MS;
      track.target = target;
      // Foundry replaces a pending fade. Capture its current gain before cancellation.
      track.sound.fade(target, {from: track.sound.volume, duration}).catch(warn);
    }
  }

  function prepare(src) {
    if (!src) return null;
    try {
      const sound = game.audio.create({src, singleton: false, context: game.audio.interface});
      const loaded = Promise.resolve(sound.load()).then(() => true, error => { warn(error); return false; });
      return {sound, loaded};
    } catch (error) { warn(error); return null; }
  }

  async function stop(track, fade) {
    if (!track?.started) return;
    try { await track.sound.stop({fade}); } catch (error) { warn(error); }
  }

  async function receive(message) {
    if (typeof message?.id !== "string") return;
    const {id, action} = message;
    if (action === "prepare") {
      if (active.has(id)) return;
      const catalog = getAnimationCatalog();
      if (!Object.hasOwn(catalog, message.animationId)) return;
      const preset = catalog[message.animationId];
      active.set(id, {
        tokenUuid: message.tokenUuid,
        muteSustain: message.muteSustain === true,
        intro: prepare(preset.introAudioSrc),
        sustain: message.sustain === true ? prepare(preset.sustainAudioSrc) : null
      });
      return;
    }
    const entry = active.get(id);
    if (!entry) return;
    if (action === "stop") {
      active.delete(id);
      if (entry.current?.looping) balanceSustains();
      return stop(entry.current, 750);
    }
    if (action !== "intro" && action !== "sustain") return;
    if (entry.phase === action || entry.phase === "sustain") return;
    entry.phase = action;
    void stop(entry.current, 30);
    const track = entry.current = entry[action];
    const startedAt = performance.now();
    if (!track || !(await track.loaded) || active.get(id) !== entry || entry.current !== track) return;
    // If loading took part of the clip, skip the missed audio instead of
    // playing the impact late, especially after browser audio unlock.
    const elapsed = (performance.now() - startedAt) / 1000;
    const duration = track.sound.duration;
    const fading = action === "sustain" && entry.muteSustain;
    const loop = action === "sustain" && !fading;
    if (fading && elapsed * 1000 >= SETTLE_MS) return;
    if (!loop && duration > 0 && elapsed >= duration) return;
    const offset = duration > 0 ? elapsed % duration : 0;
    track.started = true;
    // Match the intro at the handoff, scaling the transition down for quiet
    // sustain settings. A zero setting must never produce a full-volume burst.
    let volume = introGain;
    if (action === "intro") track.target = introGain;
    else {
      volume = Math.min(introGain, sustainGain / (SUSTAIN_DEFAULT / 100));
      if (fading) volume *= 1 - elapsed * 1000 / SETTLE_MS;
    }
    await track.sound.play({volume, loop, offset});
    if (active.get(id) !== entry || entry.current !== track) return stop(track, 0);
    if (action === "intro") {
      track.playing = true;
      adjustIntro(track); // Settings may have changed while play() was pending.
      return;
    }
    // Fade a single pass without counting it toward the other auras' gain.
    if (fading) {
      await stop(track, Math.max(0, SETTLE_MS - (performance.now() - startedAt)));
      if (active.get(id) === entry) active.delete(id);
      return;
    }
    if (loop) {
      track.looping = true;
      balanceSustains();
    }
  }
  function dispatch(message) {
    receive(message).catch(warn);
    try { game.socket.emit(CHANNEL, message); } catch (error) { warn(error); }
  }
  game.socket.on(CHANNEL, message => receive(message).catch(warn));
  return {
    refreshVolume,
    // Token updates already reach every viewer. Use the local sustain file
    // at transformation gain without broadcasting another intro or loop.
    revert(effect) {
      const src = effect.preset.sustainAudioSrc;
      if (!src || !game.audio) return;
      const uuid = effect.audioTokenUuid ?? effect.token.document.uuid;
      const current = [...active].find(([, e]) => e.tokenUuid === uuid && e.current?.looping);
      const track = current?.[1].current ?? prepare(src);
      if (!track) return;
      if (current) {
        active.delete(current[0]); // The original socket stop must not cut off the revert.
        track.looping = false;
        balanceSustains();
      }
      const key = Symbol("revert");
      const entry = {phase: "revert", current: track};
      active.set(key, entry);
      const start = performance.now();
      const play = async () => {
        if (!current) {
          if (!await track.loaded || !active.has(key)) return;
          const duration = track.sound.duration;
          const elapsed = (performance.now() - start) / 1000;
          const offset = duration > 0 ? (effect.video.currentTime || elapsed) % duration : 0;
          track.started = true;
          await track.sound.play({volume: 0, loop: true, offset});
          if (!active.has(key)) return stop(track, 0);
        }
        track.playing = true;
        track.target = undefined;
        adjustIntro(track);
      };
      play().catch(warn);
      return () => {
        if (active.delete(key)) void stop(track, 750);
      };
    },
    // Bind just one clock per transformation, including actors with several tokens.
    bind(effect) {
      const {preset, introVideo, video} = effect;
      // A silent form still runs its visuals, but no client needs an audio cue.
      if (preset.muteTransformation) return;
      const sustain = preset.sustainAura !== false && !!preset.sustainAudioSrc;
      if (!preset.introAudioSrc && !sustain) return;
      const id = foundry.utils.randomID();
      let stopped = false;
      dispatch({action: "prepare", id, tokenUuid: effect.token?.document?.uuid, animationId: preset.id, sustain, muteSustain: preset.muteSustain === true});
      const intro = () => { if (!stopped) dispatch({id, action: "intro"}); };
      const loop = () => { if (!stopped) dispatch({id, action: "sustain"}); };
      const finish = () => {
        if (stopped) return;
        stopped = true;
        introVideo?.removeEventListener("playing", intro);
        video.removeEventListener("playing", loop);
        introVideo?.removeEventListener("ended", finish);
        introVideo?.removeEventListener("error", finish);
        dispatch({id, action: "stop"});
      };
      introVideo?.addEventListener("playing", intro, {once: true});
      if (sustain) video.addEventListener("playing", loop, {once: true});
      else introVideo?.addEventListener("ended", finish, {once: true});
      if (!sustain) introVideo?.addEventListener("error", finish, {once: true});

      effect.stopAudio = finish;
    },
    stopAll() {
      // No survivors to rebalance during canvas teardown.
      for (const entry of active.values()) void stop(entry.current, 750);
      active.clear();
    }
  };
}
