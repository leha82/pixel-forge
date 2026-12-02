import { parsePaletteFile } from '../core/palette';
import { LIMITS, normalizeHex, type ProfileData } from '../core/profile';
import { MAX_CANVAS_SIZE, MIN_CANVAS_SIZE } from '../core/resize';
import { ICONS } from './icons';

export type EditorTab = 'basic' | 'palette' | 'size' | 'export' | 'ai';

export interface ProfileEditorOptions {
  mode: 'create' | 'edit';
  tab?: EditorTab;
  /** 색·프리셋을 새로 넣을 때 쓰는 값(현재 색, 현재 캔버스 크기) */
  suggestColor: string;
  suggestSize: { width: number; height: number };
}

export interface ProfileEditorCallbacks {
  /** 저장에 실패하면 예외를 던진다(창은 열린 채로 남는다). */
  save(data: ProfileData, mode: 'create' | 'edit'): Promise<void>;
}

const TABS: ReadonlyArray<{ tab: EditorTab; label: string }> = [
  { tab: 'basic', label: '기본' },
  { tab: 'palette', label: '팔레트' },
  { tab: 'size', label: '크기' },
  { tab: 'export', label: '내보내기' },
  { tab: 'ai', label: 'AI 설정' },
];

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function moveItem<T>(list: T[], index: number, delta: number): void {
  const target = index + delta;
  if (target < 0 || target >= list.length) return;
  [list[index], list[target]] = [list[target]!, list[index]!];
}

/**
 * 프로필 편집 창. 복사본(draft)을 고치다가 `저장`을 눌러야 반영된다.
 * 내보내기 탭은 1-e, AI 설정 탭은 3단계, 레퍼런스 탭은 4단계에서 붙는다.
 */
export class ProfileEditor {
  private readonly dialog: HTMLDialogElement;
  private readonly callbacks: ProfileEditorCallbacks;
  private draft!: ProfileData;
  private original = '';
  private options!: ProfileEditorOptions;
  private tab: EditorTab = 'basic';
  private saving = false;

