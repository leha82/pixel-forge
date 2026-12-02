import type { ProjectListItem } from '../storage/workspace';
import { PopupMenu } from './menu';

export type ProjectCommand = 'new' | 'rename' | 'delete';

export interface ProjectMenuActions {
  /** 메뉴를 열 때 작품 목록을 읽는다. */
  list(): Promise<ProjectListItem[]>;
  open(id: string): void;
  command(command: ProjectCommand): void;
}

const COMMANDS: ReadonlyArray<{ command: ProjectCommand; label: string }> = [
  { command: 'new', label: '＋ 새 작품' },
  { command: 'rename', label: '이름 바꾸기' },
  { command: 'delete', label: '작품 삭제' },
];

const dateFormat = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** 상단 바의 작품 이름. 누르면 내 작품 목록과 새 작품·이름 바꾸기·삭제가 열린다. */
export class ProjectMenu {
  private readonly actions: ProjectMenuActions;
  private readonly popup: PopupMenu;
  private readonly list: HTMLElement;
  private currentId = '';
  private loadToken = 0;

  constructor(root: HTMLElement, actions: ProjectMenuActions) {
    this.actions = actions;
    root.classList.add('profile-menu');
    root.innerHTML = `
      <button type="button" class="chip chip-button project-chip" aria-controls="project-menu" data-project-chip></button>
      <div class="menu project-list-menu" id="project-menu" role="menu" aria-label="내 작품" hidden>
        <div class="menu-label" aria-hidden="true">내 작품</div>
        <div role="group" aria-label="내 작품" data-project-list></div>
        <div class="menu-sep" role="separator"></div>
        <div role="group" aria-label="작품 명령" data-project-commands></div>
      </div>
    `;
    const button = root.querySelector<HTMLButtonElement>('[data-project-chip]')!;
    const menu = root.querySelector<HTMLElement>('[role="menu"]')!;
    this.list = root.querySelector('[data-project-list]')!;
    this.popup = new PopupMenu(root, button, menu, () => this.load());

    const commands = root.querySelector<HTMLElement>('[data-project-commands]')!;
    for (const { command, label } of COMMANDS) {
      const b = PopupMenu.item(label);
      b.addEventListener('click', () => {
        this.popup.close(false);
        actions.command(command);
      });
      commands.append(b);
    }
  }

  render(name: string, id: string): void {
    this.currentId = id;
    this.popup.button.textContent = name;
    this.popup.button.title = `작품: ${name} (누르면 내 작품 목록)`;
  }

  private note(text: string): HTMLElement {
    const el = document.createElement('div');
    el.className = 'menu-note';
    el.textContent = text;
    return el;
  }

  private load(): void {
    const token = ++this.loadToken;
    this.list.replaceChildren(this.note('불러오는 중…'));
    this.actions.list().then(
      (items) => {
        if (token !== this.loadToken) return;
        this.list.replaceChildren(...items.map((item) => this.row(item)));
        if (items.length === 0) this.list.append(this.note('저장된 작품이 없습니다. 그리면 자동으로 저장됩니다.'));
        this.popup.focusFirst();
      },
      (e: unknown) => {
        console.error(e);
        if (token === this.loadToken) this.list.replaceChildren(this.note('작품 목록을 읽지 못했습니다.'));
      },
    );
  }

  private row(item: ProjectListItem): HTMLButtonElement {
    const { meta } = item;
    const b = PopupMenu.item('', 'menuitemradio');
    b.classList.add('project-item');
    b.setAttribute('aria-checked', String(meta.id === this.currentId));
    const name = document.createElement('span');
    name.className = 'project-item-name';
    name.textContent = meta.name;
    const info = document.createElement('span');
    info.className = 'project-item-info mono';
    const frames = meta.frames.length > 1 ? ` · ${meta.frames.length}프레임` : '';
    info.textContent = `${meta.width}×${meta.height}${frames} · ${dateFormat.format(meta.updatedAt)}${item.pending ? ' · 올릴 변경 있음' : ''}`;
    b.append(name, info);
    b.title = item.pending ? 'Firestore에 아직 올리지 않은 변경이 이 브라우저에 있습니다' : '';
    b.addEventListener('click', () => {
      this.popup.close(true);
      if (meta.id !== this.currentId) this.actions.open(meta.id);
    });
    return b;
  }
}
