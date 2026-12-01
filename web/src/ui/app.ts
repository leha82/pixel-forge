import { colorToHex, hexToColor, type Color } from '../core/color';
import { PixelDocument } from '../core/document';
import { EditRecorder } from '../core/edit';
import { History, type PixelChange, type UndoResult } from '../core/history';
import { countOffPalette, nearestColor, paletteToColors, remapImage } from '../core/palette';
import { ProfileError, defaultProfileData, presetLabel, type CanvasPreset, type Profile, type ProfileData } from '../core/profile';
import {
  MAX_CANVAS_SIZE,
  MIN_CANVAS_SIZE,
  clampCanvasSize,
  countLostPixelsInDocument,
  planResize,
  resizeDocument,
  type ResizeMode,
} from '../core/resize';
import type { ProfileLibrary } from '../storage/profileLibrary';
import type { Tool, ToolContext } from '../tools/tool';
import { TOOLS } from '../tools/tools';
import { downloadText } from './download';
import { ExportDialog } from './exportDialog';
import { CanvasView, GRID_MIN_ZOOM, ZOOM_STEPS, fitZoomIndex, type OnionLayer } from './canvasView';
import { FramePanel } from './framePanel';
import { ICONS } from './icons';
import { LayerPanel } from './layerPanel';
import { PalettePanel } from './palettePanel';
import { ProfileEditor, type EditorTab } from './profileEditor';
import { ProfileMenu, type ProfileCommand } from './profileMenu';

const INITIAL_SIZE = { width: 16, height: 24 } as const;

const RESIZE_MODES: ReadonlyArray<{ mode: ResizeMode; label: string; hint: string }> = [
  { mode: 'scale', label: '그림 함께 확대', hint: '그림을 정수 배율로 키웁니다. 줄일 때는 잘라냅니다.' },
  { mode: 'extend', label: '캔버스만 넓히기', hint: '그림 크기는 그대로 두고 캔버스만 바꿉니다.' },
];
const INITIAL_COLOR = '#000000';
/** 처음 배율을 정할 때 캔버스 둘레에 남길 여백(px) */
const FIT_MARGIN = 48;
/** 안내 메시지를 보여 주는 시간(ms) */
const TOAST_MS = 2500;
/** 가져올 프로필 JSON 파일의 최대 크기 */
const MAX_PROFILE_FILE_BYTES = 1024 * 1024;
/** 어니언 스킨: 앞 프레임은 붉은 기, 뒤 프레임은 푸른 기 */
const ONION_PREVIOUS = { tint: 'rgba(255, 92, 92, 0.65)', opacity: 0.4 } as const;
const ONION_NEXT = { tint: 'rgba(92, 140, 255, 0.65)', opacity: 0.3 } as const;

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

export interface AppOptions {
  /** false면 브라우저 저장소를 못 써서 프로필이 새로고침하면 사라진다. */
  persistent: boolean;
}

/** 글자를 입력하는 칸이면 단축키를 쓰지 않는다(체크박스·색 선택 같은 입력은 해당 없음). */
const TEXT_INPUT_TYPES = new Set(['text', 'number', 'search', 'email', 'url', 'tel', 'password']);
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type);
}

