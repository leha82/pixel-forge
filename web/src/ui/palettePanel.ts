import { colorToHex, hexToColor, type Color } from '../core/color';
import { LIMITS, type Profile } from '../core/profile';

export interface PalettePanelActions {
  pick(color: Color): void;
  /** 현재 색을 프로필 팔레트에 넣는다(고정이 꺼져 있을 때). */
  addCurrent(): void;
  edit(): void;
}

/** 오른쪽 "팔레트" 탭: 현재 프로필의 색 칩. 누르면 그 색으로 칠한다. */
export class PalettePanel {
  private readonly actions: PalettePanelActions;
  private readonly count: HTMLElement;
  private readonly badge: HTMLElement;
  private readonly grid: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly currentSwatch: HTMLElement;
  private readonly currentHex: HTMLElement;
  private readonly currentName: HTMLElement;
  private readonly addButton: HTMLButtonElement;
  private readonly lockNote: HTMLElement;

  constructor(root: HTMLElement, actions: PalettePanelActions) {
    this.actions = actions;
    root.innerHTML = `
      <div class="palette-head">
        <h2 class="panel-title">팔레트</h2>
        <span class="muted mono" data-palette-count></span>
        <span class="badge" data-palette-badge></span>
        <span class="bar-spacer"></span>
        <button type="button" class="btn btn-small" data-palette-edit>편집</button>
      </div>
      <div class="swatches" role="group" aria-label="팔레트 색 (방향키로 이동)" data-swatches></div>
      <p class="muted palette-empty" data-palette-empty hidden>팔레트가 비어 있습니다. <b>편집</b>에서 색을 추가하거나 .hex·.gpl 파일을 가져오세요.</p>
      <div class="current-color">
        <span class="current-swatch" data-current-swatch aria-hidden="true"></span>
        <div class="current-text">
          <span class="mono" data-current-hex></span>
          <span class="muted" data-current-name></span>
        </div>
        <span class="bar-spacer"></span>
        <button type="button" class="btn btn-small" data-palette-add>팔레트에 추가</button>
      </div>
      <p class="muted lock-note" data-lock-note hidden>팔레트 고정 중입니다. 팔레트 밖의 색은 쓸 수 없고, 스포이트로 집은 색도 가장 가까운 팔레트 색으로 바뀝니다.</p>
    `;
    const q = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
    this.count = q('[data-palette-count]');
    this.badge = q('[data-palette-badge]');
    this.grid = q('[data-swatches]');
    this.empty = q('[data-palette-empty]');
    this.currentSwatch = q('[data-current-swatch]');
    this.currentHex = q('[data-current-hex]');
    this.currentName = q('[data-current-name]');
    this.addButton = q('[data-palette-add]');
    this.lockNote = q('[data-lock-note]');

    q<HTMLButtonElement>('[data-palette-edit]').addEventListener('click', () => actions.edit());
    this.addButton.addEventListener('click', () => actions.addCurrent());
    this.grid.addEventListener('keydown', (e) => this.onGridKey(e));
  }

  render(profile: Profile, current: Color): void {
    const { colors, locked } = profile.palette;
    const currentHex = colorToHex(current);
    const match = colors.find((c) => c.hex === currentHex);

    this.count.textContent = `${colors.length}색`;
    this.badge.textContent = locked ? '고정' : '자유';
    this.badge.classList.toggle('badge-locked', locked);
    this.badge.title = locked ? '팔레트 밖의 색은 쓸 수 없습니다' : '팔레트 밖의 색도 쓸 수 있습니다';
    this.empty.hidden = colors.length > 0;
    this.lockNote.hidden = !locked;

    const focusedIndex = this.grid.contains(document.activeElement)
      ? [...this.grid.children].indexOf(document.activeElement as Element)
      : -1;
    const tabIndex = Math.max(0, match ? colors.indexOf(match) : 0);
    this.grid.replaceChildren(
      ...colors.map((c, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'swatch';
        b.style.background = c.hex;
        const label = c.name ? `${c.hex.toUpperCase()} ${c.name}` : c.hex.toUpperCase();
        b.setAttribute('aria-label', label);
        b.title = label;
        b.setAttribute('aria-pressed', String(c === match));
        b.tabIndex = i === tabIndex ? 0 : -1;
        b.addEventListener('click', () => this.actions.pick(hexToColor(c.hex)));
        return b;
      }),
    );
    if (focusedIndex >= 0) (this.grid.children[Math.min(focusedIndex, colors.length - 1)] as HTMLElement | undefined)?.focus();

    this.currentSwatch.style.background = currentHex;
    this.currentHex.textContent = currentHex.toUpperCase();
    this.currentName.textContent = match ? match.name || '팔레트 색' : '팔레트에 없는 색';
    this.addButton.hidden = locked || match !== undefined;
    this.addButton.disabled = colors.length >= LIMITS.colors;
    this.addButton.title = this.addButton.disabled ? `팔레트는 ${LIMITS.colors}색까지입니다` : '현재 색을 프로필 팔레트에 넣습니다';
  }

  /** 방향키로 칩 사이를 옮겨 다닌다(포커스만 옮기고, Enter·Space로 고른다). */
  private onGridKey(e: KeyboardEvent): void {
    const items = [...this.grid.children] as HTMLElement[];
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    const columns = getComputedStyle(this.grid).gridTemplateColumns.split(' ').length || 1;
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    let next: number;
    if (e.key in step) next = index + step[e.key]!;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    else return;
    e.preventDefault();
    const target = items[Math.min(Math.max(next, 0), items.length - 1)]!;
    for (const item of items) item.tabIndex = item === target ? 0 : -1;
    target.focus();
  }
}
