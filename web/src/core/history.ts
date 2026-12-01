import type { Layer, LayerState, PixelDocument } from './document';
import { applyEdit, type PixelEdit } from './edit';
import type { PixelImage } from './pixelImage';

export const DEFAULT_HISTORY_LIMIT = 200;

/** 한 그림에서 바뀐 픽셀들 */
export interface PixelChange {
  readonly image: PixelImage;
  readonly edit: PixelEdit;
}

/** 크기 변경 때 레이어 하나의 그림이 어떻게 바뀌었는지 */
export interface LayerImageChange {
  readonly layer: Layer;
  readonly before: PixelImage;
  readonly after: PixelImage;
}

/**
 * 실행 취소 한 단위.
 * - `pixels`: 바뀐 픽셀들(획, 채우기, 팔레트로 색 바꾸기는 여러 레이어를 한 번에)
 * - `resize`: 모든 레이어의 그림을 새 크기의 그림으로 갈아 끼움
 * - `layers`: 레이어 추가·삭제·순서 바꾸기
 */
type HistoryEntry =
  | { readonly kind: 'pixels'; readonly changes: readonly PixelChange[] }
  | { readonly kind: 'resize'; readonly changes: readonly LayerImageChange[] }
  | { readonly kind: 'layers'; readonly before: LayerState; readonly after: LayerState };

/**
 * 실행 취소·다시 실행 기록. 새 편집이 들어오면 다시 실행 기록은 지운다.
 * 기록은 그림·레이어 객체를 직접 가리킨다. 순서대로만 되돌리므로 각 기록이 가리키는 대상은 그 시점의 상태와 같다.
 */
export class History {
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];
  private readonly limit: number;

  constructor(limit = DEFAULT_HISTORY_LIMIT) {
    this.limit = limit;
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
  pushResize(changes: readonly LayerImageChange[]): void {
    this.push({ kind: 'resize', changes });
  }

  /** 이미 적용된 레이어 구성 변경을 기록한다. */
  pushLayers(before: LayerState, after: LayerState): void {
    this.push({ kind: 'layers', before, after });
  }

  undo(doc: PixelDocument): boolean {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    apply(doc, entry, 'undo');
    this.redoStack.push(entry);
    return true;
  }

  redo(doc: PixelDocument): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    apply(doc, entry, 'redo');
    this.undoStack.push(entry);
    return true;
  }

  private push(entry: HistoryEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0;
  }
}

function apply(doc: PixelDocument, entry: HistoryEntry, direction: 'undo' | 'redo'): void {
  const undo = direction === 'undo';
  switch (entry.kind) {
    case 'pixels':
      for (const change of entry.changes) applyEdit(change.image, change.edit, direction);
      break;
    case 'resize':
      for (const change of entry.changes) change.layer.image = undo ? change.before : change.after;
      break;
    case 'layers':
      doc.restore(undo ? entry.before : entry.after);
      break;
  }
}
