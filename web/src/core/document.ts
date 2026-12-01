import { TRANSPARENT, alphaOf, type Color } from './color';
import { PixelImage } from './pixelImage';

export const MAX_LAYERS = 32;
export const MAX_LAYER_NAME_LENGTH = 40;

/**
 * 레이어 하나. 이름·보이기는 바로 바꾸고 실행 취소 기록에 넣지 않는다.
 * `image`는 크기를 바꿀 때 새 그림으로 갈아 끼운다.
 */
export interface Layer {
  readonly id: number;
  name: string;
  visible: boolean;
  image: PixelImage;
}

/** 레이어 순서와 현재 레이어. 추가·삭제·순서 바꾸기를 되돌릴 때 이 상태로 돌아간다. */
export interface LayerState {
  /** 아래에서 위 순서. 마지막 레이어가 맨 위에 그려진다. */
  readonly layers: readonly Layer[];
  readonly activeId: number;
}

/** 여러 레이어로 이루어진 그림 한 장. */
export class PixelDocument {
  private state: LayerState;
  private nextId = 1;

  constructor(width: number, height: number) {
    const first = this.createLayer(width, height, []);
    this.state = { layers: [first], activeId: first.id };
  }

  get width(): number {
    return this.bottom.image.width;
  }

  get height(): number {
    return this.bottom.image.height;
  }

  /** 아래에서 위 순서 */
  get layers(): readonly Layer[] {
    return this.state.layers;
  }

  get activeLayer(): Layer {
    return this.state.layers.find((l) => l.id === this.state.activeId) ?? this.bottom;
  }

  get canAddLayer(): boolean {
    return this.state.layers.length < MAX_LAYERS;
  }

  get canRemoveLayer(): boolean {
    return this.state.layers.length > 1;
  }

  /** 보이는 레이어의 그림 (아래에서 위 순서) */
  visibleImages(): PixelImage[] {
    return this.state.layers.filter((l) => l.visible).map((l) => l.image);
  }

  snapshot(): LayerState {
    return this.state;
  }

  restore(state: LayerState): void {
    this.state = state;
  }

  setActive(id: number): boolean {
    if (id === this.state.activeId || !this.state.layers.some((l) => l.id === id)) return false;
    this.state = { ...this.state, activeId: id };
    return true;
  }

  /** 현재 레이어 바로 위에 빈 레이어를 넣고 현재 레이어로 만든다. 상한이면 null. */
  addLayer(): Layer | null {
    if (!this.canAddLayer) return null;
    const layer = this.createLayer(this.width, this.height, this.state.layers);
    const layers = [...this.state.layers];
    layers.splice(this.indexOf(this.state.activeId) + 1, 0, layer);
    this.state = { layers, activeId: layer.id };
    return layer;
  }

  /** 레이어를 지우고, 바로 아래(없으면 위) 레이어를 현재 레이어로 만든다. 마지막 하나는 지우지 않는다. */
  removeLayer(id: number): boolean {
    const index = this.indexOf(id);
    if (index < 0 || !this.canRemoveLayer) return false;
    const layers = this.state.layers.filter((l) => l.id !== id);
    const activeId =
      this.state.activeId === id ? layers[Math.max(0, index - 1)]!.id : this.state.activeId;
    this.state = { layers, activeId };
    return true;
  }

  /** `delta`가 +1이면 한 칸 위로, -1이면 한 칸 아래로. 더 갈 곳이 없으면 false. */
  moveLayer(id: number, delta: 1 | -1): boolean {
    const index = this.indexOf(id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= this.state.layers.length) return false;
    const layers = [...this.state.layers];
    [layers[index], layers[target]] = [layers[target]!, layers[index]!];
    this.state = { ...this.state, layers };
    return true;
  }

  /** 앞뒤 공백을 지우고 40자로 자른다. 비어 있으면 바꾸지 않는다. */
  renameLayer(id: number, name: string): boolean {
    const layer = this.state.layers.find((l) => l.id === id);
    const trimmed = name.trim().slice(0, MAX_LAYER_NAME_LENGTH);
    if (!layer || trimmed === '' || trimmed === layer.name) return false;
    layer.name = trimmed;
    return true;
  }

  setVisible(id: number, visible: boolean): boolean {
    const layer = this.state.layers.find((l) => l.id === id);
    if (!layer || layer.visible === visible) return false;
    layer.visible = visible;
    return true;
  }

  /** 화면에 보이는 그대로의 색(보이는 레이어를 모두 겹친 색). */
  colorAt(x: number, y: number): Color {
    let color = TRANSPARENT;
    for (const layer of this.state.layers) {
      if (layer.visible) color = blendOver(color, layer.image.get(x, y));
    }
    return color;
  }

  private get bottom(): Layer {
    return this.state.layers[0]!;
  }

  private indexOf(id: number): number {
    return this.state.layers.findIndex((l) => l.id === id);
  }

  /** 이름은 지금 쓰이지 않는 가장 작은 번호로 짓는다(지웠다가 되돌려도 번호가 크게 벌어지지 않게). */
  private createLayer(width: number, height: number, existing: readonly Layer[]): Layer {
    const names = new Set(existing.map((l) => l.name));
    let n = 1;
    while (names.has(`레이어 ${n}`)) n++;
    return { id: this.nextId++, name: `레이어 ${n}`, visible: true, image: new PixelImage(width, height) };
  }
}

/** `top`을 `bottom` 위에 겹친 색 (일반 알파 합성). */
export function blendOver(bottom: Color, top: Color): Color {
  const ta = alphaOf(top);
  if (ta === 255) return top;
  if (ta === 0) return bottom;
  const ba = alphaOf(bottom);
  if (ba === 0) return top;

  const a = ta + (ba * (255 - ta)) / 255;
  const channel = (shift: number) => {
    const t = (top >>> shift) & 255;
    const b = (bottom >>> shift) & 255;
    return Math.round((t * ta + (b * ba * (255 - ta)) / 255) / a);
  };
  return ((Math.round(a) << 24) | (channel(16) << 16) | (channel(8) << 8) | channel(0)) >>> 0;
}
