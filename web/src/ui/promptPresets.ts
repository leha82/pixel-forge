/**
 * AI 스튜디오의 프롬프트 옵션 버튼. 누르면 그 문구를 프롬프트에 붙이고, 다시 누르면 뺀다.
 * 문구는 한국어로 두고 프롬프트 보강(워커의 언어 모델)이 영어로 옮긴다. 특정 작품의 내용은 넣지 않는다.
 */

import type { SubjectKind } from '../storage/jobs';

export type { SubjectKind };

export const SUBJECT_KINDS: ReadonlyArray<{ id: SubjectKind; label: string; hint: string; placeholder: string }> = [
  { id: 'character', label: '인물', hint: '사람·몬스터 스프라이트 (배경은 투명)', placeholder: '예: 검은 망토를 두른 여자 마법사, 정면, 지팡이' },
  { id: 'object', label: '사물', hint: '무기·아이템·소품 스프라이트 (배경은 투명)', placeholder: '예: 푸른 보석이 박힌 은색 검' },
  { id: 'scene', label: '배경', hint: '캔버스를 꽉 채운 배경 장면 (투명 없음)', placeholder: '예: 노을 지는 바닷가 마을' },
];

export interface PresetGroup {
  label: string;
  options: readonly string[];
}

export const PRESETS: Record<SubjectKind, readonly PresetGroup[]> = {
  character: [
    { label: '방향', options: ['정면', '측면', '뒷모습', '3/4 각도'] },
    { label: '자세', options: ['서 있는 자세', '걷는 자세', '달리는 자세', '공격 자세', '마법 시전', '앉은 자세'] },
    { label: '체형', options: ['2등신', '3등신', '어린아이', '노인', '근육질', '작고 귀여운'] },
    { label: '얼굴', options: ['큰 눈', '이목구비 뚜렷하게', '웃는 얼굴', '화난 표정', '진지한 표정'] },
    { label: '복장', options: ['갑옷', '로브', '망토', '가죽 옷', '평상복', '모자'] },
    { label: '역할', options: ['기사', '마법사', '궁수', '도적', '상인', '몬스터'] },
  ],
  object: [
    { label: '종류', options: ['검', '활', '지팡이', '방패', '물약', '보물 상자', '열쇠', '책', '음식'] },
    { label: '재질', options: ['나무', '철', '금', '유리', '가죽', '돌'] },
    { label: '상태', options: ['새것', '낡은', '빛나는', '부서진', '마법이 깃든'] },
    { label: '구도', options: ['정면 아이콘', '비스듬히 놓인', '하나만 크게'] },
  ],
  scene: [
    { label: '장소', options: ['숲', '마을', '성', '던전', '동굴', '바닷가', '사막', '설원'] },
    { label: '시간·날씨', options: ['낮', '노을', '밤', '비', '눈', '안개'] },
    { label: '시점', options: ['멀리서 본 풍경', '횡스크롤 옆모습', '위에서 본 탑뷰'] },
  ],
};

/** 모든 종류에 함께 보이는 그림체 옵션 */
export const STYLE_PRESETS: PresetGroup = {
  label: '그림체',
  options: ['외곽선 진하게', '외곽선 없이', '밝은 색감', '어두운 색감', '파스텔 톤', '단순하게'],
};

const SEPARATOR = /\s*[,，]\s*/;

/** 프롬프트를 쉼표로 나눈 조각들 (빈 조각 제외) */
export function promptParts(prompt: string): string[] {
  return prompt
    .split(SEPARATOR)
    .map((p) => p.trim())
    .filter((p) => p !== '');
}

export function hasPhrase(prompt: string, phrase: string): boolean {
  return promptParts(prompt).includes(phrase);
}

/** 문구가 있으면 빼고, 없으면 끝에 붙인다. */
export function togglePhrase(prompt: string, phrase: string): string {
  const parts = promptParts(prompt);
  const next = parts.includes(phrase) ? parts.filter((p) => p !== phrase) : [...parts, phrase];
  return next.join(', ');
}
