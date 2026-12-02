import { describe, expect, it } from 'vitest';
import glossary from '../../../shared/prompt-glossary.json';
import { PRESETS, STYLE_PRESETS, SUBJECT_KINDS, hasPhrase, promptParts, togglePhrase } from './promptPresets';

describe('프롬프트 옵션 버튼', () => {
  it('누르면 끝에 붙고 다시 누르면 빠진다', () => {
    let prompt = '검은 망토 마법사';
    prompt = togglePhrase(prompt, '정면');
    expect(prompt).toBe('검은 망토 마법사, 정면');
    prompt = togglePhrase(prompt, '큰 눈');
    expect(prompt).toBe('검은 망토 마법사, 정면, 큰 눈');
    prompt = togglePhrase(prompt, '정면');
    expect(prompt).toBe('검은 망토 마법사, 큰 눈');
    expect(togglePhrase('', '숲')).toBe('숲');
  });

  it('쉼표 앞뒤 공백·전각 쉼표·빈 조각을 정리해서 본다', () => {
    expect(promptParts(' 기사 ,  정면，, 웃는 얼굴 ,')).toEqual(['기사', '정면', '웃는 얼굴']);
    expect(hasPhrase('기사,정면', '정면')).toBe(true);
    expect(hasPhrase('정면을 보는 기사', '정면')).toBe(false); // 조각 전체가 같아야 눌린 것으로 본다
  });

  it('종류마다 옵션이 있고 문구가 겹치지 않는다', () => {
    for (const { id } of SUBJECT_KINDS) {
      const phrases = [...PRESETS[id], STYLE_PRESETS].flatMap((g) => g.options);
      expect(phrases.length).toBeGreaterThan(10);
      expect(new Set(phrases).size).toBe(phrases.length);
      for (const p of phrases) expect(p).not.toMatch(/[,，]/);
    }
  });

  it('모든 버튼 문구에 워커용 영어 표현이 있다 (shared/prompt-glossary.json)', () => {
    const table = glossary as unknown as Record<string, Record<string, string>>;
    for (const { id } of SUBJECT_KINDS) {
      for (const group of PRESETS[id]) for (const p of group.options) expect(table[id]?.[p], `${id}: ${p}`).toBeTruthy();
    }
    for (const p of STYLE_PRESETS.options) expect(table.style?.[p], `style: ${p}`).toBeTruthy();
  });
});
