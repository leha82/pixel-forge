import { colorToHex, hexToColor, type Color } from '../core/color';
import { PixelDocument } from '../core/document';
import { EditRecorder } from '../core/edit';
import { History } from '../core/history';
import {
  MAX_CANVAS_SIZE,
  MIN_CANVAS_SIZE,
  clampCanvasSize,
  countLostPixelsInDocument,
  planResize,
  resizeDocument,
  type ResizeMode,
} from '../core/resize';
import type { Tool, ToolContext } from '../tools/tool';
import { TOOLS } from '../tools/tools';
import { CanvasView, GRID_MIN_ZOOM, ZOOM_STEPS, fitZoomIndex } from './canvasView';
import { ICONS } from './icons';
import { LayerPanel } from './layerPanel';

const INITIAL_SIZE = { width: 16, height: 24 } as const;

interface SizePreset {
  readonly width: number;
  readonly height: number;
  readonly label: string;
}

/** 캔버스 크기 프리셋. 1-c부터는 현재 작업 프로필의 `canvasPresets`에서 가져온다. */
const SIZE_PRESETS: readonly SizePreset[] = [
  { width: 16, height: 24, label: '16×24' },
  { width: 32, height: 48, label: '32×48' },
  { width: 64, height: 96, label: '64×96' },
  { width: 128, height: 192, label: '128×192' },
  { width: 32, height: 32, label: '32×32 타일' },
];

const RESIZE_MODES: ReadonlyArray<{ mode: ResizeMode; label: string; hint: string }> = [
  { mode: 'scale', label: '그림 함께 확대', hint: '그림을 정수 배율로 키웁니다. 줄일 때는 잘라냅니다.' },
  { mode: 'extend', label: '캔버스만 넓히기', hint: '그림 크기는 그대로 두고 캔버스만 바꿉니다.' },
];
const INITIAL_COLOR = '#000000';
/** 처음 배율을 정할 때 캔버스 둘레에 남길 여백(px) */
const FIT_MARGIN = 48;
/** 안내 메시지를 보여 주는 시간(ms) */
const TOAST_MS = 2500;

/** 1-a 범위 밖이라 자리만 두는 도구 */
const PLACEHOLDER_TOOLS = [
  { label: '사각 선택', shortcut: 'M', icon: ICONS.select, ai: false },
  { label: '이동', shortcut: 'V', icon: ICONS.move, ai: false },
  { label: 'AI 편집 영역 칠하기', shortcut: 'A', icon: ICONS.aiArea, ai: true },
] as const;

function query<T extends Element>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`화면 요소를 찾을 수 없습니다: ${selector}`);
  return el;
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

export class App {
  private readonly doc = new PixelDocument(INITIAL_SIZE.width, INITIAL_SIZE.height);
  private readonly history = new History();
  private readonly view: CanvasView;
  private readonly layerPanel: LayerPanel;
  private readonly root: HTMLElement;
  private color: Color = hexToColor(INITIAL_COLOR);
  private activeTool: Tool = TOOLS[0]!;
  private zoomIndex = 0;
  private stroking = false;
  /** 숨긴 레이어라서 이번 누름을 무시하는 중 */
  private blockedStroke = false;
  /** 마지막으로 화면에 맞춘 캔버스 크기. 실행 취소로 크기가 바뀌었는지 알아보는 데 쓴다. */
  private shownSize = { width: 0, height: 0 };
  private toastTimer = 0;
  private resizeMode: ResizeMode = 'scale';

  private readonly toolButtons = new Map<Tool, HTMLButtonElement>();
  private readonly presetButtons = new Map<SizePreset, HTMLButtonElement>();
  private readonly modeButtons = new Map<ResizeMode, HTMLButtonElement>();
  private readonly els: {
    viewport: HTMLElement;
    zoomLabel: HTMLElement;
    zoomOut: HTMLButtonElement;
    zoomIn: HTMLButtonElement;
    gridNote: HTMLElement;
    cursor: HTMLElement;
    undo: HTMLButtonElement;
    redo: HTMLButtonElement;
    colorInput: HTMLInputElement;
    colorHex: HTMLElement;
    resolution: HTMLElement;
    sizeForm: HTMLFormElement;
    sizeWidth: HTMLInputElement;
    sizeHeight: HTMLInputElement;
    toast: HTMLElement;
  };

