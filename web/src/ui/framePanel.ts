import {
  MAX_ANIMATION_NAME_LENGTH,
  MAX_FPS,
  MAX_FRAMES,
  MIN_FPS,
  type Frame,
  type PixelDocument,
} from '../core/document';
import { ICONS } from './icons';

export interface FramePanelActions {
  select(id: number): void;
  rename(id: number, animation: string): void;
  add(): void;
  duplicate(): void;
  remove(id: number): void;
  move(id: number, delta: 1 | -1): void;
  togglePlay(): void;
  setFps(fps: number): void;
  setOnion(enabled: boolean): void;
}

export interface FramePanelState {
  playing: boolean;
  onion: boolean;
  /** 썸네일을 어디까지 다시 그릴지. 획 하나 뒤에는 현재 프레임만. */
  thumbs: 'all' | 'active' | 'none';
}

const THUMB_SIZE = 40;

/** 아래 왼쪽 "프레임" 패널: 프레임 목록, 추가·복제·순서·삭제, 재생, fps, 어니언 스킨. */
export class FramePanel {
  private readonly doc: PixelDocument;
  private readonly actions: FramePanelActions;
  private readonly list: HTMLOListElement;
  private readonly count: HTMLElement;
  private readonly note: HTMLElement;
  private readonly play: HTMLButtonElement;
  private readonly fps: HTMLInputElement;
  private readonly onion: HTMLInputElement;
  private readonly buttons: Record<'add' | 'duplicate' | 'left' | 'right' | 'remove', HTMLButtonElement>;
  /** 프레임별 칸 요소 (다시 그릴 때 재사용) */
  private readonly cells = new Map<number, { li: HTMLLIElement; button: HTMLButtonElement; thumb: HTMLCanvasElement; name: HTMLSpanElement }>();
  private editingId: number | null = null;

  constructor(root: HTMLElement, doc: PixelDocument, actions: FramePanelActions) {
    this.doc = doc;
    this.actions = actions;
    root.innerHTML = `
      <div class="panel-head">
        <h2 class="panel-title" id="frame-panel-title">프레임</h2>
        <span class="muted mono layer-count" data-frame-count></span>
        <span class="bar-spacer"></span>
        <button type="button" class="icon-btn" data-frame-action="add" aria-label="새 프레임" title="새 프레임 (현재 프레임 뒤에 빈 프레임)">${ICONS.plus}</button>
        <button type="button" class="icon-btn" data-frame-action="duplicate" aria-label="프레임 복제" title="프레임 복제 (현재 그림 그대로)">${ICONS.copy}</button>
        <button type="button" class="icon-btn" data-frame-action="left" aria-label="한 칸 앞으로" title="한 칸 앞으로">${ICONS.arrowLeft}</button>
        <button type="button" class="icon-btn" data-frame-action="right" aria-label="한 칸 뒤로" title="한 칸 뒤로">${ICONS.arrowRight}</button>
        <button type="button" class="icon-btn" data-frame-action="remove" aria-label="프레임 삭제" title="프레임 삭제">${ICONS.trash}</button>
      </div>
      <ol class="frame-strip" aria-labelledby="frame-panel-title" data-frame-list></ol>
      <div class="frame-controls">
        <button type="button" class="btn btn-small play-btn" data-frame-play></button>
        <label class="bar-label fps-field">fps
          <input type="number" class="num-input mono" min="${MIN_FPS}" max="${MAX_FPS}" step="1" data-fps aria-label="재생 속도 (초당 프레임 수)" />
        </label>
        <label class="check">
          <input type="checkbox" data-onion />
          어니언 스킨
        </label>
        <span class="bar-spacer"></span>
        <span class="muted" data-frame-note></span>
      </div>
    `;
    const q = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
    this.list = q('[data-frame-list]');
    this.count = q('[data-frame-count]');
    this.note = q('[data-frame-note]');
    this.play = q('[data-frame-play]');
    this.fps = q('[data-fps]');
    this.onion = q('[data-onion]');
    this.buttons = {
      add: q('[data-frame-action="add"]'),
      duplicate: q('[data-frame-action="duplicate"]'),
      left: q('[data-frame-action="left"]'),
      right: q('[data-frame-action="right"]'),
      remove: q('[data-frame-action="remove"]'),
    };
    this.buttons.add.addEventListener('click', () => actions.add());
    this.buttons.duplicate.addEventListener('click', () => actions.duplicate());
    this.buttons.left.addEventListener('click', () => actions.move(doc.activeFrame.id, -1));
    this.buttons.right.addEventListener('click', () => actions.move(doc.activeFrame.id, 1));
    this.buttons.remove.addEventListener('click', () => actions.remove(doc.activeFrame.id));
    this.play.addEventListener('click', () => actions.togglePlay());
    this.onion.addEventListener('change', () => actions.setOnion(this.onion.checked));
    this.fps.addEventListener('change', () => {
      const value = this.fps.valueAsNumber;
      if (Number.isFinite(value)) actions.setFps(Math.min(Math.max(Math.round(value), MIN_FPS), MAX_FPS));
      this.fps.value = String(doc.fps);
    });
  }