  constructor(host: HTMLElement, callbacks: ProfileEditorCallbacks) {
    this.callbacks = callbacks;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'dialog profile-editor';
    this.dialog.setAttribute('aria-labelledby', 'profile-editor-title');
    host.append(this.dialog);
    // Esc로 닫을 때도 고친 내용이 있으면 묻는다.
    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.cancel();
    });
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  open(data: ProfileData, options: ProfileEditorOptions): void {
    this.draft = structuredClone(data);
    this.original = JSON.stringify(this.draft);
    this.options = options;
    this.tab = options.tab ?? 'basic';
    this.render();
    this.dialog.showModal();
    this.dialog.querySelector<HTMLElement>(this.tab === 'basic' ? '#profile-name' : '[role="tab"][aria-selected="true"]')?.focus();
  }

  private cancel(): void {
    if (this.saving) return;
    if (JSON.stringify(this.draft) !== this.original && !window.confirm('저장하지 않은 변경 사항을 버릴까요?')) return;
    this.dialog.close();
  }

  private async save(): Promise<void> {
    if (this.saving) return;
    if (this.draft.name.trim() === '') {
      this.switchTab('basic');
      this.showError('이름을 입력해 주세요.');
      this.dialog.querySelector<HTMLInputElement>('#profile-name')?.focus();
      return;
    }
    this.saving = true;
    try {
      await this.callbacks.save(this.draft, this.options.mode);
      this.dialog.close();
    } catch (e) {
      this.showError(e instanceof Error ? e.message : '저장하지 못했습니다.');
    } finally {
      this.saving = false;
    }
  }

  private showError(message: string): void {
    const box = this.dialog.querySelector<HTMLElement>('[data-editor-error]');
    if (!box) return;
    box.textContent = message;
    box.hidden = false;
  }

  private render(): void {
    const title = this.options.mode === 'create' ? '새 프로필' : `프로필 편집 · ${escapeHtml(this.draft.name)}`;
    this.dialog.innerHTML = `
      <form method="dialog" class="dialog-body" data-editor-form novalidate>
        <header class="dialog-head">
          <h2 id="profile-editor-title">${title}</h2>
          <p class="muted">작품마다 다른 팔레트·크기·내보내기 규칙과 AI 설정을 묶어 둡니다. 로그인하면 Firebase에, 아니면 이 브라우저에 저장됩니다.</p>
        </header>
        <div class="tabs dialog-tabs" role="tablist" aria-label="프로필 항목">
          ${TABS.map(
            ({ tab, label }) =>
              `<button type="button" role="tab" class="tab" id="tab-${tab}" aria-controls="tabpanel-${tab}" data-tab="${tab}">${label}</button>`,
          ).join('')}
        </div>
        <div class="dialog-panel" role="tabpanel" data-tabpanel></div>
        <p class="form-error" role="alert" data-editor-error hidden></p>
        <footer class="dialog-foot">
          <button type="button" class="btn" data-editor-cancel>취소</button>
          <button type="submit" class="btn btn-primary">저장</button>
        </footer>
      </form>
    `;
    const form = this.dialog.querySelector<HTMLFormElement>('[data-editor-form]')!;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.save();
    });
    this.dialog.querySelector('[data-editor-cancel]')!.addEventListener('click', () => this.cancel());

    const tablist = this.dialog.querySelector<HTMLElement>('[role="tablist"]')!;
    for (const button of tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
      button.addEventListener('click', () => this.switchTab(button.dataset.tab as EditorTab));
    }
    tablist.addEventListener('keydown', (e) => {
      const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!delta) return;
      e.preventDefault();
      const index = TABS.findIndex((t) => t.tab === this.tab);
      const next = TABS[(index + delta + TABS.length) % TABS.length]!.tab;
      this.switchTab(next);
      tablist.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
    });
    this.switchTab(this.tab);
  }

  private switchTab(tab: EditorTab): void {
    this.tab = tab;
    for (const button of this.dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
      const selected = button.dataset.tab === tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    const panel = this.dialog.querySelector<HTMLElement>('[data-tabpanel]')!;
    panel.id = `tabpanel-${tab}`;
    panel.setAttribute('aria-labelledby', `tab-${tab}`);
    if (tab === 'basic') this.renderBasic(panel);
    else if (tab === 'palette') this.renderPalette(panel);
    else if (tab === 'size') this.renderSize(panel);
    else if (tab === 'export') this.renderExport(panel);
    else this.renderAi(panel);
  }

  // ── AI 설정 (3단계) ──
  private renderAi(panel: HTMLElement): void {
    const ai = this.draft.ai;
    panel.innerHTML = `
      <p class="muted">AI 생성 때 프롬프트 보강에 쓰입니다. 짧은 한국어 요청을 이 설정에 맞는 영어 프롬프트로 바꿉니다. 이 내용은 레포가 아니라 내 계정(Firebase)에만 저장됩니다.</p>
      <label class="field">
        <span class="field-label">세계관·캐릭터 설정 <span class="muted">(선택, 최대 ${LIMITS.worldbook.toLocaleString()}자)</span></span>
        <textarea class="text-input" rows="8" maxlength="${LIMITS.worldbook}" data-worldbook placeholder="예: 중세 판타지. 기사단은 은색 갑옷에 파란 망토. 주인공 아린: 짧은 갈색 머리, 초록 눈, 가죽 조끼."></textarea>
        <span class="muted">요청에 나온 고유명사(인물·지명·종족)는 여기 적힌 외형 묘사로 바뀌어 들어갑니다.</span>
      </label>
      <div class="field-row">
        <label class="field grow">
          <span class="field-label">프롬프트 앞 문구</span>
          <input type="text" class="text-input mono" maxlength="${LIMITS.promptAffix}" data-prefix placeholder="pixel art sprite, {W}x{H}" />
        </label>
      </div>
      <div class="field-row">
        <label class="field grow">
          <span class="field-label">프롬프트 뒤 문구</span>
          <input type="text" class="text-input mono" maxlength="${LIMITS.promptAffix}" data-suffix placeholder="limited palette, dark outline, transparent background" />
        </label>
      </div>
      <p class="muted">비워 두면 흐린 글씨의 기본값을 씁니다. <span class="mono">{W}</span> <span class="mono">{H}</span>는 출력 크기로 바뀝니다.</p>
    `;
    const q = <T extends Element>(sel: string) => panel.querySelector<T>(sel)!;
    const worldbook = q<HTMLTextAreaElement>('[data-worldbook]');
    const prefix = q<HTMLInputElement>('[data-prefix]');
    const suffix = q<HTMLInputElement>('[data-suffix]');
    worldbook.value = ai.worldbook;
    prefix.value = ai.promptPrefix;
    suffix.value = ai.promptSuffix;
    worldbook.addEventListener('input', () => (ai.worldbook = worldbook.value));
    prefix.addEventListener('input', () => (ai.promptPrefix = prefix.value));
    suffix.addEventListener('input', () => (ai.promptSuffix = suffix.value));
  }

  // ── 기본 ──
  private renderBasic(panel: HTMLElement): void {
    panel.innerHTML = `
      <label class="field">
        <span class="field-label">이름</span>
        <input id="profile-name" class="text-input" type="text" maxlength="${LIMITS.name}" required />
      </label>
      <label class="field">
        <span class="field-label">설명 <span class="muted">(선택)</span></span>
        <textarea id="profile-description" class="text-input" rows="4" maxlength="${LIMITS.description}" placeholder="예: 내 게임의 캐릭터용. 외곽선은 가장 어두운 색."></textarea>
      </label>
    `;
    const name = panel.querySelector<HTMLInputElement>('#profile-name')!;
    const description = panel.querySelector<HTMLTextAreaElement>('#profile-description')!;
    name.value = this.draft.name;
    description.value = this.draft.description;
    name.addEventListener('input', () => (this.draft.name = name.value));
    description.addEventListener('input', () => (this.draft.description = description.value));
  }

  // ── 팔레트 ──
  private renderPalette(panel: HTMLElement): void {
    const { colors, locked } = this.draft.palette;
    const duplicates = colors.length - new Set(colors.map((c) => c.hex)).size;
    panel.innerHTML = `
      <div class="switch-row">
        <button type="button" role="switch" class="switch" id="palette-lock" aria-checked="${locked}" ${colors.length === 0 ? 'disabled' : ''}>
          <span class="switch-knob" aria-hidden="true"></span>
        </button>
        <label for="palette-lock" class="switch-label">
          팔레트 고정
          <span class="muted">${colors.length === 0 ? '색이 있어야 고정할 수 있습니다.' : '켜면 팔레트 밖의 색은 칠할 수 없습니다.'}</span>
        </label>
      </div>
      <div class="list-head">
        <span class="field-label">색 <span class="muted mono">${colors.length} / ${LIMITS.colors}</span></span>
        <span class="bar-spacer"></span>
        <button type="button" class="btn btn-small" data-palette-import>.hex · .gpl 가져오기</button>
        <button type="button" class="btn btn-small" data-palette-add ${colors.length >= LIMITS.colors ? 'disabled' : ''}>＋ 색 추가</button>
        <input type="file" accept=".hex,.gpl,.txt" hidden data-palette-file />
      </div>
      ${duplicates > 0 ? `<p class="form-warning">같은 색이 ${duplicates}개 더 있습니다. 저장하면 처음 것 하나만 남습니다.</p>` : ''}
      <ol class="edit-list" data-color-list></ol>
      ${colors.length === 0 ? '<p class="muted">색이 없습니다. 색을 추가하거나 파일을 가져오세요.</p>' : ''}
    `;

    panel.querySelector<HTMLButtonElement>('#palette-lock')!.addEventListener('click', () => {
      this.draft.palette.locked = !this.draft.palette.locked;
      this.renderPalette(panel);
      panel.querySelector<HTMLElement>('#palette-lock')?.focus();
    });
    panel.querySelector('[data-palette-add]')!.addEventListener('click', () => {
      colors.push({ hex: normalizeHex(this.options.suggestColor) ?? '#000000', name: '' });
      this.renderPalette(panel);
      panel.querySelector<HTMLElement>('[data-color-list] li:last-child .hex-input')?.focus();
    });
    const file = panel.querySelector<HTMLInputElement>('[data-palette-file]')!;
    panel.querySelector('[data-palette-import]')!.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const chosen = file.files?.[0];
      file.value = '';
      if (!chosen) return;
      try {
        const parsed = parsePaletteFile(chosen.name, await chosen.text());
        const incoming = parsed.colors.slice(0, LIMITS.colors);
        if (colors.length > 0 && !window.confirm(`지금 팔레트 ${colors.length}색을 가져온 ${incoming.length}색으로 바꿀까요?`)) return;
        this.draft.palette.colors = incoming;
        this.renderPalette(panel);
      } catch (e) {
        this.showError(e instanceof Error ? e.message : '팔레트 파일을 읽지 못했습니다.');
      }
    });

    const list = panel.querySelector<HTMLOListElement>('[data-color-list]')!;
    colors.forEach((color, i) => {
      const n = i + 1;
      const li = document.createElement('li');
      li.className = 'edit-row';
      li.innerHTML = `
        <span class="row-index mono" aria-hidden="true">${n}</span>
        <input type="color" class="color-input" aria-label="색 ${n}" />
        <input type="text" class="text-input hex-input mono" maxlength="7" spellcheck="false" aria-label="색 ${n} HEX" />
        <input type="text" class="text-input name-input" maxlength="${LIMITS.colorName}" placeholder="이름 (선택)" aria-label="색 ${n} 이름" />
        ${this.rowButtons(n, i, colors.length)}
      `;
      const picker = li.querySelector<HTMLInputElement>('.color-input')!;
      const hex = li.querySelector<HTMLInputElement>('.hex-input')!;
      const name = li.querySelector<HTMLInputElement>('.name-input')!;
      picker.value = color.hex;
      hex.value = color.hex.toUpperCase();
      name.value = color.name;
      picker.addEventListener('input', () => {
        color.hex = picker.value.toLowerCase();
        hex.value = color.hex.toUpperCase();
        hex.removeAttribute('aria-invalid');
      });
      hex.addEventListener('input', () => {
        const valid = normalizeHex(hex.value);
        hex.toggleAttribute('aria-invalid', valid === null);
        if (valid) {
          color.hex = valid;
          picker.value = valid;
        }
      });
      // 칸을 떠날 때 잘못된 값이면 마지막으로 맞았던 색으로 되돌린다.
      hex.addEventListener('change', () => {
        hex.value = color.hex.toUpperCase();
        hex.removeAttribute('aria-invalid');
        this.renderPaletteWarningOnly(panel);
      });
      name.addEventListener('input', () => (color.name = name.value));
      this.bindRowButtons(li, colors, i, () => this.renderPalette(panel), '[data-color-list]', '.hex-input', panel);
      list.append(li);
    });
  }

  /** 같은 색 경고만 다시 계산한다(입력 중인 칸의 포커스를 잃지 않게 목록은 그대로 둔다). */
  private renderPaletteWarningOnly(panel: HTMLElement): void {
    const colors = this.draft.palette.colors;
    const duplicates = colors.length - new Set(colors.map((c) => c.hex)).size;
    let warning = panel.querySelector<HTMLElement>('.form-warning');
    if (duplicates === 0) {
      warning?.remove();
      return;
    }
    if (!warning) {
      warning = document.createElement('p');
      warning.className = 'form-warning';
      panel.querySelector('.list-head')!.after(warning);
    }
    warning.textContent = `같은 색이 ${duplicates}개 더 있습니다. 저장하면 처음 것 하나만 남습니다.`;
  }

  // ── 크기 ──
  private renderSize(panel: HTMLElement): void {
    const presets = this.draft.canvasPresets;
    panel.innerHTML = `
      <div class="list-head">
        <span class="field-label">캔버스 크기 프리셋 <span class="muted mono">${presets.length} / ${LIMITS.presets}</span></span>
        <span class="bar-spacer"></span>
        <button type="button" class="btn btn-small" data-preset-add ${presets.length >= LIMITS.presets ? 'disabled' : ''}>＋ 지금 캔버스 크기 추가</button>
      </div>
      <p class="muted">가로·세로는 ${MIN_CANVAS_SIZE}~${MAX_CANVAS_SIZE}픽셀입니다(범위 밖 값은 저장할 때 맞춥니다). 이름을 비우면 '가로×세로'로 보입니다.</p>
      <ol class="edit-list" data-preset-list></ol>
      ${presets.length === 0 ? '<p class="muted">프리셋이 없으면 크기 바에서 직접 입력만 쓸 수 있습니다.</p>' : ''}
    `;
    panel.querySelector('[data-preset-add]')!.addEventListener('click', () => {
      const { width, height } = this.options.suggestSize;
      presets.push({ width, height, label: '' });
      this.renderSize(panel);
      panel.querySelector<HTMLElement>('[data-preset-list] li:last-child .size-w')?.focus();
    });

    const list = panel.querySelector<HTMLOListElement>('[data-preset-list]')!;
    presets.forEach((preset, i) => {
      const n = i + 1;
      const li = document.createElement('li');
      li.className = 'edit-row';
      li.innerHTML = `
        <span class="row-index mono" aria-hidden="true">${n}</span>
        <input type="number" class="num-input mono size-w" min="${MIN_CANVAS_SIZE}" max="${MAX_CANVAS_SIZE}" step="1" aria-label="프리셋 ${n} 가로" />
        <span class="muted" aria-hidden="true">×</span>
        <input type="number" class="num-input mono size-h" min="${MIN_CANVAS_SIZE}" max="${MAX_CANVAS_SIZE}" step="1" aria-label="프리셋 ${n} 세로" />
        <input type="text" class="text-input name-input" maxlength="${LIMITS.presetLabel}" aria-label="프리셋 ${n} 이름" />
        ${this.rowButtons(n, i, presets.length)}
      `;
      const w = li.querySelector<HTMLInputElement>('.size-w')!;
      const h = li.querySelector<HTMLInputElement>('.size-h')!;
      const label = li.querySelector<HTMLInputElement>('.name-input')!;
      w.value = String(preset.width);
      h.value = String(preset.height);
      label.value = preset.label;
      label.placeholder = `${preset.width}×${preset.height}`;
      const sync = () => {
        if (Number.isFinite(w.valueAsNumber)) preset.width = w.valueAsNumber;
        if (Number.isFinite(h.valueAsNumber)) preset.height = h.valueAsNumber;
        label.placeholder = `${w.value}×${h.value}`;
      };
      w.addEventListener('input', sync);
      h.addEventListener('input', sync);
      label.addEventListener('input', () => (preset.label = label.value));
      this.bindRowButtons(li, presets, i, () => this.renderSize(panel), '[data-preset-list]', '.size-w', panel);
      list.append(li);
    });
  }

  // ── 내보내기 ──
  private renderExport(panel: HTMLElement): void {
    const spec = this.draft.export;
    panel.innerHTML = `
      <p class="muted">스프라이트 시트로 내보낼 때 쓰는 규격입니다. 같은 프로필의 작품은 모두 같은 규격으로 나갑니다.</p>
      <div class="field-row">
        <label class="field">
          <span class="field-label">시트 열 수</span>
          <input type="number" class="num-input mono" min="1" max="64" step="1" data-columns />
        </label>
        <label class="field">
          <span class="field-label">프레임 간격 (px)</span>
          <input type="number" class="num-input mono" min="0" max="16" step="1" data-padding />
        </label>
        <label class="field grow">
          <span class="field-label">JSON 형식</span>
          <select class="text-input" data-format disabled>
            <option value="pixel-forge-v1">pixel-forge-v1 (초안)</option>
          </select>
        </label>
      </div>
      <label class="field">
        <span class="field-label">프레임 이름 규칙</span>
        <input type="text" class="text-input mono" maxlength="80" data-pattern />
        <span class="muted"><span class="mono">{animation}</span> 애니메이션 이름 · <span class="mono">{index}</span> 애니메이션 안 순번(1부터) · <span class="mono">{frame}</span> 시트 안 순번(0부터)</span>
        <span class="muted" data-pattern-preview></span>
      </label>
      <p class="muted">간격은 프레임 사이에만 둡니다. 게임 엔진별 JSON 형식은 5단계에서 추가합니다.</p>
    `;
    const q = <T extends Element>(sel: string) => panel.querySelector<T>(sel)!;
    const columns = q<HTMLInputElement>('[data-columns]');
    const padding = q<HTMLInputElement>('[data-padding]');
    const pattern = q<HTMLInputElement>('[data-pattern]');
    const preview = q<HTMLElement>('[data-pattern-preview]');
    columns.value = String(spec.sheetColumns);
    padding.value = String(spec.framePadding);
    pattern.value = spec.frameNamePattern;
    const showPreview = () => {
      const fill = (animation: string, index: number, frame: number) =>
        spec.frameNamePattern.replaceAll('{animation}', animation).replaceAll('{index}', String(index)).replaceAll('{frame}', String(frame));
      preview.textContent = `예: ${fill('대기', 1, 0)}, ${fill('대기', 2, 1)}, ${fill('걷기', 1, 2)}`;
    };
    columns.addEventListener('input', () => {
      if (Number.isFinite(columns.valueAsNumber)) spec.sheetColumns = columns.valueAsNumber;
    });
    padding.addEventListener('input', () => {
      if (Number.isFinite(padding.valueAsNumber)) spec.framePadding = padding.valueAsNumber;
    });
    pattern.addEventListener('input', () => {
      spec.frameNamePattern = pattern.value;
      showPreview();
    });
    showPreview();
  }

  // ── 목록 행 공통: 위·아래·삭제 ──
  private rowButtons(n: number, index: number, length: number): string {
    return `
      <button type="button" class="icon-btn" data-row="up" aria-label="${n}번 위로" title="위로" ${index === 0 ? 'disabled' : ''}>${ICONS.arrowUp}</button>
      <button type="button" class="icon-btn" data-row="down" aria-label="${n}번 아래로" title="아래로" ${index === length - 1 ? 'disabled' : ''}>${ICONS.arrowDown}</button>
      <button type="button" class="icon-btn" data-row="delete" aria-label="${n}번 삭제" title="삭제">${ICONS.trash}</button>
    `;
  }

  /**
   * 위·아래·삭제 버튼. 다시 그린 뒤에도 키보드 초점이 같은 항목을 따라가게 한다.
   * `listSelector`는 목록(ol), `field`는 행에서 초점을 둘 입력칸.
   */
  private bindRowButtons<T>(li: HTMLElement, list: T[], index: number, rerender: () => void, listSelector: string, field: string, panel: HTMLElement): void {
    const row = (n: number) => panel.querySelector<HTMLElement>(`${listSelector} > li:nth-child(${n})`);
    const focusIn = (n: number, button: 'up' | 'down' | null) => {
      const target = row(n);
      const b = button ? target?.querySelector<HTMLButtonElement>(`[data-row="${button}"]`) : null;
      if (b && !b.disabled) b.focus();
      else target?.querySelector<HTMLElement>(field)?.focus();
    };
    li.querySelector('[data-row="up"]')!.addEventListener('click', () => {
      moveItem(list, index, -1);
      rerender();
      focusIn(index, 'up'); // 한 칸 올라간 행 (1부터 세면 index번째)
    });
    li.querySelector('[data-row="down"]')!.addEventListener('click', () => {
      moveItem(list, index, 1);
      rerender();
      focusIn(index + 2, 'down');
    });
    li.querySelector('[data-row="delete"]')!.addEventListener('click', () => {
      list.splice(index, 1);
      rerender();
      if (list.length > 0) focusIn(Math.min(index + 1, list.length), null);
      else panel.querySelector<HTMLElement>('.list-head .btn:not([disabled])')?.focus();
    });
  }
}
