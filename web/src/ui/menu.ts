/**
 * 버튼을 누르면 열리는 메뉴(role="menu")의 열기·닫기와 키보드 조작.
 * 위·아래 화살표로 옮기고 Esc로 닫는다. 바깥을 누르면 닫힌다.
 */
export class PopupMenu {
  readonly button: HTMLButtonElement;
  readonly menu: HTMLElement;
  private readonly onOpen: (() => void) | undefined;

  constructor(root: HTMLElement, button: HTMLButtonElement, menu: HTMLElement, onOpen?: () => void) {
    this.button = button;
    this.menu = menu;
    this.onOpen = onOpen;
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => (menu.hidden ? this.open() : this.close(true)));
    button.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && menu.hidden) {
        e.preventDefault();
        this.open();
      }
    });
    menu.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('pointerdown', (e) => {
      if (!menu.hidden && !root.contains(e.target as Node)) this.close(false);
    });
  }

  get isOpen(): boolean {
    return !this.menu.hidden;
  }

  /** 메뉴 항목 버튼 하나 */
  static item(label: string, role: 'menuitem' | 'menuitemradio' = 'menuitem'): HTMLButtonElement {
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

  open(): void {
    this.menu.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.onOpen?.();
    this.focusFirst();
  }

  /** 항목을 다시 그린 뒤 포커스를 맞춘다. */
  focusFirst(): void {
    if (this.menu.hidden) return;
    const checked = this.menu.querySelector<HTMLButtonElement>('[aria-checked="true"]:not(:disabled)');
    (checked ?? this.items[0])?.focus();
  }

  close(returnFocus: boolean): void {
    if (this.menu.hidden) return;
    this.menu.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
    if (returnFocus) this.button.focus();
  }

  private onKey(e: KeyboardEvent): void {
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
    if (next === null || items.length === 0) return;
    e.preventDefault();
    items[next]?.focus();
  }
}
