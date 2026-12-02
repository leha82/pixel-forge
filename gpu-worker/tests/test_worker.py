"""모델 없이 도는 부분(픽셀 정리, 프롬프트, 작업 검사) 테스트.  실행: .venv\\Scripts\\python -m pytest"""

from __future__ import annotations

import io

import numpy as np
import pytest
from PIL import Image

from worker.generation import generate_size
from worker.jobqueue import JobError, parse_job
from worker.pixels import (
    clean,
    crop_to_content,
    downsample,
    encode_png,
    fit_to_canvas,
    map_to_palette,
    parse_hex,
    remove_background,
)
from worker.pixels import fill_canvas
from worker.prompting import DEFAULT_PREFIX, PromptRules, direct_prompt, finalize, glossary_terms, system_prompt

BLACK, WHITE, RED = (0, 0, 0), (255, 255, 255), (255, 0, 0)


def solid(h: int, w: int, rgb, alpha: int = 255) -> np.ndarray:
    out = np.zeros((h, w, 4), dtype=np.uint8)
    out[..., :3] = rgb
    out[..., 3] = alpha
    return out


# ── 픽셀 정리 ──

def test_parse_hex():
    assert parse_hex(["#000000", "ff0000", "bad"]).tolist() == [[0, 0, 0], [255, 0, 0]]


def test_remove_background_keeps_enclosed_area():
    img = solid(7, 7, WHITE)
    img[2:5, 2:5, :3] = RED
    img[3, 3, :3] = WHITE  # 테두리와 이어지지 않은 흰 점
    out = remove_background(img)
    assert out[0, 0, 3] == 0
    assert out[2, 2, 3] == 255
    assert out[3, 3, 3] == 255


def test_remove_checkerboard_background():
    img = solid(12, 12, (200, 200, 200))
    img[::2, ::2, :3] = (240, 240, 240)
    img[1::2, 1::2, :3] = (240, 240, 240)
    img[4:8, 4:8, :3] = RED
    out = remove_background(img)
    assert out[0, 0, 3] == 0 and out[0, 1, 3] == 0 and out[11, 11, 3] == 0
    assert (out[4:8, 4:8, 3] == 255).all()


def test_crop_and_fit_bottom_center():
    img = solid(10, 10, BLACK, alpha=0)
    img[4:6, 3:6] = (*RED, 255)  # 2×3 내용
    content = crop_to_content(img)
    assert content.shape[:2] == (2, 3)
    placed = fit_to_canvas(content, 8, 4)
    assert placed.shape == (4, 8, 4)
    # x = (8 - 3) // 2 = 2, y = 4 - 2 = 2
    assert placed[2, 2, 3] == 255 and placed[3, 4, 3] == 255
    assert placed[1, 2, 3] == 0 and placed[2, 1, 3] == 0


def test_fit_center_anchor_for_objects():
    content = solid(2, 2, RED)
    placed = fit_to_canvas(content, 8, 8, "center")
    assert placed[3, 3, 3] == 255 and placed[4, 4, 3] == 255 and placed[7, 3, 3] == 0


def test_fit_shrinks_large_content_keeping_aspect():
    big = solid(100, 50, RED)
    out = fit_to_canvas(big, 16, 24)
    ys, xs = np.nonzero(out[..., 3])
    assert ys.max() - ys.min() + 1 == 24  # 세로가 꽉 참
    assert xs.max() - xs.min() + 1 == 12  # 비율 1:2 유지


def test_downsample_averages_in_linear_light_and_keeps_alpha_majority():
    img = solid(4, 4, WHITE)
    img[:, :2, :3] = BLACK  # 왼쪽 절반 검정
    img[:, 3, 3] = 0  # 오른쪽 한 줄은 투명 (투명은 평균에 넣지 않음)
    out = downsample(img, 2, 1)
    assert tuple(out[0, 0, :3]) == BLACK and out[0, 0, 3] == 255
    assert tuple(out[0, 1, :3]) == WHITE and out[0, 1, 3] == 255  # 반은 투명이라도 반은 흰색
    mixed = solid(2, 2, BLACK)
    mixed[0, :, :3] = WHITE
    gray = downsample(mixed, 1, 1)[0, 0, 0]
    assert 180 < gray < 194  # 선형 평균 0.5 → sRGB 약 188


