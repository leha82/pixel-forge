import { MAX_LAYERS, MAX_LAYER_NAME_LENGTH, type Layer, type PixelDocument } from '../core/document';
import { ICONS } from './icons';

export interface LayerPanelActions {
  select(id: number): void;
  setVisible(id: number, visible: boolean): void;
  rename(id: number, name: string): void;
  add(): void;
  remove(id: number): void;
  move(id: number, delta: 1 | -1): void;
}

const THUMB_SIZE = 28;

/** 아래 오른쪽 "레이어" 패널. 맨 위 레이어가 목록 맨 위에 온다. */
export class LayerPanel {
  private readonly doc: PixelDocument;
  private readonly actions: LayerPanelActions;
  private readonly list: HTMLUListElement;
  private readonly count: HTMLElement;
  private readonly buttons: Record<'add' | 'up' | 'down' | 'remove', HTMLButtonElement>;
  /** 이름을 고치는 중인 레이어. 그동안 목록을 다시 그리지 않는다. */
  private editingId: number | null = null;

  constructor(root: HTMLElement, doc: PixelDocument, actions: LayerPanelActions) {
    this.doc = doc;
    this.actions = actions;
    root.innerHTML = `
      <div class="panel-head">
        <h2 class="panel-title" id="layer-panel-title">레이어</h2>
        <span class="muted mono layer-count" data-layer-count></span>
        <span class="bar-spacer"></span>
        <button type="button" class="icon-btn" data-layer-action="add" aria-label="새 레이어" title="새 레이어">${ICONS.plus}</button>
        <button type="button" class="icon-btn" data-layer-action="up" aria-label="한 칸 위로" title="한 칸 위로">${ICONS.arrowUp}</button>
        <button type="button" class="icon-btn" data-layer-action="down" aria-label="한 칸 아래로" title="한 칸 아래로">${ICONS.arrowDown}</button>
        <button type="button" class="icon-btn" data-layer-action="remove" aria-label="레이어 삭제" title="레이어 삭제">${ICONS.trash}</button>
      </div>
      <ul class="layer-list" aria-labelledby="layer-panel-title" data-layer-list></ul>
    `;
    const q = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
    this.list = q('[data-layer-list]');
    this.count = q('[data-layer-count]');
    this.buttons = {
      add: q('[data-layer-action="add"]'),
      up: q('[data-layer-action="up"]'),
      down: q('[data-layer-action="down"]'),
      remove: q('[data-layer-action="remove"]'),
    };
    this.buttons.add.addEventListener('click', () => actions.add());
    this.buttons.up.addEventListener('click', () => actions.move(doc.activeLayer.id, 1));
    this.buttons.down.addEventListener('click', () => actions.move(doc.activeLayer.id, -1));
    this.buttons.remove.addEventListener('click', () => actions.remove(doc.activeLayer.id));
  }

  render(): void {
    if (this.editingId !== null) return;
    const layers = this.doc.layers;
    const active = this.doc.activeLayer;
    const index = layers.indexOf(active);

    this.count.textContent = `${layers.length} / ${MAX_LAYERS}`;
    this.buttons.add.disabled = !this.doc.canAddLayer;
    this.buttons.remove.disabled = !this.doc.canRemoveLayer;
    this.buttons.up.disabled = index >= layers.length - 1;
    this.buttons.down.disabled = index <= 0;

    const focusedId = this.list.contains(document.activeElement)
      ? Number((document.activeElement as HTMLElement).closest<HTMLElement>('[data-layer-id]')?.dataset.layerId)
      : null;

    this.list.replaceChildren(...[...layers].reverse().map((layer) => this.row(layer, layer === active)));

    // 다시 그린 뒤에도 키보드 초점을 같은 레이어에 둔다.
    if (focusedId !== null) {
      this.list.querySelector<HTMLElement>(`[data-layer-id="${focusedId}"] .layer-name`)?.focus();
    }
  }

  private row(layer: Layer, active: boolean): HTMLLIElement {
    const li = document.createElement('li');
    li.className = 'layer-row';
    li.dataset.layerId = String(layer.id);
    if (active) li.classList.add('is-active');
    if (!layer.visible) li.classList.add('is-hidden');

    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'icon-btn layer-eye';
    eye.setAttribute('aria-pressed', String(layer.visible));
    eye.setAttribute('aria-label', `${layer.name} 보이기`);
    eye.title = layer.visible ? '숨기기' : '보이기';
    eye.innerHTML = layer.visible ? ICONS.eye : ICONS.eyeOff;
    eye.addEventListener('click', () => this.actions.setVisible(layer.id, !layer.visible));

    const thumb = document.createElement('canvas');
    thumb.className = 'layer-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    this.drawThumb(thumb, layer);

    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'layer-name';
    name.textContent = layer.name;
    name.title = '두 번 클릭하거나 F2를 눌러 이름 바꾸기';
    if (active) name.setAttribute('aria-current', 'true');
    name.addEventListener('click', () => this.actions.select(layer.id));
    name.addEventListener('dblclick', () => this.startRename(li, layer));
    name.addEventListener('keydown', (e) => {
      if (e.key === 'F2') {
        e.preventDefault();
        this.startRename(li, layer);
      }
    });

    li.append(eye, thumb, name);
    return li;
  }

  /** 레이어 그림을 가로세로 비율을 지켜 칸에 맞게 보여 준다(키울 때는 정수 배율). */
  private drawThumb(canvas: HTMLCanvasElement, layer: Layer): void {
    const { width, height } = layer.image;
    canvas.width = width;
    canvas.height = height;
    const fit = THUMB_SIZE / Math.max(width, height);
    const scale = fit >= 1 ? Math.floor(fit) : fit;
    canvas.style.width = `${width * scale}px`;
    canvas.style.height = `${height * scale}px`;
    canvas.getContext('2d')?.putImageData(new ImageData(layer.image.data, width, height), 0, 0);
  }

  private startRename(li: HTMLLIElement, layer: Layer): void {
    const nameButton = li.querySelector<HTMLButtonElement>('.layer-name');
    if (!nameButton) return;
    this.editingId = layer.id;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'layer-name-input';
    input.value = layer.name;
    input.maxLength = MAX_LAYER_NAME_LENGTH;
    input.setAttribute('aria-label', '레이어 이름');
    nameButton.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      this.editingId = null;
      if (commit) this.actions.rename(layer.id, input.value);
      this.render();
      this.list.querySelector<HTMLElement>(`[data-layer-id="${layer.id}"] .layer-name`)?.focus();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  }
}
