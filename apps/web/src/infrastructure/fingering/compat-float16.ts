/**
 * 兼容性垫片：防止 `@ac-kit/core`（`@ac-kit/media-piano-fingering` 的间接依赖）
 * 在模块顶层执行 `new Float16Array(new ArrayBuffer(2))` 时，
 * 于 Node < 24 或旧版浏览器（Chrome/Edge < 135）中抛出 ReferenceError。
 * 钢琴指法算法本身不调用 `float16ToBits` / `bitsToFloat16`。
 */
if (typeof (globalThis as Record<string, unknown>).Float16Array === 'undefined') {
  (globalThis as Record<string, unknown>).Float16Array = Uint16Array;
}
