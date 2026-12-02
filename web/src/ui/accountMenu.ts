import type { AccountUser } from '../storage/workspace';
import { PopupMenu } from './menu';

/** 로그인 기능 상태: 불러오는 중 / 쓸 수 있음 / 쓸 수 없음(오프라인 등) */
export type AccountAvailability = 'loading' | 'ready' | 'unavailable';

export interface AccountMenuActions {
  signIn(): void;
  signOut(): void;
}

/**
 * 상단 바 오른쪽 계정 버튼. 로그인 전에는 누르면 Google 로그인,
 * 로그인한 뒤에는 이름·메일과 로그아웃 메뉴가 열린다.
 */
export class AccountMenu {
  private readonly actions: AccountMenuActions;
  private readonly root: HTMLElement;
  private readonly button: HTMLButtonElement;
  private readonly popup: PopupMenu;
  private readonly label: HTMLElement;
  private user: AccountUser | null = null;
  private availability: AccountAvailability = 'loading';

  constructor(root: HTMLElement, actions: AccountMenuActions) {
    this.actions = actions;
    this.root = root;
    root.classList.add('account-menu');
    root.innerHTML = `
      <button type="button" class="avatar avatar-button" aria-controls="account-menu" data-account-button></button>
      <div class="menu menu-right" id="account-menu" role="menu" aria-label="계정" hidden>
        <div class="menu-label account-label" data-account-label></div>
        <div class="menu-sep" role="separator"></div>
      </div>
    `;
    this.button = root.querySelector('[data-account-button]')!;
    const menu = root.querySelector<HTMLElement>('[role="menu"]')!;
    this.label = root.querySelector('[data-account-label]')!;
    const signOut = PopupMenu.item('로그아웃');
    signOut.addEventListener('click', () => {
      this.popup.close(false);
      actions.signOut();
    });
    menu.append(signOut);

    // 로그인 전에는 메뉴 대신 바로 로그인한다(PopupMenu보다 먼저 받아 막는다).
    this.button.addEventListener(
      'click',
      (e) => {
        if (this.user) return;
        e.stopImmediatePropagation();
        if (this.availability === 'ready') this.actions.signIn();
      },
      { capture: true },
    );
    this.popup = new PopupMenu(root, this.button, menu);
    this.render();
  }

  set(user: AccountUser | null, availability: AccountAvailability): void {
    this.user = user;
    this.availability = availability;
    if (!user) this.popup.close(false);
    this.render();
  }

  private render(): void {
    const { user, availability, button } = this;
    button.replaceChildren();
    button.classList.toggle('is-signed-in', user !== null);
    button.disabled = !user && availability !== 'ready';
    if (user) {
      const name = user.name || user.email || '계정';
      if (user.photoUrl) {
        const img = document.createElement('img');
        img.src = user.photoUrl;
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => img.replaceWith(document.createTextNode(name.slice(0, 1).toUpperCase())));
        button.append(img);
      } else {
        button.textContent = name.slice(0, 1).toUpperCase();
      }
      const text = `${name}${user.email && user.email !== name ? ` · ${user.email}` : ''}`;
      button.setAttribute('aria-label', `계정: ${text}`);
      button.title = `${text}\nFirebase에 자동 저장 중`;
      this.label.textContent = text;
      return;
    }
    button.textContent = '로그인';
    const hint = {
      loading: '로그인 준비 중…',
      ready: 'Google로 로그인 (작품·프로필을 Firebase에 자동 저장)',
      unavailable: '지금은 로그인할 수 없습니다 (오프라인이거나 Firebase를 불러오지 못함)',
    }[availability];
    button.setAttribute('aria-label', hint);
    button.title = hint;
    this.root.dataset.availability = availability;
  }
}
