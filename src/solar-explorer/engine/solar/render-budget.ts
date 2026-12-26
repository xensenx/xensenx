/** Measured CPU time for cooperative procedural work, separate from draw time. */
type WorkKind = 'atlas' | 'tile' | 'raster' | 'sky';

export class RenderBudget {
  private deadline = 0;
  private units = 0;
  readonly measurements = {
    atlas: { units: 0, totalMs: 0, maxMs: 0 },
    tile: { units: 0, totalMs: 0, maxMs: 0 },
    raster: { units: 0, totalMs: 0, maxMs: 0 },
    sky: { units: 0, totalMs: 0, maxMs: 0 },
  };

  constructor(private readonly now = () => performance.now()) {}

  begin(frameStart: number, moving: boolean): void {
    const now = this.now();
    // Once drawing has consumed the frame, a stationary view still gets a
    // small amount of progress. An interactive view gets the next input slot.
    this.deadline = moving
      ? Math.min(frameStart + 13, now + 2)
      : Math.max(now + 1, Math.min(frameStart + 16, now + 6));
    this.units = 0;
  }

  get available(): boolean {
    return this.units < 256 && this.now() < this.deadline;
  }

  step<T>(kind: WorkKind, job: Generator<void, T>): IteratorResult<void, T> {
    const start = this.now();
    const result = job.next();
    const duration = this.now() - start;
    const measured = this.measurements[kind];
    this.units++;
    measured.units++;
    measured.totalMs += duration;
    measured.maxMs = Math.max(measured.maxMs, duration);
    return result;
  }
}

/** Changes motion raster resolution only after a sustained measured load. */
export class MotionQuality {
  private tier = 1;
  private slow = 0;
  private fast = 0;

  get scale(): number {
    return [0.56, 0.75, 1][this.tier];
  }

  observe(drawMs: number): void {
    this.slow = drawMs > 18 ? this.slow + 1 : 0;
    this.fast = drawMs < 9 ? this.fast + 1 : 0;
    if (this.slow >= 4 && this.tier > 0) {
      this.tier--;
      this.slow = 0;
    } else if (this.fast >= 24 && this.tier < 2) {
      this.tier++;
      this.fast = 0;
    }
  }
}