def test_map_to_palette_only_palette_colors_and_binary_alpha():
    rng = np.random.default_rng(0)
    img = rng.integers(0, 256, size=(12, 12, 4), dtype=np.uint8)
    palette = parse_hex(["#000000", "#ffffff", "#ac3232"])
    out = map_to_palette(img, palette)
    assert set(np.unique(out[..., 3]).tolist()) <= {0, 255}
    colors = {tuple(c) for c in out[out[..., 3] == 255][:, :3].tolist()}
    assert colors <= {(0, 0, 0), (255, 255, 255), (172, 50, 50)}


def test_clean_whole_pipeline_returns_canvas_sized_palette_image():
    # 회색 바탕에 빨간 사람 모양 (512px 생성 결과 흉내)
    canvas = Image.new("RGB", (512, 512), (200, 200, 200))
    pixels = np.asarray(canvas).copy()
    pixels[100:450, 200:312] = (180, 40, 40)
    pixels[60:100, 230:282] = (230, 180, 150)
    out = clean(Image.fromarray(pixels), 16, 24, parse_hex(["#000000", "#ac3232", "#eec39a", "#ffffff"]))
    assert out.shape == (24, 16, 4)
    assert out[0, 0, 3] == 0  # 배경은 투명
    assert out[..., 3].any()
    back = Image.open(io.BytesIO(encode_png(out)))
    assert back.size == (16, 24) and back.mode == "RGBA"


# ── 프롬프트 ──

def test_finalize_cleans_and_adds_lora_triggers():
    text = 'Prompt: "female mage in black cloak, front view"\n설명은 없음'
    out = finalize(text)
    assert out.startswith("pixel art sprite, female mage")
    assert out.endswith("game asset, plain white background")
    assert "\n" not in out and '"' not in out


def test_finalize_draws_on_white_instead_of_transparent():
    out = finalize("pixel art sprite, knight, limited palette, transparent background, game asset")
    assert "transparent" not in out
    assert out.count("plain white background") == 1


def test_finalize_strips_thinking():
    assert "think" not in finalize("<think>음…</think>pixel art sprite, knight")


def test_direct_prompt_uses_defaults_and_size():
    out = direct_prompt("검은 망토 마법사", PromptRules(), 16, 24)
    assert out.startswith("pixel art sprite, 16x24, 검은 망토 마법사")
    assert "plain white background" in out and "transparent" not in out


def test_system_prompt_includes_profile_rules():
    rules = PromptRules.from_profile({"ai": {"worldbook": "아린: 갈색 머리", "promptPrefix": "chibi, {W}x{H}", "promptSuffix": ""}})
    text = system_prompt(rules, 32, 48)
    assert "chibi, 32x48" in text and "아린: 갈색 머리" in text
    assert "limited palette, dark outline, transparent background" in text
    assert "(없음)" in system_prompt(PromptRules(), 16, 24)
    assert DEFAULT_PREFIX.replace("{W}", "16").replace("{H}", "24") in system_prompt(PromptRules(), 16, 24)


def test_scene_prompt_has_no_sprite_words_or_white_background():
    out = finalize("pixel art sprite, seaside village at sunset, plain white background, transparent background", "scene")
    assert out.startswith("pixel art background scene")
    assert "white background" not in out and "transparent" not in out and "game asset" not in out
    # 배경은 프로필의 스프라이트용 앞 문구 대신 배경용 기본값
    rules = PromptRules(prefix="chibi pixel art sprite, {W}x{H}")
    assert direct_prompt("숲", rules, 64, 32, "scene").startswith("pixel art background scene, 64x32, forest")
    assert "물건 하나만" in system_prompt(PromptRules(), 16, 16, "object")
    assert "장소, 시점" in system_prompt(PromptRules(), 16, 16, "scene")


def test_object_prompt_asks_single_centered_object():
    assert "single object, centered" in finalize("pixel art sprite, silver sword", "object")


