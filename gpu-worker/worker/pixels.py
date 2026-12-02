"""AI 결과 정리: 진짜 픽셀 해상도로 복원 → 배경 투명 → 출력 크기에 맞춤 → 프로필 팔레트로 고정.

배열은 모두 (높이, 너비, 4) uint8 RGBA. 색 거리는 웹(web/src/core/convert.ts)과 같이 OKLab.
"""

from __future__ import annotations

import io
import numpy as np
from PIL import Image

ALPHA_THRESHOLD = 128
# 배경으로 볼 색 거리 (OKLab). 생성 그림의 배경은 사진보다 고르므로 웹(0.1)보다 조금 넉넉하게.
BACKGROUND_TOLERANCE = 0.12


# ── 색 공간 ──

def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    c = c.astype(np.float64) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb8(c: np.ndarray) -> np.ndarray:
    c = np.clip(c, 0.0, 1.0)
    s = np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)
    return np.clip(np.round(s * 255), 0, 255).astype(np.uint8)


def rgb_to_oklab(rgb: np.ndarray) -> np.ndarray:
    """(..., 3) uint8 sRGB → (..., 3) OKLab"""
    lin = srgb_to_linear(rgb)
    r, g, b = lin[..., 0], lin[..., 1], lin[..., 2]
    l = np.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    m = np.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    s = np.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return np.stack(
        [
            0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
        ],
        axis=-1,
    )


def parse_hex(colors: list[str]) -> np.ndarray:
    """['#rrggbb', ...] → (n, 3) uint8"""
    out = []
    for c in colors:
        c = c.strip().lstrip("#")
        if len(c) == 6:
            out.append([int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)])
    return np.array(out, dtype=np.uint8).reshape(-1, 3)


# ── 1. 픽셀 해상도 복원 ──

def true_pixels(image: Image.Image) -> np.ndarray:
    """생성 결과(512px 등)를 실제 도트 격자 크기로 줄인다(proper-pixel-art 2.x). 실패하면 원본 그대로."""
    try:
        from proper_pixel_art import pixelate

        result = pixelate(image.convert("RGBA"))
        return np.asarray(result.image.convert("RGBA")).copy()
    except Exception as e:  # noqa: BLE001 — 정리 단계가 실패해도 다음 단계로 간다
        print(f"[pixels] proper-pixel-art 실패, 원본으로 진행: {e}")
    return np.asarray(image.convert("RGBA")).copy()


# ── 2. 배경 ──

def remove_background(rgba: np.ndarray, tolerance: float = BACKGROUND_TOLERANCE) -> np.ndarray:
    """테두리에서 가장 흔한 색과 비슷한 영역을 테두리부터 이어서 투명하게 한다."""
    out = rgba.copy()
    h, w = out.shape[:2]
    opaque = out[..., 3] >= ALPHA_THRESHOLD
    lab = rgb_to_oklab(out[..., :3])
    border = [(0, x) for x in range(w)] + [(h - 1, x) for x in range(w)]
    border += [(y, 0) for y in range(1, h - 1)] + [(y, w - 1) for y in range(1, h - 1)]
    border = [(y, x) for y, x in border if opaque[y, x]]
    if not border:
        return out
    # 테두리 색을 0.05 칸으로 묶어 가장 많은 묶음의 평균을 배경색으로
    groups: dict[tuple[int, int, int], list[np.ndarray]] = {}
    for y, x in border:
        key = tuple(int(round(v / 0.05)) for v in lab[y, x])
        groups.setdefault(key, []).append(lab[y, x])
    # 가장 많은 묶음이 배경. 두 번째 묶음도 테두리의 25% 넘게 차지하면 체크무늬 배경으로 보고 함께 지운다.
    ranked = sorted(groups.values(), key=len, reverse=True)
    backgrounds = [np.mean(ranked[0], axis=0)]
    if len(ranked) > 1 and len(ranked[1]) >= 0.25 * len(border):
        backgrounds.append(np.mean(ranked[1], axis=0))
    near = np.zeros((h, w), dtype=bool)
    for background in backgrounds:
        near |= np.sum((lab - background) ** 2, axis=-1) <= tolerance**2
    near &= opaque

    # 테두리에서 시작해 배경색인 이웃으로 번져 간다(4방향). 더 번지지 않을 때까지.
    edge = np.zeros((h, w), dtype=bool)
    edge[0, :] = edge[-1, :] = True
    edge[:, 0] = edge[:, -1] = True
    filled = edge & near
    while True:
        grown = filled.copy()
        grown[1:, :] |= filled[:-1, :]
        grown[:-1, :] |= filled[1:, :]
        grown[:, 1:] |= filled[:, :-1]
        grown[:, :-1] |= filled[:, 1:]
        grown &= near
        if (grown == filled).all():
            break
        filled = grown
    out[filled, 3] = 0
    return out


# ── 3. 크기 ──

def crop_to_content(rgba: np.ndarray) -> np.ndarray:
    """투명하지 않은 부분만 남긴다. 다 투명하면 그대로."""
    ys, xs = np.nonzero(rgba[..., 3] >= ALPHA_THRESHOLD)
    if len(ys) == 0:
        return rgba
    return rgba[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]


