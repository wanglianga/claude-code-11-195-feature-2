// 浅涂深浅指标与加亮 LUT。
//
// 指标口径（题目固定，不随显示对比度变化）：
//   深浅指标 = 参考区中位灰度 − 有效区最暗四分之一的灰度均值
// 灰度越大越接近纸白，因此指标为正且越大表示涂得越深。
//
// 纪律：
// - 参考区不足（样本清单声明的末圈）时返回 null：只可看原图，
//   绝不拿其他圈/其他位置的旧纸色给新位置凑指标。
// - 纸色测量按“圈”缓存，滑条移动只换显示 LUT，不重算、不丢弃测量。

import {
  OPTION_CENTERS,
  SHEET_WIDTH,
  hasReference,
  referenceRegionOf,
  validPixelsOf,
} from './geometry';
import { incrementPaperToneTotal, setPaperToneRetained } from './inkLedger';

export interface CircleMeasurement {
  card: string;
  revision: string;
  question: number;
  option: number;
  // 有效区像素数与最暗四分之一像素数
  validCount: number;
  // 有效区最暗四分之一的灰度均值
  darkestQuarterMean: number;
  // 参考区中位灰度；参考缺失时为 null
  referenceMedian: number | null;
  // 深浅指标；参考缺失时为 null，禁止生成
  score: number | null;
  referenceMissing: boolean;
}

export type CircleRow = CircleMeasurement[];

const toneCache = new Map<string, CircleMeasurement>();

function circleKey(card: string, revision: string, question: number, option: number): string {
  return `${card}/${revision}/q${question}/${option}`;
}

function medianOf(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function measureOne(
  card: string,
  revision: string,
  question: number,
  option: number,
  gray: Uint8ClampedArray,
): CircleMeasurement {
  const key = circleKey(card, revision, question, option);
  const cached = toneCache.get(key);
  if (cached) return cached;

  // 有效区：圈内盘像素的灰度。
  const validOffsets = validPixelsOf(option);
  const valid = validOffsets.map((p) => gray[p.y * SHEET_WIDTH + p.x]);
  const validCount = valid.length;
  const quarterCount = Math.floor(validCount / 4);
  const sortedValid = valid.slice().sort((a, b) => a - b);
  let darkestSum = 0;
  for (let i = 0; i < quarterCount; i += 1) darkestSum += sortedValid[i];
  const darkestQuarterMean = darkestSum / quarterCount;

  const referenceMissing = !hasReference(card, revision, question);
  let referenceMedian: number | null = null;
  let score: number | null = null;

  if (!referenceMissing) {
    const rect = referenceRegionOf(option);
    const refValues: number[] = [];
    for (let y = rect.y0; y < rect.y1; y += 1) {
      for (let x = rect.x0; x < rect.x1; x += 1) {
        refValues.push(gray[y * SHEET_WIDTH + x]);
      }
    }
    referenceMedian = medianOf(refValues);
    score = referenceMedian - darkestQuarterMean;
  }

  const measurement: CircleMeasurement = {
    card,
    revision,
    question,
    option,
    validCount,
    darkestQuarterMean,
    referenceMedian,
    score,
    referenceMissing,
  };

  // 参考缺失的圈没有纸色测量可言：不进缓存、不计数，每次查看都只给原图口径，
  // 从机制上杜绝“拿旧纸色给新位置凑指标”。
  if (referenceMissing) return measurement;

  toneCache.set(key, measurement);
  incrementPaperToneTotal();
  setPaperToneRetained(toneCache.size);
  return measurement;
}

/** 量出当前题行四个涂圈的测量（按圈缓存，重复查看不新增纸色测量）。 */
export function measureRow(
  card: string,
  revision: string,
  question: number,
  gray: Uint8ClampedArray,
): CircleRow {
  return OPTION_CENTERS.map((_, option) => measureOne(card, revision, question, option, gray));
}

/**
 * 按本圈参考纸色生成加亮查找表。
 * 纸色映射到接近纸白的 245；比纸色暗多少就按 factor 放大，滑条只改这张表。
 * 参考缺失时返回 null，调用方只能显示原图。
 */
export function buildEnhanceLut(referenceMedian: number | null, factor: number): Uint8ClampedArray | null {
  if (referenceMedian === null) return null;
  const lut = new Uint8ClampedArray(256);
  for (let g = 0; g < 256; g += 1) {
    const v = 245 - (referenceMedian - g) * factor;
    lut[g] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return lut;
}

export function retainedPaperToneCount(): number {
  return toneCache.size;
}

/** 验收用例之间清空纸色测量缓存（配合台账重置，模拟冷开）。 */
export function resetInkMeasurements(): void {
  toneCache.clear();
  setPaperToneRetained(0);
}

export const SLIDER_MIN = 40;
export const SLIDER_MAX = 170;
export const SLIDER_DEFAULT = 100;
