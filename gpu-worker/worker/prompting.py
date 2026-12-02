"""프롬프트 보강 (docs/PROMPTS.md "2-1. 프롬프트 보강").

짧은 한국어 요청 + 프로필의 세계관 설정·프롬프트 규칙 → 생성 모델에 넣을 영어 프롬프트 한 줄.
언어 모델은 이 PC의 GPU에서 돌린다(사용료 없음). 실패하면 보강 없이 앞·뒤 문구만 붙인다.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

DEFAULT_PREFIX = "pixel art sprite, {W}x{H}"
DEFAULT_SUFFIX = "limited palette, dark outline, transparent background"
# 도트 LoRA(Limbicnation/pixel-art-lora)가 학습된 문구. 빠져 있으면 붙인다.
LORA_TRIGGERS = ("pixel art sprite", "game asset")
# 모델은 'transparent background'를 체크무늬로 그려 버린다. 흰 바탕으로 그리게 하고 배경은 워커가 지운다.
BACKGROUND = "plain white background"
TRANSPARENT = re.compile(r"\b(transparent|no|empty)\s+background\b", re.I)
MAX_EXPANDED = 600

SYSTEM_TEMPLATE = """너는 도트 스프라이트용 이미지 생성 프롬프트를 쓰는 도우미다.
사용자가 한국어로 짧게 요청하면, 아래 규칙에 따라 영어 프롬프트 한 줄만 출력한다.

규칙
- 맨 앞에 "{prompt_prefix}"를 넣는다.
- 대상, 자세/방향(기본은 front view), 들고 있는 물건, 옷과 색을 구체적으로 쓴다.
- 끝에 "{prompt_suffix}"를 붙인다.
- 프로필 설정에 있는 고유명사(인물·지명·종족)는 설정의 외형 묘사로 바꿔 쓴다.
- 사용자가 말하지 않은 내용은 프로필 설정과 어긋나지 않는 선에서만 보탠다.
- 설명, 따옴표, 줄바꿈 없이 프롬프트만 출력한다.

[프로필 설정]
{profile_worldbook}

[모드] {mode}"""

USER_TEMPLATE = "[요청] {user_prompt}"


@dataclass(frozen=True)
class PromptRules:
    """프로필의 AI 설정 (profile.ai)"""

    worldbook: str = ""
    prefix: str = ""
    suffix: str = ""

    @staticmethod
    def from_profile(profile: dict | None) -> "PromptRules":
        ai = (profile or {}).get("ai") or {}
        text = lambda key, limit: str(ai.get(key) or "").strip()[:limit]  # noqa: E731
        return PromptRules(text("worldbook", 20000), text("promptPrefix", 200), text("promptSuffix", 200))


def _fill_size(text: str, width: int, height: int) -> str:
    return text.replace("{W}", str(width)).replace("{H}", str(height))


def affixes(rules: PromptRules, width: int, height: int) -> tuple[str, str]:
    prefix = _fill_size(rules.prefix or DEFAULT_PREFIX, width, height)
    suffix = _fill_size(rules.suffix or DEFAULT_SUFFIX, width, height)
    return prefix, suffix


def system_prompt(rules: PromptRules, width: int, height: int, mode: str = "텍스트 생성") -> str:
    prefix, suffix = affixes(rules, width, height)
    return SYSTEM_TEMPLATE.format(
        prompt_prefix=prefix,
        prompt_suffix=suffix,
        profile_worldbook=rules.worldbook or "(없음)",
        mode=mode,
    )


def direct_prompt(user_prompt: str, rules: PromptRules, width: int, height: int) -> str:
    """보강을 끈 경우: 요청 그대로 앞·뒤 문구 사이에 넣는다."""
    prefix, suffix = affixes(rules, width, height)
    return finalize(f"{prefix}, {user_prompt.strip()}, {suffix}")


def finalize(text: str) -> str:
    """언어 모델 출력을 한 줄 프롬프트로 다듬고 LoRA 문구를 보장한다."""
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S)  # 생각 과정이 섞여 나오면 뺀다
    lines = [line.strip() for line in text.strip().splitlines() if line.strip()]
    line = lines[0] if lines else ""
    line = re.sub(r"^(prompt|프롬프트)\s*[:：]\s*", "", line, flags=re.I)
    line = line.strip().strip("\"'`“”‘’").strip()
    line = re.sub(r"\s+", " ", line)
    lower = line.lower()
    if not lower.startswith(LORA_TRIGGERS[0]):
        line = f"{LORA_TRIGGERS[0]}, {line}" if line else LORA_TRIGGERS[0]
    for trigger in LORA_TRIGGERS[1:]:
        if trigger not in line.lower():
            line = f"{line}, {trigger}"
    line = TRANSPARENT.sub(BACKGROUND, line)
    if "background" not in line.lower():
        line = f"{line}, {BACKGROUND}"
    # 같은 문구가 두 번 들어갔으면 하나만
    parts, seen = [], set()
    for part in (p.strip() for p in line.split(",")):
        if part and part.lower() not in seen:
            seen.add(part.lower())
            parts.append(part)
    return ", ".join(parts)[:MAX_EXPANDED]


def has_hangul(text: str) -> bool:
    return re.search(r"[가-힣]", text) is not None


class Expander:
    """언어 모델로 프롬프트를 보강한다. 처음 쓸 때 불러온다(약 8GB VRAM)."""

    def __init__(self, model_id: str):
        self.model_id = model_id
        self._model = None
        self._tokenizer = None

    def load(self) -> None:
        if self._model is not None:
            return
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        self._tokenizer = AutoTokenizer.from_pretrained(self.model_id)
        self._model = AutoModelForCausalLM.from_pretrained(self.model_id, dtype=torch.bfloat16, device_map="cuda")
        self._model.eval()

    def expand(self, user_prompt: str, rules: PromptRules, width: int, height: int) -> str:
        import torch

        self.load()
        messages = [
            {"role": "system", "content": system_prompt(rules, width, height)},
            {"role": "user", "content": USER_TEMPLATE.format(user_prompt=user_prompt.strip())},
        ]
        tokenizer, model = self._tokenizer, self._model
        inputs = tokenizer.apply_chat_template(messages, add_generation_prompt=True, return_tensors="pt", return_dict=True).to(model.device)
        with torch.inference_mode():
            output = model.generate(**inputs, max_new_tokens=200, do_sample=False, pad_token_id=tokenizer.eos_token_id)
        text = tokenizer.decode(output[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True)
        result = finalize(text)
        # 영어로 바뀌지 않았으면(한글이 남음) 실패로 보고 보강 없이 간다.
        if has_hangul(result) or len(result) < 20:
            raise ValueError(f"보강 결과가 이상합니다: {result!r}")
        return result
