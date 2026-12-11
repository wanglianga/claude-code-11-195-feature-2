// 浅涂检查证据：阅卷员保存当时的圈号、纸质版本（卡号+扫描修订）、题号与深浅指标。
// 参考缺失的圈没有指标，禁止保存（与“不得凭旧纸色给新位置生成指标”一致）。
// 滑条只改显示，因此证据里不保存对比度，只保存原图量出的固定指标。

export interface InkEvidence {
  card: string;
  revision: string;
  question: number;
  option: number; // 0=A 1=B 2=C 3=D
  circleLabel: string;
  paperVersion: string; // 纸质版本，如 “甲卡 A · r1”
  referenceMedian: number;
  darkestQuarterMean: number;
  score: number;
  savedAt: number;
}

const STORE_KEY = 'answer-sheet-desk:ink-evidence:v1';

export function loadInkEvidence(): InkEvidence[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as InkEvidence[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e) =>
        e &&
        typeof e.card === 'string' &&
        typeof e.revision === 'string' &&
        typeof e.question === 'number' &&
        typeof e.option === 'number' &&
        typeof e.score === 'number',
    );
  } catch {
    return [];
  }
}

export function saveInkEvidence(list: InkEvidence[]): void {
  localStorage.setItem(STORE_KEY, JSON.stringify(list));
}

/** 同一圈（卡号/修订/题号/位号）只留最新证据，历史按保存时间排列。 */
export function upsertInkEvidence(list: InkEvidence[], next: Omit<InkEvidence, 'savedAt'>): InkEvidence[] {
  const kept = list.filter(
    (e) =>
      !(
        e.card === next.card &&
        e.revision === next.revision &&
        e.question === next.question &&
        e.option === next.option
      ),
  );
  return [...kept, { ...next, savedAt: Date.now() }];
}
