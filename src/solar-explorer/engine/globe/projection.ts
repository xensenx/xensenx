import type { PreparedPolygon } from './types.js';

/**
 * Zero-allocation orthographic projector with exact great-circle horizon clipping
 * and conservative screen-space viewport culling for deep zoom.
 *
 * View rotation maps world unit-sphere coordinates (x=E, y=N, z=front) into
 * camera space where (lon, lat) faces directly along +z and +y points North.
 *
 * Rotation matrix M = Rx(lat) * Ry(-lon):
 *   rx =  cosLon * x - sinLon * z
 *   ry = -sinLat * sinLon * x + cosLat * y - sinLat * cosLon * z
 *   rz =  cosLat * sinLon * x + sinLat * y + cosLat * cosLon * z
 */
export class OrthographicProjector {
  private m00 = 1;
  private m01 = 0;
  private m02 = 0;
  private m10 = 0;
  private m11 = 1;
  private m12 = 0;
  private m20 = 0;
  private m21 = 0;
  private m22 = 1;

  // Preallocated scratch buffers sized to the largest polygon
  private readonly rx: Float32Array;
  private readonly ry: Float32Array;
  private readonly rz: Float32Array;

  // Crossing & chain scratch buffers for horizon-straddling rings
  private readonly crossCap: number;
  private readonly crossAngle: Float32Array;
  private readonly crossHx: Float32Array;
  private readonly crossHy: Float32Array;
  private readonly crossChain: Int32Array;
  private readonly sortedOrder: Int32Array;
  private readonly crossRank: Int32Array;

  private readonly entryCross: Int32Array;
  private readonly exitCross: Int32Array;
  private readonly chainStart: Int32Array;
  private readonly chainEnd: Int32Array;
  private readonly chainVisited: Uint8Array;
  private readonly chainVerts: Int32Array;

  constructor(maxVertices: number, maxCrossings = 64) {
    this.rx = new Float32Array(maxVertices);
    this.ry = new Float32Array(maxVertices);
    this.rz = new Float32Array(maxVertices);

    this.crossCap = maxCrossings;
    this.crossAngle = new Float32Array(maxCrossings);
    this.crossHx = new Float32Array(maxCrossings);
    this.crossHy = new Float32Array(maxCrossings);
    this.crossChain = new Int32Array(maxCrossings);
    this.sortedOrder = new Int32Array(maxCrossings);
    this.crossRank = new Int32Array(maxCrossings);

    const maxChains = maxCrossings >> 1;
    this.entryCross = new Int32Array(maxChains);
    this.exitCross = new Int32Array(maxChains);
    this.chainStart = new Int32Array(maxChains);
    this.chainEnd = new Int32Array(maxChains);
    this.chainVisited = new Uint8Array(maxChains);
    this.chainVerts = new Int32Array(maxVertices);
  }

  /** Updates the 3x3 orthographic rotation matrix once per frame. */
  setView(lonRad: number, latRad: number): void {
    const cosLon = Math.cos(lonRad);
    const sinLon = Math.sin(lonRad);
    const cosLat = Math.cos(latRad);
    const sinLat = Math.sin(latRad);

    this.m00 = cosLon;
    this.m01 = 0;
    this.m02 = -sinLon;

    this.m10 = -sinLat * sinLon;
    this.m11 = cosLat;
    this.m12 = -sinLat * cosLon;

    this.m20 = cosLat * sinLon;
    this.m21 = sinLat;
    this.m22 = cosLat * cosLon;
  }

  /** Sets an arbitrary orthonormal 3x3 body-to-camera rotation matrix directly. */
  setMatrix(
    m00: number,
    m01: number,
    m02: number,
    m10: number,
    m11: number,
    m12: number,
    m20: number,
    m21: number,
    m22: number,
  ): void {
    this.m00 = m00;
    this.m01 = m01;
    this.m02 = m02;
    this.m10 = m10;
    this.m11 = m11;
    this.m12 = m12;
    this.m20 = m20;
    this.m21 = m21;
    this.m22 = m22;
  }

