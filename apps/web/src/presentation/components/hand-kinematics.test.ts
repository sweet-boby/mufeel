import { expect, it } from 'vitest';
import { BONE_LENGTHS_BASE, project3D, solveFingerChainIK3D, type Vec3 } from './hand-kinematics';

const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const root = { x: 0, y: 0, z: 0 };

it('五指在收拢、抬起、落键与超出可达范围时保持骨长，左右镜像', () => {
  for (const f of [1, 2, 3, 4, 5] as const) {
    const bones = BONE_LENGTHS_BASE[f];
    for (const scale of [0.8, 1, 1.2]) {
      const reach = bones.reduce((a, b) => a + b) * scale;
      for (let i = 0; i <= 24; i++) {
        const x = i * 2;
        const y = -i * 8;
        const z = 28 * Math.sin(i);
        const right = solveFingerChainIK3D('R', f, root, { x, y, z }, scale);
        const left = solveFingerChainIK3D('L', f, root, { x: -x, y, z }, scale);
        bones.forEach((length, j) => {
          expect(distance(right[j]!, right[j + 1]!)).toBeCloseTo(length * scale, 6);
          const r = project3D(right[j + 1]!, 0);
          const l = project3D(left[j + 1]!, 0);
          expect(r.x).toBeCloseTo(-l.x);
          expect(r.y).toBeCloseTo(l.y);
        });
        const d = Math.hypot(x, y, z);
        if (d >= reach / 2 && d <= reach) {
          expect(distance(right[3], { x, y, z })).toBeCloseTo(0);
        }
      }
    }
  }
});

it('键面落点不随镜头偏移，抬指与触键投影不同', () => {
  const key = { x: 96, y: 170, z: 0 };
  expect(project3D(key, 300)).toEqual({ x: 96, y: 170 });
  expect(project3D({ ...key, z: 30 }, 300).y).toBeGreaterThan(170);
});
