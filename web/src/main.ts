import './styles.css';
import { IndexedDbBackend } from './storage/indexedDbBackend';
import { MemoryBackend, ProfileLibrary, type ProfileBackend } from './storage/profileLibrary';
import { App } from './ui/app';

async function start(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) throw new Error('#app 요소가 없습니다.');

  // 시크릿 창 등에서 IndexedDB를 못 쓰면 메모리에만 두고 계속한다.
  let backend: ProfileBackend;
  let persistent = true;
  try {
    backend = await IndexedDbBackend.open();
  } catch (e) {
    console.warn('IndexedDB를 쓸 수 없습니다.', e);
    backend = new MemoryBackend();
    persistent = false;
  }
  const library = await ProfileLibrary.open(backend);
  new App(root, library, { persistent });
}

void start();

// 배포본에서만 서비스 워커를 켠다(한 번 연 뒤에는 오프라인에서도 열림). 개발 서버에서는 캐시가 방해되므로 끈다.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch((e: unknown) => {
      console.warn('서비스 워커를 등록하지 못했습니다.', e);
    });
  });
}
