// 浅涂检查计量台账。
//
// 两类必须可核对的口径（题目要求记录首开与连续操作中的数值）：
// 1. 重新读取的源像素数：只有从扫描带位图 getImageData 到内存才算一次源像素读取；
//    对比度滑条移动、命中缓存的重复测量一律不重读源像素，记 0。
// 2. 浏览器保留的纸色测量数：每个圈（卡号/修订/题号/位号）量出的参考纸色测量对象
//    常驻内存 Map，滑条调节不会新增或丢弃测量。
//
// 台账同时挂到 window.__INK_LEDGER__，供 Playwright 验收直接读取。

export interface InkLedgerSnapshot {
  // 冷开（本页第一次量圈）读取的源像素数
  coldOpenSourcePixels: number;
  // 冷开之后连续操作（换圈、换题、换版触发的重新取图）读取的源像素数
  continuousSourcePixels: number;
  // 累计源像素读取（= 上两项之和）
  totalSourcePixels: number;
  // 取图次数：冷开 1 次 + 后续每次重新 getImageData
  sourceReadCount: number;
  // 当前仍保留在内存里的纸色测量数
  paperToneRetained: number;
  // 累计产生过的纸色测量数（含被同一圈重新测量覆盖前的计数口径见 paperToneStores）
  paperToneTotal: number;
  // 加亮预览的实际绘制帧数（滑条节流后真实刷新次数）
  previewFrames: number;
  // 最近若干次加亮绘制的时间戳（ms），用于计算有效画面刷新间隔分位
  frameTimes: number[];
}

interface InkW {
  __INK_LEDGER__?: InkLedgerSnapshot;
}

const state = {
  coldOpenSourcePixels: 0,
  continuousSourcePixels: 0,
  sourceReadCount: 0,
  paperToneRetained: 0,
  paperToneTotal: 0,
  previewFrames: 0,
  coldOpened: false,
  frameTimes: [] as number[],
};

const MAX_FRAME_TIMES = 200;

function publish(): void {
  const snapshot: InkLedgerSnapshot = {
    coldOpenSourcePixels: state.coldOpenSourcePixels,
    continuousSourcePixels: state.continuousSourcePixels,
    totalSourcePixels: state.coldOpenSourcePixels + state.continuousSourcePixels,
    sourceReadCount: state.sourceReadCount,
    paperToneRetained: state.paperToneRetained,
    paperToneTotal: state.paperToneTotal,
    previewFrames: state.previewFrames,
    frameTimes: state.frameTimes.slice(-MAX_FRAME_TIMES),
  };
  if (typeof window !== 'undefined') {
    (window as unknown as InkW).__INK_LEDGER__ = snapshot;
  }
}

/** 记录一次从扫描带位图取像素：首次记冷开口径，其余记连续操作口径。 */
export function recordSourcePixelRead(pixelCount: number): void {
  if (!state.coldOpened) {
    state.coldOpenSourcePixels += pixelCount;
    state.coldOpened = true;
  } else {
    state.continuousSourcePixels += pixelCount;
  }
  state.sourceReadCount += 1;
  publish();
}

/** 纸色测量保留数由测量缓存实际大小回写（滑条移动不应改变它）。 */
export function setPaperToneRetained(count: number): void {
  state.paperToneRetained = count;
  publish();
}

export function incrementPaperToneTotal(): void {
  state.paperToneTotal += 1;
  publish();
}

export function incrementPreviewFrames(): void {
  state.previewFrames += 1;
  state.frameTimes.push(performance.now());
  if (state.frameTimes.length > MAX_FRAME_TIMES) state.frameTimes.splice(0, state.frameTimes.length - MAX_FRAME_TIMES);
  publish();
}

export function getInkLedger(): InkLedgerSnapshot {
  return {
    coldOpenSourcePixels: state.coldOpenSourcePixels,
    continuousSourcePixels: state.continuousSourcePixels,
    totalSourcePixels: state.coldOpenSourcePixels + state.continuousSourcePixels,
    sourceReadCount: state.sourceReadCount,
    paperToneRetained: state.paperToneRetained,
    paperToneTotal: state.paperToneTotal,
    previewFrames: state.previewFrames,
    frameTimes: state.frameTimes.slice(-MAX_FRAME_TIMES),
  };
}

/** 验收脚本每个用例前重置（模拟真正的冷开）。 */
export function resetInkLedger(): void {
  state.coldOpenSourcePixels = 0;
  state.continuousSourcePixels = 0;
  state.sourceReadCount = 0;
  state.paperToneRetained = 0;
  state.paperToneTotal = 0;
  state.previewFrames = 0;
  state.coldOpened = false;
  state.frameTimes = [];
  publish();
}

publish();