  render(state: FramePanelState): void {
    const doc = this.doc;
    const frames = doc.frames;
    const active = doc.activeFrame;
    const index = frames.indexOf(active);
    const { playing } = state;

    this.count.textContent = `${frames.length} / ${MAX_FRAMES}`;
    this.buttons.add.disabled = playing || !doc.canAddFrame;
    this.buttons.duplicate.disabled = playing || !doc.canAddFrame;
    this.buttons.remove.disabled = playing || !doc.canRemoveFrame;
    this.buttons.left.disabled = playing || index <= 0;
    this.buttons.right.disabled = playing || index >= frames.length - 1;

    this.play.innerHTML = playing ? `${ICONS.stop}<span>정지</span>` : `${ICONS.play}<span>재생</span>`;
    this.play.setAttribute('aria-pressed', String(playing));
    this.play.title = playing ? '정지 (Esc)' : `"${active.animation}" 애니메이션 반복 재생`;
    if (document.activeElement !== this.fps) this.fps.value = String(doc.fps);
    this.onion.checked = state.onion;
    const count = doc.animationFrames().length;
    this.note.textContent = `${active.animation} · ${count}프레임`;

    if (this.editingId !== null) return;

    // 지운 프레임의 칸은 버린다. 남은 칸은 다시 만들지 않고 고쳐 쓴다(두 번 클릭이 끊기지 않게).
    for (const id of [...this.cells.keys()]) if (!frames.some((f) => f.id === id)) this.cells.delete(id);
    const items = frames.map((frame) => this.cell(frame, frame === active, state.thumbs));
    const current = [...this.list.children];
    if (current.length !== items.length || items.some((li, i) => li !== current[i])) {
      const focused = document.activeElement instanceof HTMLElement && this.list.contains(document.activeElement) ? document.activeElement : null;
      this.list.replaceChildren(...items);
      focused?.focus();
    }
    this.list.querySelector<HTMLElement>('.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private cell(frame: Frame, active: boolean, thumbs: FramePanelState['thumbs']): HTMLLIElement {
    let cell = this.cells.get(frame.id);
    const fresh = !cell;
    if (!cell) {
      const li = document.createElement('li');
      li.dataset.frameId = String(frame.id);
      const thumb = document.createElement('canvas');
      thumb.className = 'frame-thumb';
      thumb.setAttribute('aria-hidden', 'true');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'frame-cell';
      const name = document.createElement('span');
      name.className = 'frame-name';
      button.append(thumb, name);
      button.addEventListener('click', () => this.actions.select(frame.id));
      button.addEventListener('dblclick', () => this.startRename(frame.id));
      button.addEventListener('keydown', (e) => {
        if (e.key === 'F2') {
          e.preventDefault();
          this.startRename(frame.id);
        }
      });
      li.append(button);
      cell = { li, button, thumb, name };
      this.cells.set(frame.id, cell);
    }

    const { li, button, thumb, name } = cell;
    const label = this.doc.frameLabel(frame);
    li.classList.toggle('is-active', active);
    button.title = `${label} (두 번 클릭하거나 F2를 눌러 애니메이션 이름 바꾸기)`;
    if (active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
    name.textContent = label;
    if (fresh || thumbs === 'all' || (thumbs === 'active' && active)) this.drawThumb(thumb, frame);
    return li;
  }

  /** 보이는 레이어를 겹친 그림을 칸에 맞게(비율 유지) 보여 준다. */
  private drawThumb(canvas: HTMLCanvasElement, frame: Frame): void {
    const image = this.doc.composite(frame.id);
    canvas.width = image.width;
    canvas.height = image.height;
    const fit = THUMB_SIZE / Math.max(image.width, image.height);
    const scale = fit >= 1 ? Math.floor(fit) : fit;
    canvas.style.width = `${image.width * scale}px`;
    canvas.style.height = `${image.height * scale}px`;
    canvas.getContext('2d')?.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
  }

  /** 작품을 열면 프레임 객체가 새로 만들어지므로 ID로 지금 프레임을 찾는다. */
  private startRename(id: number): void {
    const frame = this.doc.frames.find((f) => f.id === id);
    if (!frame) return;
    const cell = this.cells.get(frame.id);
    if (!cell || this.editingId !== null) return;
    const { li, button, thumb } = cell;
    this.editingId = frame.id;

    const box = document.createElement('div');
    box.className = 'frame-cell is-editing';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'frame-name-input';
    input.value = frame.animation;
    input.maxLength = MAX_ANIMATION_NAME_LENGTH;
    input.setAttribute('aria-label', '애니메이션 이름');
    box.append(thumb, input);
    li.replaceChildren(box);
    input.focus();
    input.select();

    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      this.editingId = null;
      // 썸네일을 버튼에 되돌리고 칸을 원래대로
      button.prepend(thumb);
      li.replaceChildren(button);
      if (commit) this.actions.rename(frame.id, input.value);
      else this.actions.select(frame.id);
      button.focus();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  }
}
