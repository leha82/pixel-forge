import { describe, expect, it } from 'vitest';
import { TRANSPARENT, hexToColor, rgba } from './color';
import { PixelDocument } from './document';
import { History } from './history';
import { countOffPalette, nearestColor, parseGplPalette, parseHexPalette, parsePaletteFile, remapImage } from './palette';
import {
  LIMITS,
  ProfileError,
  defaultProfileData,
  normalizeHex,
  normalizeProfileData,
  profileFileName,
  profileFromJson,
  profileToJson,
  uniqueName,
} from './profile';

describe('프로필 규격 맞추기', () => {
  it('기본 프로필: DB32 32색, 고정 꺼짐, 프리셋 5개', () => {
    const p = defaultProfileData();
    expect(p.name).toBe('기본');
    expect(p.palette.colors).toHaveLength(32);
    expect(p.palette.locked).toBe(false);
    expect(p.canvasPresets.map((c) => `${c.width}x${c.height}`)).toEqual(['16x24', '32x48', '64x96', '128x192', '32x32']);
  });

  it('빠진 항목은 기본값으로 채운다', () => {
    const p = normalizeProfileData({ name: '빈 프로필' });
    expect(p.schemaVersion).toBe(1);
    expect(p.palette.colors).toHaveLength(32);
    expect(p.canvasPresets).toHaveLength(5);
    expect(p.export.sheetColumns).toBe(8);
    expect(p.ai.styleRefPaths).toEqual([]);
  });

  it('잘못된 값은 고치거나 버린다', () => {
    const p = normalizeProfileData({
      name: '  ' + 'a'.repeat(80),
      palette: { colors: [{ hex: '#ABC' }, { hex: 'aabbcc' }, { hex: 'zzzzzz' }, '#123456', { hex: '#123456' }], locked: true },
      canvasPresets: [{ width: 3, height: 999, label: '작은 것' }, { width: 'x', height: 10 }],
      export: { sheetColumns: 100, framePadding: -4 },
      ai: { styleRefPaths: ['a', 'b', 'c', 'd', 5] },
    });
    expect(p.name).toHaveLength(LIMITS.name);
    expect(p.palette.colors.map((c) => c.hex)).toEqual(['#aabbcc', '#123456']); // 중복·잘못된 값 제거
    expect(p.palette.locked).toBe(true);
    expect(p.canvasPresets).toEqual([{ width: 8, height: 256, label: '작은 것' }]);
    expect(p.export.sheetColumns).toBe(64);
    expect(p.export.framePadding).toBe(0);
    expect(p.ai.styleRefPaths).toEqual(['a', 'b', 'c']);
  });

  it('색이 없으면 팔레트를 고정하지 않는다', () => {
    expect(normalizeProfileData({ palette: { colors: [], locked: true } }).palette.locked).toBe(false);
  });

  it('이름이 비면 "이름 없는 프로필"', () => {
    expect(normalizeProfileData({ name: '   ' }).name).toBe('이름 없는 프로필');
  });

  it('더 새로운 버전이나 객체가 아닌 값은 읽지 않는다', () => {
    expect(() => normalizeProfileData({ schemaVersion: 2 })).toThrow(ProfileError);
    expect(() => normalizeProfileData([1, 2])).toThrow(ProfileError);
    expect(() => profileFromJson('{ 깨진 json')).toThrow('JSON 파일을 읽을 수 없습니다.');
  });

  it('JSON으로 내보냈다가 가져오면 같은 내용이다', () => {
    const p = defaultProfileData('테스트');
    p.palette.colors[0]!.name = '검정';
    const json = profileToJson({ ...p, id: 'x', createdAt: 1, updatedAt: 2 } as never);
    expect(json).not.toContain('"id"');
    expect(profileFromJson(json)).toEqual(p);
  });

  it('HEX 표기를 맞춘다', () => {
    expect(normalizeHex('#ABC')).toBe('#aabbcc');
    expect(normalizeHex(' 0f0F0f ')).toBe('#0f0f0f');
    expect(normalizeHex('#12345')).toBeNull();
    expect(normalizeHex(3)).toBeNull();
  });

  it('파일 이름에 못 쓰는 글자는 바꾸고, 겹치는 이름에는 번호를 붙인다', () => {
    expect(profileFileName('내 게임: 캐릭터/1')).toBe('내 게임_ 캐릭터_1.pixelforge-profile.json');
    expect(profileFileName('  ')).toBe('profile.pixelforge-profile.json');
    expect(uniqueName('기본', ['기본', '기본 (2)'])).toBe('기본 (3)');
    expect(uniqueName('새 이름', ['기본'])).toBe('새 이름');
  });
});

