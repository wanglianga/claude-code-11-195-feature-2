import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CIRCLE_CENTER_Y,
  OPTION_CENTERS,
  OPTION_LABELS,
  QUESTION_ROW,
  SHEET_WIDTH,
  referenceRegionOf,
} from '../evidence/geometry';
import type { PaperView } from '../evidence/usePaperView';
import type { CardId, RevisionId } from '../evidence/manifest';
import { revisionsOf } from '../evidence/manifest';
import { extractRowGray } from '../evidence/rowPixels';
import {
  SLIDER_DEFAULT,
  SLIDER_MAX,
  SLIDER_MIN,
  buildEnhanceLut,
  measureRow,
  type CircleRow,
} from '../evidence/inkMetrics';
import { getInkLedger, incrementPreviewFrames } from '../evidence/inkLedger';
import {
  type InkEvidence,
  loadInkEvidence,
  saveInkEvidence,
  upsertInkEvidence,
} from '../evidence/inkEvidence';

interface Props {
  view: PaperView;
  card: CardId;
  revision: RevisionId;
  question: number;
  option: number;
  onNavigate: (patch: { card?: CardId; revision?: RevisionId; question?: number; option?: number }) => void;
}

const ROW_PIXELS = SHEET_WIDTH * QUESTION_ROW;

function grayToImageData(gray: Uint8ClampedArray): ImageData {
  const out = new ImageData(SHEET_WIDTH, QUESTION_ROW);
  for (let i = 0, j = 0; i < ROW_PIXELS; i += 1, j += 4) {
    const g = gray[i];
    out.data[j] = g;
    out.data[j + 1] = g;
    out.data[j + 2] = g;
    out.data[j + 3] = 255;
  }
  return out;
}