  constructor(root: HTMLElement) {
    this.root = root;
    root.innerHTML = this.template();
    this.els = {
      viewport: query(root, '.viewport'),
      zoomLabel: query(root, '[data-zoom-label]'),
      zoomOut: query(root, '[data-action="zoom-out"]'),
      zoomIn: query(root, '[data-action="zoom-in"]'),
      gridNote: query(root, '[data-grid-note]'),
      cursor: query(root, '[data-cursor]'),
      undo: query(root, '[data-action="undo"]'),
      redo: query(root, '[data-action="redo"]'),
      colorInput: query(root, '[data-color-input]'),
      colorHex: query(root, '[data-color-hex]'),
      resolution: query(root, '[data-resolution]'),
      sizeForm: query(root, '[data-size-form]'),
      sizeWidth: query(root, '[data-size-width]'),
      sizeHeight: query(root, '[data-size-height]'),
      toast: query(root, '[data-toast]'),
    };

    this.view = new CanvasView(this.doc, {
      down: (x, y) => {
        if (this.activeTool.paints && !this.doc.activeLayer.visible) {
          this.blockedStroke = true;
          this.showToast('숨긴 레이어에는 그릴 수 없습니다. 레이어를 보이게 한 뒤 그려 주세요.');
          return;
        }
        this.stroking = true;
        this.activeTool.pointerDown(this.toolContext, x, y);
        this.view.render();
      },
      move: (x, y) => {
        if (this.blockedStroke) return;
        this.activeTool.pointerMove(this.toolContext, x, y);
        this.view.render();
      },
      up: () => {
        if (this.blockedStroke) {
          this.blockedStroke = false;
          return;
        }
        this.activeTool.pointerUp(this.toolContext);
        this.stroking = false;
        this.refresh();
      },
      hover: (p) => {
        this.els.cursor.textContent = p ? `x ${p.x} · y ${p.y}` : '';
      },
    });
    query(root, '.canvas-frame').append(this.view.element);

    this.layerPanel = new LayerPanel(query(root, '[data-layer-panel]'), this.doc, {
      select: (id) => {
        if (this.doc.setActive(id)) this.layerPanel.render();
      },
      setVisible: (id, visible) => {
        if (this.doc.setVisible(id, visible)) this.refresh();
      },
      rename: (id, name) => {
        if (this.doc.renameLayer(id, name)) this.layerPanel.render();
      },
      add: () => this.changeLayers(() => this.doc.addLayer() !== null),
      remove: (id) => this.changeLayers(() => this.doc.removeLayer(id)),
      move: (id, delta) => this.changeLayers(() => this.doc.moveLayer(id, delta)),
    });

    this.buildToolbar();
    this.buildSizeBar();
    this.bindControls();
    this.setColor(this.color);
    this.selectTool(this.activeTool);
    this.setResizeMode(this.resizeMode);
    this.updateSizeControls();
    this.updateHistoryButtons();
    this.layerPanel.render();

    // 레이아웃이 잡힌 뒤 화면에 맞는 배율로 시작한다.
    this.shownSize = { width: this.doc.width, height: this.doc.height };
    requestAnimationFrame(() => this.fitZoom());
  }

  private readonly toolContext: ToolContext = this.createToolContext();

  private createToolContext(): ToolContext {
    const self = this;
    return {
      get image() {
        return self.doc.activeLayer.image;
      },
      get color() {
        return self.color;
      },
      sampleColor: (x, y) => self.doc.colorAt(x, y),
      setColor: (color) => self.setColor(color),
      beginEdit: () => new EditRecorder(self.doc.activeLayer.image),
      commitEdit: (recorder) => {
        const edit = recorder.finish();
        if (edit) self.history.pushPixels(recorder.image, edit);
      },
    };
  }

