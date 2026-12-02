import { describe, expect, it, vi } from 'vitest';
import { PixelDocument } from '../core/document';
import { decodePng, encodePng } from '../core/png';
import { PixelImage } from '../core/pixelImage';
import { defaultProfileData, type Profile } from '../core/profile';
import { celId, documentCels, documentStructure, type ProjectMeta } from '../core/project';
import { AutoSaver, type CelWrite, type SaveState, type SaveTarget } from './autosave';
import { LOCAL_OWNER } from './localProjects';
import { MemoryBackend } from './profileLibrary';
import { StorageEnv, Workspace, type RemoteProjects } from './workspace';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function metaOf(doc: PixelDocument, extra: Partial<ProjectMeta> = {}): ProjectMeta {
  return {
    schemaVersion: 1,
    id: 'p1',
    name: '작품',
    profileId: 'prof',
    createdAt: 1,
    updatedAt: 1,
    ...documentStructure(doc),
    ...extra,
  };
}

/** 쓴 내용을 기록하는 저장 대상 */
class RecordingTarget implements SaveTarget {
  writes: Array<{ meta: ProjectMeta; puts: string[]; removes: string[] }> = [];
  fail: unknown = null;
  classify?: SaveTarget['classify'];
  available?: SaveTarget['available'];
  async write(meta: ProjectMeta, puts: readonly CelWrite[], removes: readonly string[]): Promise<void> {
    if (this.fail) throw this.fail;
    this.writes.push({ meta, puts: puts.map((p) => p.id).sort(), removes: [...removes].sort() });
  }
}

function saverFor(doc: PixelDocument, target: SaveTarget, states: SaveState[] = []) {
  const info = { updatedAt: 1 };
  const saver = new AutoSaver(
    target,
    { meta: () => metaOf(doc, { updatedAt: info.updatedAt }), cels: () => documentCels(doc) },
    { delayMs: 5, maxDelayMs: 50 },
    (s) => states.push(s),
  );
  const touch = () => {
    info.updatedAt++;
    saver.touch();
  };
  return { saver, touch };
}

describe('자동 저장', () => {
  it('바뀐 그림만 쓰고, 빈 그림은 쓰지 않는다', async () => {
    const doc = new PixelDocument(8, 8);
    const target = new RecordingTarget();
    const { saver, touch } = saverFor(doc, target);
    saver.baseline();

    doc.addLayer(); // 레이어 2 (빈 그림)
    doc.activeImage.setAt(0, 0xff000000);
    touch();
    await saver.flush();
    expect(target.writes).toHaveLength(1);
    expect(target.writes[0]!.puts).toEqual(['2_1']);

    // 바뀐 것이 없으면 쓰지 않는다.
    await saver.flush();
    expect(target.writes).toHaveLength(1);

    // 다른 레이어를 칠하면 그 그림만
    doc.setActiveLayer(1);
    doc.activeImage.setAt(1, 0xff00ff00);
    touch();
    await saver.flush();
    expect(target.writes[1]!.puts).toEqual(['1_1']);
    expect(saver.dirty).toBe(false);
  });

  it('지운 레이어의 그림과 비운 그림은 지우고, 되돌리면 다시 쓴다', async () => {
    const doc = new PixelDocument(8, 8);
    const target = new RecordingTarget();
    const { saver, touch } = saverFor(doc, target);
    saver.baseline();
    const layer = doc.addLayer()!;
    doc.activeImage.setAt(0, 0xff000000);
    touch();
    await saver.flush();

    const before = doc.snapshot();
    doc.removeLayer(layer.id);
    touch();
    await saver.flush();
    expect(target.writes.at(-1)!.removes).toEqual([`${layer.id}_1`]);

    doc.restore(before); // 실행 취소
    touch();
    await saver.flush();
    expect(target.writes.at(-1)!.puts).toEqual([`${layer.id}_1`]);

    doc.activeImage.setAt(0, 0); // 지워서 빈 그림
    touch();
    await saver.flush();
    expect(target.writes.at(-1)!.removes).toEqual([`${layer.id}_1`]);
    expect(target.writes.at(-1)!.puts).toEqual([]);
  });

  it('크기를 바꿔 그림 객체가 바뀌면 다시 쓴다', async () => {
    const doc = new PixelDocument(8, 8);
    doc.activeImage.setAt(0, 0xff000000);
    const target = new RecordingTarget();
    const { saver, touch } = saverFor(doc, target);
    saver.baseline();
    const cel = doc.cel(1, 1);
    const bigger = new PixelImage(8, 8);
    bigger.data.set(cel.image.data);
    cel.image = bigger;
    touch();
    await saver.flush();
    expect(target.writes[0]!.puts).toEqual(['1_1']);
  });

  it('조용해지면 저절로 저장하고, 실패하면 정한 시간 뒤 다시 한다', async () => {
    const doc = new PixelDocument(8, 8);
    const target = new RecordingTarget();
    const states: SaveState[] = [];
    target.fail = new Error('잠깐 실패');
    let classified = 0;
    target.classify = () => {
      classified++;
      return { state: { kind: 'quota' }, retryMs: 200 };
    };
    const { saver, touch } = saverFor(doc, target, states);
    saver.baseline();
    doc.activeImage.setAt(0, 0xff000000);
    touch();
    expect(saver.state.kind).toBe('pending');
    await vi.waitFor(() => expect(classified).toBe(1), { timeout: 1000, interval: 5 });
    expect(saver.state.kind).toBe('quota');
    // 실패해 기다리는 동안 더 그려도 바로 두드리지 않는다.
    touch();
    await wait(50);
    expect(classified).toBe(1);

    target.fail = null;
    await vi.waitFor(() => expect(target.writes).toHaveLength(1), { timeout: 2000, interval: 10 });
    await vi.waitFor(() => expect(saver.state.kind).toBe('saved'), { timeout: 1000, interval: 5 });
    expect(states.map((s) => s.kind)).toContain('saving');
  });

  it('`forget`하면 모두 올리고 저장소에만 있던 그림은 지운다', async () => {
    const doc = new PixelDocument(8, 8);
    doc.activeImage.setAt(0, 0xff000000);
    const target = new RecordingTarget();
    const { saver } = saverFor(doc, target);
    saver.forget(['9_9']);
    await saver.flush();
    expect(target.writes[0]).toMatchObject({ puts: ['1_1'], removes: ['9_9'] });
  });

  it('오프라인이면 쓰지 않고 retry()를 기다린다', async () => {
    const doc = new PixelDocument(8, 8);
    const target = new RecordingTarget();
    let online = false;
    target.available = () => online;
    const { saver, touch } = saverFor(doc, target);
    saver.baseline();
    doc.activeImage.setAt(0, 0xff000000);
    touch();
    await saver.flush();
    expect(saver.state.kind).toBe('offline');
    expect(target.writes).toHaveLength(0);
    online = true;
    saver.retry();
    await wait(5);
    await saver.flush();
    expect(target.writes).toHaveLength(1);
  });
});

