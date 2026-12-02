import type { Cel, DocState, PixelDocument } from './document';
import { applyEdit, type PixelEdit } from './edit';
import type { PixelImage } from './pixelImage';

export const DEFAULT_HISTORY_LIMIT = 200;

/** 한 그림에서 바뀐 픽셀들 */
export interface PixelChange {
  readonly image: PixelImage;
  readonly edit: PixelEdit;
}

/** 크기 변경 때 그림(Cel) 하나가 어떻게 바뀌었는지 */
export interface CelImageChange {
  readonly cel: Cel;
  readonly before: PixelImage;
  readonly after: PixelImage;
}

export interface ResizeRecord {
  readonly changes: readonly CelImageChange[];
  readonly before: { width: number; height: number };
  readonly after: { width: number; height: number };
}

/**
 * 실행 취소 한 단위.
 * - `pixels`: 바뀐 픽셀들(획, 채우기, 팔레트로 색 바꾸기는 여러 그림을 한 번에)
 * - `resize`: 모든 레이어 × 프레임의 그림을 새 크기의 그림으로 갈아 끼움
 * - `structure`: 레이어·프레임 추가·복제·삭제·순서 바꾸기
 */
type HistoryEntry =
  | { readonly kind: 'pixels'; readonly changes: readonly PixelChange[] }
  | { readonly kind: 'resize'; readonly record: ResizeRecord }
  | { readonly kind: 'structure'; readonly before: DocState; readonly after: DocState }
  /** 픽셀을 바꾸고 구성도 바꿈 (AI 레이어 확정: 아래 레이어에 합치고 AI 레이어를 지움) */
  | { readonly kind: 'merge'; readonly changes: readonly PixelChange[]; readonly before: DocState; readonly after: DocState };

/** 되돌리거나 다시 실행한 결과. `images`는 픽셀이 바뀐 그림들(구조 변경이면 비어 있음). */
export interface UndoResult {
  readonly images: readonly PixelImage[];
}

/**
 * 실행 취소·다시 실행 기록. 새 편집이 들어오면 다시 실행 기록은 지운다.
 * 기록은 그림·레이어·프레임 객체를 직접 가리킨다. 순서대로만 되돌리므로 각 기록이 가리키는 대상은 그 시점의 상태와 같다.
 */
export class History {
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];
  private readonly limit: number;

  constructor(limit = DEFAULT_HISTORY_LIMIT) {
    this.limit = limit;
  }

  /** 모두 비운다 (다른 작품을 열 때) */
  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** `image`에 이미 적용된 픽셀 편집을 기록한다. */
  pushPixels(image: PixelImage, edit: PixelEdit): void {
    this.push({ kind: 'pixels', changes: [{ image, edit }] });
  }

  /** 여러 그림의 픽셀 편집을 실행 취소 한 번으로 묶는다. 비어 있으면 기록하지 않는다. */
  pushPixelBatch(changes: readonly PixelChange[]): void {
    if (changes.length > 0) this.push({ kind: 'pixels', changes });
  }

  /** 이미 적용된 크기 변경을 기록한다. */
  pushResize(record: ResizeRecord): void {
    this.push({ kind: 'resize', record });
  }

  /** 이미 적용된 레이어·프레임 구성 변경을 기록한다. */
  pushStructure(before: DocState, after: DocState): void {
    this.push({ kind: 'structure', before, after });
  }

  /** 이미 적용된 픽셀 변경 + 구성 변경을 실행 취소 한 번으로 기록한다. */
  pushMerge(changes: readonly PixelChange[], before: DocState, after: DocState): void {
    this.push({ kind: 'merge', changes, before, after });
  }

  undo(doc: PixelDocument): UndoResult | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.redoStack.push(entry);
    return apply(doc, entry, 'undo');
  }

  redo(doc: PixelDocument): UndoResult | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.undoStack.push(entry);
    return apply(doc, entry, 'redo');
  }

  private push(entry: HistoryEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0;
  }
}

function apply(doc: PixelDocument, entry: HistoryEntry, direction: 'undo' | 'redo'): UndoResult {
  const undo = direction === 'undo';
  switch (entry.kind) {
    case 'pixels':
      for (const change of entry.changes) applyEdit(change.image, change.edit, direction);
      return { images: entry.changes.map((c) => c.image) };
    case 'resize': {
      const { changes, before, after } = entry.record;
      for (const change of changes) change.cel.image = undo ? change.before : change.after;
      const size = undo ? before : after;
      doc.setSize(size.width, size.height);
      return { images: [] };
    }
    case 'structure':
      doc.restore(undo ? entry.before : entry.after);
      return { images: [] };
    case 'merge':
      // 되돌릴 때는 구성을 먼저 되돌리고 픽셀을, 다시 할 때는 픽셀을 먼저.
      if (undo) doc.restore(entry.before);
      for (const change of entry.changes) applyEdit(change.image, change.edit, direction);
      if (!undo) doc.restore(entry.after);
      return { images: [] };
  }
}