  private template(): string {
    const { width, height } = this.doc;
    return `
      <header class="topbar">
        <div class="topbar-left">
          <span class="logo">pixel-forge</span>
          <span class="path">새 작품</span>
          <span class="resolution mono" data-resolution>${width} × ${height}</span>
        </div>
        <div class="topbar-right">
          <span class="chip"><span class="dot dot-idle"></span>저장 · 준비 중</span>
          <span class="chip"><span class="dot dot-idle"></span>연구실 GPU · 준비 중</span>
          <button type="button" class="btn" disabled title="준비 중">내보내기</button>
          <span class="avatar" aria-label="계정 (준비 중)" title="계정 (준비 중)"></span>
        </div>
      </header>

      <div class="workspace">
        <nav class="toolbar" aria-label="도구">
          <div class="tool-group" data-tools></div>
          <hr class="tool-divider" />
          <div class="tool-group" data-placeholder-tools></div>
          <label class="color-well" title="현재 색 (임시 색 선택기, 1-c에서 팔레트로 바뀜)">
            <input type="color" data-color-input aria-label="현재 색" />
          </label>
          <span class="color-hex mono" data-color-hex></span>
        </nav>

        <main class="center">
          <div class="bar size-bar">
            <span class="bar-label">캔버스 크기</span>
            <div class="preset-group" role="group" aria-label="크기 프리셋" data-presets></div>
            <span class="bar-sep"></span>
            <form class="size-form" data-size-form novalidate>
              <label class="bar-label" for="size-width">가로</label>
              <input id="size-width" class="num-input mono" type="number" inputmode="numeric" min="${MIN_CANVAS_SIZE}" max="${MAX_CANVAS_SIZE}" step="1" data-size-width />
              <span class="muted" aria-hidden="true">×</span>
              <label class="bar-label" for="size-height">세로</label>
              <input id="size-height" class="num-input mono" type="number" inputmode="numeric" min="${MIN_CANVAS_SIZE}" max="${MAX_CANVAS_SIZE}" step="1" data-size-height />
              <button type="submit" class="btn btn-small" title="${MIN_CANVAS_SIZE}~${MAX_CANVAS_SIZE} 픽셀 (Enter)">적용</button>
            </form>
            <span class="bar-sep"></span>
            <span class="bar-label" id="resize-mode-label">바꿀 때</span>
            <div class="segmented" role="radiogroup" aria-labelledby="resize-mode-label" data-resize-modes></div>
          </div>

          <div class="bar zoom-bar">
            <button type="button" class="icon-btn" data-action="undo" aria-label="실행 취소 (Ctrl+Z)" title="실행 취소 (Ctrl+Z)">${ICONS.undo}</button>
            <button type="button" class="icon-btn" data-action="redo" aria-label="다시 실행 (Ctrl+Shift+Z)" title="다시 실행 (Ctrl+Shift+Z / Ctrl+Y)">${ICONS.redo}</button>
            <span class="bar-sep"></span>
            <span class="bar-label">배율</span>
            <button type="button" class="icon-btn" data-action="zoom-out" aria-label="축소 (-)" title="축소 (-)">${ICONS.minus}</button>
            <span class="zoom-label mono" data-zoom-label aria-live="polite"></span>
            <button type="button" class="icon-btn" data-action="zoom-in" aria-label="확대 (+)" title="확대 (+)">${ICONS.plus}</button>
            <span class="muted" data-grid-note></span>
            <span class="bar-spacer"></span>
            <span class="muted mono" data-cursor></span>
          </div>

          <div class="viewport">
            <div class="canvas-frame"></div>
          </div>
          <div class="toast" role="status" aria-live="polite" data-toast hidden></div>

          <div class="bottom">
            <section class="panel" aria-label="프레임">
              <h2 class="panel-title">프레임</h2>
              <p class="muted">준비 중</p>
            </section>
            <section class="panel layer-panel" aria-label="레이어" data-layer-panel></section>
          </div>
        </main>

        <aside class="side">
          <div class="tabs" role="tablist" aria-label="오른쪽 패널">
            <button type="button" role="tab" class="tab" aria-selected="false" disabled>레이어</button>
            <button type="button" role="tab" class="tab" aria-selected="false" disabled>팔레트</button>
            <button type="button" role="tab" class="tab" aria-selected="false" disabled>AI 스튜디오</button>
          </div>
          <p class="muted side-empty">준비 중</p>
        </aside>
      </div>
    `;
  }