/** Firestore 대신 쓰는 가짜 */
class FakeRemote implements RemoteProjects {
  projects = new Map<string, ProjectMeta>();
  celStore = new Map<string, Map<string, Uint8Array>>();
  reads = 0;
  offline = false;
  async list() {
    if (this.offline) throw new Error('offline');
    return [...this.projects.values()];
  }
  async meta(id: string) {
    if (this.offline) throw new Error('offline');
    return this.projects.get(id) ?? null;
  }
  async cels(id: string) {
    const cels = this.celStore.get(id) ?? new Map();
    this.reads += cels.size;
    return new Map(cels);
  }
  async write(meta: ProjectMeta, puts: readonly CelWrite[], removes: readonly string[]) {
    if (this.offline) throw new Error('offline');
    this.projects.set(meta.id, meta);
    const cels = this.celStore.get(meta.id) ?? new Map<string, Uint8Array>();
    for (const p of puts) cels.set(p.id, p.png);
    for (const id of removes) cels.delete(id);
    this.celStore.set(meta.id, cels);
  }
  async remove(id: string) {
    this.projects.delete(id);
    this.celStore.delete(id);
  }
}

const USER = { uid: 'u1', name: '사용자', email: '', photoUrl: null };
const classify = () => ({ state: { kind: 'error' as const, message: 'x' }, retryMs: null });

async function storedProject(env: StorageEnv, owner: string, meta: ProjectMeta, cels: Map<string, Uint8Array>, pending = false) {
  await env.cache(owner).replace(meta, cels, pending);
}