export class App {
  private readonly doc = new PixelDocument(INITIAL_SIZE.width, INITIAL_SIZE.height);
  private readonly history = new History();
  private readonly view: CanvasView;
  private readonly layerPanel: LayerPanel;
  private readonly framePanel: FramePanel;
  /** 재생 중이면 타이머와 재생을 시작한 프레임 */
  private playback: { timer: number; startFrameId: number } | null = null;
  private onionEnabled = false;
  private readonly palettePanel: PalettePanel;
  private readonly profileMenu: ProfileMenu;
  private readonly profileEditor: ProfileEditor;
  private readonly exportDialog: ExportDialog;
  private readonly library: ProfileLibrary;
  /** 현재 프로필 팔레트의 색 */
  private paletteColors: Color[] = [];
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
  private readonly presetButtons = new Map<CanvasPreset, HTMLButtonElement>();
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
    colorWell: HTMLElement;
    colorHex: HTMLElement;
    profileFile: HTMLInputElement;
    resolution: HTMLElement;
    sizeForm: HTMLFormElement;
    sizeWidth: HTMLInputElement;
    sizeHeight: HTMLInputElement;
    toast: HTMLElement;
  };

  constructor(root: HTMLElement, library: ProfileLibrary, options: AppOptions) {
    this.root = root;
    this.library = library;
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
      colorWell: query(root, '.color-well'),
      colorHex: query(root, '[data-color-hex]'),
      profileFile: query(root, '[data-profile-file]'),
      resolution: query(root, '[data-resolution]'),
      sizeForm: query(root, '[data-size-form]'),
      sizeWidth: query(root, '[data-size-width]'),
      sizeHeight: query(root, '[data-size-height]'),
      toast: query(root, '[data-toast]'),
    };

    const doc = this.doc;
    const source = {
      get width() {
        return doc.width;
      },
      get height() {
        return doc.height;
      },
      visibleImages: () => doc.visibleImages(),
      onionLayers: () => this.onionLayers(),
    };
    this.view = new CanvasView(source, {
      down: (x, y) => {
        if (this.playback) {
          this.stopPlayback();
          this.blockedStroke = true;
          return;
        }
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
        this.refresh('active');
      },
      hover: (p) => {
        this.els.cursor.textContent = p ? `x ${p.x} · y ${p.y}` : '';
      },
    });
    query(root, '.canvas-frame').append(this.view.element);

    this.layerPanel = new LayerPanel(query(root, '[data-layer-panel]'), this.doc, {
      select: (id) => {
        if (this.doc.setActiveLayer(id)) this.layerPanel.render();
      },
      setVisible: (id, visible) => {
        if (this.doc.setVisible(id, visible)) this.refresh();
      },
      rename: (id, name) => {
        if (this.doc.renameLayer(id, name)) this.layerPanel.render();
      },
      add: () => this.changeStructure(() => this.doc.addLayer() !== null),
      remove: (id) => this.changeStructure(() => this.doc.removeLayer(id)),
      move: (id, delta) => this.changeStructure(() => this.doc.moveLayer(id, delta)),
    });

    this.framePanel = new FramePanel(query(root, '[data-frame-panel]'), this.doc, {
      select: (id) => this.selectFrame(id),
      rename: (id, animation) => {
        this.doc.renameAnimation(id, animation);
        this.renderFramePanel('none');
      },
      add: () => this.changeStructure(() => this.doc.addFrame(false) !== null),
      duplicate: () => this.changeStructure(() => this.doc.addFrame(true) !== null),
      remove: (id) => this.changeStructure(() => this.doc.removeFrame(id)),
      move: (id, delta) => this.changeStructure(() => this.doc.moveFrame(id, delta)),
      togglePlay: () => (this.playback ? this.stopPlayback() : this.startPlayback()),
      setFps: (fps) => {
        this.doc.fps = fps;
        if (this.playback) this.restartTimer();
      },
      setOnion: (enabled) => {
        this.onionEnabled = enabled;
        this.view.render();
      },
    });

    this.palettePanel = new PalettePanel(query(root, '[data-palette-panel]'), {
      pick: (color) => this.setColor(color),
      addCurrent: () => this.addCurrentColorToPalette(),
      edit: () => this.openEditor('edit', 'palette'),
    });
    this.profileMenu = new ProfileMenu(query(root, '[data-profile-menu]'), {
      select: (id) =>
        this.task(async () => {
          if (await this.library.setCurrent(id)) {
            this.applyProfile(true);
            this.showToast(`작업 프로필을 "${this.library.current.name}"(으)로 바꿨습니다.`);
          }
        }),
      command: (command) => this.runProfileCommand(command),
    });
    this.profileEditor = new ProfileEditor(root, { save: (data, mode) => this.saveProfile(data, mode) });
    this.exportDialog = new ExportDialog(root, { done: (message) => this.showToast(message) });
    query(root, '[data-action="export"]').addEventListener('click', () => {
      this.stopPlayback();
      this.exportDialog.open(this.doc, this.library.current);
    });

    this.buildToolbar();
    this.buildSizeBar();
    this.bindControls();
    this.applyProfile(false);
    this.setColor(this.color);
    this.selectTool(this.activeTool);
    this.setResizeMode(this.resizeMode);
    this.updateSizeControls();
    this.updateHistoryButtons();
    this.layerPanel.render();
    this.renderFramePanel('all');

    // 레이아웃이 잡힌 뒤 화면에 맞는 배율로 시작한다.
    this.shownSize = { width: this.doc.width, height: this.doc.height };
    requestAnimationFrame(() => this.fitZoom());

    if (!options.persistent) {
      this.showToast('이 브라우저에서는 저장소를 쓸 수 없어, 프로필이 새로고침하면 사라집니다.');
    }
  }

  private readonly toolContext: ToolContext = this.createToolContext();

  private createToolContext(): ToolContext {
    const self = this;
    return {
      get image() {
        return self.doc.activeImage;
      },
      get color() {
        return self.color;
      },
      sampleColor: (x, y) => self.doc.colorAt(x, y),
      setColor: (color) => self.setColor(color),
      beginEdit: () => new EditRecorder(self.doc.activeImage),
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
          <div data-profile-menu></div>
        </div>
        <div class="topbar-right">
          <span class="chip"><span class="dot dot-idle"></span>저장 · 준비 중</span>
          <span class="chip"><span class="dot dot-idle"></span>연구실 GPU · 준비 중</span>
          <button type="button" class="btn" data-action="export" title="PNG · 스프라이트 시트 + JSON">내보내기</button>
          <span class="avatar" aria-label="계정 (준비 중)" title="계정 (준비 중)"></span>
        </div>
      </header>

      <div class="workspace">
        <nav class="toolbar" aria-label="도구">
          <div class="tool-group" data-tools></div>
          <hr class="tool-divider" />
          <div class="tool-group" data-placeholder-tools></div>
          <label class="color-well">
            <input type="color" data-color-input aria-label="현재 색 (자유 색 선택)" />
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
            <section class="panel frame-panel" aria-label="프레임" data-frame-panel></section>
            <section class="panel layer-panel" aria-label="레이어" data-layer-panel></section>
          </div>
        </main>

        <aside class="side">
          <div class="tabs" role="tablist" aria-label="오른쪽 패널">
            <button type="button" role="tab" class="tab" aria-selected="false" disabled title="레이어는 아래 패널에 있습니다">레이어</button>
            <button type="button" role="tab" class="tab" id="side-tab-palette" aria-selected="true" aria-controls="side-palette">팔레트</button>
            <button type="button" role="tab" class="tab" aria-selected="false" disabled title="준비 중">AI 스튜디오</button>
          </div>
          <section class="side-panel" id="side-palette" role="tabpanel" aria-labelledby="side-tab-palette" data-palette-panel></section>
        </aside>
        <input type="file" accept=".json,application/json" hidden data-profile-file />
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

  /** 현재 프로필의 크기 프리셋으로 버튼을 다시 만든다. */
  private renderPresets(): void {
    const container = query<HTMLElement>(this.root, '[data-presets]');
    this.presetButtons.clear();
    const presets = this.library.current.canvasPresets;
    container.replaceChildren(
      ...presets.map((preset) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chip-btn mono';
        button.textContent = presetLabel(preset);
        button.title = `${preset.width} × ${preset.height}`;
        button.addEventListener('click', () => this.resizeCanvas(preset.width, preset.height));
        this.presetButtons.set(preset, button);
        return button;
      }),
    );
    if (presets.length === 0) {
      const note = document.createElement('span');
      note.className = 'muted';
      note.textContent = '프리셋 없음';
      container.append(note);
    }
  }

  private bindControls(): void {
    this.els.zoomOut.addEventListener('click', () => this.setZoomIndex(this.zoomIndex - 1));
    this.els.zoomIn.addEventListener('click', () => this.setZoomIndex(this.zoomIndex + 1));
    this.els.undo.addEventListener('click', () => this.undo());
    this.els.redo.addEventListener('click', () => this.redo());
    this.els.colorInput.addEventListener('input', () => this.setColor(hexToColor(this.els.colorInput.value)));

    this.els.profileFile.addEventListener('change', () => {
      const file = this.els.profileFile.files?.[0];
      this.els.profileFile.value = '';
      if (file) this.importProfile(file);
    });

    window.addEventListener('keydown', (e) => {
      if (isTypingTarget(e.target) || this.profileEditor.isOpen || this.exportDialog.isOpen) return;
      if (e.target instanceof HTMLElement && e.target.closest('[role="menu"]')) return;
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

      if (key === 'escape' && this.playback) {
        this.stopPlayback();
        return;
      }
      if (key === ',' || key === '.') {
        e.preventDefault();
        this.stepFrame(key === ',' ? -1 : 1);
        return;
      }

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

  /** 팔레트 고정이 켜져 있으면 가장 가까운 팔레트 색으로 바꿔서 고른다. */
  private setColor(color: Color): void {
    this.color = this.locked ? nearestColor(color, this.paletteColors) : color;
    const hex = colorToHex(this.color);
    this.els.colorInput.value = hex;
    this.els.colorHex.textContent = hex.toUpperCase();
    this.palettePanel.render(this.library.current, this.color);
  }

  private get locked(): boolean {
    return this.library.current.palette.locked && this.paletteColors.length > 0;
  }

  // ── 작업 프로필 ──

  /**
   * 현재 프로필을 화면에 반영한다(팔레트, 크기 프리셋, 프로필 칩).
   * `offerRemap`이면 팔레트 고정일 때 팔레트 밖 색이 있는지 확인하고 바꿀지 묻는다.
   */
  private applyProfile(offerRemap: boolean): void {
    const profile = this.library.current;
    this.paletteColors = paletteToColors(profile.palette.colors);
    this.renderPresets();
    this.updateSizeControls();
    this.profileMenu.render(this.library.profiles, profile, this.library.canRemove);

    const locked = this.locked;
    this.els.colorInput.disabled = locked;
    this.els.colorWell.classList.toggle('is-locked', locked);
    this.els.colorWell.title = locked ? '팔레트 고정 중 · 오른쪽 팔레트에서 색을 고르세요' : '현재 색 (누르면 자유 색 선택)';
    this.setColor(this.color);

    // 편집 창이 닫힌 뒤에 묻는다.
    if (offerRemap && locked) window.setTimeout(() => this.offerRemap(), 0);
  }

  /** 팔레트 밖 색이 칠해져 있으면 가장 가까운 팔레트 색으로 바꿀지 묻는다(모든 레이어, 실행 취소 한 번). */
  private offerRemap(): void {
    if (!this.locked || this.stroking) return;
    this.stopPlayback();
    const images = this.doc.allImages();
    const off = countOffPalette(images, this.paletteColors);
    if (off === 0) return;
    const ok = window.confirm(
      `그림에 팔레트에 없는 색의 픽셀이 ${off}개 있습니다.\n가장 가까운 팔레트 색으로 바꿀까요? (Ctrl+Z로 되돌릴 수 있습니다)`,
    );
    if (!ok) return;
    const changes: PixelChange[] = [];
    for (const image of images) {
      const edit = remapImage(image, this.paletteColors);
      if (edit) changes.push({ image, edit });
    }
    this.history.pushPixelBatch(changes);
    this.refresh();
    this.showToast(`픽셀 ${off}개를 팔레트 색으로 바꿨습니다.`);
  }

  /** 저장소 작업을 돌리고, 실패하면 안내를 띄운다. */
  private task(work: () => Promise<void>): void {
    work().catch((e: unknown) => {
      // 잘못된 파일 같은 사용자 쪽 문제(ProfileError)는 안내만 하고, 그 밖의 것은 오류로 남긴다.
      if (e instanceof ProfileError) {
        this.showToast(e.message);
        return;
      }
      console.error(e);
      this.showToast('프로필을 저장하지 못했습니다. 브라우저 저장소를 확인해 주세요.');
    });
  }

  private runProfileCommand(command: ProfileCommand): void {
    const current = this.library.current;
    switch (command) {
      case 'new':
        this.openEditor('create');
        break;
      case 'edit':
        this.openEditor('edit');
        break;
      case 'import':
        this.els.profileFile.click();
        break;
      case 'export': {
        const { fileName, json } = this.library.exportJson(current.id);
        downloadText(fileName, json);
        this.showToast(`"${fileName}" 파일로 내보냈습니다.`);
        break;
      }
      case 'delete':
        if (!this.library.canRemove) return;
        if (!window.confirm(`"${current.name}" 프로필을 삭제할까요? 되돌릴 수 없습니다.\n(필요하면 먼저 JSON 내보내기로 보관해 두세요)`)) return;
        this.task(async () => {
          await this.library.remove(current.id);
          this.applyProfile(true);
          this.showToast(`"${current.name}" 프로필을 삭제했습니다. 지금 프로필: "${this.library.current.name}"`);
        });
        break;
    }
  }

  private openEditor(mode: 'create' | 'edit', tab?: EditorTab): void {
    const data: ProfileData = mode === 'create' ? defaultProfileData('새 프로필') : this.library.current;
    this.profileEditor.open(data, {
      mode,
      tab,
      suggestColor: colorToHex(this.color),
      suggestSize: { width: this.doc.width, height: this.doc.height },
    });
  }

  /** 편집 창의 `저장`. 실패하면 예외를 던져 창에 오류를 보여 준다. */
  private async saveProfile(data: ProfileData, mode: 'create' | 'edit'): Promise<void> {
    let saved: Profile;
    try {
      saved = mode === 'create' ? await this.library.create(data) : await this.library.update(this.library.current.id, data);
    } catch (e) {
      if (e instanceof ProfileError) throw e;
      console.error(e);
      throw new Error('브라우저 저장소에 저장하지 못했습니다.');
    }
    this.applyProfile(true);
    this.showToast(mode === 'create' ? `"${saved.name}" 프로필을 만들었습니다.` : `"${saved.name}" 프로필을 저장했습니다.`);
  }

  private importProfile(file: File): void {
    if (file.size > MAX_PROFILE_FILE_BYTES) {
      this.showToast('파일이 너무 큽니다(1MB까지).');
      return;
    }
    this.task(async () => {
      const profile = await this.library.importJson(await file.text());
      this.applyProfile(true);
      this.showToast(`"${profile.name}" 프로필을 가져왔습니다.`);
    });
  }

  private addCurrentColorToPalette(): void {
    const profile = this.library.current;
    const hex = colorToHex(this.color);
    if (profile.palette.colors.some((c) => c.hex === hex)) return;
    this.task(async () => {
      await this.library.update(profile.id, {
        ...profile,
        palette: { ...profile.palette, colors: [...profile.palette.colors, { hex, name: '' }] },
      });
      this.applyProfile(false);
    });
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
    this.stopPlayback();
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

  /** 레이어·프레임 추가·복제·삭제·순서 바꾸기를 하고, 실제로 바뀌었으면 실행 취소 기록에 남긴다. */
  private changeStructure(change: () => boolean): void {
    if (this.stroking) return;
    this.stopPlayback();
    const before = this.doc.snapshot();
    if (!change()) return;
    this.history.pushStructure(before, this.doc.snapshot());
    this.refresh();
  }

  // ── 프레임 ──

  private selectFrame(id: number): void {
    if (this.stroking) return;
    this.stopPlayback(false);
    this.doc.setActiveFrame(id);
    this.view.render();
    this.layerPanel.render();
    this.renderFramePanel('none');
  }

  /** `,` / `.`: 이전·다음 프레임 (끝에서 멈춘다) */
  private stepFrame(delta: -1 | 1): void {
    const frames = this.doc.frames;
    const next = frames[frames.indexOf(this.doc.activeFrame) + delta];
    if (next) this.selectFrame(next.id);
  }

  private renderFramePanel(thumbs: 'all' | 'active' | 'none'): void {
    this.framePanel.render({ playing: this.playback !== null, onion: this.onionEnabled, thumbs });
  }

  /** 어니언 스킨으로 깔 앞·뒤 프레임. 꺼져 있거나 재생 중이면 없음. */
  private onionLayers(): OnionLayer[] {
    if (!this.onionEnabled || this.playback) return [];
    const { previous, next } = this.doc.onionNeighbors();
    const layers: OnionLayer[] = [];
    if (previous) layers.push({ images: this.doc.visibleImages(previous.id), ...ONION_PREVIOUS });
    if (next) layers.push({ images: this.doc.visibleImages(next.id), ...ONION_NEXT });
    return layers;
  }

  /** 현재 프레임이 속한 애니메이션을 반복 재생한다. */
  private startPlayback(): void {
    if (this.stroking || this.playback) return;
    if (this.doc.animationFrames().length < 2) {
      this.showToast(`"${this.doc.activeFrame.animation}" 애니메이션에 프레임이 하나뿐입니다. 프레임을 추가하거나 복제한 뒤 재생해 주세요.`);
      return;
    }
    this.playback = { timer: 0, startFrameId: this.doc.activeFrame.id };
    this.restartTimer();
    this.view.render();
    this.renderFramePanel('none');
  }

  private restartTimer(): void {
    if (!this.playback) return;
    window.clearInterval(this.playback.timer);
    this.playback.timer = window.setInterval(() => this.tick(), 1000 / this.doc.fps);
  }

  private tick(): void {
    if (!this.playback) return;
    const frames = this.doc.animationFrames(this.playback.startFrameId);
    if (frames.length === 0) {
      this.stopPlayback(false);
      return;
    }
    const index = frames.indexOf(this.doc.activeFrame);
    this.doc.setActiveFrame(frames[(index + 1) % frames.length]!.id);
    this.view.render();
    this.renderFramePanel('none');
  }

  /** 재생을 멈춘다. `returnToStart`면 재생을 시작한 프레임으로 돌아간다. */
  private stopPlayback(returnToStart = true): void {
    if (!this.playback) return;
    window.clearInterval(this.playback.timer);
    if (returnToStart) this.doc.setActiveFrame(this.playback.startFrameId);
    this.playback = null;
    this.view.render();
    this.layerPanel.render();
    this.renderFramePanel('none');
  }

  /**
   * 그림·레이어·프레임이 바뀐 뒤 화면 전체를 맞춘다. 크기가 달라졌으면 배율과 크기 표시도 갱신한다.
   * `thumbs`: 프레임 썸네일을 어디까지 다시 그릴지 (획 하나 뒤에는 현재 프레임만).
   */
  private refresh(thumbs: 'all' | 'active' = 'all'): void {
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
    this.renderFramePanel(thumbs);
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
    this.stopPlayback();
    this.showUndone(this.history.undo(this.doc));
  }

  private redo(): void {
    if (this.stroking) return;
    this.stopPlayback();
    this.showUndone(this.history.redo(this.doc));
  }

  /** 되돌린 픽셀이 다른 프레임·레이어 것이면 그리로 옮겨 가서 보여 준다. */
  private showUndone(result: UndoResult | null): void {
    if (!result) return;
    const first = result.images[0];
    const place = first ? this.doc.locate(first) : null;
    if (place) {
      this.doc.setActiveFrame(place.frameId);
      this.doc.setActiveLayer(place.layerId);
    }
    this.refresh();
  }

  private updateHistoryButtons(): void {
    this.els.undo.disabled = !this.history.canUndo;
    this.els.redo.disabled = !this.history.canRedo;
  }
}
