import type { Color } from '../core/color';
import {
  MAX_COLORS,
  MIN_COLORS,
  convertImage,
  fitSize,
  sizeForWidth,
  type DitherMode,
  type DownsampleMode,
  type Raster,
} from '../core/convert';
import type { PixelImage } from '../core/pixelImage';

/** 받을 이미지 파일의 최대 크기 */
export const MAX_IMAGE_FILE_BYTES = 40 * 1024 * 1024;
/** 축소 전에 브라우저로 먼저 줄여 둘 크기: 결과 한 칸에 원본 4×4 픽셀 */
const WORK_FACTOR = 4;
const PREVIEW_BOX = 260;

export interface ConvertContext {
  canvasWidth: number;
  canvasHeight: number;
  /** 프로필 팔레트 */
  palette: readonly Color[];
  paletteName: string;
  /** 팔레트 고정이면 팔레트로만 변환한다. */
  locked: boolean;
}

export interface ConvertDialogCallbacks {
  /** `새 레이어로 넣기` */
  insert(image: PixelImage, layerName: string): void;
  error(message: string): void;
}

interface Settings {
  mode: DownsampleMode;
  usePalette: boolean;
  maxColors: number;
  dither: DitherMode;
  boost: boolean;
  removeBackground: boolean;
}

/** 이미지 파일을 읽는다(SVG도 됨). 주소(object URL)는 창을 닫을 때 놓는다. */
async function loadImage(file: Blob): Promise<{ img: HTMLImageElement; url: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (img.naturalWidth < 1 || img.naturalHeight < 1) throw new Error('크기가 없는 이미지');
    return { img, url };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

/** 이미지를 `width × height`의 RGBA로. 크게 줄일 때는 절반씩 여러 번 줄여 계단 현상을 줄인다. */
function rasterize(img: HTMLImageElement, width: number, height: number): Raster {
  let source: CanvasImageSource = img;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;
  while (sw / 2 >= width * 2 && sh / 2 >= height * 2) {
    const half = document.createElement('canvas');
    half.width = Math.round(sw / 2);
    half.height = Math.round(sh / 2);
    const ctx = half.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, half.width, half.height);
    source = half;
    sw = half.width;
    sh = half.height;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  return { width, height, data };
}

const fileBaseName = (name: string) => name.replace(/\.[^.]+$/, '').trim();

/**
 * `이미지 가져오기`: 사진·이미지를 도트로 바꿔 새 레이어로 넣는다(2단계 단순 변환).
 * 모든 처리는 브라우저 안에서 하고, 원본 이미지는 어디에도 올리지 않는다.
 */
export class ConvertDialog {
  private readonly dialog: HTMLDialogElement;
  private readonly callbacks: ConvertDialogCallbacks;
  private context!: ConvertContext;
  private image: HTMLImageElement | null = null;
  private imageUrl = '';
  private name = '';
  private width = 1;
  private height = 1;
  /** 원본을 결과 크기에 맞게 줄여 둔 것 (크기가 같으면 다시 쓴다) */
  private raster: { key: string; raster: Raster } | null = null;
  private result: PixelImage | null = null;
  private frame = 0;
  private settings: Settings = {
    mode: 'sharp',
    usePalette: true,
    maxColors: 32,
    dither: 'none',
    boost: true,
    removeBackground: false,
  };

  constructor(host: HTMLElement, callbacks: ConvertDialogCallbacks) {
    this.callbacks = callbacks;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'dialog convert-dialog';
    this.dialog.setAttribute('aria-labelledby', 'convert-title');
    host.append(this.dialog);
    this.dialog.addEventListener('close', () => {
      if (this.imageUrl) URL.revokeObjectURL(this.imageUrl);
      this.imageUrl = '';
      this.image = null;
      this.raster = null;
      this.result = null;
    });
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  /** 파일을 읽어 창을 연다. 이미지가 아니면 안내만 한다. */
  async open(file: Blob, name: string, context: ConvertContext): Promise<void> {
    if (file.size > MAX_IMAGE_FILE_BYTES) {
      this.callbacks.error('이미지 파일이 너무 큽니다(40MB까지).');
      return;
    }
    let loaded: { img: HTMLImageElement; url: string };
    try {
      loaded = await loadImage(file);
    } catch {
      this.callbacks.error('이미지를 읽지 못했습니다. PNG·JPEG·WebP·GIF 파일인지 확인해 주세요.');
      return;
    }
    const img = loaded.img;
    if (this.imageUrl) URL.revokeObjectURL(this.imageUrl);
    this.imageUrl = loaded.url;
    this.context = context;
    this.image = img;
    this.name = fileBaseName(name) || '가져온 이미지';
    this.raster = null;
    // 팔레트가 비어 있으면 그림에서 색을 뽑는다. 고정이면 팔레트만.
    if (context.locked) this.settings.usePalette = true;
    if (context.palette.length === 0) this.settings.usePalette = false;
    // 캔버스보다 작은 이미지(도트 그림 등)는 원래 크기 그대로, 크면 캔버스에 맞춘다.
    const { naturalWidth: sw, naturalHeight: sh } = img;
    const fit = fitSize(sw, sh, context.canvasWidth, context.canvasHeight);
    const start = sw <= context.canvasWidth && sh <= context.canvasHeight ? { width: sw, height: sh } : fit;
    this.width = start.width;
    this.height = start.height;
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
    this.dialog.querySelector<HTMLElement>('[data-insert]')?.focus();
    this.update();
  }

  private get maxWidth(): number {
    const img = this.image!;
    return fitSize(img.naturalWidth, img.naturalHeight, this.context.canvasWidth, this.context.canvasHeight).width;
  }

  private render(): void {
    const img = this.image!;
    const ctx = this.context;
    const s = this.settings;
    const paletteCount = ctx.palette.length;
    const colorMax = s.usePalette ? Math.max(MIN_COLORS, Math.min(MAX_COLORS, paletteCount)) : MAX_COLORS;
    s.maxColors = Math.min(Math.max(s.maxColors, MIN_COLORS), colorMax);
    const radio = (name: string, value: string, checked: boolean, label: string, disabled = false, title = '') =>
      `<label class="choice" ${title ? `title="${title}"` : ''}><input type="radio" name="${name}" value="${value}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} /> ${label}</label>`;
    this.dialog.innerHTML = `
      <form method="dialog" class="dialog-body" novalidate>
        <header class="dialog-head">
          <h2 id="convert-title">이미지를 도트로 가져오기</h2>
          <p class="muted">원본 ${img.naturalWidth} × ${img.naturalHeight} → 캔버스 ${ctx.canvasWidth} × ${ctx.canvasHeight}. 사진은 이 브라우저 안에서만 처리하고 어디에도 올리지 않습니다. 결과는 현재 프레임의 새 레이어로 들어옵니다.</p>
        </header>
        <div class="dialog-panel convert-panel">
          <div class="convert-previews">
            <figure>
              <div class="convert-box"><img alt="원본" data-original /></div>
              <figcaption class="muted">원본</figcaption>
            </figure>
            <figure>
              <div class="convert-box checker"><canvas data-result aria-label="변환 결과 미리보기"></canvas></div>
              <figcaption class="muted mono" data-result-info aria-live="polite"></figcaption>
            </figure>
          </div>
          <div class="convert-options">
            <label class="field">
              <span class="field-label">크기 <span class="mono" data-size-label></span></span>
              <input type="range" min="1" max="${this.maxWidth}" step="1" value="${this.width}" data-size />
            </label>
            <fieldset class="choice-group inline">
              <legend class="field-label">줄이는 방식</legend>
              ${radio('convert-mode', 'sharp', s.mode === 'sharp', '선명하게', false, '칸마다 가장 많이 차지한 색 (윤곽 우선). 도트 느낌이 강하다')}
              ${radio('convert-mode', 'smooth', s.mode === 'smooth', '부드럽게', false, '칸의 평균색. 사진의 명암이 부드럽게 남는다')}
            </fieldset>
            <fieldset class="choice-group inline">
              <legend class="field-label">색</legend>
              ${radio('convert-colors', 'palette', s.usePalette, `프로필 팔레트 "${escapeHtml(ctx.paletteName)}" (${paletteCount}색)`, paletteCount === 0)}
              ${radio('convert-colors', 'free', !s.usePalette, '그림에서 뽑기', ctx.locked, ctx.locked ? '팔레트 고정 중이라 프로필 팔레트로만 변환합니다' : '')}
            </fieldset>
            <label class="field">
              <span class="field-label">최대 색 수 <span class="mono" data-colors-label></span></span>
              <input type="range" min="${MIN_COLORS}" max="${colorMax}" step="1" value="${s.maxColors}" data-colors />
            </label>
            <div class="field-row">
              <label class="field">
                <span class="field-label">디더링</span>
                <select class="text-input" data-dither>
                  <option value="none" ${s.dither === 'none' ? 'selected' : ''}>없음</option>
                  <option value="ordered" ${s.dither === 'ordered' ? 'selected' : ''}>격자 (규칙)</option>
                  <option value="diffusion" ${s.dither === 'diffusion' ? 'selected' : ''}>오차 확산</option>
                </select>
              </label>
            </div>
            <label class="check"><input type="checkbox" data-boost ${s.boost ? 'checked' : ''} /> 채도·대비 조금 높이기</label>
            <label class="check"><input type="checkbox" data-background ${s.removeBackground ? 'checked' : ''} /> 배경 지우기 (테두리에 닿은 같은 색 영역을 투명하게)</label>
          </div>
        </div>
        <footer class="dialog-foot">
          <button type="button" class="btn" data-cancel>취소</button>
          <button type="submit" class="btn btn-primary" data-insert>새 레이어로 넣기</button>
        </footer>
      </form>
    `;
    const q = <T extends Element>(sel: string) => this.dialog.querySelector<T>(sel)!;
    q<HTMLImageElement>('[data-original]').src = img.src;

    q<HTMLInputElement>('[data-size]').addEventListener('input', (e) => {
      const size = sizeForWidth(img.naturalWidth, img.naturalHeight, Number((e.target as HTMLInputElement).value), ctx.canvasHeight);
      this.width = size.width;
      this.height = size.height;
      this.update();
    });
    for (const input of this.dialog.querySelectorAll<HTMLInputElement>('input[name="convert-mode"]')) {
      input.addEventListener('change', () => {
        s.mode = input.value as DownsampleMode;
        this.update();
      });
    }
    for (const input of this.dialog.querySelectorAll<HTMLInputElement>('input[name="convert-colors"]')) {
      input.addEventListener('change', () => {
        s.usePalette = input.value === 'palette';
        this.render(); // 색 수 범위가 바뀐다
        this.update();
      });
    }
    q<HTMLInputElement>('[data-colors]').addEventListener('input', (e) => {
      s.maxColors = Number((e.target as HTMLInputElement).value);
      this.update();
    });
    q<HTMLSelectElement>('[data-dither]').addEventListener('change', (e) => {
      s.dither = (e.target as HTMLSelectElement).value as DitherMode;
      this.update();
    });
    q<HTMLInputElement>('[data-boost]').addEventListener('change', (e) => {
      s.boost = (e.target as HTMLInputElement).checked;
      this.update();
    });
    q<HTMLInputElement>('[data-background]').addEventListener('change', (e) => {
      s.removeBackground = (e.target as HTMLInputElement).checked;
      this.update();
    });
    q('[data-cancel]').addEventListener('click', () => this.dialog.close());
    q<HTMLFormElement>('form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!this.result) return;
      const result = this.result;
      this.dialog.close();
      this.callbacks.insert(result, this.name);
    });
  }

  /** 옵션이 바뀌면 다음 화면 그리기 때 한 번만 다시 변환한다. */
  private update(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.convert());
  }

  private convert(): void {
    const img = this.image;
    if (!img || !this.dialog.open) return;
    const { width, height, settings: s, context: ctx } = this;
    const q = <T extends Element>(sel: string) => this.dialog.querySelector<T>(sel)!;
    q('[data-size-label]').textContent = `${width} × ${height}`;
    q('[data-colors-label]').textContent = `${s.maxColors}색`;

    const started = performance.now();
    // 결과보다 크면 결과 한 칸에 원본 4×4 정도가 되게 브라우저로 먼저 줄인다.
    const ww = Math.min(img.naturalWidth, width * WORK_FACTOR);
    const wh = Math.min(img.naturalHeight, height * WORK_FACTOR);
    const key = `${ww}x${wh}`;
    if (this.raster?.key !== key) this.raster = { key, raster: rasterize(img, ww, wh) };
    const result = convertImage(this.raster.raster, {
      width,
      height,
      mode: s.mode,
      boost: s.boost,
      removeBackground: s.removeBackground,
      palette: s.usePalette ? ctx.palette : null,
      maxColors: s.maxColors,
      dither: s.dither,
    });
    this.result = result;
    const elapsed = Math.round(performance.now() - started);

    const canvas = q<HTMLCanvasElement>('[data-result]');
    const zoom = Math.max(1, Math.floor(PREVIEW_BOX / Math.max(width, height)));
    canvas.width = width;
    canvas.height = height;
    canvas.style.width = `${width * zoom}px`;
    canvas.style.height = `${height * zoom}px`;
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(result.data), width, height), 0, 0);

    const used = new Set<number>();
    for (let i = 0; i < width * height; i++) {
      const c = result.getAt(i);
      if (c >>> 24 !== 0) used.add(c);
    }
    q('[data-result-info]').textContent = `결과 ${width} × ${height} · ${used.size}색 · ${elapsed}ms`;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