  /**
   * Appends a polygon's visible portion (clipped flush against the horizon circle)
   * as one or more closed subpaths to `ctx`. Caller issues beginPath() / fill().
   *
   * Returns true if any geometry was appended to the path.
   */
  appendPolygonPath(
    ctx: CanvasRenderingContext2D,
    poly: PreparedPolygon,
    cx: number,
    cy: number,
    radius: number,
    viewW: number,
    viewH: number,
  ): boolean {
    const m00 = this.m00;
    const m01 = this.m01;
    const m02 = this.m02;
    const m10 = this.m10;
    const m11 = this.m11;
    const m12 = this.m12;
    const m20 = this.m20;
    const m21 = this.m21;
    const m22 = this.m22;

    // Fast O(1) bounding-cap cull against back hemisphere.
    const capZ = m20 * poly.capX + m21 * poly.capY + m22 * poly.capZ;
    if (poly.capSinRadius < 1 && capZ < -poly.capSinRadius - 1e-4) {
      return false;
    }

    // Fast O(1) exact screen-space viewport cull (big speedup at deep zoom).
    const capX = m00 * poly.capX + m01 * poly.capY + m02 * poly.capZ;
    const capY = m10 * poly.capX + m11 * poly.capY + m12 * poly.capZ;
    const sx = cx + radius * capX;
    const sy = cy - radius * capY;
    const bound = radius * poly.capChordRadius + 2;
    if (sx + bound < 0 || sx - bound > viewW || sy + bound < 0 || sy - bound > viewH) {
      return false;
    }

    const n = poly.count;
    const px = poly.x;
    const py = poly.y;
    const pz = poly.z;

    // Fast path: entire polygon strictly inside visible hemisphere.
    if (poly.capSinRadius < 1 && capZ > poly.capSinRadius + 1e-4) {
      const vx0 = m00 * px[0] + m01 * py[0] + m02 * pz[0];
      const vy0 = m10 * px[0] + m11 * py[0] + m12 * pz[0];
      ctx.moveTo(cx + radius * vx0, cy - radius * vy0);
      for (let i = 1; i < n; i++) {
        const vx = m00 * px[i] + m01 * py[i] + m02 * pz[i];
        const vy = m10 * px[i] + m11 * py[i] + m12 * pz[i];
        ctx.lineTo(cx + radius * vx, cy - radius * vy);
      }
      ctx.closePath();
      return true;
    }

    // Rotate all vertices into scratch arrays and count visible vertices.
    const rx = this.rx;
    const ry = this.ry;
    const rz = this.rz;
    let frontCount = 0;
    let firstBack = -1;

    for (let i = 0; i < n; i++) {
      const x = px[i];
      const y = py[i];
      const z = pz[i];
      const vz = m20 * x + m21 * y + m22 * z;
      rx[i] = m00 * x + m01 * y + m02 * z;
      ry[i] = m10 * x + m11 * y + m12 * z;
      rz[i] = vz;
      if (vz >= 0) {
        frontCount++;
      } else if (firstBack === -1) {
        firstBack = i;
      }
    }

    // Because half-spaces on the sphere are geodesically convex, these are exact.
    if (frontCount === 0) return false;
    if (frontCount === n) {
      ctx.moveTo(cx + radius * rx[0], cy - radius * ry[0]);
      for (let i = 1; i < n; i++) {
        ctx.lineTo(cx + radius * rx[i], cy - radius * ry[i]);
      }
      ctx.closePath();
      return true;
    }

    // Straddling case: collect visible shoreline chains and horizon crossings.
    const crossAngle = this.crossAngle;
    const crossHx = this.crossHx;
    const crossHy = this.crossHy;
    const crossChain = this.crossChain;
    const entryCross = this.entryCross;
    const exitCross = this.exitCross;
    const chainStart = this.chainStart;
    const chainEnd = this.chainEnd;
    const chainVerts = this.chainVerts;

    let crossCount = 0;
    let chainCount = 0;
    let vertWrite = 0;
    let currentChain = -1;

    for (let k = 0; k < n; k++) {
      const i = (firstBack + k) % n;
      const j = i + 1 === n ? 0 : i + 1;
      const zi = rz[i];
      const zj = rz[j];
      const fi = zi >= 0;
      const fj = zj >= 0;

      if (!fi && fj) {
        if (crossCount >= this.crossCap - 1) return false;
        const denom = zi - zj;
        const t = denom !== 0 ? zi / denom : 0;
        const xh = rx[i] + t * (rx[j] - rx[i]);
        const yh = ry[i] + t * (ry[j] - ry[i]);
        const inv = 1 / (Math.hypot(xh, yh) || 1);
        const hx = xh * inv;
        const hy = yh * inv;

        currentChain = chainCount++;
        entryCross[currentChain] = crossCount;
        chainStart[currentChain] = vertWrite;

        crossAngle[crossCount] = Math.atan2(hy, hx);
        crossHx[crossCount] = hx;
        crossHy[crossCount] = hy;
        crossChain[crossCount] = currentChain;
        crossCount++;

        chainVerts[vertWrite++] = j;
      } else if (fi && fj) {
        if (currentChain !== -1) {
          chainVerts[vertWrite++] = j;
        }
      } else if (fi && !fj) {
        if (currentChain === -1 || crossCount >= this.crossCap) return false;
        const denom = zi - zj;
        const t = denom !== 0 ? zi / denom : 0;
        const xh = rx[i] + t * (rx[j] - rx[i]);
        const yh = ry[i] + t * (ry[j] - ry[i]);
        const inv = 1 / (Math.hypot(xh, yh) || 1);
        const hx = xh * inv;
        const hy = yh * inv;

        exitCross[currentChain] = crossCount;
        chainEnd[currentChain] = vertWrite;

        crossAngle[crossCount] = Math.atan2(hy, hx);
        crossHx[crossCount] = hx;
        crossHy[crossCount] = hy;
        crossChain[crossCount] = currentChain;
        crossCount++;

        currentChain = -1;
      }
    }

    if (chainCount === 0 || crossCount < 2) {
      return false;
    }

    // Insertion-sort crossing indices ascending by math angle (CCW around horizon).
    const sortedOrder = this.sortedOrder;
    for (let i = 0; i < crossCount; i++) {
      const angle = crossAngle[i];
      let pos = i;
      while (pos > 0 && crossAngle[sortedOrder[pos - 1]] > angle) {
        sortedOrder[pos] = sortedOrder[pos - 1];
        pos--;
      }
      sortedOrder[pos] = i;
    }

    const crossRank = this.crossRank;
    for (let pos = 0; pos < crossCount; pos++) {
      crossRank[sortedOrder[pos]] = pos;
    }

    // Stitch visible shoreline chains with CCW horizon arcs (anticlockwise=true in Canvas).
    const chainVisited = this.chainVisited;
    for (let c = 0; c < chainCount; c++) {
      chainVisited[c] = 0;
    }

    for (let startChain = 0; startChain < chainCount; startChain++) {
      if (chainVisited[startChain]) continue;

      let c = startChain;
      const startEntry = entryCross[c];
      ctx.moveTo(cx + radius * crossHx[startEntry], cy - radius * crossHy[startEntry]);

      for (let step = 0; step < chainCount; step++) {
        chainVisited[c] = 1;

        const vStart = chainStart[c];
        const vEnd = chainEnd[c];
        for (let v = vStart; v < vEnd; v++) {
          const vi = chainVerts[v];
          ctx.lineTo(cx + radius * rx[vi], cy - radius * ry[vi]);
        }

        const ex = exitCross[c];
        ctx.lineTo(cx + radius * crossHx[ex], cy - radius * crossHy[ex]);

        const nextPos = crossRank[ex] + 1 === crossCount ? 0 : crossRank[ex] + 1;
        const nextCross = sortedOrder[nextPos];

        const aExit = crossAngle[ex];
        const aEntry = crossAngle[nextCross];
        if (Math.abs(aEntry - aExit) > 1e-6) {
          ctx.arc(cx, cy, radius, -aExit, -aEntry, true);
        } else {
          ctx.lineTo(cx + radius * crossHx[nextCross], cy - radius * crossHy[nextCross]);
        }

        const nextChain = crossChain[nextCross];
        if (nextChain === startChain || chainVisited[nextChain]) {
          break;
        }
        c = nextChain;
      }

      ctx.closePath();
    }

    return true;
  }
}
