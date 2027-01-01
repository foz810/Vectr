(function (global) {
  'use strict';

  const VF = global.VF;
  const G = VF.Geom;
  const B = VF.Builder;
  const S = VF.Storage;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const $ = (id) => document.getElementById(id);

  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    }
    return el;
  }

  // -------------------- Application State --------------------

  const state = {
    project: null,
    shapes: [],
    refImage: null,
    tool: 'select',
    builderMode: 'merge',
    activeColor: '#111827',
    shapeType: 'circle',
    shapeStyle: 'construction',
    keepRatio: false,
    fromCenter: false,
    magnetSnap: true,
    showGrid: true,
    selectedShapeId: null,
    selectedNode: null, // { spIdx, nodeIdx }
    movingRefImage: false,
    viewport: { x: 0, y: 0, scale: 1 },
    arrangement: null,
    arrangementDirty: true,
    history: [],
    historyIdx: -1,
    activeGuides: [],
    penDraft: null, // { nodes: [], dragging: false }
    lastTap: { time: 0, x: 0, y: 0 }
  };

  // Multi-touch & active drag tracking
  const activePointers = new Map();
  let pinchState = null;
  let dragAction = null;
  let saveTimer = null;
  let toastTimer = null;

  // DOM References
  const dom = {
    svg: $('canvas-svg'),
    viewportGroup: $('viewport-group'),
    gridRect: $('artboard-grid'),
    refLayer: $('ref-image-layer'),
    shapesLayer: $('shapes-layer'),
    builderLayer: $('builder-overlay-layer'),
    snapLayer: $('snap-guides-layer'),
    interLayer: $('interaction-layer'),
    projectTitle: $('project-title-display'),
    saveStatus: $('save-status'),
    btnUndo: $('btn-undo'),
    btnRedo: $('btn-redo'),
    btnMagnet: $('btn-magnet'),
    btnGrid: $('btn-grid'),
    zoomLabel: $('zoom-label'),
    sideDrawer: $('side-drawer'),
    tabLayers: $('tab-layers'),
    tabRef: $('tab-ref'),
    panelLayers: $('panel-layers'),
    panelRef: $('panel-ref'),
    layersCount: $('layers-count'),
    layersList: $('layers-list'),
    refControls: $('ref-controls'),
    refEmptyHint: $('ref-empty-hint'),
    refOpacity: $('ref-opacity'),
    refOpacityVal: $('ref-opacity-val'),
    refScale: $('ref-scale'),
    refScaleVal: $('ref-scale-val'),
    btnRefMove: $('btn-ref-move'),
    btnRefLock: $('btn-ref-lock'),
    btnRefHide: $('btn-ref-hide'),
    selectInfo: $('select-info'),
    selectActions: $('select-actions'),
    selColorPicker: $('sel-color-picker'),
    btnSelMode: $('btn-sel-mode'),
    builderPalette: $('builder-palette'),
    builderCustomColor: $('builder-custom-color'),
    btnShapeStyle: $('btn-shape-style'),
    btnShapeRatio: $('btn-shape-ratio'),
    btnShapeCenter: $('btn-shape-center'),
    modalProjects: $('modal-projects'),
    projectsGrid: $('projects-grid'),
    modalExport: $('modal-export'),
    exportIncludeGuides: $('export-include-guides'),
    toast: $('toast')
  };

  // -------------------- Toast & Status --------------------

  function showToast(msg, ms = 2200) {
    dom.toast.textContent = msg;
    dom.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => dom.toast.classList.add('hidden'), ms);
  }

  function setSaveBadge(status) {
    if (status === 'saving') {
      dom.saveStatus.textContent = 'جاري الحفظ...';
      dom.saveStatus.classList.add('saving');
    } else {
      dom.saveStatus.textContent = 'محفوظ';
      dom.saveStatus.classList.remove('saving');
    }
  }

  // -------------------- Viewport & Exact CTM Coordinate Mapping --------------------

  function applyViewport() {
    const vp = state.viewport;
    dom.viewportGroup.setAttribute('transform', `translate(${vp.x} ${vp.y}) scale(${vp.scale})`);
    dom.zoomLabel.textContent = `${Math.round(vp.scale * 100)}%`;
  }

  function resetView() {
    const rect = dom.svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const padX = Math.min(130, rect.width * 0.14);
    const padY = Math.min(130, rect.height * 0.16);
    const availW = Math.max(200, rect.width - padX);
    const availH = Math.max(200, rect.height - padY);
    const scale = G.clamp(Math.min(availW / 1000, availH / 1000), 0.25, 2.5);
    state.viewport.scale = scale;
    state.viewport.x = (rect.width - 1000 * scale) * 0.5;
    state.viewport.y = (rect.height - 1000 * scale) * 0.5 - 12;
    applyViewport();
    renderInteraction();
  }

  function zoomAt(clientX, clientY, factor) {
    const rect = dom.svg.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const oldScale = state.viewport.scale;
    const newScale = G.clamp(oldScale * factor, 0.15, 16);
    const ratio = newScale / oldScale;
    state.viewport.x = sx - (sx - state.viewport.x) * ratio;
    state.viewport.y = sy - (sy - state.viewport.y) * ratio;
    state.viewport.scale = newScale;
    applyViewport();
    renderInteraction();
  }

  function clientToArtboard(clientX, clientY) {
    try {
      const ctm = dom.viewportGroup.getScreenCTM();
      if (ctm) {
        const pt = dom.svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        const inv = pt.matrixTransform(ctm.inverse());
        return { x: inv.x, y: inv.y };
      }
    } catch (_) {}
    const rect = dom.svg.getBoundingClientRect();
    return {
      x: (clientX - rect.left - state.viewport.x) / state.viewport.scale,
      y: (clientY - rect.top - state.viewport.y) / state.viewport.scale
    };
  }

  function screenTol(px = 12) {
    return px / Math.max(0.15, state.viewport.scale);
  }

  // -------------------- History & Auto-Save (IndexedDB) --------------------

  function invalidateArrangement() {
    state.arrangementDirty = true;
    state.arrangement = null;
  }

  function ensureArrangement() {
    if (state.arrangementDirty || !state.arrangement) {
      state.arrangement = B.buildArrangement(state.shapes);
      state.arrangementDirty = false;
    }
    return state.arrangement;
  }

  function pushHistory(skipSave = false) {
    const snap = JSON.stringify({
      shapes: state.shapes,
      refImage: state.refImage
    });
    if (state.historyIdx < state.history.length - 1) {
      state.history = state.history.slice(0, state.historyIdx + 1);
    }
    if (state.history[state.history.length - 1] !== snap) {
      state.history.push(snap);
      if (state.history.length > 40) state.history.shift();
      state.historyIdx = state.history.length - 1;
    }
    updateHistoryButtons();
    invalidateArrangement();
    if (!skipSave) scheduleAutoSave();
  }

  function restoreHistory(idx) {
    if (idx < 0 || idx >= state.history.length) return;
    state.historyIdx = idx;
    const snap = JSON.parse(state.history[idx]);
    state.shapes = snap.shapes || [];
    state.refImage = snap.refImage || null;
    if (state.selectedShapeId && !getSelectedShape()) {
      state.selectedShapeId = null;
      state.selectedNode = null;
    }
    invalidateArrangement();
    updateHistoryButtons();
    renderAll();
    scheduleAutoSave();
  }

  function updateHistoryButtons() {
    dom.btnUndo.disabled = state.historyIdx <= 0;
    dom.btnRedo.disabled = state.historyIdx >= state.history.length - 1;
  }

  async function saveCurrentProjectNow() {
    if (!state.project) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      state.project.data = {
        shapes: state.shapes,
        refImage: state.refImage,
        settings: {
          showGrid: state.showGrid,
          magnetSnap: state.magnetSnap,
          activeColor: state.activeColor
        }
      };
      state.project.thumbnailSvg = G.generateThumbnailSVG(state.shapes);
      state.project = await S.saveProject(state.project);
      setSaveBadge('saved');
    } catch (err) {
      console.error(err);
    }
  }

  function scheduleAutoSave() {
    if (!state.project) return;
    setSaveBadge('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveCurrentProjectNow(); }, 500);
  }

  async function flushAutoSave() {
    if (saveTimer) {
      await saveCurrentProjectNow();
    }
  }

  function getSelectedShape() {
    if (!state.selectedShapeId) return null;
    return state.shapes.find((s) => s.id === state.selectedShapeId) || null;
  }

  // -------------------- Rendering Engine --------------------

  function renderAll() {
    dom.gridRect.style.display = state.showGrid ? '' : 'none';
    renderRefImage();
    renderShapes();
    renderBuilderOverlay();
    renderSnapGuides();
    renderInteraction();
    renderLayersPanel();
    updateContextBar();
  }

  function renderRefImage() {
    dom.refLayer.innerHTML = '';
    const ref = state.refImage;
    const hasRef = Boolean(ref && ref.src);
    dom.refControls.classList.toggle('hidden', !hasRef);
    dom.refEmptyHint.classList.toggle('hidden', hasRef);

    if (!hasRef) return;

    dom.refOpacity.value = Math.round((ref.opacity ?? 0.45) * 100);
    dom.refOpacityVal.textContent = `${dom.refOpacity.value}%`;
    dom.refScale.value = Math.round((ref.scale ?? 1) * 100);
    dom.refScaleVal.textContent = `${dom.refScale.value}%`;
    dom.btnRefLock.textContent = ref.locked ? 'مقفلة 🔒' : 'مفتوحة 🔓';
    dom.btnRefHide.textContent = ref.visible === false ? 'إظهار 👁️' : 'إخفاء 🙈';
    dom.btnRefMove.classList.toggle('active', state.movingRefImage);

    if (ref.visible === false) return;

    const w = ref.width * (ref.scale || 1);
    const h = ref.height * (ref.scale || 1);
    const img = svgEl('image', {
      href: ref.src,
      x: ref.x - w * 0.5,
      y: ref.y - h * 0.5,
      width: w,
      height: h,
      opacity: ref.opacity ?? 0.45,
      preserveAspectRatio: 'xMidYMid meet',
      'pointer-events': 'none'
    });
    dom.refLayer.appendChild(img);
  }

  function renderShapes() {
    dom.shapesLayer.innerHTML = '';
    const swScale = 1 / Math.max(0.25, state.viewport.scale);

    for (const sh of state.shapes) {
      if (!sh.visible) continue;
      const d = G.shapeToPathD(sh);
      if (!d) continue;

      if (sh.mode === 'filled') {
        const p = svgEl('path', {
          d,
          fill: sh.fill || '#111827',
          'fill-rule': 'evenodd',
          stroke: sh.id === state.selectedShapeId ? '#38bdf8' : 'none',
          'stroke-width': sh.id === state.selectedShapeId ? 1.8 * swScale : 0,
          'data-shape-id': sh.id
        });
        dom.shapesLayer.appendChild(p);
      } else {
        const p = svgEl('path', {
          d,
          fill: 'none',
          stroke: sh.id === state.selectedShapeId ? '#38bdf8' : (sh.stroke || '#06b6d4'),
          'stroke-width': (sh.strokeWidth || 2) * Math.min(1.4, Math.max(0.65, swScale)),
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'data-shape-id': sh.id
        });
        dom.shapesLayer.appendChild(p);
      }
    }
  }

  function renderBuilderOverlay() {
    dom.builderLayer.innerHTML = '';
    if (state.tool !== 'builder') return;

    const sw = 1 / Math.max(0.25, state.viewport.scale);
    if (dragAction && dragAction.type === 'builder-swipe') {
      const arr = ensureArrangement();
      if (state.builderMode === 'merge' || state.builderMode === 'erase') {
        const isErase = state.builderMode === 'erase';
        for (const fid of dragAction.faceIds) {
          const f = arr.faces[fid];
          if (!f || !f.pathD) continue;
          dom.builderLayer.appendChild(svgEl('path', {
            d: f.pathD,
            fill: isErase ? 'rgba(239, 68, 68, 0.52)' : state.activeColor,
            'fill-opacity': isErase ? 1 : 0.55,
            'fill-rule': 'evenodd',
            stroke: isErase ? '#ef4444' : '#38bdf8',
            'stroke-width': 2.5 * sw,
            'stroke-dasharray': `${6 * sw} ${4 * sw}`
          }));
        }
        if (isErase && dragAction.localPreviewPaths && dragAction.localPreviewPaths.size > 0) {
          for (const dStr of dragAction.localPreviewPaths.values()) {
            if (!dStr) continue;
            dom.builderLayer.appendChild(svgEl('path', {
              d: dStr,
              fill: 'rgba(239, 68, 68, 0.52)',
              'fill-rule': 'evenodd',
              stroke: '#ef4444',
              'stroke-width': 2.5 * sw,
              'stroke-dasharray': `${6 * sw} ${4 * sw}`
            }));
          }
        }
      } else if (state.builderMode === 'trim') {
        for (const eid of dragAction.edgeIds) {
          const e = arr.edges[eid];
          if (!e) continue;
          const d = `M ${e.p0.x} ${e.p0.y} C ${e.p1.x} ${e.p1.y} ${e.p2.x} ${e.p2.y} ${e.p3.x} ${e.p3.y}`;
          dom.builderLayer.appendChild(svgEl('path', {
            d,
            fill: 'none',
            stroke: '#ef4444',
            'stroke-width': 6 * sw,
            'stroke-linecap': 'round'
          }));
        }
      }

      // Draw finger swipe trail
      if (dragAction.trail.length >= 2) {
        const dTrail = dragAction.trail
          .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${G.roundNum(p.x)} ${G.roundNum(p.y)}`)
          .join(' ');
        dom.builderLayer.appendChild(svgEl('path', {
          d: dTrail,
          fill: 'none',
          stroke: state.builderMode === 'merge' ? '#38bdf8' : '#ef4444',
          'stroke-width': 3 * sw,
          'stroke-dasharray': `${5 * sw} ${5 * sw}`,
          'stroke-linecap': 'round',
          opacity: 0.9
        }));
      }
    }
  }

  function renderSnapGuides() {
    dom.snapLayer.innerHTML = '';
    if (!state.activeGuides || state.activeGuides.length === 0) return;
    const sw = 1 / Math.max(0.25, state.viewport.scale);

    for (const g of state.activeGuides) {
      if (g.type === 'v' || g.type === 'h') {
        dom.snapLayer.appendChild(svgEl('line', {
          x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2,
          stroke: '#ff2d78',
          'stroke-width': 1.4 * sw,
          'stroke-dasharray': `${5 * sw} ${4 * sw}`
        }));
        const tx = g.type === 'v' ? g.x1 + 6 * sw : (g.x1 + g.x2) * 0.5;
        const ty = g.type === 'v' ? (g.y1 + g.y2) * 0.5 : g.y1 - 6 * sw;
        const txt = svgEl('text', {
          x: tx, y: ty,
          fill: '#ff2d78',
          'font-size': 11 * sw,
          'font-weight': '700',
          'text-anchor': 'middle'
        });
        txt.textContent = g.label || 'محاذاة';
        dom.snapLayer.appendChild(txt);
      } else if (g.type === 'pt') {
        const r = 5 * sw;
        dom.snapLayer.appendChild(svgEl('polygon', {
          points: `${g.x},${g.y - r} ${g.x + r},${g.y} ${g.x},${g.y + r} ${g.x - r},${g.y}`,
          fill: '#ff2d78',
          stroke: '#ffffff',
          'stroke-width': 1.4 * sw
        }));
      }
    }
  }

  function renderInteraction() {
    dom.interLayer.innerHTML = '';
    const sw = 1 / Math.max(0.25, state.viewport.scale);

    // 1) Live shape drawing preview (with fixed start-point pin!)
    if (dragAction && dragAction.type === 'draw-shape' && dragAction.preview) {
      const sh = dragAction.preview;
      const d = G.shapeToPathD(sh);
      dom.interLayer.appendChild(svgEl('path', {
        d,
        fill: sh.mode === 'filled' ? sh.fill : 'none',
        'fill-opacity': sh.mode === 'filled' ? 0.45 : 0,
        stroke: '#38bdf8',
        'stroke-width': 2.2 * sw,
        'stroke-dasharray': `${5 * sw} ${4 * sw}`
      }));
      // Fixed start anchor dot
      dom.interLayer.appendChild(svgEl('circle', {
        cx: dragAction.pA.x,
        cy: dragAction.pA.y,
        r: 5.5 * sw,
        fill: '#ff2d78',
        stroke: '#ffffff',
        'stroke-width': 2 * sw
      }));
      return;
    }

    // 2) Active pen draft preview
    if (state.tool === 'pen' && state.penDraft && state.penDraft.nodes.length > 0) {
      const nodes = state.penDraft.nodes;
      const d = G.subpathToPathD({ closed: false, nodes });
      dom.interLayer.appendChild(svgEl('path', {
        d,
        fill: 'none',
        stroke: '#38bdf8',
        'stroke-width': 2.2 * sw
      }));
      nodes.forEach((n, idx) => {
        if (G.dist(n, { x: n.inX, y: n.inY }) > 1) {
          dom.interLayer.appendChild(svgEl('line', { x1: n.x, y1: n.y, x2: n.inX, y2: n.inY, stroke: '#94a3b8', 'stroke-width': 1.2 * sw }));
          dom.interLayer.appendChild(svgEl('circle', { cx: n.inX, cy: n.inY, r: 3.5 * sw, fill: '#38bdf8' }));
        }
        if (G.dist(n, { x: n.outX, y: n.outY }) > 1) {
          dom.interLayer.appendChild(svgEl('line', { x1: n.x, y1: n.y, x2: n.outX, y2: n.outY, stroke: '#94a3b8', 'stroke-width': 1.2 * sw }));
          dom.interLayer.appendChild(svgEl('circle', { cx: n.outX, cy: n.outY, r: 3.5 * sw, fill: '#38bdf8' }));
        }
        dom.interLayer.appendChild(svgEl('circle', {
          cx: n.x, cy: n.y,
          r: (idx === 0 ? 6 : 4.5) * sw,
          fill: idx === 0 ? '#ff2d78' : '#ffffff',
          stroke: '#0f172a',
          'stroke-width': 1.6 * sw
        }));
      });
      return;
    }

    const sel = getSelectedShape();
    if (!sel || !sel.visible) return;

    // 3) Select tool: Bounding Box + 8 Scale Handles + Fixed-Center Rotate Handle
    if (state.tool === 'select') {
      const bb = G.getShapeBBox(sel);
      const pad = 4 * sw;
      dom.interLayer.appendChild(svgEl('rect', {
        x: bb.minX - pad,
        y: bb.minY - pad,
        width: bb.width + pad * 2,
        height: bb.height + pad * 2,
        fill: 'none',
        stroke: '#38bdf8',
        'stroke-width': 1.5 * sw,
        'stroke-dasharray': `${5 * sw} ${4 * sw}`,
        'pointer-events': 'none'
      }));

      const rotY = bb.minY - pad - 28 * sw;
      dom.interLayer.appendChild(svgEl('line', {
        x1: bb.cx, y1: bb.minY - pad, x2: bb.cx, y2: rotY,
        stroke: '#38bdf8', 'stroke-width': 1.5 * sw, 'pointer-events': 'none'
      }));
      dom.interLayer.appendChild(svgEl('circle', {
        cx: bb.cx, cy: rotY, r: 7.5 * sw,
        fill: '#2563eb', stroke: '#ffffff', 'stroke-width': 2 * sw,
        'data-handle': 'rotate', style: 'cursor:grab'
      }));

      const handles = [
        { k: 'nw', x: bb.minX - pad, y: bb.minY - pad },
        { k: 'n',  x: bb.cx,         y: bb.minY - pad },
        { k: 'ne', x: bb.maxX + pad, y: bb.minY - pad },
        { k: 'e',  x: bb.maxX + pad, y: bb.cy },
        { k: 'se', x: bb.maxX + pad, y: bb.maxY + pad },
        { k: 's',  x: bb.cx,         y: bb.maxY + pad },
        { k: 'sw', x: bb.minX - pad, y: bb.maxY + pad },
        { k: 'w',  x: bb.minX - pad, y: bb.cy }
      ];
      const hs = 9 * sw;
      for (const h of handles) {
        dom.interLayer.appendChild(svgEl('rect', {
          x: h.x - hs * 0.5,
          y: h.y - hs * 0.5,
          width: hs,
          height: hs,
          rx: 2 * sw,
          fill: '#ffffff',
          stroke: '#2563eb',
          'stroke-width': 2 * sw,
          'data-handle': h.k
        }));
      }

      // During rotation: show fixed center crosshair + live degree readout!
      if (dragAction && dragAction.type === 'rotate') {
        const cx = dragAction.cx, cy = dragAction.cy;
        const cr = 8 * sw;
        dom.interLayer.appendChild(svgEl('line', { x1: cx - cr, y1: cy, x2: cx + cr, y2: cy, stroke: '#ff2d78', 'stroke-width': 2 * sw }));
        dom.interLayer.appendChild(svgEl('line', { x1: cx, y1: cy - cr, x2: cx, y2: cy + cr, stroke: '#ff2d78', 'stroke-width': 2 * sw }));
        const degText = svgEl('text', {
          x: cx, y: cy - 16 * sw,
          fill: '#ff2d78',
          'font-size': 14 * sw,
          'font-weight': '700',
          'text-anchor': 'middle'
        });
        degText.textContent = `${Math.round(dragAction.deg || 0)}°`;
        dom.interLayer.appendChild(degText);
      }
      return;
    }

    // 4) Curve & Node Editing Tool: show outline, anchor nodes, and Bezier handles
    if (state.tool === 'curve') {
      const d = G.shapeToPathD(sel);
      dom.interLayer.appendChild(svgEl('path', {
        d,
        fill: 'none',
        stroke: '#38bdf8',
        'stroke-width': 1.8 * sw,
        'pointer-events': 'none'
      }));

      sel.subpaths.forEach((sp, spIdx) => {
        sp.nodes.forEach((n, nodeIdx) => {
          const isSelNode = state.selectedNode && state.selectedNode.spIdx === spIdx && state.selectedNode.nodeIdx === nodeIdx;

          // Draw Bezier handles for selected node (or if node has non-zero handles)
          const showHandles = isSelNode;
          if (showHandles) {
            dom.interLayer.appendChild(svgEl('line', {
              x1: n.x, y1: n.y, x2: n.inX, y2: n.inY,
              stroke: '#06b6d4', 'stroke-width': 1.5 * sw
            }));
            dom.interLayer.appendChild(svgEl('line', {
              x1: n.x, y1: n.y, x2: n.outX, y2: n.outY,
              stroke: '#06b6d4', 'stroke-width': 1.5 * sw
            }));
            dom.interLayer.appendChild(svgEl('circle', {
              cx: n.inX, cy: n.inY, r: 5 * sw,
              fill: '#06b6d4', stroke: '#ffffff', 'stroke-width': 1.5 * sw,
              'data-handle-type': 'in', 'data-sp': spIdx, 'data-node': nodeIdx
            }));
            dom.interLayer.appendChild(svgEl('circle', {
              cx: n.outX, cy: n.outY, r: 5 * sw,
              fill: '#f59e0b', stroke: '#ffffff', 'stroke-width': 1.5 * sw,
              'data-handle-type': 'out', 'data-sp': spIdx, 'data-node': nodeIdx
            }));
          }

          dom.interLayer.appendChild(svgEl('circle', {
            cx: n.x, cy: n.y,
            r: (isSelNode ? 6.5 : 5) * sw,
            fill: isSelNode ? '#ff2d78' : '#ffffff',
            stroke: '#0f172a',
            'stroke-width': 1.8 * sw,
            'data-node-anchor': '1', 'data-sp': spIdx, 'data-node': nodeIdx
          }));
        });
      });
    }
  }

  function renderLayersPanel() {
    dom.layersCount.textContent = `${state.shapes.length} عنصر`;
    dom.layersList.innerHTML = '';

    if (state.shapes.length === 0) {
      dom.layersList.innerHTML = '<p class="muted center-hint">لا توجد أشكال بعد. اختر أداة الأشكال أو القلم للبدء.</p>';
      return;
    }

    for (let i = state.shapes.length - 1; i >= 0; i--) {
      const sh = state.shapes[i];
      const item = document.createElement('div');
      item.className = `layer-item${sh.id === state.selectedShapeId ? ' selected' : ''}`;

      const thumb = document.createElement('div');
      thumb.className = 'layer-thumb';
      thumb.innerHTML = G.generateThumbnailSVG([sh]);

      const meta = document.createElement('div');
      meta.className = 'layer-meta';
      const nameEl = document.createElement('div');
      nameEl.className = 'layer-name';
      nameEl.textContent = sh.name || 'شكل';
      const subEl = document.createElement('div');
      subEl.className = 'layer-sub';
      subEl.textContent = sh.mode === 'filled' ? 'ملون' : 'خط بناء';
      meta.append(nameEl, subEl);

      const acts = document.createElement('div');
      acts.className = 'layer-actions';

      const btnVis = document.createElement('button');
      btnVis.className = 'layer-act-btn';
      btnVis.textContent = sh.visible ? '👁️' : '🚫';
      btnVis.title = 'إظهار/إخفاء';
      btnVis.onclick = (e) => {
        e.stopPropagation();
        sh.visible = !sh.visible;
        pushHistory();
        renderAll();
      };

      const btnDel = document.createElement('button');
      btnDel.className = 'layer-act-btn';
      btnDel.textContent = '🗑️';
      btnDel.title = 'حذف';
      btnDel.onclick = (e) => {
        e.stopPropagation();
        state.shapes = state.shapes.filter((s) => s.id !== sh.id);
        if (state.selectedShapeId === sh.id) {
          state.selectedShapeId = null;
          state.selectedNode = null;
        }
        pushHistory();
        renderAll();
      };

      acts.append(btnVis, btnDel);
      item.append(thumb, meta, acts);
      item.onclick = () => {
        state.selectedShapeId = sh.id;
        state.selectedNode = null;
        renderAll();
      };
      dom.layersList.appendChild(item);
    }
  }

  function updateContextBar() {
    document.querySelectorAll('.ctx-group').forEach((el) => el.classList.add('hidden'));
    const activeCtx = $(`ctx-${state.tool}`);
    if (activeCtx) activeCtx.classList.remove('hidden');

    if (state.tool === 'select') {
      const sel = getSelectedShape();
      dom.selectInfo.classList.toggle('hidden', Boolean(sel));
      dom.selectActions.classList.toggle('hidden', !sel);
      if (sel) {
        dom.selColorPicker.value = normalizeHex(sel.fill || '#2563eb');
        dom.btnSelMode.textContent = sel.mode === 'filled' ? 'تحويل لخط بناء' : 'تحويل لملون';
      }
    } else if (state.tool === 'builder') {
      dom.builderPalette.classList.toggle('hidden', state.builderMode !== 'merge');
    }
  }

  function normalizeHex(c) {
    if (/^#[0-9a-f]{6}$/i.test(c)) return c;
    return '#2563eb';
  }

  // -------------------- Tool Switching --------------------

  function setTool(tool) {
    if (state.tool === 'pen' && state.penDraft && tool !== 'pen') {
      finishPenPath(false);
    }
    state.tool = tool;
    state.movingRefImage = false;
    state.activeGuides = [];
    dragAction = null;

    document.querySelectorAll('.tool-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === tool);
    });

    if (tool === 'builder') {
      ensureArrangement();
    }
    renderAll();
  }

  // -------------------- Pen Path Helpers --------------------

  function finishPenPath(closed) {
    const draft = state.penDraft;
    state.penDraft = null;
    if (!draft || draft.nodes.length < 2) {
      renderAll();
      return;
    }
    const sh = {
      id: G.uid('pen'),
      name: closed ? 'مسار مغلق' : 'مسار قلم',
      mode: 'construction',
      fill: state.activeColor,
      stroke: '#06b6d4',
      strokeWidth: 2,
      visible: true,
      locked: false,
      subpaths: [{ closed: Boolean(closed), nodes: draft.nodes }]
    };
    state.shapes.push(sh);
    state.selectedShapeId = sh.id;
    pushHistory();
    renderAll();
  }

  // -------------------- Pointer & Multi-Touch Handling --------------------

  function cancelActiveDrag() {
    if (!dragAction) return;
    if (dragAction.type === 'move' || dragAction.type === 'rotate' || dragAction.type === 'scale') {
      const idx = state.shapes.findIndex((s) => s.id === dragAction.origShape.id);
      if (idx !== -1) state.shapes[idx] = dragAction.origShape;
    } else if (dragAction.type === 'curve-edit' && dragAction.origShape) {
      const idx = state.shapes.findIndex((s) => s.id === dragAction.origShape.id);
      if (idx !== -1) state.shapes[idx] = dragAction.origShape;
    } else if (dragAction.type === 'ref-move' && state.refImage) {
      state.refImage.x = dragAction.origX;
      state.refImage.y = dragAction.origY;
    } else if (dragAction.type === 'pen-handle' && dragAction.addedNode && state.penDraft) {
      state.penDraft.nodes.pop();
      if (state.penDraft.nodes.length === 0) state.penDraft = null;
    }
    dragAction = null;
    state.activeGuides = [];
    renderAll();
  }

  function startPinch() {
    cancelActiveDrag();
    const pts = Array.from(activePointers.values());
    if (pts.length < 2) return;
    const p1 = pts[0], p2 = pts[1];
    pinchState = {
      dist: Math.max(1, G.hypot(p2.x - p1.x, p2.y - p1.y)),
      midX: (p1.x + p2.x) * 0.5,
      midY: (p1.y + p2.y) * 0.5,
      vpX: state.viewport.x,
      vpY: state.viewport.y,
      vpScale: state.viewport.scale
    };
  }

  function updatePinch() {
    if (!pinchState) return;
    const pts = Array.from(activePointers.values());
    if (pts.length < 2) return;
    const p1 = pts[0], p2 = pts[1];
    const curDist = Math.max(1, G.hypot(p2.x - p1.x, p2.y - p1.y));
    const curMidX = (p1.x + p2.x) * 0.5;
    const curMidY = (p1.y + p2.y) * 0.5;

    const rect = dom.svg.getBoundingClientRect();
    const oldLocalX = pinchState.midX - rect.left;
    const oldLocalY = pinchState.midY - rect.top;
    const newLocalX = curMidX - rect.left;
    const newLocalY = curMidY - rect.top;

    const newScale = G.clamp(pinchState.vpScale * (curDist / pinchState.dist), 0.15, 16);
    const ratio = newScale / pinchState.vpScale;

    state.viewport.scale = newScale;
    state.viewport.x = newLocalX - (oldLocalX - pinchState.vpX) * ratio;
    state.viewport.y = newLocalY - (oldLocalY - pinchState.vpY) * ratio;
    applyViewport();
    renderInteraction();
  }

  function onPointerDown(e) {
    if (e.button === 2) return;
    try { dom.svg.setPointerCapture(e.pointerId); } catch (_) {}
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size >= 2) {
      startPinch();
      return;
    }

    const pt = clientToArtboard(e.clientX, e.clientY);

    // Reference image drag mode
    if (state.movingRefImage && state.refImage && !state.refImage.locked) {
      dragAction = {
        type: 'ref-move',
        startPt: pt,
        origX: state.refImage.x,
        origY: state.refImage.y
      };
      return;
    }

    // Pan tool
    if (state.tool === 'pan') {
      dragAction = {
        type: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        vpX: state.viewport.x,
        vpY: state.viewport.y
      };
      return;
    }

    // Builder tool
    if (state.tool === 'builder') {
      const arr = ensureArrangement();
      dragAction = {
        type: 'builder-swipe',
        faceIds: new Set(),
        edgeIds: new Set(),
        localTargets: new Map(),
        localCache: new Map(),
        localPreviewPaths: new Map(),
        localHitPts: [],
        trail: [pt],
        tappedEmptyOnErase: false
      };
      collectBuilderHit(arr, pt);
      renderBuilderOverlay();
      return;
    }

    // Shapes tool (Fixed Start Point!)
    if (state.tool === 'shapes') {
      let pA = pt;
      state.activeGuides = [];
      if (state.magnetSnap) {
        const sn = G.snapPoint(pt, state.shapes, { tol: screenTol(11) });
        pA = { x: sn.x, y: sn.y };
        state.activeGuides = sn.guides;
      }
      dragAction = {
        type: 'draw-shape',
        pA,
        pB: pA,
        preview: null
      };
      renderSnapGuides();
      return;
    }

    // Pen tool
    if (state.tool === 'pen') {
      let p = pt;
      state.activeGuides = [];
      const extraPts = state.penDraft ? state.penDraft.nodes.map((n) => ({ x: n.x, y: n.y })) : [];
      if (state.magnetSnap) {
        const sn = G.snapPoint(pt, state.shapes, { tol: screenTol(11), extraPoints: extraPts });
        p = { x: sn.x, y: sn.y };
        state.activeGuides = sn.guides;
      }
      if (!state.penDraft) {
        state.penDraft = { nodes: [G.createNode(p.x, p.y)] };
      } else {
        const first = state.penDraft.nodes[0];
        if (state.penDraft.nodes.length >= 2 && G.dist(p, first) <= screenTol(15)) {
          finishPenPath(true);
          return;
        }
        state.penDraft.nodes.push(G.createNode(p.x, p.y));
      }
      dragAction = {
        type: 'pen-handle',
        nodeIdx: state.penDraft.nodes.length - 1,
        addedNode: true
      };
      renderSnapGuides();
      renderInteraction();
      return;
    }

    // Curve & Node editing tool
    if (state.tool === 'curve') {
      handleCurveDown(e, pt);
      return;
    }

    // Select tool
    if (state.tool === 'select') {
      handleSelectDown(e, pt);
    }
  }

  function handleSelectDown(e, pt) {
    const sel = getSelectedShape();
    let handleKey = e.target && e.target.getAttribute ? e.target.getAttribute('data-handle') : null;

    if (sel && sel.visible && !handleKey) {
      const bb = G.getShapeBBox(sel);
      const sw = 1 / Math.max(0.25, state.viewport.scale);
      const pad = 4 * sw;
      const hitTol = screenTol(22);
      const rotPt = { x: bb.cx, y: bb.minY - pad - 28 * sw };
      if (G.dist(pt, rotPt) <= hitTol) {
        handleKey = 'rotate';
      } else {
        const boxHandles = [
          { k: 'nw', x: bb.minX - pad, y: bb.minY - pad },
          { k: 'n',  x: bb.cx,         y: bb.minY - pad },
          { k: 'ne', x: bb.maxX + pad, y: bb.minY - pad },
          { k: 'e',  x: bb.maxX + pad, y: bb.cy },
          { k: 'se', x: bb.maxX + pad, y: bb.maxY + pad },
          { k: 's',  x: bb.cx,         y: bb.maxY + pad },
          { k: 'sw', x: bb.minX - pad, y: bb.maxY + pad },
          { k: 'w',  x: bb.minX - pad, y: bb.cy }
        ];
        let bestD = hitTol;
        for (const h of boxHandles) {
          const d = G.dist(pt, h);
          if (d < bestD) {
            bestD = d;
            handleKey = h.k;
          }
        }
      }
    }

    if (sel && handleKey === 'rotate') {
      const bb = G.getShapeBBox(sel);
      dragAction = {
        type: 'rotate',
        origShape: G.cloneShape(sel),
        cx: bb.cx,
        cy: bb.cy,
        startAngle: Math.atan2(pt.y - bb.cy, pt.x - bb.cx),
        deg: 0
      };
      return;
    }

    if (sel && handleKey) {
      const bb = G.getShapeBBox(sel);
      const ax = handleKey.includes('w') ? bb.maxX : handleKey.includes('e') ? bb.minX : bb.cx;
      const ay = handleKey.includes('n') ? bb.maxY : handleKey.includes('s') ? bb.minY : bb.cy;
      dragAction = {
        type: 'scale',
        handle: handleKey,
        origShape: G.cloneShape(sel),
        origBBox: bb,
        ax,
        ay
      };
      return;
    }

    const hit = G.hitTestShapes(pt, state.shapes, screenTol(14));
    if (hit) {
      state.selectedShapeId = hit.id;
      state.selectedNode = null;
      dragAction = {
        type: 'move',
        origShape: G.cloneShape(hit),
        origBBox: G.getShapeBBox(hit),
        startPt: pt,
        moved: false
      };
      renderAll();
    } else {
      state.selectedShapeId = null;
      state.selectedNode = null;
      renderAll();
    }
  }

  function handleCurveDown(e, pt) {
    const sel = getSelectedShape();
    const now = Date.now();
    const isDoubleTap = (now - state.lastTap.time < 340) && G.hypot(e.clientX - state.lastTap.x, e.clientY - state.lastTap.y) < 22;
    state.lastTap = { time: now, x: e.clientX, y: e.clientY };

    if (sel) {
      let hType = e.target && e.target.getAttribute ? e.target.getAttribute('data-handle-type') : null;
      let hSpIdx = hType ? parseInt(e.target.getAttribute('data-sp'), 10) : -1;
      let hNodeIdx = hType ? parseInt(e.target.getAttribute('data-node'), 10) : -1;

      if (!hType && state.selectedNode) {
        const sp = sel.subpaths[state.selectedNode.spIdx];
        const n = sp && sp.nodes[state.selectedNode.nodeIdx];
        if (n) {
          const hTol = screenTol(20);
          const dIn = G.dist(pt, { x: n.inX, y: n.inY });
          const dOut = G.dist(pt, { x: n.outX, y: n.outY });
          const dAnchor = G.dist(pt, n);
          if (dIn <= hTol && dIn < dAnchor && dIn <= dOut) {
            hType = 'in';
            hSpIdx = state.selectedNode.spIdx;
            hNodeIdx = state.selectedNode.nodeIdx;
          } else if (dOut <= hTol && dOut < dAnchor) {
            hType = 'out';
            hSpIdx = state.selectedNode.spIdx;
            hNodeIdx = state.selectedNode.nodeIdx;
          }
        }
      }

      if (hType === 'in' || hType === 'out') {
        dragAction = {
          type: 'curve-edit',
          subType: 'handle',
          hType,
          spIdx: hSpIdx,
          nodeIdx: hNodeIdx,
          origShape: G.cloneShape(sel)
        };
        return;
      }

      // Check anchor nodes within touch tolerance
      const nodeTol = screenTol(15);
      for (let spIdx = 0; spIdx < sel.subpaths.length; spIdx++) {
        const nodes = sel.subpaths[spIdx].nodes;
        for (let nodeIdx = 0; nodeIdx < nodes.length; nodeIdx++) {
          if (G.dist(pt, nodes[nodeIdx]) <= nodeTol) {
            state.selectedNode = { spIdx, nodeIdx };
            dragAction = {
              type: 'curve-edit',
              subType: 'node',
              spIdx,
              nodeIdx,
              origShape: G.cloneShape(sel),
              startPt: pt
            };
            renderInteraction();
            return;
          }
        }
      }

      // Check segment hit for direct bending or double-tap insert
      const borderHit = G.distToShapeBorder(pt, sel);
      if (borderHit.dist <= screenTol(16) && borderHit.spIdx >= 0) {
        if (isDoubleTap) {
          const newIdx = G.insertNodeOnSegment(sel.subpaths[borderHit.spIdx], borderHit.segIdx, borderHit.t);
          state.selectedNode = { spIdx: borderHit.spIdx, nodeIdx: newIdx };
          pushHistory();
          renderAll();
          showToast('تمت إضافة نقطة على المنحنى');
          return;
        }
        dragAction = {
          type: 'curve-edit',
          subType: 'bend',
          spIdx: borderHit.spIdx,
          segIdx: borderHit.segIdx,
          t: borderHit.t,
          origShape: G.cloneShape(sel),
          lastPt: pt
        };
        return;
      }
    }

    // Otherwise select another shape to edit its curves
    const hit = G.hitTestShapes(pt, state.shapes, screenTol(16));
    if (hit) {
      state.selectedShapeId = hit.id;
      state.selectedNode = null;
      renderAll();
    }
  }

  function collectBuilderHit(arr, pt) {
    if (state.builderMode === 'merge') {
      const f = B.hitTestFace(arr, pt);
      if (f) dragAction.faceIds.add(f.id);
    } else if (state.builderMode === 'erase') {
      const f = B.hitTestFace(arr, pt);
      if (f && f.coveringShapeIds.length > 0) {
        dragAction.faceIds.add(f.id);
      } else {
        const localHit = B.findLocalEraseHit(state.shapes, pt, dragAction.localCache);
        if (localHit) {
          let entry = dragAction.localTargets.get(localHit.shapeId);
          if (!entry) {
            entry = { faceIds: new Set(), fullShape: false };
            dragAction.localTargets.set(localHit.shapeId, entry);
          }
          if (localHit.fullShape) {
            entry.fullShape = true;
            dragAction.localPreviewPaths.set(`${localHit.shapeId}_full`, localHit.pathD);
          } else {
            entry.faceIds.add(localHit.faceId);
            dragAction.localPreviewPaths.set(`${localHit.shapeId}_${localHit.faceId}`, localHit.pathD);
          }
          dragAction.localHitPts.push({ x: pt.x, y: pt.y });
        } else if (f) {
          dragAction.tappedEmptyOnErase = true;
        }
      }
    } else if (state.builderMode === 'trim') {
      const e = B.hitTestEdge(arr, pt, screenTol(15));
      if (e) dragAction.edgeIds.add(e.id);
    }
  }

  function onPointerMove(e) {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size >= 2) {
      updatePinch();
      return;
    }
    if (!dragAction) return;

    const pt = clientToArtboard(e.clientX, e.clientY);

    if (dragAction.type === 'pan') {
      state.viewport.x = dragAction.vpX + (e.clientX - dragAction.startX);
      state.viewport.y = dragAction.vpY + (e.clientY - dragAction.startY);
      applyViewport();
      return;
    }

    if (dragAction.type === 'ref-move' && state.refImage) {
      state.refImage.x = dragAction.origX + (pt.x - dragAction.startPt.x);
      state.refImage.y = dragAction.origY + (pt.y - dragAction.startPt.y);
      renderRefImage();
      return;
    }

    if (dragAction.type === 'builder-swipe') {
      const arr = ensureArrangement();
      const prev = dragAction.trail[dragAction.trail.length - 1];
      const stepDist = G.dist(prev, pt);
      if (stepDist > 1.5) {
        const stepSize = Math.max(1.5, Math.min(4, screenTol(3)));
        const steps = Math.min(120, Math.ceil(stepDist / stepSize));
        for (let i = 1; i <= steps; i++) {
          const frac = i / steps;
          collectBuilderHit(arr, {
            x: prev.x + (pt.x - prev.x) * frac,
            y: prev.y + (pt.y - prev.y) * frac
          });
        }
        dragAction.trail.push(pt);
        renderBuilderOverlay();
      }
      return;
    }

    if (dragAction.type === 'draw-shape') {
      let pB = pt;
      state.activeGuides = [];
      if (state.magnetSnap) {
        const sn = G.snapPoint(pt, state.shapes, { tol: screenTol(11), extraPoints: [dragAction.pA] });
        pB = { x: sn.x, y: sn.y };
        state.activeGuides = sn.guides;
      }
      dragAction.pB = pB;
      dragAction.preview = G.makePrimitive(state.shapeType, dragAction.pA, pB, {
        keepRatio: state.keepRatio,
        fromCenter: state.fromCenter,
        mode: state.shapeStyle,
        fill: state.activeColor,
        stroke: '#06b6d4'
      });
      renderSnapGuides();
      renderInteraction();
      return;
    }

    if (dragAction.type === 'pen-handle' && state.penDraft) {
      const n = state.penDraft.nodes[dragAction.nodeIdx];
      if (!n) return;
      n.outX = pt.x;
      n.outY = pt.y;
      n.inX = 2 * n.x - pt.x;
      n.inY = 2 * n.y - pt.y;
      n.smooth = true;
      renderInteraction();
      return;
    }

    if (dragAction.type === 'move') {
      let dx = pt.x - dragAction.startPt.x;
      let dy = pt.y - dragAction.startPt.y;
      if (G.hypot(dx, dy) > 1) dragAction.moved = true;

      state.activeGuides = [];
      if (state.magnetSnap) {
        const sn = G.snapBBoxMove(dragAction.origBBox, dx, dy, state.shapes, {
          tol: screenTol(10),
          excludeIds: [dragAction.origShape.id]
        });
        dx = sn.dx;
        dy = sn.dy;
        state.activeGuides = sn.guides;
      }
      const next = G.translateShape(G.cloneShape(dragAction.origShape), dx, dy);
      const idx = state.shapes.findIndex((s) => s.id === dragAction.origShape.id);
      if (idx !== -1) state.shapes[idx] = next;
      renderShapes();
      renderSnapGuides();
      renderInteraction();
      return;
    }

    if (dragAction.type === 'rotate') {
      const curAngle = Math.atan2(pt.y - dragAction.cy, pt.x - dragAction.cx);
      let delta = curAngle - dragAction.startAngle;
      let deg = (delta * 180) / Math.PI;
      if (state.magnetSnap) {
        const snapped = Math.round(deg / 15) * 15;
        if (Math.abs(deg - snapped) <= 4.5) {
          deg = snapped;
          delta = (deg * Math.PI) / 180;
        }
      }
      dragAction.deg = ((deg % 360) + 360) % 360;
      const next = G.rotateShapeAround(G.cloneShape(dragAction.origShape), dragAction.cx, dragAction.cy, delta);
      const idx = state.shapes.findIndex((s) => s.id === dragAction.origShape.id);
      if (idx !== -1) state.shapes[idx] = next;
      renderShapes();
      renderInteraction();
      return;
    }

    if (dragAction.type === 'scale') {
      let targetPt = pt;
      state.activeGuides = [];
      if (state.magnetSnap) {
        const sn = G.snapPoint(pt, state.shapes, {
          tol: screenTol(10),
          excludeIds: [dragAction.origShape.id]
        });
        targetPt = { x: sn.x, y: sn.y };
        state.activeGuides = sn.guides;
      }
      const bb = dragAction.origBBox;
      const h = dragAction.handle;
      let sx = 1, sy = 1;
      const minDim = 4;

      if (h.includes('e')) {
        const origW = Math.max(minDim, bb.maxX - dragAction.ax);
        sx = Math.max(minDim / origW, (targetPt.x - dragAction.ax) / origW);
      } else if (h.includes('w')) {
        const origW = Math.max(minDim, dragAction.ax - bb.minX);
        sx = Math.max(minDim / origW, (dragAction.ax - targetPt.x) / origW);
      }

      if (h.includes('s')) {
        const origH = Math.max(minDim, bb.maxY - dragAction.ay);
        sy = Math.max(minDim / origH, (targetPt.y - dragAction.ay) / origH);
      } else if (h.includes('n')) {
        const origH = Math.max(minDim, dragAction.ay - bb.minY);
        sy = Math.max(minDim / origH, (dragAction.ay - targetPt.y) / origH);
      }

      const next = G.scaleShapeAround(G.cloneShape(dragAction.origShape), dragAction.ax, dragAction.ay, sx, sy);
      const idx = state.shapes.findIndex((s) => s.id === dragAction.origShape.id);
      if (idx !== -1) state.shapes[idx] = next;
      renderShapes();
      renderSnapGuides();
      renderInteraction();
      return;
    }

    if (dragAction.type === 'curve-edit') {
      const sel = getSelectedShape();
      if (!sel) return;
      const sp = sel.subpaths[dragAction.spIdx];
      if (!sp) return;

      if (dragAction.subType === 'node') {
        let target = pt;
        state.activeGuides = [];
        if (state.magnetSnap) {
          const sn = G.snapPoint(pt, state.shapes, { tol: screenTol(10), excludeIds: [sel.id] });
          target = { x: sn.x, y: sn.y };
          state.activeGuides = sn.guides;
        }
        const n = sp.nodes[dragAction.nodeIdx];
        const dx = target.x - n.x;
        const dy = target.y - n.y;
        n.x += dx; n.y += dy;
        n.inX += dx; n.inY += dy;
        n.outX += dx; n.outY += dy;
      } else if (dragAction.subType === 'handle') {
        const n = sp.nodes[dragAction.nodeIdx];
        if (dragAction.hType === 'in') {
          n.inX = pt.x; n.inY = pt.y;
          if (n.smooth) {
            const outLen = G.dist(n, { x: n.outX, y: n.outY });
            const inLen = G.dist(n, pt);
            if (inLen > 0.5 && outLen > 0.5) {
              n.outX = n.x - ((pt.x - n.x) / inLen) * outLen;
              n.outY = n.y - ((pt.y - n.y) / inLen) * outLen;
            }
          }
        } else {
          n.outX = pt.x; n.outY = pt.y;
          if (n.smooth) {
            const inLen = G.dist(n, { x: n.inX, y: n.inY });
            const outLen = G.dist(n, pt);
            if (outLen > 0.5 && inLen > 0.5) {
              n.inX = n.x - ((pt.x - n.x) / outLen) * inLen;
              n.inY = n.y - ((pt.y - n.y) / outLen) * inLen;
            }
          }
        }
      } else if (dragAction.subType === 'bend') {
        const dx = pt.x - dragAction.lastPt.x;
        const dy = pt.y - dragAction.lastPt.y;
        dragAction.lastPt = pt;
        G.bendSegment(sp, dragAction.segIdx, dragAction.t, dx, dy);
      }

      renderShapes();
      renderSnapGuides();
      renderInteraction();
    }
  }

  function onPointerUp(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinchState = null;
    if (!dragAction) return;

    const act = dragAction;
    dragAction = null;
    state.activeGuides = [];

    if (act.type === 'ref-move') {
      pushHistory();
      renderAll();
      return;
    }

    if (act.type === 'draw-shape') {
      if (act.preview && G.dist(act.pA, act.pB) > 3) {
        state.shapes.push(act.preview);
        state.selectedShapeId = act.preview.id;
        pushHistory();
      }
      renderAll();
      return;
    }

    if (act.type === 'move' || act.type === 'rotate' || act.type === 'scale' || act.type === 'curve-edit') {
      if (act.type !== 'move' || act.moved) {
        pushHistory();
      }
      renderAll();
      return;
    }

    if (act.type === 'builder-swipe') {
      const arr = ensureArrangement();
      if (state.builderMode === 'merge' && act.faceIds.size > 0) {
        state.shapes = B.applyMergeFaces(state.shapes, arr, Array.from(act.faceIds), state.activeColor);
        state.selectedShapeId = null;
        pushHistory();
      } else if (state.builderMode === 'erase') {
        let changedAny = false;
        let nextShapes = state.shapes;
        if (act.faceIds.size > 0) {
          const res = B.applyEraseFaces(nextShapes, arr, Array.from(act.faceIds));
          if (res.changed) {
            nextShapes = res.shapes;
            changedAny = true;
          }
        }
        if (act.localHitPts && act.localHitPts.length > 0) {
          const resLocal = changedAny
            ? B.applyLocalEraseAtPoints(nextShapes, act.localHitPts)
            : B.applyLocalErase(nextShapes, act.localTargets, act.localCache);
          if (resLocal.changed) {
            nextShapes = resLocal.shapes;
            changedAny = true;
          }
        }
        if (changedAny) {
          state.shapes = nextShapes;
          state.selectedShapeId = null;
          pushHistory();
        } else if (act.tappedEmptyOnErase) {
          showToast('هذه مساحة فارغة — لقص الخطوط استخدم ✂️ قص خط');
        }
      } else if (state.builderMode === 'trim' && act.edgeIds.size > 0) {
        const res = B.applyTrimEdges(state.shapes, arr, Array.from(act.edgeIds));
        if (res.changed) {
          state.shapes = res.shapes;
          state.selectedShapeId = null;
          pushHistory();
        }
      }
      ensureArrangement();
      renderAll();
      return;
    }

    renderSnapGuides();
  }

  function onPointerCancel(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinchState = null;
    cancelActiveDrag();
  }

  // -------------------- Projects Modal (IndexedDB) --------------------

  async function openProjectsModal() {
    await flushAutoSave();
    dom.modalProjects.classList.remove('hidden');
    await refreshProjectsGrid();
  }

  async function refreshProjectsGrid() {
    const list = await S.listProjects();
    dom.projectsGrid.innerHTML = '';

    if (list.length === 0) {
      dom.projectsGrid.innerHTML = '<p class="muted center-hint">لا توجد مشاريع محفوظة بعد.</p>';
      return;
    }

    for (const p of list) {
      const card = document.createElement('div');
      card.className = `project-card${state.project && state.project.id === p.id ? ' active' : ''}`;

      const thumb = document.createElement('div');
      thumb.className = 'project-thumb';
      thumb.innerHTML = p.thumbnailSvg || '<span class="muted">فارغ</span>';
      thumb.onclick = async () => {
        await loadProjectById(p.id);
        dom.modalProjects.classList.add('hidden');
      };

      const body = document.createElement('div');
      body.className = 'project-card-body';

      const dateStr = p.updatedAt ? new Date(p.updatedAt).toLocaleDateString('ar-EG', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
      const titleEl = document.createElement('div');
      titleEl.className = 'project-card-title';
      titleEl.textContent = p.name || 'مشروع بدون اسم';
      const dateEl = document.createElement('div');
      dateEl.className = 'project-card-date';
      dateEl.textContent = `${p.shapeCount} عنصر • ${dateStr}`;
      body.append(titleEl, dateEl);

      const actions = document.createElement('div');
      actions.className = 'project-card-actions';

      const btnRename = document.createElement('button');
      btnRename.className = 'btn btn-xs';
      btnRename.textContent = 'تسمية';
      btnRename.onclick = async () => {
        const nextName = prompt('اسم المشروع الجديد:', p.name);
        if (!nextName || !nextName.trim()) return;
        await S.renameProject(p.id, nextName.trim());
        if (state.project && state.project.id === p.id) {
          state.project.name = nextName.trim();
          dom.projectTitle.textContent = state.project.name;
        }
        await refreshProjectsGrid();
      };

      const btnDup = document.createElement('button');
      btnDup.className = 'btn btn-xs';
      btnDup.textContent = 'تكرار';
      btnDup.onclick = async () => {
        await S.duplicateProject(p.id);
        await refreshProjectsGrid();
      };

      const btnDel = document.createElement('button');
      btnDel.className = 'btn btn-danger-ghost btn-xs';
      btnDel.textContent = 'حذف';
      btnDel.onclick = async () => {
        if (!confirm(`حذف مشروع "${p.name}"؟`)) return;
        await S.deleteProject(p.id);
        if (state.project && state.project.id === p.id) {
          await createAndLoadNewProject('مشروع شعار جديد');
        }
        await refreshProjectsGrid();
      };

      actions.append(btnRename, btnDup, btnDel);
      body.appendChild(actions);
      card.append(thumb, body);
      dom.projectsGrid.appendChild(card);
    }
  }

  async function loadProject(proj) {
    state.project = proj;
    dom.projectTitle.textContent = proj.name || 'مشروع شعار جديد';
    state.shapes = (proj.data && Array.isArray(proj.data.shapes)) ? proj.data.shapes : [];
    state.refImage = (proj.data && proj.data.refImage) ? proj.data.refImage : null;
    if (proj.data && proj.data.settings) {
      state.showGrid = proj.data.settings.showGrid !== false;
      state.magnetSnap = proj.data.settings.magnetSnap !== false;
      if (proj.data.settings.activeColor) state.activeColor = proj.data.settings.activeColor;
    }
    dom.btnGrid.classList.toggle('active', state.showGrid);
    dom.btnMagnet.classList.toggle('active', state.magnetSnap);
    state.selectedShapeId = null;
    state.selectedNode = null;
    state.history = [];
    state.historyIdx = -1;
    S.setLastProjectId(proj.id);
    pushHistory(true);
    renderAll();
    setSaveBadge('saved');
  }

  async function loadProjectById(id) {
    const proj = await S.getProject(id);
    if (proj) await loadProject(proj);
  }

  async function createAndLoadNewProject(name) {
    const proj = await S.saveProject(S.createEmptyProject(name || 'مشروع شعار جديد'));
    await loadProject(proj);
    return proj;
  }

  // -------------------- Export Helpers --------------------

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  }

  function safeFilename(ext) {
    const base = (state.project && state.project.name ? state.project.name : 'logo').replace(/[^\w\u0600-\u06FF-]+/g, '_');
    return `${base}.${ext}`;
  }

  function exportAsPNG(bgColor) {
    const svgStr = G.exportSVG(state.shapes, {
      includeGuides: dom.exportIncludeGuides.checked,
      background: bgColor
    });
    const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 2048;
      canvas.height = 2048;
      const ctx = canvas.getContext('2d');
      if (bgColor) {
        ctx.fillStyle = bgColor;
        ctx.fillRect(0, 0, 2048, 2048);
      }
      ctx.drawImage(img, 0, 0, 2048, 2048);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        if (blob) {
          downloadBlob(blob, safeFilename('png'));
          showToast('تم تصدير PNG بدقة 2048px');
        }
      }, 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      showToast('تعذر تصدير PNG');
    };
    img.src = url;
  }

  // -------------------- Event Binding --------------------

  function bindEvents() {
    // Canvas pointers & wheel zoom
    dom.svg.addEventListener('pointerdown', onPointerDown);
    dom.svg.addEventListener('pointermove', onPointerMove);
    dom.svg.addEventListener('pointerup', onPointerUp);
    dom.svg.addEventListener('pointercancel', onPointerCancel);
    dom.svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.12 : 0.89);
    }, { passive: false });

    // Topbar actions
    $('btn-projects').onclick = openProjectsModal;
    dom.btnUndo.onclick = () => restoreHistory(state.historyIdx - 1);
    dom.btnRedo.onclick = () => restoreHistory(state.historyIdx + 1);

    dom.btnMagnet.onclick = () => {
      state.magnetSnap = !state.magnetSnap;
      dom.btnMagnet.classList.toggle('active', state.magnetSnap);
      showToast(state.magnetSnap ? '🧲 تم تفعيل المغناطيس والمحاذاة الذكية' : 'تم إيقاف المغناطيس');
      scheduleAutoSave();
    };

    dom.btnGrid.onclick = () => {
      state.showGrid = !state.showGrid;
      dom.btnGrid.classList.toggle('active', state.showGrid);
      renderAll();
      scheduleAutoSave();
    };

    // Drawer toggling
    const openDrawer = (tab) => {
      dom.sideDrawer.classList.remove('hidden');
      const isLayers = tab === 'layers';
      dom.tabLayers.classList.toggle('active', isLayers);
      dom.tabRef.classList.toggle('active', !isLayers);
      dom.panelLayers.classList.toggle('hidden', !isLayers);
      dom.panelRef.classList.toggle('hidden', isLayers);
    };
    $('btn-layers-panel').onclick = () => openDrawer('layers');
    $('btn-ref-panel').onclick = () => openDrawer('ref');
    dom.tabLayers.onclick = () => openDrawer('layers');
    dom.tabRef.onclick = () => openDrawer('ref');
    $('btn-close-drawer').onclick = () => dom.sideDrawer.classList.add('hidden');

    // Clear all shapes
    $('btn-clear-all-shapes').onclick = () => {
      if (state.shapes.length === 0) return;
      if (!confirm('مسح جميع الأشكال في المشروع الحالي؟')) return;
      state.shapes = [];
      state.selectedShapeId = null;
      state.selectedNode = null;
      pushHistory();
      renderAll();
    };

    // Reference image controls
    $('btn-upload-ref').onclick = () => $('input-ref-image').click();
    $('input-ref-image').onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const scale = Math.min(820 / img.width, 820 / img.height, 1);
          state.refImage = {
            src: reader.result,
            x: 500,
            y: 500,
            width: img.width * scale,
            height: img.height * scale,
            scale: 1,
            opacity: 0.45,
            locked: false,
            visible: true
          };
          pushHistory();
          renderAll();
          showToast('تمت إضافة الصورة المرجعية');
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
      e.target.value = '';
    };

    dom.refOpacity.oninput = () => {
      if (!state.refImage) return;
      state.refImage.opacity = Number(dom.refOpacity.value) / 100;
      renderRefImage();
    };
    dom.refOpacity.onchange = () => pushHistory();

    dom.refScale.oninput = () => {
      if (!state.refImage) return;
      state.refImage.scale = Number(dom.refScale.value) / 100;
      renderRefImage();
    };
    dom.refScale.onchange = () => pushHistory();

    dom.btnRefMove.onclick = () => {
      if (!state.refImage) return;
      if (state.refImage.locked) {
        showToast('افتح قفل الصورة أولاً لتحريكها');
        return;
      }
      state.movingRefImage = !state.movingRefImage;
      dom.btnRefMove.classList.toggle('active', state.movingRefImage);
      showToast(state.movingRefImage ? 'اسحب الصورة مباشرة على اللوحة' : 'تم إيقاف تحريك الصورة');
    };

    dom.btnRefLock.onclick = () => {
      if (!state.refImage) return;
      state.refImage.locked = !state.refImage.locked;
      if (state.refImage.locked) state.movingRefImage = false;
      pushHistory();
      renderRefImage();
    };

    dom.btnRefHide.onclick = () => {
      if (!state.refImage) return;
      state.refImage.visible = state.refImage.visible === false ? true : false;
      pushHistory();
      renderRefImage();
    };

    $('btn-ref-remove').onclick = () => {
      state.refImage = null;
      state.movingRefImage = false;
      pushHistory();
      renderRefImage();
      showToast('تمت إزالة الصورة المرجعية');
    };

    // SVG Import
    $('btn-import-svg').onclick = () => $('input-import-svg').click();
    $('input-import-svg').onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = G.parseSVG(reader.result);
          if (parsed.length === 0) {
            showToast('لم يتم العثور على مسارات فيكتور داخل ملف SVG');
            return;
          }
          state.shapes.push(...parsed);
          pushHistory();
          renderAll();
          showToast(`تم استيراد ${parsed.length} عنصر فيكتور من SVG`);
        } catch (err) {
          showToast('تعذر قراءة ملف SVG');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    };

    // Demo button
    $('btn-demo').onclick = () => {
      state.shapes = G.createDemoShapes();
      state.selectedShapeId = null;
      pushHistory();
      setTool('builder');
      showToast('جرب "مسح مساحة" على زوايا حرف F أو الدائرة الداخلية!');
    };

    // Tool rail
    document.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.onclick = () => setTool(btn.dataset.tool);
    });

    // Select context controls
    dom.selColorPicker.oninput = () => {
      const sel = getSelectedShape();
      if (!sel) return;
      sel.fill = dom.selColorPicker.value;
      sel.mode = 'filled';
      renderAll();
    };
    dom.selColorPicker.onchange = () => pushHistory();

    dom.btnSelMode.onclick = () => {
      const sel = getSelectedShape();
      if (!sel) return;
      sel.mode = sel.mode === 'filled' ? 'construction' : 'filled';
      pushHistory();
      renderAll();
    };

    $('btn-sel-dup').onclick = () => {
      const sel = getSelectedShape();
      if (!sel) return;
      const copy = G.translateShape(G.cloneShape(sel), 28, 28);
      copy.id = G.uid('shp');
      copy.name = `${sel.name} (نسخة)`;
      state.shapes.push(copy);
      state.selectedShapeId = copy.id;
      pushHistory();
      renderAll();
    };

    $('btn-sel-fliph').onclick = () => {
      const sel = getSelectedShape();
      if (!sel) return;
      G.flipShape(sel, 'h');
      pushHistory();
      renderAll();
    };

    $('btn-sel-flipv').onclick = () => {
      const sel = getSelectedShape();
      if (!sel) return;
      G.flipShape(sel, 'v');
      pushHistory();
      renderAll();
    };

    $('btn-sel-del').onclick = () => {
      if (!state.selectedShapeId) return;
      state.shapes = state.shapes.filter((s) => s.id !== state.selectedShapeId);
      state.selectedShapeId = null;
      pushHistory();
      renderAll();
    };

    // Builder context controls
    document.querySelectorAll('[data-bmode]').forEach((btn) => {
      btn.onclick = () => {
        state.builderMode = btn.dataset.bmode;
        document.querySelectorAll('[data-bmode]').forEach((b) => b.classList.toggle('active', b === btn));
        updateContextBar();
      };
    });

    document.querySelectorAll('.swatch').forEach((sw) => {
      sw.onclick = () => {
        state.activeColor = sw.dataset.color;
        dom.builderCustomColor.value = state.activeColor;
        document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s === sw));
      };
    });

    dom.builderCustomColor.oninput = () => {
      state.activeColor = dom.builderCustomColor.value;
      document.querySelectorAll('.swatch').forEach((s) => s.classList.remove('active'));
    };

    $('btn-clear-guides').onclick = () => {
      const before = state.shapes.length;
      state.shapes = state.shapes.filter((s) => s.mode !== 'construction');
      if (state.shapes.length === before) {
        showToast('لا توجد خطوط بناء لإزالتها');
        return;
      }
      state.selectedShapeId = null;
      pushHistory();
      ensureArrangement();
      renderAll();
      showToast('تم مسح جميع خطوط البناء الزائدة ✨');
    };

    // Shapes context controls
    document.querySelectorAll('[data-shape]').forEach((btn) => {
      btn.onclick = () => {
        state.shapeType = btn.dataset.shape;
        document.querySelectorAll('[data-shape]').forEach((b) => b.classList.toggle('active', b === btn));
      };
    });

    dom.btnShapeStyle.onclick = () => {
      state.shapeStyle = state.shapeStyle === 'construction' ? 'filled' : 'construction';
      dom.btnShapeStyle.textContent = state.shapeStyle === 'construction' ? 'خط بناء' : 'ملون';
      dom.btnShapeStyle.classList.toggle('active', state.shapeStyle === 'construction');
    };

    dom.btnShapeRatio.onclick = () => {
      state.keepRatio = !state.keepRatio;
      dom.btnShapeRatio.classList.toggle('active', state.keepRatio);
    };

    dom.btnShapeCenter.onclick = () => {
      state.fromCenter = !state.fromCenter;
      dom.btnShapeCenter.classList.toggle('active', state.fromCenter);
    };

    // Curve context controls
    $('btn-node-smooth').onclick = () => {
      const sel = getSelectedShape();
      if (!sel || !state.selectedNode) {
        showToast('حدد نقطة أولاً');
        return;
      }
      const sp = sel.subpaths[state.selectedNode.spIdx];
      const n = sp && sp.nodes[state.selectedNode.nodeIdx];
      if (!n) return;
      if (n.smooth) {
        n.smooth = false;
        n.inX = n.x; n.inY = n.y;
        n.outX = n.x; n.outY = n.y;
      } else {
        n.smooth = true;
        const nodes = sp.nodes;
        const prev = nodes[(state.selectedNode.nodeIdx - 1 + nodes.length) % nodes.length];
        const next = nodes[(state.selectedNode.nodeIdx + 1) % nodes.length];
        const dx = (next.x - prev.x) * 0.2;
        const dy = (next.y - prev.y) * 0.2;
        n.inX = n.x - dx; n.inY = n.y - dy;
        n.outX = n.x + dx; n.outY = n.y + dy;
      }
      pushHistory();
      renderAll();
    };

    $('btn-node-del').onclick = () => {
      const sel = getSelectedShape();
      if (!sel || !state.selectedNode) {
        showToast('حدد نقطة لحذفها');
        return;
      }
      const sp = sel.subpaths[state.selectedNode.spIdx];
      if (!sp || sp.nodes.length <= (sp.closed ? 3 : 2)) {
        showToast('لا يمكن حذف المزيد من نقاط هذا المسار');
        return;
      }
      sp.nodes.splice(state.selectedNode.nodeIdx, 1);
      state.selectedNode = null;
      pushHistory();
      renderAll();
    };

    // Pen context controls
    $('btn-pen-close').onclick = () => finishPenPath(true);
    $('btn-pen-finish').onclick = () => finishPenPath(false);
    $('btn-pen-cancel').onclick = () => {
      state.penDraft = null;
      renderInteraction();
    };

    // Zoom HUD
    $('btn-zoom-in').onclick = () => {
      const r = dom.svg.getBoundingClientRect();
      zoomAt(r.left + r.width * 0.5, r.top + r.height * 0.5, 1.25);
    };
    $('btn-zoom-out').onclick = () => {
      const r = dom.svg.getBoundingClientRect();
      zoomAt(r.left + r.width * 0.5, r.top + r.height * 0.5, 0.8);
    };
    $('btn-zoom-reset').onclick = resetView;

    // Modals close buttons
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.onclick = () => $(btn.dataset.closeModal).classList.add('hidden');
    });
    [dom.modalProjects, dom.modalExport].forEach((m) => {
      m.onclick = (e) => { if (e.target === m) m.classList.add('hidden'); };
    });

    // Projects modal actions
    $('btn-new-project').onclick = async () => {
      const name = prompt('اسم المشروع الجديد:', 'شعار جديد');
      if (name === null) return;
      await createAndLoadNewProject(name.trim() || 'شعار جديد');
      dom.modalProjects.classList.add('hidden');
      resetView();
      showToast('تم إنشاء مشروع جديد');
    };

    $('btn-import-backup').onclick = () => $('input-import-backup').click();
    $('input-import-backup').onchange = async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const proj = await S.importProjectBackup(file);
        await loadProject(proj);
        await refreshProjectsGrid();
        dom.modalProjects.classList.add('hidden');
        showToast('تم استيراد النسخة الاحتياطية بنجاح');
      } catch (err) {
        showToast(err.message || 'ملف النسخة الاحتياطية غير صالح');
      }
      e.target.value = '';
    };

    // Export modal actions
    $('btn-export-modal').onclick = () => dom.modalExport.classList.remove('hidden');

    $('btn-export-svg').onclick = () => {
      const svgStr = G.exportSVG(state.shapes, {
        includeGuides: dom.exportIncludeGuides.checked
      });
      downloadBlob(new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' }), safeFilename('svg'));
      showToast('تم تصدير ملف SVG الفيكتور بنجاح');
    };

    $('btn-export-png-trans').onclick = () => exportAsPNG(null);
    $('btn-export-png-white').onclick = () => exportAsPNG('#ffffff');

    $('btn-export-backup').onclick = () => {
      if (!state.project) return;
      state.project.data = {
        shapes: state.shapes,
        refImage: state.refImage,
        settings: {
          showGrid: state.showGrid,
          magnetSnap: state.magnetSnap,
          activeColor: state.activeColor
        }
      };
      S.exportProjectBackup(state.project);
      showToast('تم حفظ النسخة الاحتياطية للمشروع');
    };

    window.addEventListener('pagehide', () => { flushAutoSave(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushAutoSave();
    });

    // Resize & Keyboard shortcuts
    window.addEventListener('resize', () => applyViewport());
    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) restoreHistory(state.historyIdx + 1);
        else restoreHistory(state.historyIdx - 1);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        restoreHistory(state.historyIdx + 1);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.selectedShapeId && state.tool === 'select') {
          state.shapes = state.shapes.filter((s) => s.id !== state.selectedShapeId);
          state.selectedShapeId = null;
          pushHistory();
          renderAll();
        }
      }
    });
  }

  // -------------------- Initialization --------------------

  async function init() {
    bindEvents();
    await S.init();

    const lastId = S.getLastProjectId();
    let proj = lastId ? await S.getProject(lastId) : null;
    if (!proj) {
      const existing = await S.listProjects();
      if (existing.length > 0) {
        proj = await S.getProject(existing[0].id);
      }
    }
    if (!proj) {
      proj = S.createEmptyProject('مشروع شعار جديد');
      proj.data.shapes = G.createDemoShapes();
      proj.thumbnailSvg = G.generateThumbnailSVG(proj.data.shapes);
      proj = await S.saveProject(proj);
    }

    await loadProject(proj);
    requestAnimationFrame(() => resetView());
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
