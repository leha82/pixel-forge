import './styles.css';
import type { Cloud, CloudUser } from './storage/cloud';
import { openDatabase } from './storage/db';
import { LOCAL_OWNER } from './storage/localProjects';
import { StorageEnv, Workspace, type AdoptResult } from './storage/workspace';
import { App } from './ui/app';

type CloudModule = typeof import('./storage/cloud');
interface CloudHandle {
  mod: CloudModule;
  cloud: Cloud;
}

/** 로그인했던 브라우저에서 로그인 상태를 확인할 때까지 기다리는 최대 시간 */
const AUTH_WAIT_MS = 8000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}

async function openCloudWorkspace(
  env: StorageEnv,
  handle: CloudHandle,
  user: CloudUser,
): Promise<{ workspace: Workspace; adopted: AdoptResult }> {
  const profiles = handle.cloud.profiles(user.uid, env.settings, (e) => console.warn('프로필을 Firebase에 올리지 못했습니다.', e));
  return Workspace.cloud(env, user, profiles, handle.cloud.projects(user.uid), handle.mod.classifyCloudError, handle.cloud.jobs(user.uid));
}

async function start(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) throw new Error('#app 요소가 없습니다.');

  // 시크릿 창 등에서 IndexedDB를 못 쓰면 메모리에만 두고 계속한다.
  let db: IDBDatabase | null = null;
  try {
    db = await openDatabase();
  } catch (e) {
    console.warn('IndexedDB를 쓸 수 없습니다.', e);
  }
  const env = new StorageEnv(db);
  const lastOwner = await env.settings.getString('lastOwner').catch(() => null);

  // Firebase는 무거워서 따로 불러온다. 오프라인에서 처음 열었으면 실패할 수 있다(그때는 로그인 없이).
  const cloudReady: Promise<CloudHandle | null> = import('./storage/cloud')
    .then((mod) => ({ mod, cloud: mod.Cloud.init() }))
    .catch((e: unknown) => {
      console.warn('Firebase를 불러오지 못했습니다.', e);
      return null;
    });
  const firstUser: Promise<CloudUser | null> = cloudReady.then((handle) =>
    handle
      ? new Promise<CloudUser | null>((resolve) => {
          let done = false;
          const stop = handle.cloud.onUser((user) => {
            if (done) return;
            done = true;
            resolve(user);
            queueMicrotask(() => stop());
          });
        })
      : null,
  );

  // 지난번에 로그인해 있었으면 그 계정의 작품으로 시작한다(로그인 확인을 잠깐 기다림).
  let workspace: Workspace | null = null;
  if (lastOwner && lastOwner !== LOCAL_OWNER) {
    const user = await withTimeout(firstUser, AUTH_WAIT_MS);
    const handle = await withTimeout(cloudReady, 0);
    if (user && handle) {
      try {
        workspace = (await openCloudWorkspace(env, handle, user)).workspace;
      } catch (e) {
        console.warn('Firebase에서 작업 공간을 열지 못했습니다.', e);
      }
    }
  }
  workspace ??= await Workspace.local(env);

  let app: App | null = null;
  const notify = (message: string) => app?.notify(message);
  app = new App(root, env, workspace, {
    signIn: () => {
      void cloudReady.then(async (handle) => {
        if (!handle) return;
        try {
          await handle.cloud.signIn();
        } catch (e) {
          // 사용자가 로그인 창을 닫은 것이면 조용히 넘어간다.
          const message = handle.mod.signInErrorMessage(e);
          if (message) {
            console.warn('로그인 실패', e);
            notify(message);
          }
        }
      });
    },
    signOut: () => {
      void cloudReady.then(async (handle) => {
        if (!handle || !app) return;
        await app.flushSaves();
        await handle.cloud.signOut();
      });
    },
  });
  // 개발 서버에서만: 브라우저 자동 점검(playwright)이 앱을 만질 수 있게 둔다. 배포본에는 없다.
  if (import.meta.env.DEV) (window as unknown as { __pixelforge: App }).__pixelforge = app;
  await app.openStartProject();
  await env.settings.set('lastOwner', workspace.owner).catch(() => undefined);

  const handle = await cloudReady;
  if (!handle) {
    app.setAccountAvailability('unavailable');
    return;
  }
  app.setAccountAvailability('ready');

  // 로그인 상태가 바뀔 때마다(처음 한 번 포함) 그 주인의 프로필·작품으로 바꾼다. 차례로 처리한다.
  const current = app;
  let chain = Promise.resolve();
  const follow = async (user: CloudUser | null): Promise<void> => {
    if ((user?.uid ?? LOCAL_OWNER) === current.owner) return;
    if (!user) {
      await current.switchWorkspace(await Workspace.local(env), null);
      return;
    }
    try {
      const { workspace: next, adopted } = await openCloudWorkspace(env, handle, user);
      await current.switchWorkspace(next, adopted);
    } catch (e) {
      console.error('Firebase에서 작업 공간을 열지 못했습니다.', e);
      if (errorCode(e) === 'permission-denied') {
        // 보안 규칙이 아직 없거나 틀렸다. 로그인 상태와 화면이 어긋나지 않게 로그아웃한다.
        current.notify('Firebase 보안 규칙에 막혀 로그인을 취소했습니다. 콘솔의 Firestore 규칙을 확인해 주세요.');
        await handle.cloud.signOut().catch(() => undefined);
      } else {
        current.notify('Firebase에 연결하지 못해 이 브라우저에만 저장합니다. 연결된 뒤 새로고침해 주세요.');
      }
    }
  };
  handle.cloud.onUser((user) => {
    chain = chain.then(() => follow(user)).catch((e: unknown) => console.error(e));
  });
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
