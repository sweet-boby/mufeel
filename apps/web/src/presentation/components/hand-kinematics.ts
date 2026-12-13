import type { Finger, Hand } from '@yuegan/core';

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

/**
 * 真实成人钢琴手固定骨骼长度（单位 px，对应 1 白键 = 23.5mm = 48px，即 ~2.04px/mm）：
 * - 拇指 1 自手腕桡侧 CMC1 鞍状关节起算（第一掌骨 + 近节 + 远节）；
 * - 其余四指 2..5 自掌指关节 MCP 起算（近节 + 中节 + 远节）。
 * 逆运动学严格保持三段骨长恒定，绝不出现橡皮拉长变形。
 */
export const BONE_LENGTHS_BASE: Readonly<Record<Finger, readonly [number, number, number]>> = {
  1: [44, 62, 48], // Thumb: internal thenar anchor + Proximal (62) + Distal (48), abducted octave reach ~136 from MCP1
  2: [68, 44, 34], // Index: Total 146 from MCP2
  3: [76, 49, 37], // Middle: Total 162 from MCP3
  4: [71, 46, 35], // Ring: Total 152 from MCP4
  5: [57, 37, 29], // Pinky: Total 123 from MCP5
};

/**
 * 三段骨骼的解析逆解。以根到指尖为纵轴，在垂直于它的平面中选取指背方向；
 * 拇指绕此轴向桡侧转动，其余四指主要向上弯。左右手的桡侧互为镜像。
 * 先按收拢量分给远端一部分屈曲，再将中、远节合成一条弦，分别以余弦定理
 * 解两组三角形。超出可达球的目标只伸到球面，琴键上的独立指示仍指向原键。
 */
export function solveFingerChainIK3D(
  hand: Hand,
  finger: Finger,
  root: Vec3,
  target: Vec3,
  scale: number,
): readonly [Vec3, Vec3, Vec3, Vec3] {
  const [a, b, c] = BONE_LENGTHS_BASE[finger];
  const dx = target.x - root.x;
  const dy = target.y - root.y;
  const dz = target.z - root.z;
  const flat = Math.hypot(dx, dy);
  const distance = Math.hypot(flat, dz);
  const fx = flat > 0 ? dx / flat : 0;
  const fy = flat > 0 ? dy / flat : -1;
  const cos = distance > 0 ? flat / distance : 1;
  const sin = distance > 0 ? dz / distance : 0;
  const roll = (hand === 'R' ? 1 : -1) * (finger === 1 ? 1.06 : (finger - 3) * 0.055);
  const up = Math.cos(roll);
  const side = Math.sin(roll);
  const point = (along: number, arch: number): Vec3 => {
    const forward = along * cos - arch * sin * up;
    return {
      x: root.x + scale * (forward * fx + arch * side * fy),
      y: root.y + scale * (forward * fy - arch * side * fx),
      z: root.z + scale * (along * sin + arch * cos * up),
    };
  };

  const reach = a + b + c;
  const d = Math.max(0.46 * reach, Math.min(reach, distance / scale));
  const curl = 1 - d / reach;
  const distalCos = 1 - curl * (finger === 1 ? 0.46 : 0.85);
  const chordSq = b * b + c * c + 2 * b * c * distalCos;
  const along = (a * a + d * d - chordSq) / (2 * d);
  const height = Math.sqrt(Math.max(0, a * a - along * along));
  // 局部弦向量 (d - along, -height)，其逆时针法向量指向指背。
  const u = (b * b + b * c * distalCos) / chordSq;
  const v = (b * c * Math.sqrt(1 - distalCos * distalCos)) / chordSq;
  return [
    root,
    point(along, height),
    point(along + u * (d - along) + v * height, height * (1 - u) + v * (d - along)),
    point(d, 0),
  ];
}

/** 斜俯视针孔投影；键面为标定平面，近端视角让下弯的末节仍能露出指尖。 */
export function project3D(p: Vec3, focusX: number): Vec2 {
  const focal = 2400;
  const magnification = focal / (focal - p.z);
  return {
    x: focusX + (p.x - focusX) * magnification,
    y: 170 + (p.y - 170 + 0.27 * p.z) * magnification,
  };
}

/** 顶部舞台聚光灯向琴键平面 (z = surfaceZ) 投射的动态接触阴影坐标。 */
export function projectShadow3D(p: Vec3, surfaceZ = 0): Vec2 {
  const dz = Math.max(0, p.z - surfaceZ);
  return {
    x: p.x + dz * 0.13,
    y: p.y + dz * 0.65,
  };
}
