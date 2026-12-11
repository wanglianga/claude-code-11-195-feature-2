// 题行灰度提取：把 PaperView 的条带拼绘结果读成 44×560 的灰度数组。
//
// 关键纪律：
// - 每个题行只在第一次查看时做一次 getImageData（真正的源像素读取）并记入台账；
//   同题换圈、拖对比度滑条都复用这份灰度，不重读源像素。
// - 这里读到的灰度与 PaperCanvas 上显示的原图同源、同几何，只是读出用于量指标，
//   绝不回写画布，因此样本原图不会被任何检查动作改写。

import { QUESTION_ROW, SHEET_WIDTH } from './geometry';
import type { PaperView } from './usePaperView';
import { recordSourcePixelRead } from './inkLedger';

const ROW_PIXELS = SHEET_WIDTH * QUESTION_ROW; // 24640
const rowCache = new Map<string, Uint8ClampedArray>();

function makeCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function rowKey(view: PaperView): string {
  const t = view.target;
  return `${t.card}/${t.revision}/q${t.question}`;
}

/**
 * 取出题行的灰度副本。命中内存缓存时不产生源像素读取；
 * 未命中时离屏拼绘并 getImageData，按 24640 像素/次记入源像素台账。
 */
export function extractRowGray(view: PaperView): Uint8ClampedArray {
  const key = rowKey(view);
  const hit = rowCache.get(key);
  if (hit) return hit;

  const canvas = makeCanvas(SHEET_WIDTH, QUESTION_ROW);
  const ctx = canvas.getContext('2d')!;
  for (const part of view.parts) {
    ctx.drawImage(
      part.bitmap,
      0,
      part.sourceY,
      view.width,
      part.height,
      0,
      part.destY,
      view.width,
      part.height,
    );
  }
  const rgba = ctx.getImageData(0, 0, SHEET_WIDTH, QUESTION_ROW).data;
  const gray = new Uint8ClampedArray(ROW_PIXELS);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 1) {
    // 样本本身是灰度图，三通道相等；取均值保持口径通用。
    gray[j] = (rgba[i] + rgba[i + 1] + rgba[i + 2]) / 3;
  }

  rowCache.set(key, gray);
  recordSourcePixelRead(ROW_PIXELS);
  return gray;
}

/** 验收用例之间清空灰度缓存（配合 inkLedger 重置，模拟冷开）。 */
export function resetRowPixelCache(): void {
  rowCache.clear();
}