def test_scene_fill_canvas_crops_to_aspect_and_is_opaque():
    img = Image.new("RGB", (512, 256), (10, 20, 30))
    img.paste((200, 0, 0), (0, 0, 128, 256))  # 왼쪽 1/4은 빨강 → 정사각 캔버스로 자르면 잘려 나간다
    out = fill_canvas(img, 16, 16)
    assert out.shape == (16, 16, 4)
    assert (out[..., 3] == 255).all()
    assert tuple(out[8, 0, :3]) == (10, 20, 30)
    whole = clean(img, 16, 16, parse_hex(["#0a141e", "#c80000"]), "scene")
    assert (whole[..., 3] == 255).all()


def test_glossary_keeps_preset_meaning():
    req = "정면, 2등신, 큰 눈, 로브, 마법사, 여성"
    terms = glossary_terms(req, "character")
    assert ("2등신", "chibi, super-deformed 2-head-tall proportions, oversized head") in terms
    assert all(ko != "여성" for ko, _ in terms)  # 버튼 문구가 아닌 말은 언어 모델에 맡긴다
    # 언어 모델이 2등신을 'tall figure'로 잘못 옮겨도 바로잡는다
    out = finalize("pixel art sprite, 24x24, front view, tall figure, large eyes, robe, mage", "character", terms)
    assert "tall figure" not in out
    assert "chibi, super-deformed 2-head-tall proportions, oversized head" in out
    assert "front view" in out and out.count("large eyes") == 1
    # 언어 모델이 제대로 옮긴 '2-head-tall proportions'는 자르지 않는다
    good = finalize("pixel art sprite, chibi, super-deformed 2-head-tall proportions, robe", "character", terms)
    assert "2-head-tall proportions" in good and "2-head-," not in good
    assert "체크" not in system_prompt(PromptRules(), 24, 24, "character", terms)
    assert "2등신 → chibi" in system_prompt(PromptRules(), 24, 24, "character", terms)


def test_glossary_by_kind_and_no_outline():
    assert glossary_terms("눈", "scene") == [("눈", "snowfall")]
    assert glossary_terms("눈", "character") == []  # 인물의 '큰 눈'과 헷갈리지 않게 대상별로 본다
    out = direct_prompt("기사, 외곽선 없이", PromptRules(), 16, 24)
    assert "dark outline" not in out and "no outline" in out and "knight" in out


# ── 작업 ──

def job(**overrides):
    data = {
        "uid": "u1",
        "type": "generate",
        "prompt": "기사",
        "expand": True,
        "params": {"width": 16, "height": 24, "count": 4, "profileId": "p", "seed": 7},
        "status": "queued",
    }
    data.update(overrides)
    return data


def test_parse_job_ok():
    j = parse_job("j1", job())
    assert (j.width, j.height, j.count, j.seed, j.expand, j.kind) == (16, 24, 4, 7, True, "character")
    scene = parse_job("j2", job(params={"kind": "scene", "width": 64, "height": 32, "count": 2, "profileId": "p", "seed": 1}))
    assert scene.kind == "scene"


@pytest.mark.parametrize(
    "overrides",
    [
        {"type": "edit"},
        {"prompt": ""},
        {"prompt": "x" * 501},
        {"params": {"width": 4, "height": 24, "count": 4, "profileId": "p", "seed": 1}},
        {"params": {"width": 16, "height": 24, "count": 9, "profileId": "p", "seed": 1}},
        {"params": {"width": True, "height": 24, "count": 1, "profileId": "p", "seed": 1}},
        {"params": {"kind": "map", "width": 16, "height": 24, "count": 1, "profileId": "p", "seed": 1}},
    ],
)
def test_parse_job_rejects(overrides):
    with pytest.raises(JobError):
        parse_job("j1", job(**overrides))


def test_generate_size_keeps_aspect_and_multiple_of_16():
    assert generate_size(16, 24) == (336, 512)
    assert generate_size(32, 32) == (512, 512)
    w, h = generate_size(256, 8)
    assert (w, h) == (512, 256)
