(function (global) {
  'use strict';

  const VF = (global.VF = global.VF || {});
  const KAPPA = 0.5522847498307936;
  let idCounter = 1;

  function uid(prefix = 'shp') {
    idCounter += 1;
    return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  }

  function hypot(dx, dy) {
    return Math.sqrt(dx * dx + dy * dy);
  }

  function dist(a, b) {
    return hypot(a.x - b.x, a.y - b.y);
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function roundNum(n) {
    const r = Math.round(n * 1000) / 1000;
    return Object.is(r, -0) ? 0 : r;
  }

  function createNode(x, y, inX, inY, outX, outY, smooth = false) {
    return {
      x,
      y,
      inX: inX !== undefined ? inX : x,
      inY: inY !== undefined ? inY : y,
      outX: outX !== undefined ? outX : x,
      outY: outY !== undefined ? outY : y,
      smooth: Boolean(smooth)
    };
  }

  function cloneShape(shape) {
    return JSON.parse(JSON.stringify(shape));
  }

  // -------------------- Cubic Bezier Math --------------------

  function evalCubic(p0, p1, p2, p3, t) {
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    const a = mt2 * mt;
    const b = 3 * mt2 * t;
    const c = 3 * mt * t2;
    const d = t2 * t;
    return {
      x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
      y: a * p0.y + b * p1.y + c * p2.y + d * p3.y
    };
  }

  function evalCubicDeriv(p0, p1, p2, p3, t) {
    const mt = 1 - t;
    const a = 3 * mt * mt;
    const b = 6 * mt * t;
    const c = 3 * t * t;
    return {
      x: a * (p1.x - p0.x) + b * (p2.x - p1.x) + c * (p3.x - p2.x),
      y: a * (p1.y - p0.y) + b * (p2.y - p1.y) + c * (p3.y - p2.y)
    };
  }

  function splitCubic(p0, p1, p2, p3, t) {
    const lerp = (a, b) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    const p01 = lerp(p0, p1);
    const p12 = lerp(p1, p2);
    const p23 = lerp(p2, p3);
    const p012 = lerp(p01, p12);
    const p123 = lerp(p12, p23);
    const mid = lerp(p012, p123);
    return {
      left: [
        { x: p0.x, y: p0.y },
        p01,
        p012,
        mid
      ],
      right: [
        mid,
        p123,
        p23,
        { x: p3.x, y: p3.y }
      ]
    };
  }

  function subCubic(p0, p1, p2, p3, t0, t1) {
    if (t0 <= 1e-9 && t1 >= 1 - 1e-9) {
      return [
        { x: p0.x, y: p0.y },
        { x: p1.x, y: p1.y },
        { x: p2.x, y: p2.y },
        { x: p3.x, y: p3.y }
      ];
    }
    const rightPart = splitCubic(p0, p1, p2, p3, t0).right;
    const localT = clamp((t1 - t0) / Math.max(1e-9, 1 - t0), 0, 1);
    return splitCubic(rightPart[0], rightPart[1], rightPart[2], rightPart[3], localT).left;
  }

  function isSegmentStraight(p0, p1, p2, p3, eps = 0.05) {
    const dx = p3.x - p0.x;
    const dy = p3.y - p0.y;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-8) {
      return dist(p0, p1) < eps && dist(p0, p2) < eps;
    }
    const invLen = 1 / Math.sqrt(len2);
    const d1 = Math.abs((p1.x - p0.x) * dy - (p1.y - p0.y) * dx) * invLen;
    const d2 = Math.abs((p2.x - p0.x) * dy - (p2.y - p0.y) * dx) * invLen;
    if (d1 > eps || d2 > eps) return false;
    // Ensure control points don't overshoot outside segment interval significantly
    const proj1 = ((p1.x - p0.x) * dx + (p1.y - p0.y) * dy) / len2;
    const proj2 = ((p2.x - p0.x) * dx + (p2.y - p0.y) * dy) / len2;
    return proj1 >= -0.02 && proj1 <= 1.02 && proj2 >= -0.02 && proj2 <= 1.02;
  }

  function cubicBBox(p0, p1, p2, p3) {
    let minX = Math.min(p0.x, p3.x);
    let maxX = Math.max(p0.x, p3.x);
    let minY = Math.min(p0.y, p3.y);
    let maxY = Math.max(p0.y, p3.y);

    const checkAxis = (v0, v1, v2, v3, isX) => {
      const a = 3 * (-v0 + 3 * v1 - 3 * v2 + v3);
      const b = 6 * (v0 - 2 * v1 + v2);
      const c = 3 * (v1 - v0);
      const roots = [];
      if (Math.abs(a) < 1e-9) {
        if (Math.abs(b) > 1e-9) roots.push(-c / b);
      } else {
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
          const s = Math.sqrt(disc);
          roots.push((-b + s) / (2 * a), (-b - s) / (2 * a));
        }
      }
      for (const t of roots) {
        if (t > 0 && t < 1) {
          const p = evalCubic(p0, p1, p2, p3, t);
          if (isX) {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
          } else {
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
          }
        }
      }
    };

    checkAxis(p0.x, p1.x, p2.x, p3.x, true);
    checkAxis(p0.y, p1.y, p2.y, p3.y, false);
    return { minX, minY, maxX, maxY };
  }

  function cubicApproxLength(p0, p1, p2, p3, steps = 8) {
    if (isSegmentStraight(p0, p1, p2, p3, 0.05)) return dist(p0, p3);
    let len = 0;
    let prev = p0;
    for (let i = 1; i <= steps; i++) {
      const cur = evalCubic(p0, p1, p2, p3, i / steps);
      len += dist(prev, cur);
      prev = cur;
    }
    return len;
  }

  function sampleCubic(p0, p1, p2, p3, steps) {
    if (isSegmentStraight(p0, p1, p2, p3, 0.05)) {
      return [{ x: p0.x, y: p0.y }, { x: p3.x, y: p3.y }];
    }
    const n = steps || Math.max(16, Math.min(48, Math.ceil(cubicApproxLength(p0, p1, p2, p3, 6) / 6)));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      pts.push(evalCubic(p0, p1, p2, p3, i / n));
    }
    return pts;
  }

  function closestPointOnCubic(p0, p1, p2, p3, pt) {
    if (isSegmentStraight(p0, p1, p2, p3, 0.05)) {
      const dx = p3.x - p0.x;
      const dy = p3.y - p0.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 < 1e-9 ? 0 : clamp(((pt.x - p0.x) * dx + (pt.y - p0.y) * dy) / len2, 0, 1);
      const x = p0.x + dx * t;
      const y = p0.y + dy * t;
      return { x, y, t, dist: hypot(pt.x - x, pt.y - y) };
    }

    const SAMPLES = 24;
    let bestT = 0;
    let bestD2 = Infinity;
    for (let i = 0; i <= SAMPLES; i++) {
      const t = i / SAMPLES;
      const p = evalCubic(p0, p1, p2, p3, t);
      const d2 = (p.x - pt.x) * (p.x - pt.x) + (p.y - pt.y) * (p.y - pt.y);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestT = t;
      }
    }

    let step = 1 / SAMPLES;
    for (let iter = 0; iter < 12; iter++) {
      step *= 0.5;
      const tL = clamp(bestT - step, 0, 1);
      const tR = clamp(bestT + step, 0, 1);
      const pL = evalCubic(p0, p1, p2, p3, tL);
      const pR = evalCubic(p0, p1, p2, p3, tR);
      const dL = (pL.x - pt.x) * (pL.x - pt.x) + (pL.y - pt.y) * (pL.y - pt.y);
      const dR = (pR.x - pt.x) * (pR.x - pt.x) + (pR.y - pt.y) * (pR.y - pt.y);
      if (dL < bestD2) {
        bestD2 = dL;
        bestT = tL;
      }
      if (dR < bestD2) {
        bestD2 = dR;
        bestT = tR;
      }
    }

    const bestP = evalCubic(p0, p1, p2, p3, bestT);
    return { x: bestP.x, y: bestP.y, t: bestT, dist: Math.sqrt(bestD2) };
  }

  // -------------------- Shape Path & BBox --------------------

  function subpathToPathD(sp) {
    const nodes = sp && sp.nodes ? sp.nodes : [];
    if (nodes.length === 0) return '';
    if (nodes.length === 1) return `M ${roundNum(nodes[0].x)} ${roundNum(nodes[0].y)}`;

    const parts = [`M ${roundNum(nodes[0].x)} ${roundNum(nodes[0].y)}`];
    const segCount = sp.closed ? nodes.length : nodes.length - 1;
    for (let i = 0; i < segCount; i++) {
      const n0 = nodes[i];
      const n1 = nodes[(i + 1) % nodes.length];
      const p0 = { x: n0.x, y: n0.y };
      const p1 = { x: n0.outX, y: n0.outY };
      const p2 = { x: n1.inX, y: n1.inY };
      const p3 = { x: n1.x, y: n1.y };
      if (isSegmentStraight(p0, p1, p2, p3, 0.04)) {
        parts.push(`L ${roundNum(p3.x)} ${roundNum(p3.y)}`);
      } else {
        parts.push(
          `C ${roundNum(p1.x)} ${roundNum(p1.y)} ${roundNum(p2.x)} ${roundNum(p2.y)} ${roundNum(p3.x)} ${roundNum(p3.y)}`
        );
      }
    }
    if (sp.closed) parts.push('Z');
    return parts.join(' ');
  }

  function shapeToPathD(shape) {
    if (!shape || !Array.isArray(shape.subpaths)) return '';
    return shape.subpaths.map(subpathToPathD).filter(Boolean).join(' ');
  }

  function shapeToSegments(shape) {
    const segs = [];
    if (!shape || !Array.isArray(shape.subpaths)) return segs;
    shape.subpaths.forEach((sp, spIdx) => {
      const nodes = sp.nodes || [];
      if (nodes.length < 2) return;
      const count = sp.closed ? nodes.length : nodes.length - 1;
      for (let i = 0; i < count; i++) {
        const n0 = nodes[i];
        const n1 = nodes[(i + 1) % nodes.length];
        segs.push({
          shapeId: shape.id,
          spIdx,
          segIdx: i,
          p0: { x: n0.x, y: n0.y },
          p1: { x: n0.outX, y: n0.outY },
          p2: { x: n1.inX, y: n1.inY },
          p3: { x: n1.x, y: n1.y }
        });
      }
    });
    return segs;
  }

  function getShapeBBox(shape) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const segs = shapeToSegments(shape);
    if (segs.length === 0) {
      for (const sp of (shape.subpaths || [])) {
        for (const n of (sp.nodes || [])) {
          if (n.x < minX) minX = n.x;
          if (n.y < minY) minY = n.y;
          if (n.x > maxX) maxX = n.x;
          if (n.y > maxY) maxY = n.y;
        }
      }
    } else {
      for (const s of segs) {
        const b = cubicBBox(s.p0, s.p1, s.p2, s.p3);
        if (b.minX < minX) minX = b.minX;
        if (b.minY < minY) minY = b.minY;
        if (b.maxX > maxX) maxX = b.maxX;
        if (b.maxY > maxY) maxY = b.maxY;
      }
    }
    if (!isFinite(minX)) {
      return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0, cx: 0, cy: 0 };
    }
    return {
      minX,
      minY,
      maxX,
      maxY,
      width: maxX - minX,
      height: maxY - minY,
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5
    };
  }

  // -------------------- Transforms (Exact, Zero Drift) --------------------

  function transformShape(shape, fn) {
    for (const sp of (shape.subpaths || [])) {
      for (const n of (sp.nodes || [])) {
        const p = fn(n.x, n.y);
        const pin = fn(n.inX, n.inY);
        const pout = fn(n.outX, n.outY);
        n.x = p.x;
        n.y = p.y;
        n.inX = pin.x;
        n.inY = pin.y;
        n.outX = pout.x;
        n.outY = pout.y;
      }
    }
    return shape;
  }

  function translateShape(shape, dx, dy) {
    return transformShape(shape, (x, y) => ({ x: x + dx, y: y + dy }));
  }

  function rotateShapeAround(shape, cx, cy, rad) {
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return transformShape(shape, (x, y) => {
      const rx = x - cx;
      const ry = y - cy;
      return {
        x: cx + rx * cos - ry * sin,
        y: cy + rx * sin + ry * cos
      };
    });
  }

  function scaleShapeAround(shape, ax, ay, sx, sy) {
    return transformShape(shape, (x, y) => ({
      x: ax + (x - ax) * sx,
      y: ay + (y - ay) * sy
    }));
  }

  function flipShape(shape, axis) {
    const bb = getShapeBBox(shape);
    if (axis === 'h') return scaleShapeAround(shape, bb.cx, bb.cy, -1, 1);
    return scaleShapeAround(shape, bb.cx, bb.cy, 1, -1);
  }

  // -------------------- Hit Testing & Point-in-Shape --------------------

  function sampleSubpathPoly(sp, minSteps = 16) {
    const nodes = sp && sp.nodes ? sp.nodes : [];
    if (nodes.length < 2) return [];
    const pts = [];
    const count = sp.closed ? nodes.length : nodes.length - 1;
    for (let i = 0; i < count; i++) {
      const n0 = nodes[i];
      const n1 = nodes[(i + 1) % nodes.length];
      const p0 = { x: n0.x, y: n0.y };
      const p1 = { x: n0.outX, y: n0.outY };
      const p2 = { x: n1.inX, y: n1.inY };
      const p3 = { x: n1.x, y: n1.y };
      const steps = isSegmentStraight(p0, p1, p2, p3, 0.05)
        ? 1
        : Math.max(minSteps, Math.min(48, Math.ceil(cubicApproxLength(p0, p1, p2, p3, 6) / 6)));
      const segPts = sampleCubic(p0, p1, p2, p3, steps);
      for (let k = 0; k < segPts.length - 1; k++) {
        pts.push(segPts[k]);
      }
    }
    if (!sp.closed && nodes.length > 0) {
      const last = nodes[nodes.length - 1];
      pts.push({ x: last.x, y: last.y });
    }
    return pts;
  }

  function pointInPolygon(pt, poly) {
    let inside = false;
    const n = poly.length;
    if (n < 3) return false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      const intersect = ((yi > pt.y) !== (yj > pt.y)) &&
        (pt.x < ((xj - xi) * (pt.y - yi)) / ((yj - yi) || 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pointInShape(pt, shape) {
    if (!shape || shape.mode !== 'filled') return false;
    const bb = getShapeBBox(shape);
    if (pt.x < bb.minX - 1 || pt.x > bb.maxX + 1 || pt.y < bb.minY - 1 || pt.y > bb.maxY + 1) {
      return false;
    }
    let inside = false;
    for (const sp of (shape.subpaths || [])) {
      if (!sp.closed || !sp.nodes || sp.nodes.length < 2) continue;
      const poly = sampleSubpathPoly(sp, 16);
      if (pointInPolygon(pt, poly)) {
        inside = !inside; // evenodd rule natively handles holes!
      }
    }
    return inside;
  }

  function distToShapeBorder(pt, shape) {
    let best = { dist: Infinity, spIdx: -1, segIdx: -1, t: 0, x: pt.x, y: pt.y };
    const segs = shapeToSegments(shape);
    for (const s of segs) {
      const bb = cubicBBox(s.p0, s.p1, s.p2, s.p3);
      const pad = best.dist;
      if (isFinite(pad)) {
        if (pt.x < bb.minX - pad || pt.x > bb.maxX + pad || pt.y < bb.minY - pad || pt.y > bb.maxY + pad) {
          continue;
        }
      }
      const res = closestPointOnCubic(s.p0, s.p1, s.p2, s.p3, pt);
      if (res.dist < best.dist) {
        best = { dist: res.dist, spIdx: s.spIdx, segIdx: s.segIdx, t: res.t, x: res.x, y: res.y };
      }
    }
    return best;
  }

  function hitTestShapes(pt, shapes, strokeTol = 12) {
    // Check from top-most to bottom-most
    // First pass: exact stroke hits on construction lines or filled borders (prioritize easy grab of guide lines)
    for (let i = shapes.length - 1; i >= 0; i--) {
      const sh = shapes[i];
      if (!sh.visible || sh.locked) continue;
      if (sh.mode === 'construction') {
        const hit = distToShapeBorder(pt, sh);
        if (hit.dist <= strokeTol) return sh;
      }
    }
    // Second pass: filled interiors or filled borders
    for (let i = shapes.length - 1; i >= 0; i--) {
      const sh = shapes[i];
      if (!sh.visible || sh.locked) continue;
      if (sh.mode === 'filled') {
        if (pointInShape(pt, sh)) return sh;
        const hit = distToShapeBorder(pt, sh);
        if (hit.dist <= strokeTol) return sh;
      }
    }
    return null;
  }

  // -------------------- Geometric Primitives (Fixed Start Point!) --------------------

  function makeCircleSubpath(cx, cy, rx, ry) {
    const kx = rx * KAPPA;
    const ky = ry * KAPPA;
    return {
      closed: true,
      nodes: [
        createNode(cx, cy - ry, cx - kx, cy - ry, cx + kx, cy - ry, true),
        createNode(cx + rx, cy, cx + rx, cy - ky, cx + rx, cy + ky, true),
        createNode(cx, cy + ry, cx + kx, cy + ry, cx - kx, cy + ry, true),
        createNode(cx - rx, cy, cx - rx, cy + ky, cx - rx, cy - ky, true)
      ]
    };
  }

  function makeRectSubpath(x1, y1, x2, y2) {
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const minY = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);
    return {
      closed: true,
      nodes: [
        createNode(minX, minY),
        createNode(maxX, minY),
        createNode(maxX, maxY),
        createNode(minX, maxY)
      ]
    };
  }

  function makePrimitive(type, pA, pB, opts = {}) {
    const keepRatio = Boolean(opts.keepRatio);
    const fromCenter = Boolean(opts.fromCenter);
    const mode = opts.mode || 'construction';
    const fill = opts.fill || '#2563eb';
    const stroke = opts.stroke || '#06b6d4';

    let x0 = pA.x, y0 = pA.y;
    let x1 = pB.x, y1 = pB.y;

    let subpath;
    let label = 'شكل';

    if (type === 'circle') {
      label = 'دائرة';
      let cx, cy, r;
      if (fromCenter) {
        cx = x0;
        cy = y0;
        r = Math.max(1, hypot(x1 - x0, y1 - y0));
      } else {
        // Diameter mode: pA stays 100% fixed on perimeter, pB on exact opposite side!
        cx = (x0 + x1) * 0.5;
        cy = (y0 + y1) * 0.5;
        r = Math.max(1, hypot(x1 - x0, y1 - y0) * 0.5);
      }
      subpath = makeCircleSubpath(cx, cy, r, r);
    } else if (type === 'line') {
      label = 'خط';
      let ex = x1, ey = y1;
      if (keepRatio) {
        const ang = Math.atan2(ey - y0, ex - x0);
        const snapAng = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
        const len = hypot(ex - x0, ey - y0);
        ex = x0 + Math.cos(snapAng) * len;
        ey = y0 + Math.sin(snapAng) * len;
      }
      subpath = {
        closed: false,
        nodes: [createNode(x0, y0), createNode(ex, ey)]
      };
    } else {
      // Box-based shapes: pA stays 100% fixed!
      let dx = x1 - x0;
      let dy = y1 - y0;
      if (keepRatio) {
        const m = Math.max(Math.abs(dx), Math.abs(dy));
        dx = (dx < 0 ? -1 : 1) * m;
        dy = (dy < 0 ? -1 : 1) * m;
      }
      let minX, maxX, minY, maxY;
      if (fromCenter) {
        minX = x0 - Math.abs(dx);
        maxX = x0 + Math.abs(dx);
        minY = y0 - Math.abs(dy);
        maxY = y0 + Math.abs(dy);
      } else {
        minX = Math.min(x0, x0 + dx);
        maxX = Math.max(x0, x0 + dx);
        minY = Math.min(y0, y0 + dy);
        maxY = Math.max(y0, y0 + dy);
      }
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const rx = Math.max(1, (maxX - minX) * 0.5);
      const ry = Math.max(1, (maxY - minY) * 0.5);

      if (type === 'rect') {
        label = 'مستطيل';
        subpath = makeRectSubpath(minX, minY, maxX, maxY);
      } else if (type === 'ellipse') {
        label = 'بيضوي';
        subpath = makeCircleSubpath(cx, cy, rx, ry);
      } else if (type === 'triangle') {
        label = 'مثلث';
        subpath = {
          closed: true,
          nodes: [
            createNode(cx, minY),
            createNode(maxX, maxY),
            createNode(minX, maxY)
          ]
        };
      } else if (type === 'polygon') {
        label = 'مضلع سداسي';
        const sides = 6;
        const nodes = [];
        for (let i = 0; i < sides; i++) {
          const ang = -Math.PI / 2 + (i * 2 * Math.PI) / sides;
          nodes.push(createNode(cx + Math.cos(ang) * rx, cy + Math.sin(ang) * ry));
        }
        subpath = { closed: true, nodes };
      } else if (type === 'star') {
        label = 'نجمة';
        const points = 5;
        const nodes = [];
        for (let i = 0; i < points * 2; i++) {
          const ang = -Math.PI / 2 + (i * Math.PI) / points;
          const mult = i % 2 === 0 ? 1 : 0.44;
          nodes.push(createNode(cx + Math.cos(ang) * rx * mult, cy + Math.sin(ang) * ry * mult));
        }
        subpath = { closed: true, nodes };
      } else {
        subpath = makeRectSubpath(minX, minY, maxX, maxY);
      }
    }

    return {
      id: opts.id || uid('shp'),
      name: opts.name || label,
      mode: type === 'line' ? 'construction' : mode,
      fill,
      stroke,
      strokeWidth: 2,
      visible: true,
      locked: false,
      subpaths: [subpath]
    };
  }

  // -------------------- Direct Curve Bending & Node Split --------------------

  function bendSegment(sp, segIdx, t, dx, dy) {
    const nodes = sp.nodes;
    const n0 = nodes[segIdx];
    const n1 = nodes[(segIdx + 1) % nodes.length];
    if (!n0 || !n1) return;

    const p0 = { x: n0.x, y: n0.y };
    const p3 = { x: n1.x, y: n1.y };

    // If straight (handles collapsed), initialize handles smoothly to 1/3 and 2/3
    if (dist(p0, { x: n0.outX, y: n0.outY }) < 0.5 && dist(p3, { x: n1.inX, y: n1.inY }) < 0.5) {
      n0.outX = p0.x + (p3.x - p0.x) / 3;
      n0.outY = p0.y + (p3.y - p0.y) / 3;
      n1.inX = p0.x + (2 * (p3.x - p0.x)) / 3;
      n1.inY = p0.y + (2 * (p3.y - p0.y)) / 3;
    }

    const tc = clamp(t, 0.15, 0.85);
    const mt = 1 - tc;
    const w1 = 3 * mt * mt * tc;
    const w2 = 3 * mt * tc * tc;
    const denom = w1 * w1 + w2 * w2;
    const f1 = w1 / denom;
    const f2 = w2 / denom;

    n0.outX += dx * f1;
    n0.outY += dy * f1;
    n1.inX += dx * f2;
    n1.inY += dy * f2;
  }

  function insertNodeOnSegment(sp, segIdx, t) {
    const nodes = sp.nodes;
    const nextIdx = (segIdx + 1) % nodes.length;
    const n0 = nodes[segIdx];
    const n1 = nodes[nextIdx];
    const p0 = { x: n0.x, y: n0.y };
    let p1 = { x: n0.outX, y: n0.outY };
    let p2 = { x: n1.inX, y: n1.inY };
    const p3 = { x: n1.x, y: n1.y };
    if (isSegmentStraight(p0, p1, p2, p3, 0.05)) {
      p1 = { x: p0.x + (p3.x - p0.x) / 3, y: p0.y + (p3.y - p0.y) / 3 };
      p2 = { x: p0.x + (2 * (p3.x - p0.x)) / 3, y: p0.y + (2 * (p3.y - p0.y)) / 3 };
    }
    const split = splitCubic(p0, p1, p2, p3, clamp(t, 0.05, 0.95));
    n0.outX = split.left[1].x;
    n0.outY = split.left[1].y;
    n1.inX = split.right[2].x;
    n1.inY = split.right[2].y;
    const midNode = createNode(
      split.left[3].x,
      split.left[3].y,
      split.left[2].x,
      split.left[2].y,
      split.right[1].x,
      split.right[1].y,
      true
    );
    nodes.splice(segIdx + 1, 0, midNode);
    return segIdx + 1;
  }

  // -------------------- Smart Magnet Snapping --------------------

  function collectSnapTargets(shapes, excludeSet) {
    const vLines = [
      { val: 0, minY: 0, maxY: 1000, label: 'حافة اللوحة' },
      { val: 500, minY: 0, maxY: 1000, label: 'مركز اللوحة' },
      { val: 1000, minY: 0, maxY: 1000, label: 'حافة اللوحة' }
    ];
    const hLines = [
      { val: 0, minX: 0, maxX: 1000, label: 'حافة اللوحة' },
      { val: 500, minX: 0, maxX: 1000, label: 'مركز اللوحة' },
      { val: 1000, minX: 0, maxX: 1000, label: 'حافة اللوحة' }
    ];
    const vertices = [];
    const segments = [];

    for (const sh of shapes) {
      if (!sh.visible || (excludeSet && excludeSet.has(sh.id))) continue;
      const bb = getShapeBBox(sh);
      vLines.push(
        { val: bb.minX, minY: bb.minY, maxY: bb.maxY, label: 'محاذاة حافة' },
        { val: bb.cx, minY: bb.minY, maxY: bb.maxY, label: 'مركز' },
        { val: bb.maxX, minY: bb.minY, maxY: bb.maxY, label: 'محاذاة حافة' }
      );
      hLines.push(
        { val: bb.minY, minX: bb.minX, maxX: bb.maxX, label: 'محاذاة حافة' },
        { val: bb.cy, minX: bb.minX, maxX: bb.maxX, label: 'مركز' },
        { val: bb.maxY, minX: bb.minX, maxX: bb.maxX, label: 'محاذاة حافة' }
      );
      for (const sp of (sh.subpaths || [])) {
        for (const n of (sp.nodes || [])) {
          vertices.push({ x: n.x, y: n.y });
        }
      }
      for (const s of shapeToSegments(sh)) {
        segments.push(s);
      }
    }
    return { vLines, hLines, vertices, segments };
  }

  function snapPoint(pt, shapes, opts = {}) {
    const tol = opts.tol !== undefined ? opts.tol : 10;
    const excludeSet = opts.excludeIds ? new Set(opts.excludeIds) : null;
    const targets = collectSnapTargets(shapes, excludeSet);

    if (opts.extraPoints) {
      for (const ep of opts.extraPoints) {
        targets.vertices.push(ep);
        targets.vLines.push({ val: ep.x, minY: ep.y, maxY: ep.y, label: 'محاذاة نقطة' });
        targets.hLines.push({ val: ep.y, minX: ep.x, maxX: ep.x, label: 'محاذاة نقطة' });
      }
    }

    // 1) Check exact vertex snap first (strongest magnet!)
    let bestVert = null;
    let bestVertD = tol;
    for (const v of targets.vertices) {
      const d = dist(pt, v);
      if (d < bestVertD) {
        bestVertD = d;
        bestVert = v;
      }
    }
    if (bestVert) {
      return {
        x: bestVert.x,
        y: bestVert.y,
        snappedX: true,
        snappedY: true,
        guides: [{ type: 'pt', x: bestVert.x, y: bestVert.y, label: 'نقطة' }]
      };
    }

    // 2) Independent X and Y line alignment (ideal for aligning edges of F, rectangles, circles)
    let bestX = null;
    let bestDX = tol;
    for (const vl of targets.vLines) {
      const d = Math.abs(pt.x - vl.val);
      if (d < bestDX) {
        bestDX = d;
        bestX = vl;
      }
    }

    let bestY = null;
    let bestDY = tol;
    for (const hl of targets.hLines) {
      const d = Math.abs(pt.y - hl.val);
      if (d < bestDY) {
        bestDY = d;
        bestY = hl;
      }
    }

    let outX = bestX ? bestX.val : pt.x;
    let outY = bestY ? bestY.val : pt.y;
    const guides = [];

    if (bestX) {
      guides.push({
        type: 'v',
        x1: bestX.val,
        y1: Math.min(bestX.minY, outY) - 18,
        x2: bestX.val,
        y2: Math.max(bestX.maxY, outY) + 18,
        label: bestX.label
      });
    }
    if (bestY) {
      guides.push({
        type: 'h',
        x1: Math.min(bestY.minX, outX) - 18,
        y1: bestY.val,
        x2: Math.max(bestY.maxX, outX) + 18,
        y2: bestY.val,
        label: bestY.label
      });
    }

    // 3) If neither X nor Y snapped to an edge, try snapping directly onto any curve/line segment
    if (!bestX && !bestY && opts.enableSegments !== false) {
      let bestSeg = null;
      let bestSegD = tol * 0.85;
      for (const s of targets.segments) {
        const bb = cubicBBox(s.p0, s.p1, s.p2, s.p3);
        if (pt.x < bb.minX - bestSegD || pt.x > bb.maxX + bestSegD || pt.y < bb.minY - bestSegD || pt.y > bb.maxY + bestSegD) {
          continue;
        }
        const res = closestPointOnCubic(s.p0, s.p1, s.p2, s.p3, pt);
        if (res.dist < bestSegD) {
          bestSegD = res.dist;
          bestSeg = res;
        }
      }
      if (bestSeg) {
        return {
          x: bestSeg.x,
          y: bestSeg.y,
          snappedX: true,
          snappedY: true,
          guides: [{ type: 'pt', x: bestSeg.x, y: bestSeg.y, label: 'على الخط' }]
        };
      }
    }

    return {
      x: outX,
      y: outY,
      snappedX: Boolean(bestX),
      snappedY: Boolean(bestY),
      guides
    };
  }

  function snapBBoxMove(origBBox, dx, dy, shapes, opts = {}) {
    const tol = opts.tol !== undefined ? opts.tol : 10;
    const excludeSet = opts.excludeIds ? new Set(opts.excludeIds) : null;
    const targets = collectSnapTargets(shapes, excludeSet);

    const candX = [origBBox.minX + dx, origBBox.cx + dx, origBBox.maxX + dx];
    const candY = [origBBox.minY + dy, origBBox.cy + dy, origBBox.maxY + dy];

    let bestDX = 0;
    let bestDistX = tol;
    let bestLineX = null;

    for (const cx of candX) {
      for (const vl of targets.vLines) {
        const d = Math.abs(cx - vl.val);
        if (d < bestDistX) {
          bestDistX = d;
          bestDX = vl.val - cx;
          bestLineX = vl;
        }
      }
    }

    let bestDY = 0;
    let bestDistY = tol;
    let bestLineY = null;

    for (const cy of candY) {
      for (const hl of targets.hLines) {
        const d = Math.abs(cy - hl.val);
        if (d < bestDistY) {
          bestDistY = d;
          bestDY = hl.val - cy;
          bestLineY = hl;
        }
      }
    }

    const finalDX = dx + bestDX;
    const finalDY = dy + bestDY;
    const guides = [];

    if (bestLineX) {
      guides.push({
        type: 'v',
        x1: bestLineX.val,
        y1: Math.min(bestLineX.minY, origBBox.minY + finalDY) - 18,
        x2: bestLineX.val,
        y2: Math.max(bestLineX.maxY, origBBox.maxY + finalDY) + 18,
        label: bestLineX.label
      });
    }
    if (bestLineY) {
      guides.push({
        type: 'h',
        x1: Math.min(bestLineY.minX, origBBox.minX + finalDX) - 18,
        y1: bestLineY.val,
        x2: Math.max(bestLineY.maxX, origBBox.maxX + finalDX) + 18,
        y2: bestLineY.val,
        label: bestLineY.label
      });
    }

    return { dx: finalDX, dy: finalDY, guides };
  }

  // -------------------- Full SVG Parser & Importer --------------------

  function mulMat(m1, m2) {
    return [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
    ];
  }

  function applyMat(m, x, y) {
    return {
      x: m[0] * x + m[2] * y + m[4],
      y: m[1] * x + m[3] * y + m[5]
    };
  }

  function parseTransformAttr(str) {
    let m = [1, 0, 0, 1, 0, 0];
    if (!str) return m;
    const regex = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]+)\)/gi;
    let match;
    while ((match = regex.exec(str)) !== null) {
      const fn = match[1].toLowerCase();
      const nums = match[2].trim().split(/[\s,]+/).map(Number).filter((v) => !isNaN(v));
      let t = [1, 0, 0, 1, 0, 0];
      if (fn === 'matrix' && nums.length >= 6) {
        t = nums.slice(0, 6);
      } else if (fn === 'translate') {
        t = [1, 0, 0, 1, nums[0] || 0, nums[1] || 0];
      } else if (fn === 'scale') {
        const sx = nums[0] !== undefined ? nums[0] : 1;
        const sy = nums[1] !== undefined ? nums[1] : sx;
        t = [sx, 0, 0, sy, 0, 0];
      } else if (fn === 'rotate') {
        const rad = ((nums[0] || 0) * Math.PI) / 180;
        const c = Math.cos(rad), s = Math.sin(rad);
        if (nums.length >= 3) {
          const cx = nums[1], cy = nums[2];
          t = mulMat(mulMat([1, 0, 0, 1, cx, cy], [c, s, -s, c, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
        } else {
          t = [c, s, -s, c, 0, 0];
        }
      } else if (fn === 'skewx') {
        t = [1, 0, Math.tan(((nums[0] || 0) * Math.PI) / 180), 1, 0, 0];
      } else if (fn === 'skewy') {
        t = [1, Math.tan(((nums[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
      }
      m = mulMat(m, t);
    }
    return m;
  }

  function arcToCubics(x1, y1, rxIn, ryIn, phiDeg, largeArcFlag, sweepFlag, x2, y2) {
    let rx = Math.abs(rxIn);
    let ry = Math.abs(ryIn);
    if (rx < 1e-6 || ry < 1e-6 || (Math.abs(x1 - x2) < 1e-6 && Math.abs(y1 - y2) < 1e-6)) {
      return [[{ x: x1, y: y1 }, { x: x2, y: y2 }, { x: x2, y: y2 }]];
    }
    const phi = (phiDeg * Math.PI) / 180;
    const cosPhi = Math.cos(phi), sinPhi = Math.sin(phi);
    const dx2 = (x1 - x2) * 0.5, dy2 = (y1 - y2) * 0.5;
    const x1p = cosPhi * dx2 + sinPhi * dy2;
    const y1p = -sinPhi * dx2 + cosPhi * dy2;

    const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lambda > 1) {
      const s = Math.sqrt(lambda);
      rx *= s;
      ry *= s;
    }

    const rx2 = rx * rx, ry2 = ry * ry;
    const x1p2 = x1p * x1p, y1p2 = y1p * y1p;
    const num = Math.max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2);
    const den = rx2 * y1p2 + ry2 * x1p2;
    const coef = (largeArcFlag === sweepFlag ? -1 : 1) * Math.sqrt(den > 1e-12 ? num / den : 0);
    const cxp = coef * ((rx * y1p) / ry);
    const cyp = coef * (-(ry * x1p) / rx);

    const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) * 0.5;
    const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) * 0.5;

    const vecAngle = (ux, uy, vx, vy) => {
      const dot = ux * vx + uy * vy;
      const len = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy)) || 1;
      const sign = ux * vy - uy * vx < 0 ? -1 : 1;
      return sign * Math.acos(clamp(dot / len, -1, 1));
    };

    const ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
    const vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
    const theta1 = vecAngle(1, 0, ux, uy);
    let dTheta = vecAngle(ux, uy, vx, vy);
    if (!sweepFlag && dTheta > 0) dTheta -= 2 * Math.PI;
    if (sweepFlag && dTheta < 0) dTheta += 2 * Math.PI;

    const segs = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2)));
    const delta = dTheta / segs;
    const alpha = (4 / 3) * Math.tan(delta / 4);
    const out = [];

    for (let i = 0; i < segs; i++) {
      const t1 = theta1 + i * delta;
      const t2 = t1 + delta;
      const c1 = Math.cos(t1), s1 = Math.sin(t1);
      const c2 = Math.cos(t2), s2 = Math.sin(t2);

      const q1x = c1 - alpha * s1, q1y = s1 + alpha * c1;
      const q2x = c2 + alpha * s2, q2y = s2 - alpha * c2;

      const mapPt = (px, py) => ({
        x: cx + cosPhi * rx * px - sinPhi * ry * py,
        y: cy + sinPhi * rx * px + cosPhi * ry * py
      });

      out.push([mapPt(q1x, q1y), mapPt(q2x, q2y), mapPt(c2, s2)]);
    }
    return out;
  }

  function makeRoundedRectSubpath(x, y, w, h, rxIn, ryIn) {
    const rx = Math.min(w * 0.5, Math.max(0, rxIn || 0));
    const ry = Math.min(h * 0.5, Math.max(0, ryIn !== undefined && !isNaN(ryIn) ? ryIn : rx));
    if (rx < 0.01 && ry < 0.01) return makeRectSubpath(x, y, x + w, y + h);
    const kx = rx * KAPPA;
    const ky = ry * KAPPA;
    const x2 = x + w, y2 = y + h;
    return {
      closed: true,
      nodes: [
        createNode(x + rx, y, x + rx - kx, y, x + rx, y, false),
        createNode(x2 - rx, y, x2 - rx, y, x2 - rx + kx, y, false),
        createNode(x2, y + ry, x2, y + ry - ky, x2, y + ry, false),
        createNode(x2, y2 - ry, x2, y2 - ry, x2, y2 - ry + ky, false),
        createNode(x2 - rx, y2, x2 - rx + kx, y2, x2 - rx, y2, false),
        createNode(x + rx, y2, x + rx, y2, x + rx - kx, y2, false),
        createNode(x, y2 - ry, x, y2 - ry + ky, x, y2 - ry, false),
        createNode(x, y + ry, x, y + ry, x, y + ry - ky, false)
      ]
    };
  }

  function parsePathD(dStr) {
    const subpaths = [];
    const src = String(dStr || '');
    const len = src.length;
    let pos = 0;

    const skipWS = () => {
      while (pos < len && (src[pos] === ' ' || src[pos] === '\t' || src[pos] === '\n' || src[pos] === '\r' || src[pos] === ',')) {
        pos++;
      }
    };
    const isLetter = (ch) => (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z');
    const readNumber = () => {
      skipWS();
      if (pos >= len) return NaN;
      const slice = src.slice(pos);
      const m = slice.match(/^[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/);
      if (!m) return NaN;
      pos += m[0].length;
      return parseFloat(m[0]);
    };
    const readFlag = () => {
      skipWS();
      if (pos >= len) return NaN;
      const ch = src[pos];
      if (ch === '0' || ch === '1') {
        pos++;
        return ch === '1' ? 1 : 0;
      }
      return NaN;
    };

    let cmd = '';
    let cx = 0, cy = 0, sx = 0, sy = 0;
    let lastC2 = null, lastQ1 = null;
    let curSP = null;

    const pushCubic = (p1, p2, p3) => {
      if (!curSP) {
        curSP = { closed: false, nodes: [createNode(cx, cy)] };
        subpaths.push(curSP);
      }
      const prev = curSP.nodes[curSP.nodes.length - 1];
      prev.outX = p1.x;
      prev.outY = p1.y;
      curSP.nodes.push(createNode(p3.x, p3.y, p2.x, p2.y, p3.x, p3.y, false));
      cx = p3.x;
      cy = p3.y;
    };

    while (pos < len) {
      skipWS();
      if (pos >= len) break;
      if (isLetter(src[pos])) {
        cmd = src[pos++];
      }
      if (!cmd) break;

      if (cmd === 'M' || cmd === 'm') {
        const rel = cmd === 'm';
        const nx = readNumber(), ny = readNumber();
        if (isNaN(nx) || isNaN(ny)) break;
        const x = nx + (rel ? cx : 0);
        const y = ny + (rel ? cy : 0);
        cx = sx = x;
        cy = sy = y;
        curSP = { closed: false, nodes: [createNode(x, y)] };
        subpaths.push(curSP);
        lastC2 = lastQ1 = null;
        cmd = rel ? 'l' : 'L';
      } else if (cmd === 'L' || cmd === 'l') {
        const rel = cmd === 'l';
        const nx = readNumber(), ny = readNumber();
        if (isNaN(nx) || isNaN(ny)) break;
        const x = nx + (rel ? cx : 0);
        const y = ny + (rel ? cy : 0);
        pushCubic({ x: cx, y: cy }, { x, y }, { x, y });
        lastC2 = lastQ1 = null;
      } else if (cmd === 'H' || cmd === 'h') {
        const rel = cmd === 'h';
        const nx = readNumber();
        if (isNaN(nx)) break;
        const x = nx + (rel ? cx : 0);
        pushCubic({ x: cx, y: cy }, { x, y: cy }, { x, y: cy });
        lastC2 = lastQ1 = null;
      } else if (cmd === 'V' || cmd === 'v') {
        const rel = cmd === 'v';
        const ny = readNumber();
        if (isNaN(ny)) break;
        const y = ny + (rel ? cy : 0);
        pushCubic({ x: cx, y: cy }, { x: cx, y }, { x: cx, y });
        lastC2 = lastQ1 = null;
      } else if (cmd === 'C' || cmd === 'c') {
        const rel = cmd === 'c';
        const a1 = readNumber(), b1 = readNumber(), a2 = readNumber(), b2 = readNumber(), ax = readNumber(), ay = readNumber();
        if (isNaN(a1) || isNaN(b1) || isNaN(a2) || isNaN(b2) || isNaN(ax) || isNaN(ay)) break;
        const x1 = a1 + (rel ? cx : 0), y1 = b1 + (rel ? cy : 0);
        const x2 = a2 + (rel ? cx : 0), y2 = b2 + (rel ? cy : 0);
        const x = ax + (rel ? cx : 0), y = ay + (rel ? cy : 0);
        pushCubic({ x: x1, y: y1 }, { x: x2, y: y2 }, { x, y });
        lastC2 = { x: x2, y: y2 };
        lastQ1 = null;
      } else if (cmd === 'S' || cmd === 's') {
        const rel = cmd === 's';
        const a2 = readNumber(), b2 = readNumber(), ax = readNumber(), ay = readNumber();
        if (isNaN(a2) || isNaN(b2) || isNaN(ax) || isNaN(ay)) break;
        const x1 = lastC2 ? 2 * cx - lastC2.x : cx;
        const y1 = lastC2 ? 2 * cy - lastC2.y : cy;
        const x2 = a2 + (rel ? cx : 0), y2 = b2 + (rel ? cy : 0);
        const x = ax + (rel ? cx : 0), y = ay + (rel ? cy : 0);
        pushCubic({ x: x1, y: y1 }, { x: x2, y: y2 }, { x, y });
        lastC2 = { x: x2, y: y2 };
        lastQ1 = null;
      } else if (cmd === 'Q' || cmd === 'q') {
        const rel = cmd === 'q';
        const aq = readNumber(), bq = readNumber(), ax = readNumber(), ay = readNumber();
        if (isNaN(aq) || isNaN(bq) || isNaN(ax) || isNaN(ay)) break;
        const qx = aq + (rel ? cx : 0), qy = bq + (rel ? cy : 0);
        const x = ax + (rel ? cx : 0), y = ay + (rel ? cy : 0);
        const c1 = { x: cx + (2 / 3) * (qx - cx), y: cy + (2 / 3) * (qy - cy) };
        const c2 = { x: x + (2 / 3) * (qx - x), y: y + (2 / 3) * (qy - y) };
        pushCubic(c1, c2, { x, y });
        lastQ1 = { x: qx, y: qy };
        lastC2 = null;
      } else if (cmd === 'T' || cmd === 't') {
        const rel = cmd === 't';
        const ax = readNumber(), ay = readNumber();
        if (isNaN(ax) || isNaN(ay)) break;
        const qx = lastQ1 ? 2 * cx - lastQ1.x : cx;
        const qy = lastQ1 ? 2 * cy - lastQ1.y : cy;
        const x = ax + (rel ? cx : 0), y = ay + (rel ? cy : 0);
        const c1 = { x: cx + (2 / 3) * (qx - cx), y: cy + (2 / 3) * (qy - cy) };
        const c2 = { x: x + (2 / 3) * (qx - x), y: y + (2 / 3) * (qy - y) };
        pushCubic(c1, c2, { x, y });
        lastQ1 = { x: qx, y: qy };
        lastC2 = null;
      } else if (cmd === 'A' || cmd === 'a') {
        const rel = cmd === 'a';
        const rx = readNumber(), ry = readNumber(), rot = readNumber();
        const laf = readFlag(), sf = readFlag();
        const ax = readNumber(), ay = readNumber();
        if (isNaN(rx) || isNaN(ry) || isNaN(rot) || isNaN(laf) || isNaN(sf) || isNaN(ax) || isNaN(ay)) break;
        const x = ax + (rel ? cx : 0), y = ay + (rel ? cy : 0);
        const cubics = arcToCubics(cx, cy, rx, ry, rot, laf, sf, x, y);
        for (const c of cubics) pushCubic(c[0], c[1], c[2]);
        lastC2 = lastQ1 = null;
      } else if (cmd === 'Z' || cmd === 'z') {
        if (curSP && curSP.nodes.length > 1) {
          const first = curSP.nodes[0];
          const last = curSP.nodes[curSP.nodes.length - 1];
          if (dist(first, last) < 0.25) {
            first.inX = last.inX;
            first.inY = last.inY;
            curSP.nodes.pop();
          }
          curSP.closed = true;
        }
        cx = sx;
        cy = sy;
        curSP = null;
        lastC2 = lastQ1 = null;
        cmd = '';
      } else {
        pos++;
      }
    }

    return subpaths.filter((sp) => sp.nodes.length >= 2);
  }

  function parseSVG(svgText) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(svgText, 'image/svg+xml');
    const svgEl = doc.querySelector('svg');
    if (!svgEl) return [];

    const imported = [];
    const getStyleAttr = (el, attr) => {
      const direct = el.getAttribute(attr);
      if (direct) return direct;
      const st = el.getAttribute('style') || '';
      const m = st.match(new RegExp(`(?:^|;)\\s*${attr}\\s*:\\s*([^;]+)`, 'i'));
      return m ? m[1].trim() : null;
    };

    const walk = (el, parentMat, parentFill, parentStroke) => {
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'defs' || tag === 'clippath' || tag === 'mask' || tag === 'style' || tag === 'title' || tag === 'metadata') return;
      if (getStyleAttr(el, 'display') === 'none' || getStyleAttr(el, 'visibility') === 'hidden' || getStyleAttr(el, 'opacity') === '0') return;

      const localMat = mulMat(parentMat, parseTransformAttr(el.getAttribute('transform')));
      const fill = getStyleAttr(el, 'fill') || parentFill;
      const stroke = getStyleAttr(el, 'stroke') || parentStroke;

      let subpaths = null;
      if (tag === 'path') {
        subpaths = parsePathD(el.getAttribute('d') || '');
      } else if (tag === 'rect') {
        const x = parseFloat(el.getAttribute('x')) || 0;
        const y = parseFloat(el.getAttribute('y')) || 0;
        const w = parseFloat(el.getAttribute('width')) || 0;
        const h = parseFloat(el.getAttribute('height')) || 0;
        const rx = parseFloat(el.getAttribute('rx'));
        const ry = parseFloat(el.getAttribute('ry'));
        if (w > 0 && h > 0) subpaths = [makeRoundedRectSubpath(x, y, w, h, isNaN(rx) ? 0 : rx, isNaN(ry) ? undefined : ry)];
      } else if (tag === 'circle') {
        const cx = parseFloat(el.getAttribute('cx')) || 0;
        const cy = parseFloat(el.getAttribute('cy')) || 0;
        const r = parseFloat(el.getAttribute('r')) || 0;
        if (r > 0) subpaths = [makeCircleSubpath(cx, cy, r, r)];
      } else if (tag === 'ellipse') {
        const cx = parseFloat(el.getAttribute('cx')) || 0;
        const cy = parseFloat(el.getAttribute('cy')) || 0;
        const rx = parseFloat(el.getAttribute('rx')) || 0;
        const ry = parseFloat(el.getAttribute('ry')) || 0;
        if (rx > 0 && ry > 0) subpaths = [makeCircleSubpath(cx, cy, rx, ry)];
      } else if (tag === 'line') {
        const x1 = parseFloat(el.getAttribute('x1')) || 0;
        const y1 = parseFloat(el.getAttribute('y1')) || 0;
        const x2 = parseFloat(el.getAttribute('x2')) || 0;
        const y2 = parseFloat(el.getAttribute('y2')) || 0;
        subpaths = [{ closed: false, nodes: [createNode(x1, y1), createNode(x2, y2)] }];
      } else if (tag === 'polygon' || tag === 'polyline') {
        const pts = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
        const nodes = [];
        for (let i = 0; i + 1 < pts.length; i += 2) {
          if (!isNaN(pts[i]) && !isNaN(pts[i + 1])) nodes.push(createNode(pts[i], pts[i + 1]));
        }
        if (nodes.length >= 2) subpaths = [{ closed: tag === 'polygon', nodes }];
      }

      if (subpaths && subpaths.length > 0) {
        const isClosedAny = subpaths.some((s) => s.closed);
        const isFillNone = fill === 'none' || fill === 'transparent' || !isClosedAny;
        const mode = isFillNone ? 'construction' : 'filled';
        const validColor = (c, fb) => (!c || c === 'none' || c.startsWith('url(')) ? fb : c;
        const sh = {
          id: uid('svg'),
          name: el.getAttribute('id') || `SVG ${imported.length + 1}`,
          mode,
          fill: validColor(fill, '#111827'),
          stroke: validColor(stroke, '#06b6d4'),
          strokeWidth: 2,
          visible: true,
          locked: false,
          subpaths
        };
        transformShape(sh, (x, y) => applyMat(localMat, x, y));
        imported.push(sh);
      }

      for (const child of Array.from(el.children || [])) {
        walk(child, localMat, fill, stroke);
      }
    };

    walk(svgEl, [1, 0, 0, 1, 0, 0], '#111827', 'none');

    // Fit imported shapes nicely inside artboard (padding 100px -> 800x800 box)
    if (imported.length > 0) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const sh of imported) {
        const bb = getShapeBBox(sh);
        if (bb.minX < minX) minX = bb.minX;
        if (bb.minY < minY) minY = bb.minY;
        if (bb.maxX > maxX) maxX = bb.maxX;
        if (bb.maxY > maxY) maxY = bb.maxY;
      }
      const w = Math.max(1, maxX - minX);
      const h = Math.max(1, maxY - minY);
      const scale = Math.min(760 / w, 760 / h);
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      for (const sh of imported) {
        transformShape(sh, (x, y) => ({
          x: 500 + (x - cx) * scale,
          y: 500 + (y - cy) * scale
        }));
      }
    }
    return imported;
  }

  function exportSVG(shapes, opts = {}) {
    const includeGuides = Boolean(opts.includeGuides);
    const bg = opts.background || null;
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="1000" height="1000">'
    ];
    if (bg) {
      lines.push(`  <rect width="1000" height="1000" fill="${bg}"/>`);
    }
    for (const sh of shapes) {
      if (!sh.visible) continue;
      if (sh.mode === 'construction' && !includeGuides) continue;
      const d = shapeToPathD(sh);
      if (!d) continue;
      if (sh.mode === 'filled') {
        lines.push(`  <path d="${d}" fill="${sh.fill || '#111827'}" fill-rule="evenodd"/>`);
      } else {
        lines.push(`  <path d="${d}" fill="none" stroke="${sh.stroke || '#06b6d4'}" stroke-width="${sh.strokeWidth || 2}" stroke-linecap="round" stroke-linejoin="round"/>`);
      }
    }
    lines.push('</svg>');
    return lines.join('\n');
  }

  function generateThumbnailSVG(shapes) {
    const paths = [];
    for (const sh of shapes) {
      if (!sh.visible) continue;
      const d = shapeToPathD(sh);
      if (!d) continue;
      if (sh.mode === 'filled') {
        paths.push(`<path d="${d}" fill="${sh.fill || '#111827'}" fill-rule="evenodd"/>`);
      } else {
        paths.push(`<path d="${d}" fill="none" stroke="${sh.stroke || '#06b6d4'}" stroke-width="6"/>`);
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">${paths.join('')}</svg>`;
  }

  function createDemoShapes() {
    // Letter F in bold blue + intersecting outer and inner construction circles
    const fShape = {
      id: uid('demo'),
      name: 'حرف F',
      mode: 'filled',
      fill: '#2563eb',
      stroke: '#06b6d4',
      strokeWidth: 2,
      visible: true,
      locked: false,
      subpaths: [{
        closed: true,
        nodes: [
          createNode(300, 220),
          createNode(700, 220),
          createNode(700, 340),
          createNode(430, 340),
          createNode(430, 455),
          createNode(645, 455),
          createNode(645, 575),
          createNode(430, 575),
          createNode(430, 780),
          createNode(300, 780)
        ]
      }]
    };
    const outerCircle = {
      id: uid('demo'),
      name: 'دائرة القص الخارجية',
      mode: 'construction',
      fill: '#2563eb',
      stroke: '#06b6d4',
      strokeWidth: 2,
      visible: true,
      locked: false,
      subpaths: [makeCircleSubpath(500, 500, 270, 270)]
    };
    const innerCircle = {
      id: uid('demo'),
      name: 'دائرة التفريغ الداخلية',
      mode: 'construction',
      fill: '#2563eb',
      stroke: '#06b6d4',
      strokeWidth: 2,
      visible: true,
      locked: false,
      subpaths: [makeCircleSubpath(365, 515, 45, 45)]
    };
    return [fShape, outerCircle, innerCircle];
  }

  VF.Geom = {
    KAPPA,
    uid,
    hypot,
    dist,
    clamp,
    roundNum,
    createNode,
    cloneShape,
    evalCubic,
    evalCubicDeriv,
    splitCubic,
    subCubic,
    isSegmentStraight,
    cubicBBox,
    cubicApproxLength,
    sampleCubic,
    closestPointOnCubic,
    subpathToPathD,
    shapeToPathD,
    shapeToSegments,
    getShapeBBox,
    transformShape,
    translateShape,
    rotateShapeAround,
    scaleShapeAround,
    flipShape,
    sampleSubpathPoly,
    pointInPolygon,
    pointInShape,
    distToShapeBorder,
    hitTestShapes,
    makeCircleSubpath,
    makeRectSubpath,
    makePrimitive,
    bendSegment,
    insertNodeOnSegment,
    snapPoint,
    snapBBoxMove,
    parseSVG,
    exportSVG,
    generateThumbnailSVG,
    createDemoShapes
  };
})(window);
