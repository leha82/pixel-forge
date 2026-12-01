import type { Profile } from '../core/profile';

export type ProfileCommand = 'new' | 'edit' | 'import' | 'export' | 'delete';

export interface ProfileMenuActions {
  select(id: string): void;
  command(command: ProfileCommand): void;
}

const COMMANDS: ReadonlyArray<{ command: ProfileCommand; label: string }> = [
  { command: 'new', label: '＋ 새 프로필' },
  { command: 'edit', label: '프로필 편집' },
  { command: 'import', label: 'JSON 가져오기' },
  { command: 'export', label: 'JSON 내보내기' },
  { command: 'delete', label: '프로필 삭제' },
];

/** 상단 바의 프로필 칩. 누르면 프로필 목록과 명령 메뉴가 열린다. */
export class ProfileMenu {
  private readonly actions: ProfileMenuActions;
  private readonly chip: HTMLButtonElement;
  private readonly menu: HTMLElement;
  private readonly list: HTMLElement;
  private readonly commandButtons = new Map<ProfileCommand, HTMLButtonElement>();

  constructor(root: HTMLElement, actions: ProfileMenuActions) {
    this.actions = actions;
    root.classList.add('profile-menu');
    root.innerHTML = `
      <button type="button" class="chip chip-button" aria-haspopup="menu" aria-expanded="false" aria-controls="profile-menu" data-profile-chip></button>
      <div class="menu" id="profile-menu" role="menu" aria-label="작업 프로필" hidden>
        <div class="menu-label" aria-hidden="true">내 프로필</div>
        <div role="group" aria-label="내 프로필" data-profile-list></div>
        <div class="menu-sep" role="separator"></div>
        <div role="group" aria-label="프로필 명령" data-profile-commands></div>
      </div>
    `;
    this.chip = root.querySelector('[data-profile-chip]')!;
    this.menu = root.querySelector('[role="menu"]')!;
    this.list = root.querySelector('[data-profile-list]')!;

    const commands = root.querySelector<HTMLElement>('[data-profile-commands]')!;
    for (const { command, label } of COMMANDS) {
      const b = this.item('menuitem', label);
      b.addEventListener('click', () => {
        this.close(false);
        actions.command(command);
      });
      commands.append(b);
      this.commandButtons.set(command, b);
    }

    this.chip.addEventListener('click', () => (this.menu.hidden ? this.open() : this.close(true)));
    this.chip.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && this.menu.hidden) {
        e.preventDefault();
        this.open();
      }
    });
    this.menu.addEventListener('keydown', (e) => this.onMenuKey(e));
    document.addEventListener('pointerdown', (e) => {
      if (!this.menu.hidden && !root.contains(e.target as Node)) this.close(false);
    });
  }

  render(profiles: readonly Profile[], current: Profile, canDelete: boolean): void {
    this.chip.textContent = `프로필 · ${current.name}`;
    this.chip.title = `작업 프로필: ${current.name} (누르면 목록)`;
    this.list.replaceChildren(
      ...profiles.map((p) => {
        const b = this.item('menuitemradio', p.name);
        b.setAttribute('aria-checked', String(p.id === current.id));
        b.addEventListener('click', () => {
          this.close(true);
          this.actions.select(p.id);
        });
        return b;
      }),
    );
    const del = this.commandButtons.get('delete')!;
    del.disabled = !canDelete;
    del.title = canDelete ? '' : '프로필은 하나 이상 있어야 합니다';
  }

  private item(role: 'menuitem' | 'menuitemradio', label: string): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'menu-item';
    b.setAttribute('role', role);
    b.tabIndex = -1;
    b.textContent = label;
    return b;
  }

  private get items(): HTMLButtonElement[] {
    return [...this.menu.querySelectorAll<HTMLButtonElement>('.menu-item')].filter((b) => !b.disabled);
  }

  private open(): void {
    this.menu.hidden = false;
    this.chip.setAttribute('aria-expanded', 'true');
    const checked = this.menu.querySelector<HTMLElement>('[aria-checked="true"]');
    (checked ?? this.items[0])?.focus();
  }

  private close(returnFocus: boolean): void {
    if (this.menu.hidden) return;
    this.menu.hidden = true;
    this.chip.setAttribute('aria-expanded', 'false');
    if (returnFocus) this.chip.focus();
  }

  private onMenuKey(e: KeyboardEvent): void {
    const items = this.items;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | null = null;
    if (e.key === 'ArrowDown') next = (index + 1) % items.length;
    else if (e.key === 'ArrowUp') next = (index - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    else if (e.key === 'Escape') {
      e.preventDefault();
      this.close(true);
      return;
    } else if (e.key === 'Tab') {
      this.close(false);
      return;
    }
    if (next === null) return;
    e.preventDefault();
    items[next]?.focus();
  }
}
