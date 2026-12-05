/**
 * Rack shuffle animation — tiles arc from their pre-shuffle slots to shuffled slots.
 */
(function () {
  let audioContext = null;

  function getAudioContext() {
    if (window.GlobbleSound?.isMuted?.()) {
      return null;
    }
    // Prefer the shared game audio context so shuffle works after ambient unlock.
    if (typeof window.GlobbleSound?.playShuffleRustle === "function") {
      return null;
    }
    if (audioContext) {
      if (audioContext.state === "suspended") {
        void audioContext.resume().catch(() => {});
      }
      return audioContext;
    }
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      return null;
    }
    try {
      audioContext = new AudioContextClass();
      if (audioContext.state === "suspended") {
        void audioContext.resume().catch(() => {});
      }
      return audioContext;
    } catch {
      return null;
    }
  }

  function playBoing() {
    // Intentionally silent — shuffle uses GlobbleSound.playShuffleRustle.
  }

  function playDiceClatter() {
    // Silent — no shuffle/recall clacks.
  }

  function primeAudioFromShuffleControl(event) {
    const target = event.target;
    if (target instanceof Element && target.closest("#shuffleRackBtn")) {
      let bonusActive = false;
      try {
        bonusActive = sessionStorage.getItem("globble-bonus-active-v1") === "1";
      } catch {
        bonusActive = false;
      }
      if (
        !window.GlobbleSound?.isMuted?.() &&
        !window.GlobbleBonusRound?.isMainAmbientSuppressed?.() &&
        !bonusActive
      ) {
        window.GlobbleSound?.startAmbient?.();
      }
    }
  }

  // Audio must be unlocked during the player's gesture on mobile browsers.
  document.addEventListener("pointerdown", primeAudioFromShuffleControl, true);
  document.addEventListener("click", primeAudioFromShuffleControl, true);
  document.addEventListener("globble:soundchange", (event) => {
    if (!audioContext) {
      return;
    }
    if (event.detail?.muted) {
      void audioContext.suspend().catch(() => {});
    } else {
      void audioContext.resume().catch(() => {});
    }
  });

  function easeOutCubic(t) {
    return 1 - (1 - t) ** 3;
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  }

  const SHUFFLE_DURATION_MS = 880;
  const RECALL_DURATION_MS = 320;

  function shuffleFrameAt(t, state) {
    const jumpHeight = Math.max(44, state.h * 1.05);
    const dx = state.toX - state.x;
    const dy = state.toY - state.y;
    const travel = easeInOutCubic(t);
    const arc = Math.sin(Math.PI * t);
    const rotMax = Math.max(-7, Math.min(7, (state.srcSlot - state.destSlot) * 0.55));
    return {
      tx: dx * travel,
      ty: dy * travel - jumpHeight * arc,
      rot: rotMax * arc,
      scale: 1 + 0.05 * arc,
      z: 100 + state.destSlot
    };
  }

  function applyTransform(el, tx, ty, rot, scale, z) {
    el.style.transform = `translate3d(${tx}px, ${ty}px, 0) rotate(${rot}deg) scale(${scale})`;
    el.style.zIndex = String(z);
  }

  function naturalSlotPositions(rackEl) {
    return [...rackEl.querySelectorAll(".rack-slot")].map((slot) => {
      const slotRect = slot.getBoundingClientRect();
      const tileEl = slot.querySelector(".tile");
      const tileRect = tileEl?.getBoundingClientRect() || slotRect;
      return {
        x: tileRect.left,
        y: tileRect.top,
        w: tileRect.width,
        h: tileRect.height,
        toX: slotRect.left + (slotRect.width - tileRect.width) / 2,
        toY: slotRect.top + (slotRect.height - tileRect.height) / 2
      };
    });
  }

  function refreshDestPositions(rackEl, states) {
    const slots = [...rackEl.querySelectorAll(".rack-slot")];
    states.forEach((state) => {
      const slot = slots[state.destSlot];
      if (!slot) {
        return;
      }
      const slotRect = slot.getBoundingClientRect();
      state.toX = slotRect.left + (slotRect.width - state.w) / 2;
      state.toY = slotRect.top + (slotRect.height - state.h) / 2;
    });
  }

  function tileSlotKey(tile) {
    if (!tile) {
      return null;
    }
    return `${tile.letter}|${tile.value}|${tile.isBlank ? 1 : 0}`;
  }

  function domTileKeyFromEl(tileEl) {
    if (!tileEl) {
      return null;
    }
    const isBlank = tileEl.classList.contains("tile-blank");
    const valueEl = tileEl.querySelector(".value");
    const letterEl = valueEl?.previousElementSibling;
    let letter = letterEl?.textContent?.trim() ?? "";
    if (isBlank && !letter) {
      letter = "?";
    }
    const value = Number(valueEl?.textContent ?? 0);
    return `${letter}|${value}|${isBlank ? 1 : 0}`;
  }

  function rackDomMatchesRack(rackEl, rack, rackSize) {
    if (!rackEl || !Array.isArray(rack)) {
      return false;
    }
    const size = rackSize ?? rack.length;
    for (let i = 0; i < size; i += 1) {
      const slot = rackEl.querySelector(`.rack-slot[data-rack-slot="${i}"]`);
      if (!slot) {
        return false;
      }
      const tileEl = slot.querySelector(".tile");
      const t = rack[i] ?? null;
      if (!t && !tileEl) {
        continue;
      }
      if (!t || !tileEl) {
        return false;
      }
      if (tileSlotKey(t) !== domTileKeyFromEl(tileEl)) {
        return false;
      }
    }
    return true;
  }

  function shuffleInPlace(array) {
    for (let i = array.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [array[i], array[j]] = [array[j], array[i]];
    }
  }

  /** Mutates rack slot order; returns per-dest source slot indices for animation. */
  function shuffleRackInPlace(rack, rackSize) {
    const size = rackSize || rack?.length || 0;
    const slotSources = new Array(size).fill(null);
    if (!rack || size < 1) {
      return slotSources;
    }
    while (rack.length < size) {
      rack.push(null);
    }
    const occupied = [];
    for (let i = 0; i < size; i += 1) {
      if (rack[i]) {
        occupied.push(i);
      }
    }
    if (occupied.length < 2) {
      return slotSources;
    }
    const tiles = occupied.map((slot) => rack[slot]);
    const before = tiles.slice();
    const srcByTile = new Map(tiles.map((tile, j) => [tile, occupied[j]]));
    shuffleInPlace(tiles);
    if (tiles.every((tile, index) => tile === before[index])) {
      tiles.push(tiles.shift());
    }
    occupied.forEach((slot) => {
      rack[slot] = null;
    });
    occupied.forEach((destSlot, j) => {
      const tile = tiles[j];
      rack[destSlot] = tile;
      slotSources[destSlot] = srcByTile.get(tile);
    });
    return slotSources;
  }

  function computeSlotSources(before, after, rackSize) {
    const size = rackSize || Math.max(before?.length || 0, after?.length || 0);
    const sources = new Array(size).fill(null);
    const usedSrc = new Array(size).fill(false);

    for (let dest = 0; dest < size; dest += 1) {
      if (!after[dest]) {
        continue;
      }
      const key = tileSlotKey(after[dest]);
      if (
        before[dest] &&
        !usedSrc[dest] &&
        tileSlotKey(before[dest]) === key
      ) {
        sources[dest] = dest;
        usedSrc[dest] = true;
        continue;
      }
      for (let src = 0; src < size; src += 1) {
        if (usedSrc[src] || !before[src]) {
          continue;
        }
        if (tileSlotKey(before[src]) === key) {
          sources[dest] = src;
          usedSrc[src] = true;
          break;
        }
      }
      if (sources[dest] === null) {
        sources[dest] = dest;
      }
    }
    return sources;
  }

  function buildStates(rackEl, slotSources) {
    const slotPositions = naturalSlotPositions(rackEl);
    const states = [];
    const size = slotPositions.length;

    for (let destSlot = 0; destSlot < size; destSlot += 1) {
      const srcSlot =
        slotSources && slotSources[destSlot] != null ? slotSources[destSlot] : destSlot;
      if (srcSlot === destSlot) {
        continue;
      }
      const srcSlotEl = rackEl.querySelector(`.rack-slot[data-rack-slot="${srcSlot}"]`);
      const destSlotEl = rackEl.querySelector(`.rack-slot[data-rack-slot="${destSlot}"]`);
      const tileEl = srcSlotEl?.querySelector(".tile");
      const from = slotPositions[srcSlot];
      const to = slotPositions[destSlot];
      if (!tileEl || !destSlotEl || !from || !to || from.w < 1 || from.h < 1) {
        continue;
      }
      states.push({
        el: tileEl,
        parent: destSlotEl,
        destSlot,
        srcSlot,
        x: from.x,
        y: from.y,
        w: from.w,
        h: from.h,
        toX: to.toX,
        toY: to.toY
      });
    }

    return states;
  }

  function captureTileTypography(tileEl) {
    const computed = getComputedStyle(tileEl);
    const letterEl =
      tileEl.querySelector(".value")?.previousElementSibling || tileEl.firstElementChild;
    const valueEl = tileEl.querySelector(".value");
    return {
      tileFontSize: computed.fontSize,
      letterFontSize: letterEl ? getComputedStyle(letterEl).fontSize : "",
      valueFontSize: valueEl ? getComputedStyle(valueEl).fontSize : ""
    };
  }

  function applyFrozenTypography(tileEl, typography) {
    if (!typography) {
      return;
    }
    if (typography.tileFontSize) {
      tileEl.style.fontSize = typography.tileFontSize;
    }
    const letterEl =
      tileEl.querySelector(".value")?.previousElementSibling || tileEl.firstElementChild;
    const valueEl = tileEl.querySelector(".value");
    if (letterEl && typography.letterFontSize) {
      letterEl.style.fontSize = typography.letterFontSize;
    }
    if (valueEl && typography.valueFontSize) {
      valueEl.style.fontSize = typography.valueFontSize;
    }
  }

  function clearPinnedStyles(el) {
    el.style.position = "";
    el.style.left = "";
    el.style.top = "";
    el.style.width = "";
    el.style.height = "";
    el.style.margin = "";
    el.style.pointerEvents = "";
    el.style.transform = "";
    el.style.zIndex = "";
    el.style.willChange = "";
    el.style.transformOrigin = "";
    el.style.transition = "";
    el.style.fontSize = "";
    el.querySelectorAll("span").forEach((span) => {
      span.style.fontSize = "";
    });
  }

  function pinTiles(rackEl, states) {
    const rackRect = rackEl.getBoundingClientRect();
    rackEl.style.minHeight = `${Math.max(rackRect.height, 44)}px`;
    rackEl.classList.add("rack-shuffling");
    states.forEach((state) => {
      state.typography = captureTileTypography(state.el);
      state.el.classList.add("tile-shuffle-active");
      applyFrozenTypography(state.el, state.typography);
      state.el.style.position = "fixed";
      state.el.style.left = `${state.x}px`;
      state.el.style.top = `${state.y}px`;
      state.el.style.width = `${state.w}px`;
      state.el.style.height = `${state.h}px`;
      state.el.style.margin = "0";
      state.el.style.boxSizing = "border-box";
      state.el.style.pointerEvents = "none";
      state.el.style.transformOrigin = "center center";
      state.el.style.transition = "none";
      state.el.style.willChange = "transform";
      state.el.style.backfaceVisibility = "hidden";
      state.el.style.zIndex = "10000";
      state.el.style.transform = "translate3d(0px, 0px, 0) rotate(0deg) scale(1)";
      document.body.appendChild(state.el);
    });
  }

  function unpinTiles(states) {
    states.forEach((state) => {
      finishMotion(state.el);
      state.el.classList.remove("tile-shuffle-active");
      clearPinnedStyles(state.el);
      state.parent.appendChild(state.el);
    });
  }

  const MOTION_SAMPLES = 48;

  function transformFor(frame) {
    return `translate3d(${frame.tx.toFixed(2)}px, ${frame.ty.toFixed(2)}px, 0) rotate(${frame.rot.toFixed(2)}deg) scale(${frame.scale.toFixed(4)})`;
  }

  function finishMotion(el) {
    const animations = el.getAnimations?.() || [];
    animations.forEach((animation) => {
      try {
        animation.commitStyles();
      } catch {
        // The finished pose is already the inline transform when commit is unavailable.
      }
      animation.cancel();
    });
  }

  function paintFrame(el, frame) {
    applyTransform(el, frame.tx, frame.ty, frame.rot, frame.scale, frame.z);
  }

  async function animateStates(states, durationMs, frameFn) {
    const canComposite = typeof states[0]?.el.animate === "function";
    if (!canComposite) {
      const start = performance.now();
      return new Promise((resolve) => {
        function tick(now) {
          const t = Math.min(1, (now - start) / durationMs);
          states.forEach((state) => paintFrame(state.el, frameFn(t, state)));
          if (t < 1) {
            requestAnimationFrame(tick);
          } else {
            states.forEach((state) => paintFrame(state.el, frameFn(1, state)));
            resolve();
          }
        }
        requestAnimationFrame(tick);
      });
    }

    await Promise.all(
      states.map((state) => {
        const keyframes = [];
        for (let i = 0; i <= MOTION_SAMPLES; i += 1) {
          const t = i / MOTION_SAMPLES;
          const frame = frameFn(t, state);
          if (i === 0) {
            state.el.style.zIndex = String(frame.z);
          }
          keyframes.push({ transform: transformFor(frame), offset: t });
        }
        const animation = state.el.animate(keyframes, {
          duration: durationMs,
          easing: "linear",
          fill: "forwards"
        });
        state.animation = animation;
        return animation.finished.catch(() => {});
      })
    );
  }

  function placeFixedProbe() {
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText =
      "position:fixed;left:0;top:0;width:0;height:0;margin:0;border:0;padding:0;pointer-events:none;";
    document.body.appendChild(probe);
    return probe;
  }

  function shiftStates(states, dx, dy) {
    if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25) {
      return;
    }
    states.forEach((state) => {
      state.x += dx;
      state.y += dy;
      state.toX += dx;
      state.toY += dy;
      state.el.style.left = `${state.x}px`;
      state.el.style.top = `${state.y}px`;
    });
  }

  function alignFixedPositions(states) {
    const probe = placeFixedProbe();
    const origin = probe.getBoundingClientRect();
    shiftStates(states, -origin.left, -origin.top);
    return probe;
  }

  function followRack(rackEl, states, probe) {
    const rackStart = rackEl.getBoundingClientRect();
    const probeStart = probe.getBoundingClientRect();
    let rackX = rackStart.left;
    let rackY = rackStart.top;
    let probeX = probeStart.left;
    let probeY = probeStart.top;
    const apply = () => {
      const rack = rackEl.getBoundingClientRect();
      const origin = probe.getBoundingClientRect();
      const dx = rack.left - rackX - (origin.left - probeX);
      const dy = rack.top - rackY - (origin.top - probeY);
      rackX = rack.left;
      rackY = rack.top;
      probeX = origin.left;
      probeY = origin.top;
      shiftStates(states, dx, dy);
    };
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", apply);
    viewport?.addEventListener("scroll", apply);
    window.addEventListener("resize", apply);
    return () => {
      viewport?.removeEventListener("resize", apply);
      viewport?.removeEventListener("scroll", apply);
      window.removeEventListener("resize", apply);
      probe.remove();
    };
  }

  function phoneLayout() {
    return window.matchMedia("(max-width: 900px), (pointer: coarse)").matches;
  }

  async function runRecallAnimation(states) {
    if (states.length === 0) {
      return;
    }

    await animateStates(states, RECALL_DURATION_MS, (t, state) => {
      const e = easeInOutCubic(t);
      const lift = Math.sin(t * Math.PI) * -18;
      const scale = 1 + Math.sin(t * Math.PI) * 0.045;
      return {
        tx: (state.toX - state.x) * e,
        ty: (state.toY - state.y) * e + lift,
        rot: (1 - e) * 7,
        scale,
        z: 100 + state.destSlot
      };
    });
  }

  function createRecallGhost(sourceEl, tile, fromRect) {
    let ghost;
    if (sourceEl instanceof Element) {
      ghost = sourceEl.cloneNode(true);
      ghost.removeAttribute("draggable");
      ghost.className = `${sourceEl.className} tile-shuffle-active`.replace(/\btile-drag-source\b/g, "").trim();
    } else if (tile) {
      ghost = document.createElement("div");
      ghost.className = "tile tile-shuffle-active";
      const isUnassignedBlank = tile.isBlank && tile.letter === "?";
      if (isUnassignedBlank) {
        ghost.classList.add("tile-blank");
      }
      const letterEl = document.createElement("span");
      letterEl.textContent = isUnassignedBlank ? "" : tile.letter;
      ghost.appendChild(letterEl);
      const valueEl = document.createElement("span");
      valueEl.className = "value";
      valueEl.textContent = tile.value;
      ghost.appendChild(valueEl);
    } else {
      return null;
    }
    ghost.setAttribute("aria-hidden", "true");
    ghost.style.position = "fixed";
    ghost.style.left = `${fromRect.left}px`;
    ghost.style.top = `${fromRect.top}px`;
    ghost.style.width = `${fromRect.width}px`;
    ghost.style.height = `${fromRect.height}px`;
    ghost.style.margin = "0";
    ghost.style.boxSizing = "border-box";
    ghost.style.pointerEvents = "none";
    ghost.style.transformOrigin = "center center";
    ghost.style.transition = "none";
    ghost.style.willChange = "transform";
    ghost.style.backfaceVisibility = "hidden";
    ghost.style.zIndex = "10000";
    ghost.style.transform = "translate3d(0px, 0px, 0) rotate(0deg) scale(1)";
    document.body.appendChild(ghost);
    return ghost;
  }

  async function playRecall(items, options = {}) {
    const { button } = options;
    const valid = (items || []).filter((item) => item.fromRect && item.toRect && item.tile);
    if (!valid.length) {
      return;
    }

    if (button) {
      button.disabled = true;
    }

    const states = [];
    valid.forEach((item, index) => {
      const ghost = createRecallGhost(item.tileEl, item.tile, item.fromRect);
      if (!ghost) {
        return;
      }
      states.push({
        el: ghost,
        x: item.fromRect.left,
        y: item.fromRect.top,
        toX: item.toRect.left,
        toY: item.toRect.top,
        destSlot: index,
        srcSlot: index
      });
    });

    try {
      await runRecallAnimation(states);
    } finally {
      states.forEach((state) => state.el.remove());
      if (button) {
        button.disabled = false;
      }
    }
  }

  async function runShuffleAnimation(rackEl, states) {
    if (states.length < 2) {
      return;
    }

    pinTiles(rackEl, states);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    refreshDestPositions(rackEl, states);
    const probe = alignFixedPositions(states);
    const stopFollow = phoneLayout() ? followRack(rackEl, states, probe) : () => probe.remove();

    try {
      await animateStates(states, SHUFFLE_DURATION_MS, (t, state) => shuffleFrameAt(t, state));
    } finally {
      stopFollow();
    }

    states.forEach((state) => {
      const frame = shuffleFrameAt(1, state);
      applyTransform(state.el, frame.tx, frame.ty, frame.rot, frame.scale, frame.z);
    });

    unpinTiles(states);
    rackEl.classList.remove("rack-shuffling");
    rackEl.classList.remove("is-shuffle-prep");
    rackEl.style.minHeight = "";
  }

  async function play(rackEl, options = {}) {
    if (!rackEl || rackEl.dataset.shuffling === "1") {
      return;
    }

    const { slotSources, button } = options;
    const states = buildStates(rackEl, slotSources);
    if (states.length < 2) {
      return false;
    }

    rackEl.classList.add("is-shuffle-prep");
    rackEl.dataset.shuffling = "1";
    if (button) {
      button.disabled = true;
    }

    try {
      await runShuffleAnimation(rackEl, states);
      return true;
    } finally {
      rackEl.dataset.shuffling = "0";
      rackEl.classList.remove("is-shuffle-prep");
    }
  }

  window.GlobbleRackShuffle = {
    play,
    playRecall,
    computeSlotSources,
    shuffleRackInPlace,
    rackDomMatchesRack
  };
})();