describe('작업 공간 (로그인 전후)', () => {
  it('로그인하면 브라우저에서 만든 작품·프로필을 계정으로 옮긴다', async () => {
    const env = new StorageEnv(null);
    const local = await Workspace.local(env); // "기본" 프로필이 생긴다
    const custom: Profile = { ...defaultProfileData('내 게임'), id: 'custom', createdAt: 5, updatedAt: 5 };
    await env.localProfiles.put(custom);

    const doc = new PixelDocument(16, 24);
    doc.activeImage.setAt(0, 0xff112233);
    const drawn = metaOf(doc, { id: 'drawn', profileId: local.library.current.id });
    await storedProject(env, LOCAL_OWNER, drawn, new Map([['1_1', await encodePng(doc.activeImage)]]));
    const empty = metaOf(new PixelDocument(16, 24), { id: 'empty', name: '새 작품' });
    await storedProject(env, LOCAL_OWNER, empty, new Map());

    // 계정에는 이미 다른 기기에서 쓰던 "기본"과 같은 내용의 프로필이 있다.
    const remoteProfiles = new MemoryBackend([{ ...defaultProfileData(), id: 'cloud-default', createdAt: 1, updatedAt: 1 }]);
    const remote = new FakeRemote();
    const { workspace, adopted } = await Workspace.cloud(env, USER, remoteProfiles, remote, classify);

    expect(adopted.projects).toBe(1);
    expect(adopted.profiles).toBe(1); // "내 게임"만 올리고 "기본"은 계정 것으로 합침
    expect(workspace.library.profiles.map((p) => p.name).sort()).toEqual(['기본', '내 게임']);
    const moved = await env.cache('u1').get('drawn');
    expect(moved).toMatchObject({ cloudPending: true, meta: { profileId: 'cloud-default' } });
    expect(await env.cache('u1').get('empty')).toBeNull();
    expect(await env.cache(LOCAL_OWNER).list()).toEqual([]);
    expect(await env.localProfiles.loadAll()).toEqual([]);

    // 목록에 올리지 못한 작품도 보이고, pushPending으로 올린다.
    expect((await workspace.listProjects()).map((p) => [p.meta.id, p.pending])).toEqual([['drawn', true]]);
    expect(await workspace.pushPending(null)).toBe(1);
    expect(remote.projects.get('drawn')?.profileId).toBe('cloud-default');
    expect(remote.celStore.get('drawn')?.has('1_1')).toBe(true);
    expect((await env.cache('u1').get('drawn'))?.cloudPending).toBe(false);
  });

  it('Firestore에서 열고, 사본이 같은 시점이면 그림을 다시 받지 않는다', async () => {
    const env = new StorageEnv(null);
    const remote = new FakeRemote();
    const doc = new PixelDocument(16, 24);
    doc.activeImage.setAt(3, 0xff445566);
    const meta = metaOf(doc, { updatedAt: 10 });
    await remote.write(meta, [{ id: '1_1', png: await encodePng(doc.activeImage) }, { id: '7_7', png: await encodePng(doc.activeImage) }], []);
    const { workspace } = await Workspace.cloud(env, USER, new MemoryBackend(), remote, classify);

    const first = await workspace.loadProject('p1');
    expect(first?.cloud).toEqual({ mode: 'synced', orphanIds: ['7_7'] });
    expect(first?.images.get(celId(1, 1))?.getAt(3)).toBe(0xff445566);
    expect(remote.reads).toBe(2);

    const second = await workspace.loadProject('p1');
    expect(remote.reads).toBe(2); // 사본 사용
    expect(second?.images.get('1_1')?.getAt(3)).toBe(0xff445566);

    // 다른 기기에서 고쳐 시점이 바뀌면 다시 받는다.
    remote.projects.set('p1', { ...meta, updatedAt: 20 });
    await workspace.loadProject('p1');
    expect(remote.reads).toBe(4);

    // 오프라인이면 사본으로 연다.
    remote.offline = true;
    expect((await workspace.loadProject('p1'))?.meta.id).toBe('p1');
    expect((await workspace.listProjects()).map((p) => p.meta.id)).toEqual(['p1']);

    // 다른 기기에서 지운 작품은 사본도 지운다.
    remote.offline = false;
    await remote.remove('p1');
    expect(await workspace.loadProject('p1')).toBeNull();
    expect(await env.cache('u1').get('p1')).toBeNull();
  });

  it('올리지 못한 변경이 있는 사본은 그대로 열고 올릴 것으로 표시한다', async () => {
    const env = new StorageEnv(null);
    const remote = new FakeRemote();
    const doc = new PixelDocument(16, 24);
    const png = await encodePng(doc.activeImage);
    await storedProject(env, 'u1', metaOf(doc, { updatedAt: 50 }), new Map([['1_1', png]]), true);
    await remote.write(metaOf(doc, { updatedAt: 40 }), [], []);
    const { workspace } = await Workspace.cloud(env, USER, new MemoryBackend(), remote, classify);
    const loaded = await workspace.loadProject('p1');
    expect(loaded?.cloud).toEqual({ mode: 'push' });
    expect(loaded?.meta.updatedAt).toBe(50);
    expect((await decodePng(png)).width).toBe(16);
  });
});