describe('팔레트 파일', () => {
  it('.hex: 줄마다 색, 빈 줄과 주석은 건너뛴다', () => {
    const { colors } = parseHexPalette('﻿ff0000\r\n#00FF00\n\n; 설명\n0000ff\nnot-a-color\n');
    expect(colors.map((c) => c.hex)).toEqual(['#ff0000', '#00ff00', '#0000ff']);
  });

  it('.gpl: 머리말·주석을 건너뛰고 이름을 읽는다', () => {
    const gpl = ['GIMP Palette', 'Name: 예시', 'Columns: 4', '#', '255   0   0\t빨강', '  0 255   0 Untitled', '  0   0 255 #0000FF', '300 0 0 잘못'].join('\n');
    const result = parseGplPalette(gpl);
    expect(result.name).toBe('예시');
    expect(result.colors).toEqual([
      { hex: '#ff0000', name: '빨강' },
      { hex: '#00ff00', name: '' },
      { hex: '#0000ff', name: '' },
    ]);
  });

  it('확장자를 모르면 내용으로 짐작하고, 색이 없으면 오류', () => {
    expect(parsePaletteFile('palette.txt', 'GIMP Palette\n1 2 3\n').colors[0]!.hex).toBe('#010203');
    expect(() => parsePaletteFile('a.hex', '\n; 비었음\n')).toThrow('파일에서 색을 찾지 못했습니다.');
    expect(() => parseGplPalette('ff0000')).toThrow();
  });
});

describe('팔레트로 색 맞추기', () => {
  const BLACK = hexToColor('#000000');
  const WHITE = hexToColor('#ffffff');
  const RED = hexToColor('#ff0000');
  const palette = [BLACK, WHITE, RED];

  it('가장 가까운 색을 고르고, 투명은 그대로 둔다', () => {
    expect(nearestColor(hexToColor('#202020'), palette)).toBe(BLACK);
    expect(nearestColor(hexToColor('#e0e0e0'), palette)).toBe(WHITE);
    expect(nearestColor(hexToColor('#c02010'), palette)).toBe(RED);
    expect(nearestColor(rgba(250, 250, 250, 100), palette)).toBe(WHITE); // 반투명은 불투명 팔레트 색으로
    expect(nearestColor(TRANSPARENT, palette)).toBe(TRANSPARENT);
    expect(nearestColor(RED, [])).toBe(RED);
  });

  it('모든 레이어의 색을 바꾸고, 한 번에 되돌린다', () => {
    const doc = new PixelDocument(2, 1);
    const bottom = doc.activeLayer.image;
    bottom.setAt(0, hexToColor('#101010'));
    bottom.setAt(1, RED);
    const top = doc.addLayer()!.image;
    top.setAt(1, hexToColor('#fafafa'));

    const images = doc.layers.map((l) => l.image);
    expect(countOffPalette(images, palette)).toBe(2);

    const history = new History();
    history.pushPixelBatch(
      images.flatMap((image) => {
        const edit = remapImage(image, palette);
        return edit ? [{ image, edit }] : [];
      }),
    );
    expect(countOffPalette(images, palette)).toBe(0);
    expect(bottom.getAt(0)).toBe(BLACK);
    expect(top.getAt(1)).toBe(WHITE);

    history.undo(doc);
    expect(countOffPalette(images, palette)).toBe(2);
    expect(history.canUndo).toBe(false);
  });
});
