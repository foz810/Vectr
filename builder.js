(function (global) {
  'use strict';

  const VF = (global.VF = global.VF || {});
  const WELD_EPS = 0.35;
  const TJUNC_EPS = 0.40;
  const DUP_MID_EPS = 0.35;
  const COINC_TOL = 0.45;
  const MIN_FACE_AREA = 1.5;

  // -------------------- Analytic Cubic-Line, Coincident-Curve & Bezier-Bezier Intersections --------------------

  function bboxOverlap(a, b, pad = 0.25) {
    return !(
      a.maxX + pad < b.minX ||
      b.maxX + pad < a.minX ||
      a.maxY + pad < b.minY ||
      b.maxY + pad < a.minY
    );
  }

  function lerpPt(a, b, t) {
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }

  function solveCubicReal(a, b, c, d) {
    const roots = [];
    const eps = 1e-10;
    if (Math.abs(a) < eps) {
      if (Math.abs(b) < eps) {
        if (Math.abs(c) >= eps) roots.push(-d / c);
      } else {
        const disc = c * c - 4 * b * d;
        if (disc >= -1e-9) {
          const s = Math.sqrt(Math.max(0, disc));
          roots.push((-c - s) / (2 * b), (-c + s) / (2 * b));
        }
      }
      return roots;
    }

    const bn = b / a;
    const cn = c / a;
    const dn = d / a;
    const p = cn - (bn * bn) / 3;
    const q = (2 * bn * bn * bn - 9 * bn * cn + 27 * dn) / 27;
    const disc = (q * q) / 4 + (p * p * p) / 27;
    const shift = -bn / 3;

    if (disc > 1e-12) {
      const s = Math.sqrt(disc);
      const u = Math.cbrt(-q / 2 + s);
      const v = Math.cbrt(-q / 2 - s);
      roots.push(u + v + shift);
    } else if (disc < -1e-12) {
      const r = Math.sqrt(Math.max(0, -(p * p * p) / 27));
      const cosVal = VF.Geom.clamp(-q / (2 * r), -1, 1);
      const phi = Math.acos(cosVal);
      const m = 2 * Math.cbrt(r);
      roots.push(
        m * Math.cos(phi / 3) + shift,
        m * Math.cos((phi + 2 * Math.PI) / 3) + shift,
        m * Math.cos((phi + 4 * Math.PI) / 3) + shift
      );
    } else {
      if (Math.abs(q) < 1e-12) {
        roots.push(shift);
      } else {
        const u = Math.cbrt(-q / 2);
        roots.push(2 * u + shift, -u + shift);
      }
    }
    return roots;
  }

  function intersectLines(a0, a1, b0, b1) {
    const G = VF.Geom;
    const out = [];
    const dax = a1.x - a0.x, day = a1.y - a0.y;
    const dbx = b1.x - b0.x, dby = b1.y - b0.y;
    const denom = dax * dby - day * dbx;
    const lenA2 = dax * dax + day * day;
    const lenB2 = dbx * dbx + dby * dby;
    if (lenA2 < 1e-8 || lenB2 < 1e-8) return out;

    const crossScale = Math.sqrt(lenA2 * lenB2);
    if (Math.abs(denom) <= 1e-5 * crossScale) {
      const lenA = Math.sqrt(lenA2);
      const perpDist = Math.abs((b0.x - a0.x) * day - (b0.y - a0.y) * dax) / lenA;
      if (perpDist <= 0.4) {
        const projOnA = (p) => ((p.x - a0.x) * dax + (p.y - a0.y) * day) / lenA2;
        const projOnB = (p) => ((p.x - b0.x) * dbx + (p.y - b0.y) * dby) / lenB2;
        const tb0 = projOnA(b0), tb1 = projOnA(b1);
        const ta0 = projOnB(a0), ta1 = projOnB(a1);
        if (tb0 > 1e-4 && tb0 < 1 - 1e-4) out.push({ ta: tb0, tb: 0 });
        if (tb1 > 1e-4 && tb1 < 1 - 1e-4) out.push({ ta: tb1, tb: 1 });
        if (ta0 > 1e-4 && ta0 < 1 - 1e-4) out.push({ ta: 0, tb: ta0 });
        if (ta1 > 1e-4 && ta1 < 1 - 1e-4) out.push({ ta: 1, tb: ta1 });
      }
      return out;
    }

    const rx = b0.x - a0.x, ry = b0.y - a0.y;
    const ta = (rx * dby - ry * dbx) / denom;
    const tb = (rx * day - ry * dax) / denom;
    const eps = 1e-4;
    if (ta >= -eps && ta <= 1 + eps && tb >= -eps && tb <= 1 + eps) {
      out.push({ ta: G.clamp(ta, 0, 1), tb: G.clamp(tb, 0, 1) });
    }
    return out;
  }

  function intersectCubicWithLine(c, l0, l1) {
    const G = VF.Geom;
    const dx = l1.x - l0.x;
    const dy = l1.y - l0.y;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-9) return [];

    const f0 = -(c[0].x - l0.x) * dy + (c[0].y - l0.y) * dx;
    const f1 = -(c[1].x - l0.x) * dy + (c[1].y - l0.y) * dx;
    const f2 = -(c[2].x - l0.x) * dy + (c[2].y - l0.y) * dx;
    const f3 = -(c[3].x - l0.x) * dy + (c[3].y - l0.y) * dx;

    const a = -f0 + 3 * f1 - 3 * f2 + f3;
    const b = 3 * f0 - 6 * f1 + 3 * f2;
    const cc = -3 * f0 + 3 * f1;
    const d = f0;

    const candT = solveCubicReal(a, b, cc, d);

    // Extrema of f(t) catch exact & near-tangent touches cleanly
    const extT = solveCubicReal(0, 3 * a, 2 * b, cc);
    const scaleN = Math.sqrt(len2);
    for (const et of extT) {
      if (et >= -1e-4 && et <= 1 + 1e-4) {
        const tc = G.clamp(et, 0, 1);
        const pt = G.evalCubic(c[0], c[1], c[2], c[3], tc);
        const perp = Math.abs(-(pt.x - l0.x) * dy + (pt.y - l0.y) * dx) / scaleN;
        if (perp <= 0.35) candT.push(tc);
      }
    }

    const hits = [];
    for (const t of candT) {
      if (t >= -1e-4 && t <= 1 + 1e-4) {
        const tc = G.clamp(t, 0, 1);
        const pt = G.evalCubic(c[0], c[1], c[2], c[3], tc);
        const tl = ((pt.x - l0.x) * dx + (pt.y - l0.y) * dy) / len2;
        if (tl >= -1e-4 && tl <= 1 + 1e-4) {
          const tlClamped = G.clamp(tl, 0, 1);
          if (!hits.some((h) => G.dist(G.evalCubic(c[0], c[1], c[2], c[3], h.ta), pt) < 0.25)) {
            hits.push({ ta: tc, tb: tlClamped });
          }
        }
      }
    }
    return hits;
  }

  function checkCoincidentCubics(cA, cB, tol = COINC_TOL) {
    const G = VF.Geom;
    const pairs = [];

    const projB0 = G.closestPointOnCubic(cA[0], cA[1], cA[2], cA[3], cB[0]);
    if (projB0.dist <= tol) pairs.push({ ta: projB0.t, tb: 0 });
    const projB3 = G.closestPointOnCubic(cA[0], cA[1], cA[2], cA[3], cB[3]);
    if (projB3.dist <= tol) pairs.push({ ta: projB3.t, tb: 1 });

    const projA0 = G.closestPointOnCubic(cB[0], cB[1], cB[2], cB[3], cA[0]);
    if (projA0.dist <= tol) pairs.push({ ta: 0, tb: projA0.t });
    const projA3 = G.closestPointOnCubic(cB[0], cB[1], cB[2], cB[3], cA[3]);
    if (projA3.dist <= tol) pairs.push({ ta: 1, tb: projA3.t });

    if (pairs.length < 2) return null;

    pairs.sort((x, y) => x.ta - y.ta);
    const clean = [pairs[0]];
    for (let i = 1; i < pairs.length; i++) {
      const pCur = G.evalCubic(cA[0], cA[1], cA[2], cA[3], pairs[i].ta);
      const pPrev = G.evalCubic(cA[0], cA[1], cA[2], cA[3], clean[clean.length - 1].ta);
      if (G.dist(pCur, pPrev) > tol) {
        clean.push(pairs[i]);
      }
    }
    if (clean.length < 2) return null;

    const start = clean[0];
    const end = clean[clean.length - 1];
    const ptStart = G.evalCubic(cA[0], cA[1], cA[2], cA[3], start.ta);
    const ptEnd = G.evalCubic(cA[0], cA[1], cA[2], cA[3], end.ta);
    if (G.dist(ptStart, ptEnd) < 1.0) return null;

    const fracs = [0.15, 0.35, 0.5, 0.65, 0.85];
    for (const frac of fracs) {
      const tTest = start.ta + (end.ta - start.ta) * frac;
      const pt = G.evalCubic(cA[0], cA[1], cA[2], cA[3], tTest);
      const res = G.closestPointOnCubic(cB[0], cB[1], cB[2], cB[3], pt);
      if (res.dist > tol) return null;
    }

    return [start, end];
  }

  function fastControlBBox(c) {
    return {
      minX: Math.min(c[0].x, c[1].x, c[2].x, c[3].x),
      minY: Math.min(c[0].y, c[1].y, c[2].y, c[3].y),
      maxX: Math.max(c[0].x, c[1].x, c[2].x, c[3].x),
      maxY: Math.max(c[0].y, c[1].y, c[2].y, c[3].y)
    };
  }

  function findCubicIntersections(segA, segB) {
    const G = VF.Geom;
    const cA = [segA.p0, segA.p1, segA.p2, segA.p3];
    const cB = [segB.p0, segB.p1, segB.p2, segB.p3];

    if (segA.isStraight && segB.isStraight) {
      return intersectLines(cA[0], cA[3], cB[0], cB[3]);
    }
    if (segA.isStraight && !segB.isStraight) {
      return intersectCubicWithLine(cB, cA[0], cA[3]).map((h) => ({ ta: h.tb, tb: h.ta }));
    }
    if (!segA.isStraight && segB.isStraight) {
      return intersectCubicWithLine(cA, cB[0], cB[3]);
    }

    const coinc = checkCoincidentCubics(cA, cB, COINC_TOL);
    if (coinc !== null) {
      return coinc;
    }

    const raw = [];
    const stack = [{ a: cA, ta0: 0, ta1: 1, b: cB, tb0: 0, tb1: 1, depth: 0 }];
    let steps = 0;

    while (stack.length > 0 && steps < 6000) {
      steps++;
      const cur = stack.pop();
      const bbA = fastControlBBox(cur.a);
      const bbB = fastControlBBox(cur.b);
      if (!bboxOverlap(bbA, bbB, 0.15)) continue;

      const sizeA = Math.max(bbA.maxX - bbA.minX, bbA.maxY - bbA.minY);
      const sizeB = Math.max(bbB.maxX - bbB.minX, bbB.maxY - bbB.minY);

      if ((sizeA < 0.25 && sizeB < 0.25) || cur.depth >= 18) {
        const hits = intersectLines(cur.a[0], cur.a[3], cur.b[0], cur.b[3]);
        if (hits.length > 0) {
          for (const h of hits) {
            raw.push({
              ta: cur.ta0 + (cur.ta1 - cur.ta0) * h.ta,
              tb: cur.tb0 + (cur.tb1 - cur.tb0) * h.tb
            });
          }
        } else {
          const midA = G.evalCubic(cur.a[0], cur.a[1], cur.a[2], cur.a[3], 0.5);
          const midB = G.evalCubic(cur.b[0], cur.b[1], cur.b[2], cur.b[3], 0.5);
          if (G.dist(midA, midB) < 0.35) {
            raw.push({
              ta: (cur.ta0 + cur.ta1) * 0.5,
              tb: (cur.tb0 + cur.tb1) * 0.5
            });
          }
        }
        continue;
      }

      if (sizeA >= sizeB) {
        const sA = G.splitCubic(cur.a[0], cur.a[1], cur.a[2], cur.a[3], 0.5);
        const tm = (cur.ta0 + cur.ta1) * 0.5;
        stack.push(
          { a: sA.right, ta0: tm, ta1: cur.ta1, b: cur.b, tb0: cur.tb0, tb1: cur.tb1, depth: cur.depth + 1 },
          { a: sA.left, ta0: cur.ta0, ta1: tm, b: cur.b, tb0: cur.tb0, tb1: cur.tb1, depth: cur.depth + 1 }
        );
      } else {
        const sB = G.splitCubic(cur.b[0], cur.b[1], cur.b[2], cur.b[3], 0.5);
        const tm = (cur.tb0 + cur.tb1) * 0.5;
        stack.push(
          { a: cur.a, ta0: cur.ta0, ta1: cur.ta1, b: sB.right, tb0: tm, tb1: cur.tb1, depth: cur.depth + 1 },
          { a: cur.a, ta0: cur.ta0, ta1: cur.ta1, b: sB.left, tb0: cur.tb0, tb1: tm, depth: cur.depth + 1 }
        );
      }
    }

    const unique = [];
    for (const r of raw) {
      const pt = G.evalCubic(cA[0], cA[1], cA[2], cA[3], r.ta);
      if (!unique.some((u) => G.dist(G.evalCubic(cA[0], cA[1], cA[2], cA[3], u.ta), pt) < 0.3)) {
        unique.push(r);
      }
    }
    return unique;
  }

  // -------------------- Spatial Vertex Welder --------------------

  function createVertexWelder(eps = WELD_EPS) {
    const vertices = [];
    const cellSize = Math.max(eps * 2, 1.0);
    const grid = new Map();

    const keyOf = (cx, cy) => `${cx},${cy}`;

    function getOrAdd(x, y) {
      const cx = Math.floor(x / cellSize);
      const cy = Math.floor(y / cellSize);
      let bestId = -1;
      let bestD2 = eps * eps;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const bucket = grid.get(keyOf(cx + dx, cy + dy));
          if (!bucket) continue;
          for (const vid of bucket) {
            const v = vertices[vid];
            const d2 = (v.x - x) * (v.x - x) + (v.y - y) * (v.y - y);
            if (d2 <= bestD2) {
              bestD2 = d2;
              bestId = vid;
            }
          }
        }
      }
      if (bestId !== -1) return bestId;

      const id = vertices.length;
      vertices.push({ id, x, y, out: [] });
      const k = keyOf(cx, cy);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(id);
      return id;
    }

    return { vertices, getOrAdd };
  }

  // -------------------- Tangent & Polygon Helpers --------------------

  function departureTangent(p0, p1, p2, p3) {
    const G = VF.Geom;
    let dx = p1.x - p0.x;
    let dy = p1.y - p0.y;
    if (dx * dx + dy * dy < 1e-6) {
      const p = G.evalCubic(p0, p1, p2, p3, 0.04);
      dx = p.x - p0.x;
      dy = p.y - p0.y;
    }
    if (dx * dx + dy * dy < 1e-7) {
      const p = G.evalCubic(p0, p1, p2, p3, 0.15);
      dx = p.x - p0.x;
      dy = p.y - p0.y;
    }
    if (dx * dx + dy * dy < 1e-8) {
      dx = p3.x - p0.x;
      dy = p3.y - p0.y;
    }
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const ux = dx / len;
    let uy = dy / len;
    if (Math.abs(uy) < 1e-10) uy = 0;

    let angle = Math.atan2(uy, ux);
    if (angle < 0) angle += Math.PI * 2;
    if (Math.abs(angle - Math.PI * 2) < 1e-10) angle = 0;

    const probe = G.evalCubic(p0, p1, p2, p3, 0.08);
    const px = probe.x - p0.x, py = probe.y - p0.y;
    const pLen2 = Math.max(1e-6, px * px + py * py);
    const curv = (ux * py - uy * px) / pLen2;
    return { angle, curv };
  }

  function compareOutHalfEdges(a, b) {
    const diff = a.angle - b.angle;
    if (Math.abs(diff) > 1e-6) return diff;
    return a.curv - b.curv;
  }

  function polySignedArea(poly) {
    let sum = 0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      sum += a.x * b.y - b.x * a.y;
    }
    return sum * 0.5;
  }

  function polyBBox(poly) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of poly) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { minX, minY, maxX, maxY };
  }

  function cycleToPoly(heList, halfEdges) {
    const G = VF.Geom;
    const pts = [];
    for (const heId of heList) {
      const he = halfEdges[heId];
      const segPts = G.sampleCubic(he.p0, he.p1, he.p2, he.p3);
      for (let i = 0; i < segPts.length - 1; i++) {
        pts.push(segPts[i]);
      }
    }
    return pts;
  }

  function cycleToPathD(heList, halfEdges) {
    const G = VF.Geom;
    if (!heList || heList.length === 0) return '';
    const first = halfEdges[heList[0]];
    const parts = [`M ${G.roundNum(first.p0.x)} ${G.roundNum(first.p0.y)}`];
    for (const heId of heList) {
      const he = halfEdges[heId];
      if (G.isSegmentStraight(he.p0, he.p1, he.p2, he.p3, 0.05)) {
        parts.push(`L ${G.roundNum(he.p3.x)} ${G.roundNum(he.p3.y)}`);
      } else {
        parts.push(
          `C ${G.roundNum(he.p1.x)} ${G.roundNum(he.p1.y)} ${G.roundNum(he.p2.x)} ${G.roundNum(he.p2.y)} ${G.roundNum(he.p3.x)} ${G.roundNum(he.p3.y)}`
        );
      }
    }
    parts.push('Z');
    return parts.join(' ');
  }

  function findGuaranteedInteriorPoint(outerPoly, holePolys, bbox) {
    const G = VF.Geom;
    const fracs = [0.5, 0.35, 0.65, 0.22, 0.78, 0.12, 0.88, 0.43, 0.57, 0.29, 0.71];
    const wBox = bbox.maxX - bbox.minX;
    const hBox = bbox.maxY - bbox.minY;
    if (wBox < 1e-4 || hBox < 1e-4) {
      return { x: (bbox.minX + bbox.maxX) * 0.5, y: (bbox.minY + bbox.maxY) * 0.5 };
    }

    const isInside = (pt) =>
      G.pointInPolygon(pt, outerPoly) && !holePolys.some((hp) => G.pointInPolygon(pt, hp));

    const intersectH = (poly, y) => {
      const xs = [];
      const n = poly.length;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const a = poly[j], b = poly[i];
        if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
          xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
        }
      }
      return xs;
    };

    const intersectV = (poly, x) => {
      const ys = [];
      const n = poly.length;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const a = poly[j], b = poly[i];
        if ((a.x <= x && b.x > x) || (b.x <= x && a.x > x)) {
          ys.push(a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y));
        }
      }
      return ys;
    };

    let bestPt = null;
    let bestSpan = -1;

    // Strategy 1: Horizontal scanlines
    for (const frac of fracs) {
      const y = bbox.minY + hBox * frac;
      const xs = intersectH(outerPoly, y);
      for (const hp of holePolys) {
        const hxs = intersectH(hp, y);
        for (const x of hxs) xs.push(x);
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const span = xs[i + 1] - xs[i];
        if (span > bestSpan) {
          const cand = { x: (xs[i] + xs[i + 1]) * 0.5, y };
          if (isInside(cand)) {
            bestSpan = span;
            bestPt = cand;
          }
        }
      }
      if (bestSpan > 6) break;
    }

    // Strategy 2: Vertical scanlines
    if (bestSpan < 4) {
      for (const frac of fracs) {
        const x = bbox.minX + wBox * frac;
        const ys = intersectV(outerPoly, x);
        for (const hp of holePolys) {
          const hys = intersectV(hp, x);
          for (const y of hys) ys.push(y);
        }
        ys.sort((a, b) => a - b);
        for (let i = 0; i + 1 < ys.length; i += 2) {
          const span = ys[i + 1] - ys[i];
          if (span > bestSpan) {
            const cand = { x, y: (ys[i] + ys[i + 1]) * 0.5 };
            if (isInside(cand)) {
              bestSpan = span;
              bestPt = cand;
            }
          }
        }
        if (bestSpan > 6) break;
      }
    }

    // Strategy 3: Inward-normal edge offset (handles ultra-thin tilted slivers)
    if (!bestPt && outerPoly.length >= 3) {
      const areaSign = polySignedArea(outerPoly) >= 0 ? 1 : -1;
      const n = outerPoly.length;
      const edgeCandidates = [];
      for (let i = 0; i < n; i++) {
        const a = outerPoly[i];
        const b = outerPoly[(i + 1) % n];
        const len = G.dist(a, b);
        if (len > 0.2) edgeCandidates.push({ a, b, len });
      }
      edgeCandidates.sort((u, v) => v.len - u.len);
      const offsets = [0.8, 1.8, 0.3, 0.1, 0.04];
      const maxEdges = Math.min(12, edgeCandidates.length);
      for (let i = 0; i < maxEdges && !bestPt; i++) {
        const { a, b, len } = edgeCandidates[i];
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        const nx = (-(b.y - a.y) / len) * areaSign;
        const ny = ((b.x - a.x) / len) * areaSign;
        for (const off of offsets) {
          const cand = { x: mx + nx * off, y: my + ny * off };
          if (isInside(cand)) {
            bestPt = cand;
            break;
          }
        }
      }
    }

    if (bestPt) return bestPt;
    return { x: (bbox.minX + bbox.maxX) * 0.5, y: (bbox.minY + bbox.maxY) * 0.5 };
  }

  // -------------------- Planar Arrangement (Half-Edge DCEL) --------------------

  function buildArrangement(shapes) {
    const G = VF.Geom;
    const visibleShapes = shapes.filter((s) => s.visible);

    // 1) Collect all segments & normalize straight segments to uniform (1/3, 2/3) Bezier parameterization
    const rawSegs = [];
    for (const sh of visibleShapes) {
      const segs = G.shapeToSegments(sh);
      for (const s of segs) {
        if (G.cubicApproxLength(s.p0, s.p1, s.p2, s.p3, 4) < 0.15) continue;
        const straight = G.isSegmentStraight(s.p0, s.p1, s.p2, s.p3, 0.05);
        const p0 = s.p0;
        const p3 = s.p3;
        const p1 = straight ? lerpPt(p0, p3, 1 / 3) : s.p1;
        const p2 = straight ? lerpPt(p0, p3, 2 / 3) : s.p2;
        rawSegs.push({
          shapeId: s.shapeId,
          spIdx: s.spIdx,
          segIdx: s.segIdx,
          p0,
          p1,
          p2,
          p3,
          isStraight: straight,
          bbox: G.cubicBBox(p0, p1, p2, p3),
          splits: [0, 1]
        });
      }
    }

    // 2) Self-intersection check for looped cubics
    for (let i = 0; i < rawSegs.length; i++) {
      const s = rawSegs[i];
      if (!s.isStraight) {
        const sp = G.splitCubic(s.p0, s.p1, s.p2, s.p3, 0.5);
        const hL = { p0: sp.left[0], p1: sp.left[1], p2: sp.left[2], p3: sp.left[3], isStraight: false };
        const hR = { p0: sp.right[0], p1: sp.right[1], p2: sp.right[2], p3: sp.right[3], isStraight: false };
        const selfHits = findCubicIntersections(hL, hR);
        for (const hit of selfHits) {
          const t1 = hit.ta * 0.5;
          const t2 = 0.5 + hit.tb * 0.5;
          if (Math.abs(t2 - t1) > 0.02 && t1 > 1e-4 && t2 < 1 - 1e-4) {
            s.splits.push(t1, t2);
          }
        }
      }
    }

    // 3) Pairwise Exact Intersections
    for (let i = 0; i < rawSegs.length; i++) {
      const a = rawSegs[i];
      for (let j = i + 1; j < rawSegs.length; j++) {
        const b = rawSegs[j];
        if (!bboxOverlap(a.bbox, b.bbox, 0.5)) continue;
        const hits = findCubicIntersections(a, b);
        for (const h of hits) {
          if (h.ta > 1e-5 && h.ta < 1 - 1e-5) a.splits.push(h.ta);
          if (h.tb > 1e-5 && h.tb < 1 - 1e-5) b.splits.push(h.tb);
        }
      }
    }

    // 4) Pre-weld ALL endpoints & intersections FIRST, then run global T-Junction splitting
    const welder = createVertexWelder(WELD_EPS);
    for (const s of rawSegs) {
      for (const t of s.splits) {
        const pt = G.evalCubic(s.p0, s.p1, s.p2, s.p3, t);
        welder.getOrAdd(pt.x, pt.y);
      }
    }

    const weldedList = welder.vertices;
    for (const s of rawSegs) {
      const bb = s.bbox;
      for (let vi = 0; vi < weldedList.length; vi++) {
        const v = weldedList[vi];
        if (v.x < bb.minX - TJUNC_EPS || v.x > bb.maxX + TJUNC_EPS || v.y < bb.minY - TJUNC_EPS || v.y > bb.maxY + TJUNC_EPS) {
          continue;
        }
        if (G.dist(v, s.p0) < 0.2 || G.dist(v, s.p3) < 0.2) continue;
        const proj = G.closestPointOnCubic(s.p0, s.p1, s.p2, s.p3, v);
        if (proj.dist <= TJUNC_EPS && proj.t > 1e-4 && proj.t < 1 - 1e-4) {
          s.splits.push(proj.t);
        }
      }
    }

    // 5) Subdivide into atomic sub-cubics & weld vertices cleanly
    const edges = [];
    const edgeMap = new Map();
    const atomicPieces = [];

    for (let sIdx = 0; sIdx < rawSegs.length; sIdx++) {
      const s = rawSegs[sIdx];
      s.splits.sort((x, y) => x - y);

      const cleanT = [0];
      let prevPt = s.p0;
      for (const t of s.splits) {
        if (t <= 1e-6 || t >= 1 - 1e-6) continue;
        const pt = G.evalCubic(s.p0, s.p1, s.p2, s.p3, t);
        if (G.dist(prevPt, pt) > 0.2 && G.dist(pt, s.p3) > 0.2) {
          cleanT.push(t);
          prevPt = pt;
        }
      }
      cleanT.push(1);

      for (let k = 0; k < cleanT.length - 1; k++) {
        const t0 = cleanT[k], t1 = cleanT[k + 1];
        const sub = G.subCubic(s.p0, s.p1, s.p2, s.p3, t0, t1);
        const u = welder.getOrAdd(sub[0].x, sub[0].y);
        const v = welder.getOrAdd(sub[3].x, sub[3].y);
        const arcLen = G.cubicApproxLength(sub[0], sub[1], sub[2], sub[3], 6);

        if (u === v && arcLen < 1.5) continue;

        const vu = welder.vertices[u];
        const vv = welder.vertices[v];
        const p0 = { x: vu.x, y: vu.y };
        const p3 = { x: vv.x, y: vv.y };
        const chord = G.dist(p0, p3);
        let p1, p2;
        if (s.isStraight || (u !== v && chord < 3.0 && arcLen < 3.5)) {
          p1 = lerpPt(p0, p3, 1 / 3);
          p2 = lerpPt(p0, p3, 2 / 3);
        } else {
          const dx0 = vu.x - sub[0].x, dy0 = vu.y - sub[0].y;
          const dx3 = vv.x - sub[3].x, dy3 = vv.y - sub[3].y;
          p1 = { x: sub[1].x + (2 * dx0 + dx3) / 3, y: sub[1].y + (2 * dy0 + dy3) / 3 };
          p2 = { x: sub[2].x + (dx0 + 2 * dx3) / 3, y: sub[2].y + (dy0 + 2 * dy3) / 3 };
        }

        const mid = G.evalCubic(p0, p1, p2, p3, 0.5);
        const q1 = G.evalCubic(p0, p1, p2, p3, 0.25);
        const q3 = G.evalCubic(p0, p1, p2, p3, 0.75);

        const pairKey = u <= v ? `${u}_${v}` : `${v}_${u}`;
        let matchedEdgeId = -1;
        const candidates = edgeMap.get(pairKey) || [];
        for (const eid of candidates) {
          const existing = edges[eid];
          if (G.dist(existing.mid, mid) <= DUP_MID_EPS) {
            const sameDir = existing.u === u && existing.v === v;
            const dQ = sameDir
              ? Math.max(G.dist(existing.q1, q1), G.dist(existing.q3, q3))
              : Math.max(G.dist(existing.q1, q3), G.dist(existing.q3, q1));
            if (dQ <= DUP_MID_EPS * 1.4) {
              matchedEdgeId = eid;
              break;
            }
          }
        }

        if (matchedEdgeId === -1) {
          matchedEdgeId = edges.length;
          edges.push({
            id: matchedEdgeId,
            u,
            v,
            p0,
            p1,
            p2,
            p3,
            mid,
            q1,
            q3,
            bbox: G.cubicBBox(p0, p1, p2, p3),
            sourceShapeIds: new Set([s.shapeId])
          });
          if (!edgeMap.has(pairKey)) edgeMap.set(pairKey, []);
          edgeMap.get(pairKey).push(matchedEdgeId);
        } else {
          edges[matchedEdgeId].sourceShapeIds.add(s.shapeId);
        }

        atomicPieces.push({
          shapeId: s.shapeId,
          spIdx: s.spIdx,
          segIdx: s.segIdx,
          t0,
          t1,
          edgeId: matchedEdgeId,
          p0,
          p1,
          p2,
          p3
        });
      }
    }

    // 6) Build directed half-edges & sort around each vertex
    const halfEdges = [];
    for (const e of edges) {
      const fwdId = halfEdges.length;
      const revId = fwdId + 1;
      const tanFwd = departureTangent(e.p0, e.p1, e.p2, e.p3);
      const tanRev = departureTangent(e.p3, e.p2, e.p1, e.p0);

      halfEdges.push({
        id: fwdId,
        edgeId: e.id,
        twin: revId,
        from: e.u,
        to: e.v,
        p0: e.p0,
        p1: e.p1,
        p2: e.p2,
        p3: e.p3,
        angle: tanFwd.angle,
        curv: tanFwd.curv,
        visited: false
      });
      halfEdges.push({
        id: revId,
        edgeId: e.id,
        twin: fwdId,
        from: e.v,
        to: e.u,
        p0: e.p3,
        p1: e.p2,
        p2: e.p1,
        p3: e.p0,
        angle: tanRev.angle,
        curv: tanRev.curv,
        visited: false
      });
      welder.vertices[e.u].out.push(fwdId);
      welder.vertices[e.v].out.push(revId);
    }

    for (const v of welder.vertices) {
      v.out.sort((aId, bId) => compareOutHalfEdges(halfEdges[aId], halfEdges[bId]));
    }

    // 7) Trace minimal cycles via tight-left turn
    const nextMap = new Int32Array(halfEdges.length);
    for (const v of welder.vertices) {
      const len = v.out.length;
      for (let i = 0; i < len; i++) {
        const outId = v.out[i];
        const inId = halfEdges[outId].twin;
        const nextOutId = v.out[(i - 1 + len) % len];
        nextMap[inId] = nextOutId;
      }
    }

    const posCycles = [];
    const negCycles = [];

    for (let i = 0; i < halfEdges.length; i++) {
      if (halfEdges[i].visited) continue;
      const cycle = [];
      let cur = i;
      let guard = 0;
      while (!halfEdges[cur].visited && guard < halfEdges.length + 2) {
        halfEdges[cur].visited = true;
        cycle.push(cur);
        cur = nextMap[cur];
        guard++;
      }
      if (cycle.length < 1) continue;

      const poly = cycleToPoly(cycle, halfEdges);
      if (poly.length < 3) continue;
      const area = polySignedArea(poly);
      if (Math.abs(area) < MIN_FACE_AREA) continue;

      const item = {
        halfEdges: cycle,
        poly,
        area,
        bbox: polyBBox(poly)
      };
      if (area > 0) posCycles.push(item);
      else negCycles.push(item);
    }

    // 8) Attach negative cycles (holes around islands) using strict interior point of nc
    const faces = posCycles.map((pc, idx) => ({
      id: idx,
      outerHalfEdges: pc.halfEdges,
      outerPoly: pc.poly,
      area: pc.area,
      bbox: pc.bbox,
      holes: [],
      interiorPt: null,
      pathD: '',
      coveringShapeIds: []
    }));

    for (const nc of negCycles) {
      const testPt = findGuaranteedInteriorPoint(nc.poly, [], nc.bbox);
      let parentFace = null;
      let bestArea = Infinity;
      for (const f of faces) {
        if (f.area <= Math.abs(nc.area)) continue;
        if (
          testPt.x < f.bbox.minX || testPt.x > f.bbox.maxX ||
          testPt.y < f.bbox.minY || testPt.y > f.bbox.maxY
        ) continue;
        if (G.pointInPolygon(testPt, f.outerPoly) && f.area < bestArea) {
          bestArea = f.area;
          parentFace = f;
        }
      }
      if (parentFace) {
        parentFace.holes.push(nc);
      }
    }

    // 9) Compute guaranteed interior point, preview SVG pathD, and filled shape ownership
    const filledShapes = visibleShapes.filter((s) => s.mode === 'filled');
    for (const f of faces) {
      const holePolys = f.holes.map((h) => h.poly);
      f.interiorPt = findGuaranteedInteriorPoint(f.outerPoly, holePolys, f.bbox);

      const dParts = [cycleToPathD(f.outerHalfEdges, halfEdges)];
      for (const h of f.holes) {
        dParts.push(cycleToPathD(h.halfEdges, halfEdges));
      }
      f.pathD = dParts.join(' ');

      for (const sh of filledShapes) {
        if (G.pointInShape(f.interiorPt, sh)) {
          f.coveringShapeIds.push(sh.id);
        }
      }
    }

    return {
      vertices: welder.vertices,
      edges,
      halfEdges,
      faces,
      atomicPieces
    };
  }

  // -------------------- Hit Testing Faces & Edges --------------------

  function hitTestFace(arr, pt) {
    const G = VF.Geom;
    if (!arr || !arr.faces) return null;
    let best = null;
    let bestArea = Infinity;
    for (const f of arr.faces) {
      if (pt.x < f.bbox.minX || pt.x > f.bbox.maxX || pt.y < f.bbox.minY || pt.y > f.bbox.maxY) continue;
      if (!G.pointInPolygon(pt, f.outerPoly)) continue;
      if (f.holes.some((h) => G.pointInPolygon(pt, h.poly))) continue;
      if (f.area < bestArea) {
        bestArea = f.area;
        best = f;
      }
    }
    return best;
  }

  function hitTestEdge(arr, pt, tol = 12) {
    const G = VF.Geom;
    if (!arr || !arr.edges) return null;
    let best = null;
    let bestDist = tol;
    for (const e of arr.edges) {
      if (
        pt.x < e.bbox.minX - bestDist || pt.x > e.bbox.maxX + bestDist ||
        pt.y < e.bbox.minY - bestDist || pt.y > e.bbox.maxY + bestDist
      ) continue;
      const res = G.closestPointOnCubic(e.p0, e.p1, e.p2, e.p3, pt);
      if (res.dist < bestDist) {
        bestDist = res.dist;
        best = e;
      }
    }
    return best;
  }

  // -------------------- Twin-Cancellation Shape Rebuilder --------------------

  function halfEdgeLoopToSubpath(loopHeIds, halfEdges) {
    const G = VF.Geom;
    const n = loopHeIds.length;
    if (n === 1) {
      // Split single-edge closed self-loop at t = 0.5 into a valid 2-node closed subpath
      const he = halfEdges[loopHeIds[0]];
      const sp = G.splitCubic(he.p0, he.p1, he.p2, he.p3, 0.5);
      return {
        closed: true,
        nodes: [
          G.createNode(sp.left[0].x, sp.left[0].y, sp.right[2].x, sp.right[2].y, sp.left[1].x, sp.left[1].y, false),
          G.createNode(sp.left[3].x, sp.left[3].y, sp.left[2].x, sp.left[2].y, sp.right[1].x, sp.right[1].y, true)
        ]
      };
    }
    const nodes = [];
    for (let i = 0; i < n; i++) {
      const prevHe = halfEdges[loopHeIds[(i - 1 + n) % n]];
      const curHe = halfEdges[loopHeIds[i]];
      nodes.push(
        G.createNode(
          curHe.p0.x,
          curHe.p0.y,
          prevHe.p2.x,
          prevHe.p2.y,
          curHe.p1.x,
          curHe.p1.y,
          false
        )
      );
    }
    return { closed: true, nodes };
  }

  function buildShapesFromFaces(arr, faceIdList, templateProps) {
    const G = VF.Geom;
    if (!faceIdList || faceIdList.length === 0) return [];

    const activeSet = new Set();
    for (const fid of faceIdList) {
      const f = arr.faces[fid];
      if (!f) continue;
      const addList = (list) => {
        for (const heId of list) {
          const twinId = arr.halfEdges[heId].twin;
          if (activeSet.has(twinId)) {
            activeSet.delete(twinId);
          } else {
            activeSet.add(heId);
          }
        }
      };
      addList(f.outerHalfEdges);
      for (const h of f.holes) addList(h.halfEdges);
    }

    if (activeSet.size === 0) return [];

    const outByVertex = new Map();
    for (const heId of activeSet) {
      const he = arr.halfEdges[heId];
      if (!outByVertex.has(he.from)) outByVertex.set(he.from, []);
      outByVertex.get(he.from).push(heId);
    }
    for (const list of outByVertex.values()) {
      list.sort((aId, bId) => compareOutHalfEdges(arr.halfEdges[aId], arr.halfEdges[bId]));
    }

    const used = new Set();
    const loops = [];

    for (const startId of activeSet) {
      if (used.has(startId)) continue;
      const loop = [];
      let cur = startId;
      let guard = 0;

      while (!used.has(cur) && guard <= activeSet.size + 2) {
        used.add(cur);
        loop.push(cur);
        const curHe = arr.halfEdges[cur];
        const vId = curHe.to;
        const cands = (outByVertex.get(vId) || []).filter((id) => !used.has(id));
        if (cands.length === 0) break;

        if (cands.length === 1) {
          cur = cands[0];
        } else {
          const twinAngle = arr.halfEdges[curHe.twin].angle;
          let bestId = cands[0];
          let bestDiff = Infinity;
          for (const cid of cands) {
            let diff = twinAngle - arr.halfEdges[cid].angle;
            while (diff <= 1e-6) diff += Math.PI * 2;
            if (diff < bestDiff) {
              bestDiff = diff;
              bestId = cid;
            }
          }
          cur = bestId;
        }
        guard++;
      }

      if (loop.length >= 1) {
        const poly = cycleToPoly(loop, arr.halfEdges);
        const area = polySignedArea(poly);
        if (Math.abs(area) >= MIN_FACE_AREA * 0.5) {
          loops.push({
            heIds: loop,
            poly,
            area,
            bbox: polyBBox(poly),
            subpath: halfEdgeLoopToSubpath(loop, arr.halfEdges)
          });
        }
      }
    }

    const outers = loops.filter((l) => l.area > 0);
    const holes = loops.filter((l) => l.area < 0);
    const groups = outers.map((o) => ({ outer: o, holes: [] }));

    for (const h of holes) {
      const pt = findGuaranteedInteriorPoint(h.poly, [], h.bbox);
      let bestGroup = null;
      let bestArea = Infinity;
      for (const g of groups) {
        if (g.outer.area <= Math.abs(h.area)) continue;
        if (G.pointInPolygon(pt, g.outer.poly) && g.outer.area < bestArea) {
          bestArea = g.outer.area;
          bestGroup = g;
        }
      }
      if (bestGroup) bestGroup.holes.push(h);
    }

    return groups.map((g, idx) => ({
      id: G.uid('bld'),
      name: groups.length > 1
        ? `${templateProps.name || 'شكل مدمج'} (${idx + 1})`
        : (templateProps.name || 'شكل مدمج'),
      mode: 'filled',
      fill: templateProps.fill || '#111827',
      stroke: templateProps.stroke || '#06b6d4',
      strokeWidth: templateProps.strokeWidth || 2,
      visible: true,
      locked: false,
      subpaths: [g.outer.subpath, ...g.holes.map((h) => h.subpath)]
    }));
  }

  // -------------------- Builder Actions: Merge, Erase Region (+ Local Fallback!), Trim Segment --------------------

  function applyMergeFaces(shapes, arr, selectedFaceIds, fillColor) {
    if (!selectedFaceIds || selectedFaceIds.length === 0) return shapes;
    const selSet = new Set(selectedFaceIds);
    const nextShapes = [];

    for (const sh of shapes) {
      if (!sh.visible || sh.mode !== 'filled') {
        nextShapes.push(sh);
        continue;
      }
      const covered = arr.faces.filter((f) => f.coveringShapeIds.includes(sh.id));
      const touched = covered.some((f) => selSet.has(f.id));
      if (!touched) {
        nextShapes.push(sh);
        continue;
      }
      const remainingIds = covered.filter((f) => !selSet.has(f.id)).map((f) => f.id);
      if (remainingIds.length > 0) {
        const rebuilt = buildShapesFromFaces(arr, remainingIds, {
          name: sh.name,
          fill: sh.fill,
          stroke: sh.stroke,
          strokeWidth: sh.strokeWidth
        });
        nextShapes.push(...rebuilt);
      }
    }

    const created = buildShapesFromFaces(arr, Array.from(selSet), {
      name: 'شكل مدمج',
      fill: fillColor,
      stroke: '#06b6d4',
      strokeWidth: 2
    });

    const filled = [];
    const guides = [];
    for (const s of [...nextShapes, ...created]) {
      if (s.mode === 'construction') guides.push(s);
      else filled.push(s);
    }
    return [...filled, ...guides];
  }

  function applyEraseFaces(shapes, arr, eraseFaceIds) {
    if (!eraseFaceIds || eraseFaceIds.length === 0) return { shapes, changed: false };
    const eraseSet = new Set(eraseFaceIds);
    let changed = false;
    const nextShapes = [];

    for (const sh of shapes) {
      if (!sh.visible || sh.mode !== 'filled') {
        nextShapes.push(sh);
        continue;
      }
      const covered = arr.faces.filter((f) => f.coveringShapeIds.includes(sh.id));
      const touched = covered.some((f) => eraseSet.has(f.id));
      if (!touched) {
        nextShapes.push(sh);
        continue;
      }
      changed = true;
      const keepIds = covered.filter((f) => !eraseSet.has(f.id)).map((f) => f.id);
      if (keepIds.length > 0) {
        const rebuilt = buildShapesFromFaces(arr, keepIds, {
          name: sh.name,
          fill: sh.fill,
          stroke: sh.stroke,
          strokeWidth: sh.strokeWidth
        });
        nextShapes.push(...rebuilt);
      }
    }
    return { shapes: nextShapes, changed };
  }

  function buildLocalShapeArrangement(shapes, targetShape) {
    const G = VF.Geom;
    const tbb = G.getShapeBBox(targetShape);
    const subset = [targetShape];
    for (const s of shapes) {
      if (!s.visible || s.id === targetShape.id) continue;
      const sbb = G.getShapeBBox(s);
      if (bboxOverlap(tbb, sbb, 2.0)) {
        subset.push(s);
      }
    }
    return buildArrangement(subset);
  }

  function findLocalEraseHit(shapes, pt, localCache) {
    const G = VF.Geom;
    for (let i = shapes.length - 1; i >= 0; i--) {
      const sh = shapes[i];
      if (!sh.visible || sh.mode !== 'filled') continue;
      if (!G.pointInShape(pt, sh)) continue;

      let localArr = localCache.get(sh.id);
      if (!localArr) {
        localArr = buildLocalShapeArrangement(shapes, sh);
        localCache.set(sh.id, localArr);
      }
      const f = hitTestFace(localArr, pt);
      if (f && f.coveringShapeIds.includes(sh.id)) {
        return { shapeId: sh.id, faceId: f.id, pathD: f.pathD, fullShape: false };
      }
      return { shapeId: sh.id, faceId: -1, pathD: G.shapeToPathD(sh), fullShape: true };
    }
    return null;
  }

  function applyLocalErase(shapes, localTargets, localCache) {
    if (!localTargets || localTargets.size === 0) return { shapes, changed: false };
    let changed = false;
    const nextShapes = [];

    for (const sh of shapes) {
      const entry = localTargets.get(sh.id);
      if (!entry || !sh.visible || sh.mode !== 'filled') {
        nextShapes.push(sh);
        continue;
      }
      changed = true;
      if (entry.fullShape) {
        continue;
      }
      const localArr = localCache.get(sh.id) || buildLocalShapeArrangement(shapes, sh);
      const covered = localArr.faces.filter((f) => f.coveringShapeIds.includes(sh.id));
      const keepIds = covered.filter((f) => !entry.faceIds.has(f.id)).map((f) => f.id);
      if (keepIds.length > 0) {
        const rebuilt = buildShapesFromFaces(localArr, keepIds, {
          name: sh.name,
          fill: sh.fill,
          stroke: sh.stroke,
          strokeWidth: sh.strokeWidth
        });
        nextShapes.push(...rebuilt);
      }
    }
    return { shapes: nextShapes, changed };
  }

  function applyLocalEraseAtPoints(shapes, pts) {
    if (!pts || pts.length === 0) return { shapes, changed: false };
    const localCache = new Map();
    const localTargets = new Map();
    for (const pt of pts) {
      const hit = findLocalEraseHit(shapes, pt, localCache);
      if (!hit) continue;
      let entry = localTargets.get(hit.shapeId);
      if (!entry) {
        entry = { faceIds: new Set(), fullShape: false };
        localTargets.set(hit.shapeId, entry);
      }
      if (hit.fullShape) entry.fullShape = true;
      else entry.faceIds.add(hit.faceId);
    }
    return applyLocalErase(shapes, localTargets, localCache);
  }

  function piecesToSubpaths(pieces) {
    const G = VF.Geom;
    if (pieces.length === 0) return [];
    const chains = [];
    let current = [pieces[0]];

    for (let i = 1; i < pieces.length; i++) {
      const prev = current[current.length - 1];
      const cur = pieces[i];
      if (G.dist(prev.p3, cur.p0) <= 1.2) {
        current.push(cur);
      } else {
        chains.push(current);
        current = [cur];
      }
    }
    chains.push(current);

    if (chains.length > 1) {
      const firstChain = chains[0];
      const lastChain = chains[chains.length - 1];
      if (G.dist(lastChain[lastChain.length - 1].p3, firstChain[0].p0) <= 1.2) {
        chains[0] = [...lastChain, ...firstChain];
        chains.pop();
      }
    }

    return chains.map((ch) => {
      const isClosed = ch.length >= 2 && G.dist(ch[ch.length - 1].p3, ch[0].p0) <= 1.2;
      const nodes = [];
      if (isClosed) {
        for (let i = 0; i < ch.length; i++) {
          const prev = ch[(i - 1 + ch.length) % ch.length];
          const cur = ch[i];
          nodes.push(G.createNode(cur.p0.x, cur.p0.y, prev.p2.x, prev.p2.y, cur.p1.x, cur.p1.y, false));
        }
      } else {
        nodes.push(G.createNode(ch[0].p0.x, ch[0].p0.y, ch[0].p0.x, ch[0].p0.y, ch[0].p1.x, ch[0].p1.y, false));
        for (let i = 0; i < ch.length; i++) {
          const cur = ch[i];
          const next = ch[i + 1];
          nodes.push(
            G.createNode(
              cur.p3.x,
              cur.p3.y,
              cur.p2.x,
              cur.p2.y,
              next ? next.p1.x : cur.p3.x,
              next ? next.p1.y : cur.p3.y,
              false
            )
          );
        }
      }
      return { closed: isClosed, nodes };
    });
  }

  function applyTrimEdges(shapes, arr, trimEdgeIds) {
    if (!trimEdgeIds || trimEdgeIds.length === 0) return { shapes, changed: false };
    const trimSet = new Set(trimEdgeIds);
    const affectedShapeIds = new Set();
    for (const eid of trimSet) {
      const edge = arr.edges[eid];
      if (!edge) continue;
      for (const sid of edge.sourceShapeIds) affectedShapeIds.add(sid);
    }
    if (affectedShapeIds.size === 0) return { shapes, changed: false };

    const nextShapes = [];
    for (const sh of shapes) {
      if (!affectedShapeIds.has(sh.id)) {
        nextShapes.push(sh);
        continue;
      }
      const shapePieces = arr.atomicPieces.filter((p) => p.shapeId === sh.id && !trimSet.has(p.edgeId));
      if (shapePieces.length === 0) continue;

      const bySp = new Map();
      for (const p of shapePieces) {
        if (!bySp.has(p.spIdx)) bySp.set(p.spIdx, []);
        bySp.get(p.spIdx).push(p);
      }

      const newSubpaths = [];
      for (const list of bySp.values()) {
        list.sort((a, b) => (a.segIdx !== b.segIdx ? a.segIdx - b.segIdx : a.t0 - b.t0));
        newSubpaths.push(...piecesToSubpaths(list));
      }

      if (newSubpaths.length > 0) {
        const allClosed = newSubpaths.every((sp) => sp.closed);
        nextShapes.push({
          ...sh,
          mode: sh.mode === 'filled' && !allClosed ? 'construction' : sh.mode,
          subpaths: newSubpaths
        });
      }
    }
    return { shapes: nextShapes, changed: true };
  }

  VF.Builder = {
    buildArrangement,
    hitTestFace,
    hitTestEdge,
    buildShapesFromFaces,
    applyMergeFaces,
    applyEraseFaces,
    findLocalEraseHit,
    applyLocalErase,
    applyLocalEraseAtPoints,
    applyTrimEdges
  };
})(window);