def downsample(rgba: np.ndarray, width: int, height: int) -> np.ndarray:
    """칸마다 불투명 픽셀의 평균색(선형 RGB)으로 줄인다. 절반 넘게 투명한 칸은 투명.

    칸별 최빈색은 4배 넘게 줄일 때 어두운 외곽선이 칸을 차지해 그림이 검게 뭉개져서(3단계 확인) 평균을 쓴다.
    """
    h, w = rgba.shape[:2]
    if width >= w and height >= h:
        return rgba.copy()
    ys = np.array([ty * h // height for ty in range(height)])
    xs = np.array([tx * w // width for tx in range(width)])
    solid = (rgba[..., 3] >= ALPHA_THRESHOLD).astype(np.float64)
    lin = srgb_to_linear(rgba[..., :3]) * solid[..., None]

    def block_sum(a: np.ndarray) -> np.ndarray:
        return np.add.reduceat(np.add.reduceat(a, ys, axis=0), xs, axis=1)

    sums = block_sum(lin)
    count = block_sum(solid)
    total = block_sum(np.ones((h, w)))
    out = np.zeros((height, width, 4), dtype=np.uint8)
    keep = count * 2 >= total
    out[..., :3] = linear_to_srgb8(sums / np.maximum(count, 1)[..., None])
    out[..., 3] = np.where(keep, 255, 0)
    out[~keep] = 0
    return out


def fit_to_canvas(rgba: np.ndarray, width: int, height: int, anchor: str = "bottom") -> np.ndarray:
    """출력 크기(캔버스)의 그림으로. 들어가면 그대로, 크면 비율을 지켜 줄인다. 아래쪽·가운데에 놓는다."""
    h, w = rgba.shape[:2]
    if w > width or h > height:
        scale = min(width / w, height / h)
        nw = max(1, min(width, round(w * scale)))
        nh = max(1, min(height, round(h * scale)))
        rgba = downsample(rgba, nw, nh)
        h, w = rgba.shape[:2]
    out = np.zeros((height, width, 4), dtype=np.uint8)
    ox = (width - w) // 2  # 남는 1픽셀은 오른쪽 (웹의 크기 변경 규칙과 같음)
    oy = height - h if anchor == "bottom" else (height - h) // 2  # 사물은 가운데, 인물은 땅(아래)에
    out[oy : oy + h, ox : ox + w] = rgba
    return out


# ── 4. 팔레트 ──

def map_to_palette(rgba: np.ndarray, palette: np.ndarray) -> np.ndarray:
    """모든 불투명 픽셀을 팔레트에서 가장 가까운 색(OKLab)으로. 알파는 투명/불투명 둘로."""
    out = rgba.copy()
    solid = out[..., 3] >= ALPHA_THRESHOLD
    out[..., 3] = np.where(solid, 255, 0)
    out[~solid] = 0
    if len(palette) == 0 or not solid.any():
        return out
    lab = rgb_to_oklab(out[..., :3][solid])
    plab = rgb_to_oklab(palette)
    nearest = np.argmin(((lab[:, None, :] - plab[None, :, :]) ** 2).sum(-1), axis=1)
    out[..., :3][solid] = palette[nearest]
    return out


def fill_canvas(image: Image.Image, width: int, height: int) -> np.ndarray:
    """배경 장면: 캔버스 비율로 가운데를 잘라 캔버스를 꽉 채우게 줄인다(투명 없음)."""
    rgba = np.asarray(image.convert("RGBA")).copy()
    rgba[..., 3] = 255
    h, w = rgba.shape[:2]
    if w * height > h * width:  # 원본이 더 넓다 → 좌우를 자른다
        cw = max(1, round(h * width / height))
        x0 = (w - cw) // 2
        rgba = rgba[:, x0 : x0 + cw]
    else:
        ch = max(1, round(w * height / width))
        y0 = (h - ch) // 2
        rgba = rgba[y0 : y0 + ch]
    if rgba.shape[1] >= width and rgba.shape[0] >= height:
        return downsample(rgba, width, height)
    # 아주 큰 캔버스(원본보다 큼)면 가장 가까운 픽셀로 키운다.
    return np.asarray(Image.fromarray(rgba, "RGBA").resize((width, height), Image.NEAREST)).copy()


def clean(image: Image.Image, width: int, height: int, palette: np.ndarray, kind: str = "character") -> np.ndarray:
    """AI 결과 한 장을 출력 크기·팔레트의 도트 그림으로 정리한다.

    proper-pixel-art로 복원한 격자가 캔버스에 그대로 들어가면 그것을 쓴다(픽셀이 그대로 살아남음).
    더 줄여야 하면 복원본을 다시 줄이는 것보다 원본에서 바로 평균으로 줄이는 편이 덜 뭉개진다(3단계 비교).
    """
    if kind == "scene":
        return map_to_palette(fill_canvas(image, width, height), palette)
    pixels = crop_to_content(remove_background(true_pixels(image)))
    ph, pw = pixels.shape[:2]
    if pw > width or ph > height:
        pixels = crop_to_content(remove_background(np.asarray(image.convert("RGBA")).copy()))
    return map_to_palette(fit_to_canvas(pixels, width, height, "center" if kind == "object" else "bottom"), palette)


def encode_png(rgba: np.ndarray) -> bytes:
    buffer = io.BytesIO()
    Image.fromarray(rgba, "RGBA").save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()