/** 有效区/参考区标注用 SVG 叠加，绝不写进画布像素缓冲，保证原图可逐像素核对。 */
function OutlineOverlay({ option, missing }: { option: number; missing: boolean }) {
  const cx = OPTION_CENTERS[option];
  const ref = referenceRegionOf(option);
  return (
    <svg
      className="ink-overlay"
      viewBox={`0 0 ${SHEET_WIDTH} ${QUESTION_ROW}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <ellipse
        cx={cx}
        cy={CIRCLE_CENTER_Y}
        rx={9}
        ry={9}
        fill="none"
        stroke={missing ? '#b3261e' : '#1f6f5c'}
        strokeWidth={1.2}
      />
      {!missing && (
        <rect
          x={ref.x0 + 0.5}
          y={ref.y0 + 0.5}
          width={ref.x1 - ref.x0 - 1}
          height={ref.y1 - ref.y0 - 1}
          fill="none"
          stroke="#a8640a"
          strokeWidth={1}
          strokeDasharray="3 2"
        />
      )}
    </svg>
  );
}

/**
 * 浅涂检查面板：
 * 左半始终是题行原图（只读拼绘，不回写）；右半是按“当前圈参考纸色”调整的加亮预览。
 * 对比度滑条只更换右半的显示 LUT：拖动全程不触发 React 重渲染（ref + rAF + DOM 直写），
 * 指标读数来自原图灰度，任何拖动都不重算、不重读源像素、不增减纸色测量。
 */
export function InkCheck({ view, card, revision, question, option, onNavigate }: Props) {
  const [evidence, setEvidence] = useState<InkEvidence[]>(() => loadInkEvidence());

  const originalRef = useRef<HTMLCanvasElement>(null);
  const enhancedRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number | null>(null);
  const grayRef = useRef<Uint8ClampedArray | null>(null);
  const originalImageRef = useRef<ImageData | null>(null);
  const enhancedImageRef = useRef<ImageData | null>(null);
  const measurementsRef = useRef<CircleRow>([]);
  const optionRef = useRef(option);
  const contrastRef = useRef(SLIDER_DEFAULT);
  // 台账与滑条数值走 DOM 直写，避免连续拖动引发 React 重渲染。
  const levelValueRef = useRef<HTMLSpanElement>(null);
  const ledgerRef = useRef<HTMLDivElement>(null);

  optionRef.current = option;
  const targetKey = `${card}/${revision}/q${question}`;

  // 题行灰度只在纸面就绪后取一次（命中缓存不重读源像素）；四圈测量同步算好并按圈缓存。
  const { gray, measurements } = useMemo(() => {
    const g = extractRowGray(view);
    const m = measureRow(card, revision, question, g);
    return { gray: g, measurements: m };
  }, [view, card, revision, question]);

  useEffect(() => {
    grayRef.current = gray;
    measurementsRef.current = measurements;
    originalImageRef.current = grayToImageData(gray);
    enhancedImageRef.current = new ImageData(SHEET_WIDTH, QUESTION_ROW);
  }, [gray, measurements]);

  const writeLedger = useCallback(() => {
    const el = ledgerRef.current;
    if (!el) return;
    const l = getInkLedger();
    el.querySelector<HTMLElement>('[data-testid="ink-cold-pixels"]')!.textContent = String(l.coldOpenSourcePixels);
    el.querySelector<HTMLElement>('[data-testid="ink-continuous-pixels"]')!.textContent = String(l.continuousSourcePixels);
    el.querySelector<HTMLElement>('[data-testid="ink-source-pixels"]')!.textContent =
      `${l.totalSourcePixels}（取图 ${l.sourceReadCount} 次）`;
    el.querySelector<HTMLElement>('[data-testid="ink-paper-retained"]')!.textContent = String(l.paperToneRetained);
    el.querySelector<HTMLElement>('[data-testid="ink-frames"]')!.textContent = String(l.previewFrames);
  }, []);

  const paintEnhanced = useCallback(() => {
    const canvas = enhancedRef.current;
    const grayNow = grayRef.current;
    const row = measurementsRef.current;
    if (!canvas || !grayNow || row.length === 0) return;
    const ctx = canvas.getContext('2d')!;
    const opt = optionRef.current;
    const factor = contrastRef.current / 100;
    const current = row[opt];
    const target = enhancedImageRef.current!;
    const lut = buildEnhanceLut(current.referenceMedian, factor);

    if (lut) {
      for (let i = 0, j = 0; i < ROW_PIXELS; i += 1, j += 4) {
        const g = lut[grayNow[i]];
        target.data[j] = g;
        target.data[j + 1] = g;
        target.data[j + 2] = g;
        target.data[j + 3] = 255;
      }
    } else {
      // 参考缺失：右半只能给原图，不做任何纸色推断。
      for (let i = 0, j = 0; i < ROW_PIXELS; i += 1, j += 4) {
        const g = grayNow[i];
        target.data[j] = g;
        target.data[j + 1] = g;
        target.data[j + 2] = g;
        target.data[j + 3] = 255;
      }
    }
    // 只 putImageData：标注走 SVG 叠加层，画布像素缓冲与原图逐像素一致。
    ctx.putImageData(target, 0, 0);
    incrementPreviewFrames();
    writeLedger();
  }, [writeLedger]);

  const scheduleEnhanced = useCallback(() => {
    if (rafRef.current !== null) return; // 同一帧内的连续滑条事件合并为一次重绘
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      paintEnhanced();
    });
  }, [paintEnhanced]);

  const paintOriginal = useCallback(() => {
    const left = originalRef.current;
    if (left && originalImageRef.current) {
      left.getContext('2d')!.putImageData(originalImageRef.current, 0, 0);
    }
  }, []);

  // 纸面/题行变化：左半重画原图，右半按当前圈与对比度重画，并同步台账显示。
  useEffect(() => {
    paintOriginal();
    scheduleEnhanced();
    writeLedger();
  }, [gray, paintOriginal, scheduleEnhanced, writeLedger]);

  // 换圈：右半 LUT 按本圈纸色重画（左半原图不动，标注由 SVG 叠加层跟随）。
  useEffect(() => {
    scheduleEnhanced();
  }, [option, scheduleEnhanced]);

  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const current = measurements[option];

  function handleSlider(e: React.ChangeEvent<HTMLInputElement>): void {
    contrastRef.current = Number(e.target.value); // 仅改显示，不进 React 状态
    if (levelValueRef.current) levelValueRef.current.textContent = `${contrastRef.current}%`;
    scheduleEnhanced();
  }

  function selectCircle(next: number): void {
    onNavigate({ option: next });
  }

  function stepCircle(delta: number): void {
    const global = (question - 1) * 4 + option + delta;
    const clamped = Math.min(63, Math.max(0, global));
    const q = Math.floor(clamped / 4) + 1;
    const opt = clamped % 4;
    if (q !== question) onNavigate({ question: q, option: opt });
    else onNavigate({ option: opt });
  }

  const otherRevision = revisionsOf(card).find((r) => r.id !== revision);

  function handleSave(): void {
    if (!current || current.referenceMissing || current.score === null || current.referenceMedian === null) return;
    const { score, referenceMedian } = current;
    const next = upsertInkEvidence(evidence, {
      card,
      revision,
      question,
      option,
      circleLabel: `${question}-${OPTION_LABELS[option]}`,
      paperVersion: `${card} 卡 · ${revision}`,
      referenceMedian,
      darkestQuarterMean: current.darkestQuarterMean,
      score,
    });
    setEvidence(next);
    saveInkEvidence(next);
  }

  return (
    <section className="panel ink-panel" id="ink-panel" data-ink-ready={targetKey} aria-label="浅涂检查">
      <div className="ink-head">
        <h2>浅涂检查（左：原图　右：按本圈参考纸色加亮）</h2>
        <span className="ink-target">
          {card} 卡 · {revision} · 第 {question} 题 · 圈 {OPTION_LABELS[option]}
        </span>
      </div>

      <div className="ink-controls">
        <span className="ink-circle-group" role="group" aria-label="选择涂圈">
          <button type="button" id="ink-prev" onClick={() => stepCircle(-1)}>
            上一圈
          </button>
          {OPTION_LABELS.map((label, i) => (
            <button
              type="button"
              key={label}
              id={`ink-circle-${i}`}
              data-circle={i}
              className={i === option ? 'ink-circle-active' : ''}
              onClick={() => selectCircle(i)}
            >
              {label}
              <em className="ink-mini-score">
                {measurements[i]?.referenceMissing || measurements[i]?.score === null
                  ? '无参考'
                  : measurements[i].score.toFixed(1)}
              </em>
            </button>
          ))}
          <button type="button" id="ink-next" onClick={() => stepCircle(1)}>
            下一圈
          </button>
        </span>
        <button
          type="button"
          id="ink-revision"
          disabled={!otherRevision}
          title={otherRevision ? `切到同号的 ${otherRevision.label}` : '乙卡只有 r1，没有另一版'}
          onClick={() => otherRevision && onNavigate({ revision: otherRevision.id })}
        >
          切到同号另一版
        </button>
        <label className="ink-slider-label">
          显示对比度
          <input
            id="ink-level"
            type="range"
            min={SLIDER_MIN}
            max={SLIDER_MAX}
            defaultValue={SLIDER_DEFAULT}
            disabled={current?.referenceMissing ?? false}
            onChange={handleSlider}
          />
          <span id="ink-level-value" ref={levelValueRef} data-testid="ink-level-value">
            {SLIDER_DEFAULT}%
          </span>
        </label>
      </div>

      <div className="ink-metrics" id="ink-status" aria-live="polite">
        {current?.referenceMissing ? (
          <span className="ink-warn" data-testid="ink-missing">
            本圈参考纸面不足：只可对照原图查看，不生成深浅指标，也不得借用其他位置的旧纸色。
          </span>
        ) : (
          <>
            <span>
              深浅指标{' '}
              <b id="ink-score" data-testid="ink-score">
                {(current?.score ?? 0).toFixed(2)}
              </b>
            </span>
            <span>
              参考区中位灰度{' '}
              <b id="ink-reference" data-testid="ink-reference">
                {current?.referenceMedian?.toFixed(1)}
              </b>
            </span>
            <span>
              有效区最暗 1/4 均值{' '}
              <b id="ink-darkest" data-testid="ink-darkest">
                {current?.darkestQuarterMean.toFixed(2)}
              </b>
            </span>
            <span className="ink-muted">
              有效区 {current?.validCount} 像素 · 指标只由原图量出，滑条不改指标
            </span>
          </>
        )}
      </div>

      <div className="ink-canvas-row">
        <figure className="ink-canvas-box">
          <figcaption>原图（不回写、不改写）</figcaption>
          <div className="ink-stage">
            <canvas ref={originalRef} id="ink-original" width={SHEET_WIDTH} height={QUESTION_ROW} />
            <OutlineOverlay option={option} missing={current?.referenceMissing ?? false} />
          </div>
        </figure>
        <figure className="ink-canvas-box">
          <figcaption>
            加亮预览{current?.referenceMissing ? '（参考缺失，显示原图）' : `（参考纸色 ${current?.referenceMedian?.toFixed(0)}）`}
          </figcaption>
          <div className="ink-stage">
            <canvas ref={enhancedRef} id="ink-enhanced" width={SHEET_WIDTH} height={QUESTION_ROW} />
            <OutlineOverlay option={option} missing={current?.referenceMissing ?? false} />
          </div>
        </figure>
      </div>

      <div className="ink-actions">
        <button
          type="button"
          id="ink-save"
          disabled={!current || current.referenceMissing || current.score === null}
          onClick={handleSave}
        >
          保存浅涂证据
        </button>
        <span className="ink-legend-note">
          绿圈=有效区，橙虚线框=邻近参考区；证据记录圈号、纸质版本与当下指标，不记录显示对比度。
        </span>
      </div>

      <div className="ink-ledger" ref={ledgerRef} data-testid="ink-ledger">
        <span>
          冷开重读源像素 <b data-testid="ink-cold-pixels">0</b>
        </span>
        <span>
          连续操作重读源像素 <b data-testid="ink-continuous-pixels">0</b>
        </span>
        <span>
          累计源像素 <b data-testid="ink-source-pixels">0</b>
        </span>
        <span>
          浏览器保留纸色测量 <b data-testid="ink-paper-retained">0</b> 个
        </span>
        <span>
          加亮刷新 <b data-testid="ink-frames">0</b> 帧
        </span>
      </div>

      <div className="ink-evidence">
        <h3>浅涂证据</h3>
        {evidence.length === 0 ? (
          <p className="empty">尚无浅涂证据</p>
        ) : (
          <ul id="ink-evidence-list">
            {evidence
              .slice()
              .reverse()
              .map((e) => (
                <li key={`${e.card}-${e.revision}-q${e.question}-${e.option}`}>
                  <button
                    type="button"
                    onClick={() =>
                      onNavigate({
                        card: e.card as CardId,
                        revision: e.revision as RevisionId,
                        question: e.question,
                        option: e.option,
                      })
                    }
                  >
                    {e.paperVersion} · 圈 {e.circleLabel} · 指标 {e.score.toFixed(2)}（参考 {e.referenceMedian.toFixed(0)} /
                    最暗四分一 {e.darkestQuarterMean.toFixed(1)}）
                  </button>
                </li>
              ))}
          </ul>
        )}
      </div>
    </section>
  );
}
