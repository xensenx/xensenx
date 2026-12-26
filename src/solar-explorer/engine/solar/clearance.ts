import { addVec3, crossVec3, dotVec3, lenVec3, lerpVec3, normalizeVec3, scaleVec3, subVec3 } from './orbit-math.js';
import type { CelestialBodyState, Vec3 } from './types.js';

const WORLD_RADIUS = 680;
const SKIN = 1e-6;

export function clearanceRadius(body: CelestialBodyState): number {
  // Preserve the previous closest viewing distance for both kinds of body.
  return body.relativeRadius * (body.kind === 'star' ? 1.48 : 1.38);
}

// First entry into a sphere in relative space. The rationalized root avoids
// loss of precision for small positive clearances and large input deltas.
function sphereEntry(offset: Vec3, delta: Vec3, radius: number): number {
  const a = dotVec3(delta, delta);
  const b = dotVec3(offset, delta);
  if (b >= 0 || a === 0) return Infinity;
  const radiusSquared = radius * radius;
  const cross = crossVec3(offset, delta);
  const halfChordSquared = radiusSquared - dotVec3(cross, cross) / a;
  if (halfChordSquared <= 16 * Number.EPSILON * radiusSquared) return Infinity;
  const c = Math.max(0, dotVec3(offset, offset) - radiusSquared);
  return c / (-b + Math.sqrt(a * halfChordSquared));
}

function worldFraction(start: Vec3, delta: Vec3): number {
  const end = addVec3(start, delta);
  if (dotVec3(end, end) <= WORLD_RADIUS * WORLD_RADIUS) return 1;
  const a = dotVec3(delta, delta);
  const b = dotVec3(start, delta);
  const c = Math.min(0, dotVec3(start, start) - WORLD_RADIUS * WORLD_RADIUS);
  const root = Math.sqrt(Math.max(0, b * b - a * c));
  return Math.max(0, b >= 0 ? -c / (b + root || 1) : (root - b) / a);
}

/** Clips a straight camera move at the first surface while keeping its direction. */
export function sweepClearance(start: Vec3, end: Vec3, bodies: readonly CelestialBodyState[]): number {
  const delta = subVec3(end, start);
  let fraction = worldFraction(start, delta);
  for (const body of bodies) {
    const offset = subVec3(start, body.orbitalPosition);
    fraction = Math.min(fraction, sphereEntry(offset, delta, clearanceRadius(body) + SKIN));
  }
  return fraction;
}

/** Reconcile discontinuous scene changes, such as a developer UTC seek. */
export function recoverClearance(position: Vec3, bodies: readonly CelestialBodyState[]): Vec3 {
  const length = lenVec3(position);
  const start = length > WORLD_RADIUS ? scaleVec3(position, (WORLD_RADIUS - SKIN) / length) : position;
  let inside: CelestialBodyState | undefined;
  for (const body of bodies) {
    const offset = subVec3(start, body.orbitalPosition);
    if (dotVec3(offset, offset) < clearanceRadius(body) ** 2) {
      inside = body;
      break;
    }
  }
  if (!inside) return start;

  // Find the first gap in the union of sphere intervals along each escape ray.
  // This handles overlapping clearance shells without oscillating push-outs.
  const outward = subVec3(start, inside.orbitalPosition);
  const directions = [normalizeVec3(outward.x, outward.y, outward.z),
    { x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 },
    { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }];
  let best = start;
  let distance = Infinity;
  for (const dir of directions) {
    if (dotVec3(dir, dir) < 0.5) continue;
    const intervals: [number, number][] = [];
    for (const body of bodies) {
      const offset = subVec3(body.orbitalPosition, start);
      const t = dotVec3(offset, dir);
      const h = (clearanceRadius(body) + SKIN) ** 2 - (dotVec3(offset, offset) - t * t);
      if (h >= 0) intervals.push([t - Math.sqrt(h), t + Math.sqrt(h)]);
    }
    intervals.sort((a, b) => a[0] - b[0]);
    let exit = 0;
    for (const [near, far] of intervals) {
      if (near > exit) break;
      exit = Math.max(exit, far);
    }
    const candidate = addVec3(start, scaleVec3(dir, exit));
    if (exit < distance && lenVec3(candidate) <= WORLD_RADIUS) {
      best = candidate;
      distance = exit;
    }
  }
  return best;
}

/**
 * Advance camera carry and body motion on the same timeline. At a contact,
 * remove inward relative velocity for the rest of the interval and sweep again.
 */
export function sweepMovingBodies(
  start: Vec3,
  end: Vec3,
  previous: readonly CelestialBodyState[],
  current: readonly CelestialBodyState[],
): Vec3 {
  let position = start;
  let goal = end;
  let time = 0;
  // In a Kepler orbit, |acceleration| <= n²a/(1-e)². Inflate the swept
  // chord by the maximum interpolation error, |acceleration| * dt² / 8.
  const elapsed = Math.abs(current[0].timestampUtcMs - previous[0].timestampUtcMs) / 1000;
  const padding = current.map(body => body.orbitalPeriodSeconds > 0
    ? ((2 * Math.PI * elapsed / body.orbitalPeriodSeconds) / (1 - body.eccentricity)) ** 2 * body.semiMajorAxis / 8
    : 0);

  for (let pass = 0; pass <= current.length; pass++) {
    const delta = subVec3(goal, position);
    let fraction = worldFraction(position, delta);
    let contact: { relative: Vec3; offset: Vec3; bodyDelta: Vec3 } | undefined;
    for (let i = 0; i < current.length; i++) {
      const body = current[i];
      const oldCenter = previous[i].orbitalPosition;
      const newCenter = body.orbitalPosition;
      const offset = subVec3(position, lerpVec3(oldCenter, newCenter, time));
      const bodyDelta = scaleVec3(subVec3(newCenter, oldCenter), 1 - time);
      const relative = subVec3(delta, bodyDelta);
      const hit = sphereEntry(offset, relative, clearanceRadius(body) + padding[i] + SKIN);
      if (hit < fraction) {
        fraction = hit;
        contact = { relative, offset, bodyDelta };
      }
    }
    position = lerpVec3(position, goal, fraction);
    if (!contact && fraction === 1) return position;
    time += fraction * (1 - time);
    if (!contact) {
      // Hold at the world limit while checking the rest of the body movement.
      goal = position;
      continue;
    }
    const point = addVec3(contact.offset, scaleVec3(contact.relative, fraction));
    const normal = normalizeVec3(point.x, point.y, point.z);
    const inward = Math.min(0, dotVec3(contact.relative, normal)) * (1 - fraction);
    goal = addVec3(goal, scaleVec3(normal, -inward));
  }
  return recoverClearance(position, current);
}
