import { describe, expect, it } from 'vitest';
import { ProfileError, defaultProfileData } from '../core/profile';
import { MemoryBackend, ProfileLibrary } from './profileLibrary';

describe('ProfileLibrary', () => {
  it('처음 열면 "기본" 프로필을 만들어 현재 프로필로 삼는다', async () => {
    const backend = new MemoryBackend();
    const lib = await ProfileLibrary.open(backend);
    expect(lib.profiles).toHaveLength(1);
    expect(lib.current.name).toBe('기본');
    expect(await backend.getCurrentId()).toBe(lib.current.id);
    expect(await backend.loadAll()).toHaveLength(1);
  });

  it('저장된 옛 프로필은 빠진 항목을 채워 다시 저장하고, 읽을 수 없는 것은 건너뛴다', async () => {
    const backend = new MemoryBackend([{ id: 'old', name: '옛 프로필', createdAt: 5 }, { name: 'id 없음' }]);
    const lib = await ProfileLibrary.open(backend);
    expect(lib.profiles.map((p) => p.name)).toEqual(['옛 프로필']);
    const [stored] = (await backend.loadAll()) as Array<{ canvasPresets: unknown[] }>;
    expect(stored!.canvasPresets).toHaveLength(5);
  });

  it('만들기·고치기·지우기, 마지막 하나는 지우지 않는다', async () => {
    const lib = await ProfileLibrary.open(new MemoryBackend());
    const first = lib.current;
    const second = await lib.create(defaultProfileData('기본')); // 이름이 겹치면 번호
    expect(second.name).toBe('기본 (2)');
    expect(lib.current.id).toBe(second.id);

    const edited = await lib.update(second.id, { ...second, name: '도트 게임', palette: { colors: [], locked: true } });
    expect(edited.name).toBe('도트 게임');
    expect(edited.palette.locked).toBe(false);
    expect(edited.createdAt).toBe(second.createdAt);

    expect(await lib.remove(second.id)).toBe(true);
    expect(lib.current.id).toBe(first.id);
    expect(lib.canRemove).toBe(false);
    expect(await lib.remove(first.id)).toBe(false);
  });

  it('JSON으로 내보내고 가져온다', async () => {
    const lib = await ProfileLibrary.open(new MemoryBackend());
    const { fileName, json } = lib.exportJson(lib.current.id);
    expect(fileName).toBe('기본.pixelforge-profile.json');
    const imported = await lib.importJson(json);
    expect(imported.name).toBe('기본 (2)');
    expect(imported.palette).toEqual(lib.profiles[0]!.palette);
    await expect(lib.importJson('[]')).rejects.toThrow(ProfileError);
    expect(lib.profiles).toHaveLength(2);
  });

  it('현재 프로필을 바꾸면 저장소에도 남는다', async () => {
    const backend = new MemoryBackend();
    const lib = await ProfileLibrary.open(backend);
    const first = lib.current;
    await lib.create(defaultProfileData('둘째'));
    await lib.setCurrent(first.id);
    const reopened = await ProfileLibrary.open(backend);
    expect(reopened.current.id).toBe(first.id);
    expect(reopened.profiles).toHaveLength(2);
  });
});
