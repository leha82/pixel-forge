import { applyEdit, type PixelEdit } from './edit';
import type { PixelImage } from './pixelImage';

export const DEFAULT_HISTORY_LIMIT = 200;

/**
 * 실행 취소 한 단위.
 * - `pixels`: 같은 그림 안에서 바뀐 픽셀들(획, 채우기)
 * - `resize`: 크기 변경. 바꾸기 전·후 그림을 통째로 기억하고, 되돌리면 그림 자체를 바꿔 끼운다.
 */
type HistoryEntry =
  | { readonly kind: 'pixels'; readonly edit: PixelEdit }
  | { readonly kind: 'resize'; readonly before: PixelImage; readonly after: PixelImage };

/** 실행 취소·다시 실행 기록. 새 편집이 들어오면 다시 실행 기록은 지운다. */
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

  push(edit: PixelEdit): void {
    this.pushEntry({ kind: 'pixels', edit });
  }

  /** `before`는 크기를 바꾸기 전 그림, `after`는 새로 만든 그림. 이후 편집은 `after`에 한다. */
  pushResize(before: PixelImage, after: PixelImage): void {
    this.pushEntry({ kind: 'resize', before, after });
  }

  /** 되돌린 뒤 편집할 그림을 돌려준다(크기 변경을 되돌리면 이전 그림). 기록이 없으면 null. */
  undo(image: PixelImage): PixelImage | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.redoStack.push(entry);
    if (entry.kind === 'resize') return entry.before;
    applyEdit(image, entry.edit, 'undo');
    return image;
  }

  /** 다시 실행한 뒤 편집할 그림을 돌려준다. 기록이 없으면 null. */
  redo(image: PixelImage): PixelImage | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.undoStack.push(entry);
    if (entry.kind === 'resize') return entry.after;
    applyEdit(image, entry.edit, 'redo');
    return image;
  }

  private pushEntry(entry: HistoryEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0;
  }
}
