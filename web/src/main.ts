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
