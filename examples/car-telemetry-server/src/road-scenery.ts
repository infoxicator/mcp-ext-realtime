export type SpeedLimit = 40 | 50 | 80;

export type RoadObject = {
  x: number;
  z: number;
} & ({ kind: "speed-sign"; limit: SpeedLimit } | { kind: "deer"; pose: number });

const SECTION_M = 540;
const CROSSING_SECONDS = 3.8;
export const DEER_POSES = 8;

function variation(section: number, salt: number): number {
  const fraction = Math.sin(section * 127.1 + salt) * 43758.5453;
  return fraction - Math.floor(fraction);
}

function crossingMetre(section: number): number {
  return section * SECTION_M + 315 + 40 * variation(section, 5);
}

/** The video and the driver view build the same scenery from the drive clock and position. */
export class RoadScenery {
  private section = -1;
  private crossedAt: number | undefined;
  private lastDistance = 0;

  update(distance: number, speedKmh: number, second: number): void {
    const section = Math.floor(distance / SECTION_M);
    if (section !== this.section || distance < this.lastDistance) {
      this.section = section;
      this.crossedAt = undefined;
    }
    this.lastDistance = distance;

    const ahead = crossingMetre(section) - distance;
    // Start early enough for a faster driver to see the deer before reaching it.
    const approach = 20 + (speedKmh / 3.6) * 1.75;
    if (this.crossedAt === undefined && speedKmh > 0 && ahead > 6 && ahead <= approach) {
      this.crossedAt = second;
    }
  }

  objects(distance: number, second: number): RoadObject[] {
    const section = Math.floor(distance / SECTION_M);
    const start = section * SECTION_M;
    const temporaryLimit = variation(section, 2) < 0.5 ? 40 : 50;
    const objects: RoadObject[] = [
      { kind: "speed-sign", limit: temporaryLimit, x: 3.15, z: start + 150 + 35 * variation(section, 1) - distance },
      { kind: "speed-sign", limit: 80, x: 3.15, z: start + 425 + 30 * variation(section, 3) - distance },
    ];

    const elapsed = section === this.section && this.crossedAt !== undefined ? Math.max(0, second - this.crossedAt) : 0;
    if (elapsed < CROSSING_SECONDS) {
      objects.push({
        kind: "deer",
        x: 3.4 - 11.5 * (elapsed / CROSSING_SECONDS),
        z: crossingMetre(section) - distance,
        pose: elapsed === 0 ? 0 : 1 + Math.floor(elapsed * 20) % DEER_POSES,
      });
    }
    return objects.filter(({ z }) => z > 4 && z < 120).sort((a, b) => b.z - a.z);
  }
}
