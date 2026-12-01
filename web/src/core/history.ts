import { applyEdit, type PixelEdit } from './edit';
import type { PixelImage } from './pixelImage';

export const DEFAULT_HISTORY_LIMIT = 200;

/** 실행 취소·다시 실행 기록. 새 편집이 들어오면 다시 실행 기록은 지운다. */
export class History {
  private readonly undoStack: PixelEdit[] = [];
  private readonly redoStack: PixelEdit[] = [];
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
    this.undoStack.push(edit);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  undo(image: PixelImage): boolean {
    const edit = this.undoStack.pop();
    if (!edit) return false;
    applyEdit(image, edit, 'undo');
    this.redoStack.push(edit);
    return true;
  }

  redo(image: PixelImage): boolean {
    const edit = this.redoStack.pop();
    if (!edit) return false;
    applyEdit(image, edit, 'redo');
    this.undoStack.push(edit);
    return true;
  }
}
