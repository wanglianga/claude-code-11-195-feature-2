// 答题卡纸面几何：全部坐标以整张扫描纸的左上角为原点，行号从 0 开始。
// 这些常量与样本扫描图一一对应（见 fixture README：接边在第 198、374、550 行）。

export const SHEET_WIDTH = 560;
export const QUESTION_ROW = 44;
export const QUESTION_COUNT = 16;
export const SHEET_HEIGHT = QUESTION_ROW * QUESTION_COUNT; // 704

// 四条扫描带在整纸中的行边界（含头不含尾）。
export const BAND_BOUNDS = [0, 198, 374, 550, 704] as const;
export const BAND_COUNT = 4;

// 接边行与跨接边题：第 5、9、13 题的上半、下半分属相邻两条扫描带。
export const SEAM_ROWS = [198, 374, 550] as const;
export const SEAM_QUESTIONS = [5, 9, 13] as const;

// 四个涂圈圆心在整纸中的列坐标（由样本图测得，供图例与核对使用）。
export const OPTION_CENTERS = [134, 230, 326, 422] as const;
export const OPTION_LABELS = ['A', 'B', 'C', 'D'] as const;

// —— 浅涂检查几何（全部为题行内坐标，y 从本题 44 行视口顶部起算）——
// 涂圈圆心在题行内的行坐标；圈轮廓环位于 r≈10..12，有效区取 r≤9 的内盘，
// 与验收脚本长期使用的 dx²+dy²≤81 采样口径一致，不纳入印刷圈线。
export const CIRCLE_CENTER_Y = 22;
export const VALID_RADIUS_SQ = 81;

// 每个涂圈“邻近空白纸”参考区：圈顶上方、与圈同列的 23×8 空白补丁。
// 圈轮廓最早出现在题行第 10 行，参考区取第 1..8 行，碰不到圈线与右侧选项字母。
export const REFERENCE_TOP = 1;
export const REFERENCE_BOTTOM = 9; // 不含
export const REFERENCE_HALF_WIDTH = 11;

export interface PixelRect {
  x0: number;
  y0: number;
  x1: number; // 不含
  y1: number; // 不含
}

/** 第 option 个涂圈的有效区内盘（题行坐标）。 */
export function validRegionOf(option: number): PixelRect {
  const cx = OPTION_CENTERS[option];
  const r = 9;
  return { x0: cx - r, y0: CIRCLE_CENTER_Y - r, x1: cx + r + 1, y1: CIRCLE_CENTER_Y + r + 1 };
}

/** 第 option 个涂圈邻近空白纸参考区（题行坐标）。 */
export function referenceRegionOf(option: number): PixelRect {
  const cx = OPTION_CENTERS[option];
  return {
    x0: cx - REFERENCE_HALF_WIDTH,
    y0: REFERENCE_TOP,
    x1: cx + REFERENCE_HALF_WIDTH + 1,
    y1: REFERENCE_BOTTOM,
  };
}

/** 枚举有效区内盘的全部像素（相对题行的 x、y 偏移）。 */
export function validPixelsOf(option: number): Array<{ x: number; y: number }> {
  const cx = OPTION_CENTERS[option];
  const out: Array<{ x: number; y: number }> = [];
  for (let dy = -9; dy <= 9; dy += 1) {
    for (let dx = -9; dx <= 9; dx += 1) {
      if (dx * dx + dy * dy <= VALID_RADIUS_SQ) out.push({ x: cx + dx, y: CIRCLE_CENTER_Y + dy });
    }
  }
  return out;
}

// 样本 README 明示：两版（A/r1、A/r2、B/r1）末圈（第 16 题四个涂圈）均缺参考纸面。
// 这是样本清单层面的事实：这些位置不量参考纸色、不生成深浅指标，
// 阅卷员只能对照原图查看，严禁借用其他位置的旧纸色凑指标。
export const MISSING_REFERENCE_QUESTION = 16;

export function hasReference(card: string, revision: string, question: number): boolean {
  void card;
  void revision;
  return question !== MISSING_REFERENCE_QUESTION;
}

export function questionTop(question: number): number {
  return (question - 1) * QUESTION_ROW;
}

/** 返回该题行区间所覆盖的扫描带序号，跨接边题会得到两个相邻带。 */
export function bandsForQuestion(question: number): number[] {
  const y0 = questionTop(question);
  const y1 = y0 + QUESTION_ROW;
  const bands: number[] = [];
  for (let band = 0; band < BAND_COUNT; band += 1) {
    const top = BAND_BOUNDS[band];
    const bottom = BAND_BOUNDS[band + 1];
    if (y1 > top && y0 < bottom) bands.push(band);
  }
  return bands;
}

export function isSeamQuestion(question: number): boolean {
  return (SEAM_QUESTIONS as readonly number[]).includes(question);
}
