/**
 * Board viewport: pinch-zoom anytime, Ctrl+scroll zoom, and pan while zoomed.
 * Dragging a tile over the board temporarily zooms under the ghost (WWF-style).
 */
(function boardZoom() {
  const PLACEMENT_ZOOM_SCALE = 1.88;
  const DRAG_FOCUS_SCALE = 1.78;
  const DRAG_FOCUS_SCALE_LERP = 0.24;
  const DRAG_FOCUS_SCALE_LERP_COARSE = 0.46;
  const DRAG_FOCUS_EDGE_PX = 52;
  const DRAG_FOCUS_EDGE_PAN_PX = 9;
  const DRAG_FOCUS_EDGE_PAN_PX_COARSE = 5;
  const DRAG_FOCUS_EDGE_PAN_BLEND = 0.42;
  const MIN_SCALE = 1;
  const MAX_SCALE = 2.4;
  const PLACEMENT_ANIM_MS = 280;
  /** Edge ring (CSS px) of the viewport that always starts a pan while zoomed. */
  const PAN_EDGE_GUTTER_PX = 40;

  const state = {
    wrap: null,
    stage: null,
    scale: 1,
    translateX: 0,
    translateY: 0,
    userOverridden: false,
    placementActive: false,
    lastPlacementTiles: [],
    lastBoardEl: null,
    gesture: null,
    suppressClick: false,
    animFrameId: null,
    animToken: 0,
    dragFocusActive: false,
    dragFocusPaused: false,
    dragFocusSnapshot: null,
    dropHoverCell: null,
    dragFocusRafId: null,
    dragFocusPending: null,
    fitButton: null,
    lastTapAt: 0,
    lastTapX: 0,
    lastTapY: 0,
    restW: 0,
    restH: 0,
    wrapResizePending: false
  };

  const VIEWPORT_LOCK =
    "width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover";

  function isCoarsePointer() {
    try {
      return (
        window.matchMedia("(pointer: coarse)").matches ||
        window.matchMedia("(hover: none)").matches
      );
    } catch {
      return false;
    }
  }

  function cancelAnim() {
    if (state.animFrameId != null) {
      cancelAnimationFrame(state.animFrameId);
      state.animFrameId = null;
    }
    state.animToken += 1;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function easeOutQuint(t) {
    return 1 - Math.pow(1 - t, 5);
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function getBoardEl() {
    return state.lastBoardEl || state.stage?.querySelector(".board") || null;
  }

  function getBoardLayout() {
    const wrap = state.wrap;
    const stage = state.stage;
    const board = getBoardEl();
    if (!wrap || !stage || !board) {
      return null;
    }

    return {
      wrapW: wrap.clientWidth,
      wrapH: wrap.clientHeight,
      stageLeft: stage.offsetLeft,
      stageTop: stage.offsetTop,
      stageW: stage.offsetWidth,
      stageH: stage.offsetHeight,
      boardLeft: board.offsetLeft,
      boardTop: board.offsetTop,
      boardW: board.offsetWidth,
      boardH: board.offsetHeight
    };
  }

  function getStageOrigin(layout) {
    return {
      x: layout.stageW / 2,
      y: layout.stageH / 2
    };
  }

  function getTranslateBounds(pose) {
    // Stage size is set in pixels from the wrap, so pan limits come from that box.
    let minX = pose.wrapW - pose.stageLeft - pose.stageW;
    let maxX = -pose.stageLeft;
    let minY = pose.wrapH - pose.stageTop - pose.stageH;
    let maxY = -pose.stageTop;

    // Scaled board fits inside the wrap → lock to the centered pose.
    if (minX > maxX) {
      const mid = (minX + maxX) / 2;
      minX = mid;
      maxX = mid;
    }
    if (minY > maxY) {
      const mid = (minY + maxY) / 2;
      minY = mid;
      maxY = mid;
    }

    return { minX, maxX, minY, maxY };
  }

  function syncLayoutZoom(scale) {
    if (!state.stage) {
      return;
    }
    state.stage.style.setProperty("--board-zoom", String(scale));
  }

  function boardAspectRows() {
    const raw = state.stage
      ? getComputedStyle(state.stage).getPropertyValue("--board-aspect-rows")
      : "";
    const rows = Number.parseFloat(raw);
    return Number.isFinite(rows) && rows > 0 ? rows : 19;
  }

  function baseStageSize() {
    const wrap = state.wrap;
    if (!wrap) {
      return { width: 0, height: 0 };
    }
    const wrapW = wrap.clientWidth;
    const wrapH = wrap.clientHeight;
    const rows = boardAspectRows();
    const cols = 15;
    if (wrapW < 8 || wrapH < 8) {
      return { width: 0, height: 0 };
    }
    const heightIfFullWidth = (wrapW * rows) / cols;
    if (heightIfFullWidth <= wrapH) {
      return { width: wrapW, height: heightIfFullWidth };
    }
    return { width: (wrapH * cols) / rows, height: wrapH };
  }

  function restSize() {
    if (state.restW >= 8 && state.restH >= 8) {
      return { width: state.restW, height: state.restH };
    }
    return baseStageSize();
  }

  function poseForScale(scale) {
    const base = restSize();
    const safeScale = clamp(scale, MIN_SCALE, MAX_SCALE);
    const stageW = base.width * safeScale;
    const stageH = base.height * safeScale;
    const wrapW = state.wrap?.clientWidth || 0;
    const wrapH = state.wrap?.clientHeight || 0;
    return {
      wrapW,
      wrapH,
      baseW: base.width,
      baseH: base.height,
      stageW,
      stageH,
      stageLeft: (wrapW - stageW) / 2,
      stageTop: (wrapH - stageH) / 2
    };
  }

  function writeStageSize() {
    if (!state.stage) {
      return;
    }
    // At rest, CSS sizes the stage from the tray. An inline pixel size captured
    // before the lobby closes stays small until the next tap.
    if (state.scale <= 1.001) {
      if (state.stage.style.width || state.stage.style.height) {
        state.stage.style.width = "";
        state.stage.style.height = "";
      }
      const w = state.stage.offsetWidth;
      const h = state.stage.offsetHeight;
      if (w >= 8 && h >= 8) {
        state.restW = w;
        state.restH = h;
      }
      return;
    }
    const base = restSize();
    if (base.width < 8 || base.height < 8) {
      return;
    }
    state.stage.style.width = `${base.width * state.scale}px`;
    state.stage.style.height = `${base.height * state.scale}px`;
  }

  function watchWrapSize() {
    if (!state.wrap || typeof ResizeObserver !== "function") {
      return;
    }
    let lastW = state.wrap.clientWidth;
    let lastH = state.wrap.clientHeight;
    const observer = new ResizeObserver(() => {
      const w = state.wrap.clientWidth;
      const h = state.wrap.clientHeight;
      if (Math.abs(w - lastW) < 1 && Math.abs(h - lastH) < 1) {
        return;
      }
      lastW = w;
      lastH = h;
      if (state.gesture || state.dragFocusActive) {
        state.wrapResizePending = true;
        return;
      }
      syncAfterWrapResize();
    });
    observer.observe(state.wrap);
  }

  function rememberCssRestSize() {
    if (!state.stage) {
      return;
    }
    const prevW = state.stage.style.width;
    const prevH = state.stage.style.height;
    state.stage.style.width = "";
    state.stage.style.height = "";
    const w = state.stage.offsetWidth;
    const h = state.stage.offsetHeight;
    state.stage.style.width = prevW;
    state.stage.style.height = prevH;
    if (w >= 8 && h >= 8) {
      state.restW = w;
      state.restH = h;
    }
  }

  function syncAfterWrapResize() {
    if (state.scale > 1.001) {
      rememberCssRestSize();
    }
    applyTransform(false);
  }

  function flushWrapResize() {
    if (!state.wrapResizePending) {
      return;
    }
    state.wrapResizePending = false;
    syncAfterWrapResize();
  }

  function pageZoomed() {
    return (window.visualViewport?.scale || 1) > 1.05;
  }

  function releaseStuckPageZoom() {
    if (!pageZoomed()) {
      return false;
    }
    const meta = document.querySelector('meta[name="viewport"]');
    if (meta && meta.getAttribute("content") !== VIEWPORT_LOCK) {
      meta.setAttribute("content", VIEWPORT_LOCK);
    }
    return true;
  }

  function ensureBoardChrome() {
    if (document.getElementById("board-zoom-touch")) {
      return;
    }
    const style = document.createElement("style");
    style.id = "board-zoom-touch";
    style.textContent = [
      ".board-wrap, .board-wrap .cell, .board-wrap .tile { touch-action: none; }",
      "html.board-page-zoomed .board-wrap,",
      "html.board-page-zoomed .board-wrap .cell,",
      "html.board-page-zoomed .board-wrap .tile { touch-action: manipulation; }",
      ".board-fit-btn {",
      "  position: fixed;",
      "  top: 0;",
      "  left: 0;",
      "  z-index: 80;",
      "  margin: 0;",
      "  min-width: 7.5rem;",
      "  min-height: 2.75rem;",
      "  padding: 0.45rem 0.9rem;",
      "  border-radius: 999px;",
      "  border: 1px solid #3a2414;",
      "  background: #f4e2c4;",
      "  color: #2a1a0f;",
      "  font: 700 0.95rem/1 system-ui, sans-serif;",
      "  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);",
      "}",
      ".board-fit-btn[hidden] { display: none !important; }"
    ].join("\n");
    document.head.appendChild(style);
  }

  function syncFitButton() {
    if (!state.fitButton) {
      return;
    }
    const boardZoomed =
      state.scale > 1.02 ||
      Math.abs(state.translateX) > 1 ||
      Math.abs(state.translateY) > 1;
    const show = boardZoomed || pageZoomed();
    state.fitButton.hidden = !show;
    document.documentElement.classList.toggle("board-page-zoomed", pageZoomed());
    const vv = window.visualViewport;
    const viewW = vv?.width || window.innerWidth;
    const top = (vv?.offsetTop || 0) + 10;
    const left = (vv?.offsetLeft || 0) + Math.max(8, viewW - 140);
    state.fitButton.style.transform = `translate(${left}px, ${top}px)`;
  }

  function ensureFitButton() {
    if (state.fitButton) {
      return;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "board-fit-btn";
    btn.textContent = "Fit board";
    btn.hidden = true;
    btn.setAttribute("aria-label", "Show the whole board");
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      releaseStuckPageZoom();
      reset(true);
      syncFitButton();
    });
    document.body.appendChild(btn);
    state.fitButton = btn;
  }

  function clampTransform() {
    state.scale = clamp(state.scale, MIN_SCALE, MAX_SCALE);
    const pose = poseForScale(state.scale);
    if (pose.baseW < 8) {
      return;
    }

    const bounds = getTranslateBounds(pose);
    let translateX = clamp(
      state.translateX,
      Math.min(bounds.minX, bounds.maxX),
      Math.max(bounds.minX, bounds.maxX)
    );
    let translateY = clamp(
      state.translateY,
      Math.min(bounds.minY, bounds.maxY),
      Math.max(bounds.minY, bounds.maxY)
    );

    // As zoom approaches 1x, ease pan back to center so fully zooming out
    // doesn't hard-snap translation in one frame.
    const settleStart = 1.16;
    if (state.scale < settleStart) {
      const centerX = (bounds.minX + bounds.maxX) / 2;
      const centerY = (bounds.minY + bounds.maxY) / 2;
      const u =
        state.scale <= MIN_SCALE
          ? 0
          : (state.scale - MIN_SCALE) / (settleStart - MIN_SCALE);
      const keep = u * u;
      translateX = centerX + (translateX - centerX) * keep;
      translateY = centerY + (translateY - centerY) * keep;
    }

    state.translateX = translateX;
    state.translateY = translateY;
  }

  function getRestPose() {
    // Full-board rest is always the true 1x centered pose (not cover-bound mid,
    // which can be a tiny non-zero after padding).
    return { scale: MIN_SCALE, translateX: 0, translateY: 0 };
  }

  function settleToRest(durationMs = 300) {
    const rest = getRestPose();
    state.userOverridden = false;
    const alreadyRest =
      Math.abs(state.scale - rest.scale) < 0.002 &&
      Math.abs(state.translateX - rest.translateX) < 0.75 &&
      Math.abs(state.translateY - rest.translateY) < 0.75;
    if (alreadyRest) {
      state.scale = rest.scale;
      state.translateX = rest.translateX;
      state.translateY = rest.translateY;
      applyTransform(false);
      return;
    }
    animateTo(rest, durationMs);
  }

  function applyTransform(animateCss = false) {
    if (!state.stage) {
      return;
    }
    // Grow the board in layout pixels (crisp tiles/text), then pan with translate only.
    // Avoid CSS scale() — that bitmap-stretches tiles and looks soft when zoomed in.
    syncLayoutZoom(state.scale);
    writeStageSize();
    clampTransform();
    syncFitButton();
    state.stage.classList.toggle("board-stage-zoom-anim", animateCss);
    state.stage.style.transform = `translate3d(${state.translateX}px, ${state.translateY}px, 0)`;
    state.wrap?.classList.toggle(
      "board-wrap-zoomed",
      state.scale !== 1 || state.translateX !== 0 || state.translateY !== 0
    );
  }

  function stageMetrics() {
    const wrap = state.wrap;
    const stage = state.stage;
    if (!wrap || !stage) {
      return null;
    }
    return {
      stageLeft: stage.offsetLeft,
      stageTop: stage.offsetTop,
      wrapCenterX: wrap.clientWidth / 2,
      wrapCenterY: wrap.clientHeight / 2
    };
  }

  function computeFocalTransform(focal, scale) {
    if (!focal || state.scale === 0) {
      return null;
    }
    const nextScale = clamp(scale, MIN_SCALE, MAX_SCALE);
    const pose = poseForScale(nextScale);
    if (pose.baseW < 8) {
      return null;
    }
    return {
      scale: nextScale,
      translateX: pose.wrapW / 2 - pose.stageLeft - focal.x * nextScale,
      translateY: pose.wrapH / 2 - pose.stageTop - focal.y * nextScale
    };
  }

  function animateTo(target, durationMs = PLACEMENT_ANIM_MS) {
    if (!target) {
      return;
    }

    cancelAnim();
    const token = state.animToken;
    const from = {
      scale: state.scale,
      translateX: state.translateX,
      translateY: state.translateY
    };

    // Resolve clamped destination without painting it yet.
    state.scale = target.scale;
    state.translateX = target.translateX;
    state.translateY = target.translateY;
    clampTransform();
    const to = {
      scale: state.scale,
      translateX: state.translateX,
      translateY: state.translateY
    };
    state.scale = from.scale;
    state.translateX = from.translateX;
    state.translateY = from.translateY;
    applyTransform(false);

    const start = performance.now();

    function frame(now) {
      if (token !== state.animToken) {
        return;
      }
      const t = clamp((now - start) / durationMs, 0, 1);
      const eased = easeInOutCubic(t);
      state.scale = from.scale + (to.scale - from.scale) * eased;
      state.translateX = from.translateX + (to.translateX - from.translateX) * eased;
      state.translateY = from.translateY + (to.translateY - from.translateY) * eased;
      applyTransform(false);
      if (t < 1) {
        state.animFrameId = requestAnimationFrame(frame);
      } else {
        state.animFrameId = null;
        state.scale = to.scale;
        state.translateX = to.translateX;
        state.translateY = to.translateY;
        applyTransform(false);
      }
    }

    state.animFrameId = requestAnimationFrame(frame);
  }

  function setTransformForFocal(focal, scale, animate = true) {
    const target = computeFocalTransform(focal, scale);
    if (!target) {
      return;
    }
    if (animate) {
      animateTo(target, PLACEMENT_ANIM_MS);
      return;
    }
    cancelAnim();
    state.scale = target.scale;
    state.translateX = target.translateX;
    state.translateY = target.translateY;
    applyTransform(false);
  }

  function getPlacementFocal(boardEl, tiles) {
    if (!boardEl || !tiles.length || !state.stage) {
      return null;
    }

    const boardOffsetX = boardEl.offsetLeft;
    const boardOffsetY = boardEl.offsetTop;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    tiles.forEach(({ row, col }) => {
      const cell = boardEl.querySelector(`[data-row="${row}"][data-col="${col}"]`);
      if (!cell) {
        return;
      }
      const left = boardOffsetX + cell.offsetLeft;
      const top = boardOffsetY + cell.offsetTop;
      const right = left + cell.offsetWidth;
      const bottom = top + cell.offsetHeight;
      minX = Math.min(minX, left);
      minY = Math.min(minY, top);
      maxX = Math.max(maxX, right);
      maxY = Math.max(maxY, bottom);
    });

    if (!Number.isFinite(minX)) {
      return null;
    }

    return {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2
    };
  }

  function wrapPointFromClient(clientX, clientY) {
    const wrapRect = state.wrap.getBoundingClientRect();
    return {
      x: clientX - wrapRect.left,
      y: clientY - wrapRect.top
    };
  }

  function screenPointToStageLocal(clientX, clientY) {
    const pose = poseForScale(state.scale);
    const point = wrapPointFromClient(clientX, clientY);
    if (pose.baseW < 8 || state.scale === 0) {
      return { x: 0, y: 0 };
    }
    return {
      x: (point.x - pose.stageLeft - state.translateX) / state.scale,
      y: (point.y - pose.stageTop - state.translateY) / state.scale
    };
  }

  function setTransformAtPoint(scale, wrapX, wrapY, stageLocalX, stageLocalY) {
    state.scale = clamp(scale, MIN_SCALE, MAX_SCALE);
    const pose = poseForScale(state.scale);
    if (pose.baseW < 8) {
      applyTransform(false);
      return;
    }
    state.translateX = wrapX - pose.stageLeft - stageLocalX * state.scale;
    state.translateY = wrapY - pose.stageTop - stageLocalY * state.scale;
    applyTransform(false);
  }

  function registerDoubleTap(touch) {
    const now = Date.now();
    const dx = touch.clientX - state.lastTapX;
    const dy = touch.clientY - state.lastTapY;
    const close = dx * dx + dy * dy < 28 * 28;
    if (state.lastTapAt && now - state.lastTapAt < 320 && close) {
      state.lastTapAt = 0;
      releaseStuckPageZoom();
      reset(true);
      return true;
    }
    state.lastTapAt = now;
    state.lastTapX = touch.clientX;
    state.lastTapY = touch.clientY;
    return false;
  }

  function isNearWrapEdge(clientX, clientY) {
    if (!state.wrap) {
      return false;
    }
    const rect = state.wrap.getBoundingClientRect();
    const gutter = PAN_EDGE_GUTTER_PX;
    return (
      clientX < rect.left + gutter ||
      clientX > rect.right - gutter ||
      clientY < rect.top + gutter ||
      clientY > rect.bottom - gutter
    );
  }

  function isBoardPanTarget(target, clientX, clientY) {
    if (!state.wrap?.contains(target)) {
      return false;
    }
    if (window.GlobbleTilePointerDrag?.isActive?.()) {
      return false;
    }
    // Prefer panning from the viewport margins / frame while zoomed.
    if (
      canSingleFingerPan() &&
      Number.isFinite(clientX) &&
      Number.isFinite(clientY) &&
      isNearWrapEdge(clientX, clientY)
    ) {
      return true;
    }
    const tile = target.closest(".tile");
    if (tile?.draggable) {
      return false;
    }
    return true;
  }

  function canSingleFingerPan() {
    return (
      state.userOverridden ||
      state.scale !== 1 ||
      Math.abs(state.translateX) > 1 ||
      Math.abs(state.translateY) > 1
    );
  }

  function clearDropHover() {
    state.dropHoverCell?.classList.remove("cell-drop-hover");
    state.dropHoverCell = null;
  }

  function cellBlocksDrop(cell) {
    return Boolean(cell.querySelector(".tile:not(.tile-drag-source)"));
  }

  function emptyCellAtClient(clientX, clientY, boardEl) {
    const board = boardEl || getBoardEl();
    if (!board || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      return null;
    }

    const cells = board.querySelectorAll(".cell");
    let containing = null;
    let nearest = null;
    let nearestDist = Infinity;
    let nearestSize = 0;

    for (let i = 0; i < cells.length; i += 1) {
      const cell = cells[i];
      const rect = cell.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) {
        continue;
      }
      const inside =
        clientX >= rect.left &&
        clientX < rect.right &&
        clientY >= rect.top &&
        clientY < rect.bottom;
      if (inside) {
        containing = cell;
      }
      if (cellBlocksDrop(cell)) {
        continue;
      }
      const dist = Math.hypot(
        clientX - (rect.left + rect.width / 2),
        clientY - (rect.top + rect.height / 2)
      );
      if (dist < nearestDist) {
        nearestDist = dist;
        nearest = cell;
        nearestSize = Math.max(rect.width, rect.height);
      }
    }

    if (containing) {
      return cellBlocksDrop(containing) ? null : containing;
    }
    // Gaps between cells are only a couple of pixels. Snap when the aim point
    // is closer to this cell than to its neighbor.
    if (!nearest || nearestDist > nearestSize * 0.72) {
      return null;
    }
    return nearest;
  }

  function updateDropHover(clientX, clientY) {
    const hit = emptyCellAtClient(clientX, clientY);
    if (state.dropHoverCell === hit) {
      return;
    }
    clearDropHover();
    state.dropHoverCell = hit;
    hit?.classList.add("cell-drop-hover");
  }

  function beginDragFocus() {
    if (!state.wrap || !state.stage) {
      return;
    }
    cancelAnim();
    state.dragFocusActive = true;
    state.dragFocusPaused = false;
    state.dragFocusSnapshot = {
      scale: state.scale,
      translateX: state.translateX,
      translateY: state.translateY,
      userOverridden: state.userOverridden
    };
    state.stage.classList.remove("board-stage-zoom-anim");
  }

  function restoreDragFocusSnapshot(animate = true) {
    const snapshot = state.dragFocusSnapshot;
    if (!snapshot) {
      return;
    }
    clearDropHover();
    const target = {
      scale: snapshot.scale,
      translateX: snapshot.translateX,
      translateY: snapshot.translateY
    };
    if (animate) {
      animateTo(target, 240);
      return;
    }
    cancelAnim();
    state.scale = target.scale;
    state.translateX = target.translateX;
    state.translateY = target.translateY;
    applyTransform(false);
  }

  function pauseDragFocus() {
    if (!state.dragFocusActive) {
      return;
    }
    // Keep the zoom while dragging off-board (e.g. over the rack). Restoring
    // here used to start an animation that fought the next zoom-in frames.
    state.dragFocusPaused = true;
    clearDropHover();
  }

  function updateDragFocus(clientX, clientY) {
    if (!state.dragFocusActive || !state.wrap || !state.stage) {
      return;
    }
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      pauseDragFocus();
      return;
    }

    state.dragFocusPending = { clientX, clientY };
    if (state.dragFocusRafId != null) {
      return;
    }
    state.dragFocusRafId = requestAnimationFrame(() => {
      state.dragFocusRafId = null;
      const pending = state.dragFocusPending;
      state.dragFocusPending = null;
      if (!pending || !state.dragFocusActive) {
        return;
      }
      applyDragFocus(pending.clientX, pending.clientY);
    });
  }

  function applyDragFocus(clientX, clientY) {
    if (!state.dragFocusActive || !state.wrap || !state.stage) {
      return;
    }

    state.dragFocusPaused = false;
    cancelAnim();

    const wrapRect = state.wrap.getBoundingClientRect();
    const snapshot = state.dragFocusSnapshot || {
      scale: 1,
      translateX: 0,
      translateY: 0
    };
    const targetScale = clamp(
      Math.max(DRAG_FOCUS_SCALE, snapshot.scale),
      MIN_SCALE,
      MAX_SCALE
    );
    const coarse = isCoarsePointer();
    const lerp = coarse ? DRAG_FOCUS_SCALE_LERP_COARSE : DRAG_FOCUS_SCALE_LERP;
    const edgePan = coarse ? DRAG_FOCUS_EDGE_PAN_PX_COARSE : DRAG_FOCUS_EDGE_PAN_PX;

    // Zoom under the finger so the cell about to receive the tile stays readable.
    const local = screenPointToStageLocal(clientX, clientY);
    const point = wrapPointFromClient(clientX, clientY);
    const scaleDelta = targetScale - state.scale;
    const nextScale =
      Math.abs(scaleDelta) <= 0.012
        ? targetScale
        : state.scale + scaleDelta * lerp;
    setTransformAtPoint(nextScale, point.x, point.y, local.x, local.y);

    // Near the viewport edge, nudge the board so far cells stay reachable while zoomed.
    let panX = 0;
    let panY = 0;
    if (clientX < wrapRect.left + DRAG_FOCUS_EDGE_PX) {
      panX = edgePan;
    } else if (clientX > wrapRect.right - DRAG_FOCUS_EDGE_PX) {
      panX = -edgePan;
    }
    if (clientY < wrapRect.top + DRAG_FOCUS_EDGE_PX) {
      panY = edgePan;
    } else if (clientY > wrapRect.bottom - DRAG_FOCUS_EDGE_PX) {
      panY = -edgePan;
    }
    if (panX || panY) {
      state.translateX += panX * DRAG_FOCUS_EDGE_PAN_BLEND;
      state.translateY += panY * DRAG_FOCUS_EDGE_PAN_BLEND;
      applyTransform(false);
    }

    updateDropHover(clientX, clientY);
  }

  function endDragFocus({ restore = false } = {}) {
    if (state.dragFocusRafId != null) {
      cancelAnimationFrame(state.dragFocusRafId);
      state.dragFocusRafId = null;
    }
    state.dragFocusPending = null;
    if (!state.dragFocusActive) {
      clearDropHover();
      return;
    }
    const snapshot = state.dragFocusSnapshot;
    state.dragFocusActive = false;
    state.dragFocusPaused = false;
    state.dragFocusSnapshot = null;
    clearDropHover();

    if (restore && snapshot) {
      state.userOverridden = snapshot.userOverridden;
      animateTo(
        {
          scale: snapshot.scale,
          translateX: snapshot.translateX,
          translateY: snapshot.translateY
        },
        240
      );
      return;
    }

    // Keep the placement zoom; zoom out with pinch (mobile) or scroll (desktop).
    cancelAnim();
    if (
      state.scale > MIN_SCALE + 0.01 ||
      Math.abs(state.translateX) > 1 ||
      Math.abs(state.translateY) > 1
    ) {
      state.userOverridden = true;
    }
    applyTransform(false);
    flushWrapResize();
  }

  function reset(animate = true) {
    cancelAnim();
    clearDropHover();
    state.dragFocusActive = false;
    state.dragFocusPaused = false;
    state.dragFocusSnapshot = null;
    const target = { scale: 1, translateX: 0, translateY: 0 };
    state.userOverridden = false;
    state.placementActive = false;
    state.lastPlacementTiles = [];
    state.gesture = null;
    state.suppressClick = false;
    state.wrap?.classList.remove("board-wrap-panning");
    if (animate && (state.scale !== 1 || state.translateX !== 0 || state.translateY !== 0)) {
      animateTo(target, 260);
      return;
    }
    state.scale = 1;
    state.translateX = 0;
    state.translateY = 0;
    applyTransform(false);
  }

  function syncFromTiles(tiles, boardEl) {
    // Placement no longer moves the camera; players zoom/pan manually.
    if (boardEl) {
      state.lastBoardEl = boardEl;
    }
    state.lastPlacementTiles = Array.isArray(tiles)
      ? tiles.map(({ row, col }) => ({ row, col }))
      : [];
    state.placementActive = state.lastPlacementTiles.length > 0;
  }

  function startPinchGesture(event) {
    const [t0, t1] = event.touches;
    const midpointX = (t0.clientX + t1.clientX) / 2;
    const midpointY = (t0.clientY + t1.clientY) / 2;
    const anchor = screenPointToStageLocal(midpointX, midpointY);

    cancelAnim();
    state.userOverridden = true;
    state.stage?.classList.remove("board-stage-zoom-anim");
    state.gesture = {
      type: "pinch",
      startDistance: Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY),
      startScale: state.scale,
      anchorStageX: anchor.x,
      anchorStageY: anchor.y
    };
  }

  function startPanGesture(clientX, clientY, input = "touch") {
    cancelAnim();
    state.userOverridden = true;
    state.stage?.classList.remove("board-stage-zoom-anim");
    state.gesture = {
      type: "pan",
      input,
      startClientX: clientX,
      startClientY: clientY,
      startTranslateX: state.translateX,
      startTranslateY: state.translateY,
      moved: false
    };
    state.wrap?.classList.toggle("board-wrap-panning", input === "mouse");
  }

  function updatePanGesture(clientX, clientY) {
    const gesture = state.gesture;
    if (!gesture || gesture.type !== "pan") {
      return;
    }
    const deltaX = clientX - gesture.startClientX;
    const deltaY = clientY - gesture.startClientY;
    if (!gesture.moved && (Math.abs(deltaX) > 4 || Math.abs(deltaY) > 4)) {
      gesture.moved = true;
      state.suppressClick = true;
    }
    state.translateX = gesture.startTranslateX + deltaX;
    state.translateY = gesture.startTranslateY + deltaY;
    applyTransform(false);
  }

  function endPanGesture() {
    if (state.gesture?.type !== "pan") {
      return;
    }
    state.gesture = null;
    state.wrap?.classList.remove("board-wrap-panning");
    if (state.suppressClick) {
      window.setTimeout(() => {
        state.suppressClick = false;
      }, 0);
    }
  }

  function onMouseDown(event) {
    if (window.GlobbleTilePointerDrag?.isActive?.()) {
      return;
    }
    if (
      event.button !== 0 ||
      !isBoardPanTarget(event.target, event.clientX, event.clientY) ||
      !canSingleFingerPan()
    ) {
      return;
    }
    event.preventDefault();
    startPanGesture(event.clientX, event.clientY, "mouse");
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  }

  function onMouseMove(event) {
    if (state.gesture?.type !== "pan" || state.gesture.input !== "mouse") {
      return;
    }
    event.preventDefault();
    updatePanGesture(event.clientX, event.clientY);
  }

  function onMouseUp(event) {
    if (state.gesture?.type === "pan" && state.gesture.input === "mouse") {
      if (state.gesture.moved) {
        event.preventDefault();
        event.stopPropagation();
      }
      endPanGesture();
    }
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("mouseup", onMouseUp);
  }

  function onSuppressClick(event) {
    if (state.suppressClick) {
      event.preventDefault();
      event.stopPropagation();
      state.suppressClick = false;
    }
  }

  function onTouchStart(event) {
    syncFitButton();
    // Page is cropped by the phone browser. Let that pinch/pan through,
    // otherwise the board eats the only gesture that can zoom back out.
    if (pageZoomed()) {
      state.gesture = null;
      return;
    }
    if (event.touches.length >= 2) {
      window.GlobbleTilePointerDrag?.cancel?.();
      if (event.cancelable) {
        event.preventDefault();
      }
      startPinchGesture(event);
      return;
    }
    if (window.GlobbleTilePointerDrag?.isActive?.()) {
      return;
    }

    if (
      event.touches.length === 1 &&
      isBoardPanTarget(event.target, event.touches[0].clientX, event.touches[0].clientY) &&
      canSingleFingerPan()
    ) {
      const touch = event.touches[0];
      startPanGesture(touch.clientX, touch.clientY, "touch");
    }
  }

  function onTouchMove(event) {
    if (pageZoomed()) {
      state.gesture = null;
      return;
    }
    if (!state.gesture) {
      // If a second finger lands mid-drag, switch into pinch.
      if (event.touches.length === 2) {
        window.GlobbleTilePointerDrag?.cancel?.();
        if (event.cancelable) {
          event.preventDefault();
        }
        startPinchGesture(event);
      }
      return;
    }

    if (state.gesture.type === "pinch" && event.touches.length >= 2) {
      event.preventDefault();
      const gesture = state.gesture;
      const [t0, t1] = event.touches;
      const distance = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      if (gesture.startDistance <= 0) {
        return;
      }
      const midpointX = (t0.clientX + t1.clientX) / 2;
      const midpointY = (t0.clientY + t1.clientY) / 2;
      const midpoint = wrapPointFromClient(midpointX, midpointY);
      const factor = distance / gesture.startDistance;
      const nextScale = clamp(gesture.startScale * factor, MIN_SCALE, MAX_SCALE);
      setTransformAtPoint(
        nextScale,
        midpoint.x,
        midpoint.y,
        gesture.anchorStageX,
        gesture.anchorStageY
      );
      return;
    }

    if (state.gesture.type === "pan" && event.touches.length === 1) {
      event.preventDefault();
      const touch = event.touches[0];
      updatePanGesture(touch.clientX, touch.clientY);
      return;
    }

    if (state.gesture.type === "pan" && event.touches.length >= 2) {
      window.GlobbleTilePointerDrag?.cancel?.();
      if (event.cancelable) {
        event.preventDefault();
      }
      startPinchGesture(event);
    }
  }

  function onTouchEnd(event) {
    if (event.touches.length === 0) {
      const gesture = state.gesture;
      const moved = gesture?.type === "pan" && gesture.moved;
      const wasPinch = gesture?.type === "pinch";
      if (gesture?.type === "pan") {
        endPanGesture();
      } else {
        state.gesture = null;
      }
      if (!wasPinch && !moved && event.changedTouches?.length === 1) {
        if (registerDoubleTap(event.changedTouches[0])) {
          return;
        }
      } else {
        state.lastTapAt = 0;
      }
      if (state.scale <= 1.08) {
        settleToRest(300);
      }
      flushWrapResize();
      return;
    }

    if (event.touches.length === 1 && state.gesture?.type === "pinch") {
      const touch = event.touches[0];
      if (state.scale <= 1.08) {
        state.gesture = null;
        settleToRest(300);
        return;
      }
      if (canSingleFingerPan()) {
        startPanGesture(touch.clientX, touch.clientY, "touch");
      } else {
        state.gesture = null;
      }
      return;
    }

    if (event.touches.length >= 2 && state.gesture?.type === "pan") {
      startPinchGesture(event);
    }
  }

  function onWheel(event) {
    // Trackpad pinch usually arrives as ctrl+wheel; also accept plain wheel over the board
    // when already zoomed so zooming out remains easy.
    const intentionalZoom = event.ctrlKey || event.metaKey || state.scale > 1.01;
    if (!intentionalZoom) {
      return;
    }
    event.preventDefault();
    cancelAnim();
    state.userOverridden = true;
    state.stage?.classList.remove("board-stage-zoom-anim");

    const factor = Math.exp(-event.deltaY * 0.0016);
    const nextScale = clamp(state.scale * factor, MIN_SCALE, MAX_SCALE);

    // Always allow returning to the full board; ease the last bit to rest.
    if (nextScale <= MIN_SCALE + 0.001) {
      settleToRest(280);
      return;
    }

    const anchor = screenPointToStageLocal(event.clientX, event.clientY);
    const point = wrapPointFromClient(event.clientX, event.clientY);
    setTransformAtPoint(nextScale, point.x, point.y, anchor.x, anchor.y);

    if (state.scale <= 1.02) {
      settleToRest(260);
    }
  }

  function onResize() {
    if (state.gesture || state.dragFocusActive) {
      return;
    }
    applyTransform(false);
  }

  function init({ wrap, stage } = {}) {
    state.wrap = wrap || document.querySelector(".board-wrap");
    state.stage = stage || document.querySelector(".board-stage");
    if (!state.wrap || !state.stage) {
      return false;
    }

    ensureBoardChrome();
    ensureFitButton();
    watchWrapSize();
    state.wrap.addEventListener("mousedown", onMouseDown);
    state.wrap.addEventListener("click", onSuppressClick, true);
    state.wrap.addEventListener("wheel", onWheel, { passive: false });
    // passive:false so we can prevent browser page-zoom during board pinch
    state.wrap.addEventListener("touchstart", onTouchStart, { passive: false });
    state.wrap.addEventListener("touchmove", onTouchMove, { passive: false });
    state.wrap.addEventListener("touchend", onTouchEnd, { passive: true });
    state.wrap.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("resize", onResize);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", syncFitButton);
      window.visualViewport.addEventListener("scroll", syncFitButton);
    }
    releaseStuckPageZoom();
    reset(false);
    return true;
  }

  window.GlobbleBoardZoom = {
    init,
    syncFromTiles,
    reset,
    beginDragFocus,
    updateDragFocus,
    pauseDragFocus,
    endDragFocus,
    emptyCellAtClient
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => init());
  } else {
    init();
  }
})();