  private buildToolbar(): void {
    const group = query<HTMLElement>(this.root, '[data-tools]');
    for (const tool of TOOLS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tool-btn';
      const name = `${tool.label} (${tool.shortcut})`;
      button.setAttribute('aria-label', name);
      button.title = name;
      button.innerHTML = ICONS[tool.id];
      button.addEventListener('click', () => this.selectTool(tool));
      group.append(button);
      this.toolButtons.set(tool, button);
    }

    const placeholders = query<HTMLElement>(this.root, '[data-placeholder-tools]');
    for (const tool of PLACEHOLDER_TOOLS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = tool.ai ? 'tool-btn tool-ai' : 'tool-btn';
      button.disabled = true;
      const name = `${tool.label} (${tool.shortcut}) · 준비 중`;
      button.setAttribute('aria-label', name);
      button.title = name;
      button.innerHTML = tool.icon;
      placeholders.append(button);
    }
  }

  private buildSizeBar(): void {
    const presets = query<HTMLElement>(this.root, '[data-presets]');
    for (const preset of SIZE_PRESETS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip-btn mono';
      button.textContent = preset.label;
      button.title = `${preset.width} × ${preset.height}`;
      button.addEventListener('click', () => this.resizeCanvas(preset.width, preset.height));
      presets.append(button);
      this.presetButtons.set(preset, button);
    }

    const modes = query<HTMLElement>(this.root, '[data-resize-modes]');
    for (const { mode, label, hint } of RESIZE_MODES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'segment';
      button.setAttribute('role', 'radio');
      button.textContent = label;
      button.title = hint;
      button.addEventListener('click', () => this.setResizeMode(mode));
      modes.append(button);
      this.modeButtons.set(mode, button);
    }
    // 라디오 그룹 키보드 조작: 방향키로 선택을 옮긴다.
    modes.addEventListener('keydown', (e) => {
      const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown';
      const backward = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
      if (!forward && !backward) return;
      e.preventDefault();
      const count = RESIZE_MODES.length;
      const index = RESIZE_MODES.findIndex((m) => m.mode === this.resizeMode);
      const next = RESIZE_MODES[(index + (forward ? 1 : -1) + count) % count]!;
      this.setResizeMode(next.mode);
      this.modeButtons.get(next.mode)?.focus();
    });

    this.els.sizeForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const width = clampCanvasSize(this.els.sizeWidth.valueAsNumber);
      const height = clampCanvasSize(this.els.sizeHeight.valueAsNumber);
      if (width === null || height === null) {
        this.updateSizeControls(); // 숫자가 아니면 현재 크기로 되돌린다.
        return;
      }
      this.resizeCanvas(width, height);
    });
  }

  private bindControls(): void {
    this.els.zoomOut.addEventListener('click', () => this.setZoomIndex(this.zoomIndex - 1));
    this.els.zoomIn.addEventListener('click', () => this.setZoomIndex(this.zoomIndex + 1));
    this.els.undo.addEventListener('click', () => this.undo());
    this.els.redo.addEventListener('click', () => this.redo());
    this.els.colorInput.addEventListener('input', () => this.setColor(hexToColor(this.els.colorInput.value)));

    window.addEventListener('keydown', (e) => {
      if (isTypingTarget(e.target)) return;
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;

      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        this.redo();
        return;
      }
      if (mod || e.altKey) return;

      const tool = TOOLS.find((t) => t.shortcut.toLowerCase() === key);
      if (tool) {
        this.selectTool(tool);
      } else if (key === '+' || key === '=') {
        this.setZoomIndex(this.zoomIndex + 1);
      } else if (key === '-' || key === '_') {
        this.setZoomIndex(this.zoomIndex - 1);
      }
    });
  }

  private selectTool(tool: Tool): void {
    if (this.stroking) return;
    this.activeTool = tool;
    for (const [t, button] of this.toolButtons) {
      button.setAttribute('aria-pressed', String(t === tool));
    }
    this.view.element.dataset.tool = tool.id;
  }

  private setColor(color: Color): void {
    this.color = color;
    const hex = colorToHex(color);
    this.els.colorInput.value = hex;
    this.els.colorHex.textContent = hex.toUpperCase();
  }

  private setZoomIndex(index: number): void {
    this.zoomIndex = Math.min(Math.max(index, 0), ZOOM_STEPS.length - 1);
    const zoom = ZOOM_STEPS[this.zoomIndex]!;
    this.view.setZoom(zoom);
    this.els.zoomLabel.textContent = `${zoom}px`;
    this.els.zoomOut.disabled = this.zoomIndex === 0;
    this.els.zoomIn.disabled = this.zoomIndex === ZOOM_STEPS.length - 1;
    this.els.gridNote.textContent = this.view.gridVisible ? '격자 표시 중' : `격자는 ${GRID_MIN_ZOOM}px 이상에서 표시`;
  }

  /** 화면에 그림 전체가 들어가는 가장 큰 배율로 맞춘다. */
  private fitZoom(): void {
    const { clientWidth, clientHeight } = this.els.viewport;
    this.setZoomIndex(
      fitZoomIndex(this.doc.width, this.doc.height, clientWidth - FIT_MARGIN, clientHeight - FIT_MARGIN),
    );
  }

  private setResizeMode(mode: ResizeMode): void {
    this.resizeMode = mode;
    for (const [m, button] of this.modeButtons) {
      const checked = m === mode;
      button.setAttribute('aria-checked', String(checked));
      button.tabIndex = checked ? 0 : -1;
    }
  }

  /** 캔버스 크기를 바꾼다. 칠한 픽셀이 잘리면 먼저 묻는다. */
  private resizeCanvas(width: number, height: number): void {
    if (this.stroking) return;
    const doc = this.doc;
    if (width === doc.width && height === doc.height) {
      this.updateSizeControls();
      return;
    }
    const plan = planResize(doc.width, doc.height, width, height, this.resizeMode);
    const lost = countLostPixelsInDocument(doc, plan);
    if (lost > 0 && !window.confirm(`칠한 픽셀 ${lost}개가 잘립니다. 계속할까요?`)) {
      this.updateSizeControls();
      return;
    }
    this.history.pushResize(resizeDocument(doc, plan));
    this.refresh();
  }

  /** 레이어 추가·삭제·순서 바꾸기를 하고, 실제로 바뀌었으면 실행 취소 기록에 남긴다. */
  private changeLayers(change: () => boolean): void {
    if (this.stroking) return;
    const before = this.doc.snapshot();
    if (!change()) return;
    this.history.pushLayers(before, this.doc.snapshot());
    this.refresh();
  }

  /** 그림·레이어가 바뀐 뒤 화면 전체를 맞춘다. 크기가 달라졌으면 배율과 크기 표시도 갱신한다. */
  private refresh(): void {
    const { width, height } = this.doc;
    const sizeChanged = width !== this.shownSize.width || height !== this.shownSize.height;
    this.shownSize = { width, height };
    if (sizeChanged) {
      this.updateSizeControls();
      this.fitZoom();
    } else {
      this.view.render();
    }
    this.layerPanel.render();
    this.updateHistoryButtons();
  }

  private showToast(message: string): void {
    const toast = this.els.toast;
    toast.textContent = message;
    toast.hidden = false;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      toast.hidden = true;
    }, TOAST_MS);
  }

  private updateSizeControls(): void {
    const { width, height } = this.doc;
    this.els.resolution.textContent = `${width} × ${height}`;
    this.els.sizeWidth.value = String(width);
    this.els.sizeHeight.value = String(height);
    for (const [preset, button] of this.presetButtons) {
      button.setAttribute('aria-pressed', String(preset.width === width && preset.height === height));
    }
  }

  private undo(): void {
    if (this.stroking) return;
    if (this.history.undo(this.doc)) this.refresh();
  }

  private redo(): void {
    if (this.stroking) return;
    if (this.history.redo(this.doc)) this.refresh();
  }

  private updateHistoryButtons(): void {
    this.els.undo.disabled = !this.history.canUndo;
    this.els.redo.disabled = !this.history.canRedo;
  }
}
