#!/usr/bin/env python3
"""生成系统托盘图标（参考 zoro 风格：macOS 模板图 / Windows 彩色图）。

- macOS：44x44 模板图标，透明背景 + 纯黑 U 描边。系统只取 alpha 通道，
  按菜单栏明暗主题自动着色，所以 RGB 固定为黑色。
- Windows：32x32 彩色图标，紫色圆角方块底 + 白色 U 描边，
  与桌面/任务栏主图标同色系。

U 形用距离场绘制：两条竖线 + 底部半圆环，超采样抗锯齿。
依赖 Pillow（仅开发期生成图标用，非运行时依赖）。
"""

import math
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "src-tauri" / "icons"

PURPLE = (79, 96, 236, 255)  # 与 icon.png 主色一致
WHITE = (255, 255, 255, 255)
SS = 4  # 超采样倍数


# U 形几何参数（以 size 的比例表示）
U_GEOM = {
    # macOS 模板图：粗线 U，参考 zoro 的粗壮字母风格（约 50% 画布）
    "macos": dict(top=0.28, bottom=0.72, left=0.31, right=0.69, stroke=0.09),
    # Windows 彩色图：粗线 U 占主体
    "windows": dict(top=0.16, bottom=0.84, left=0.23, right=0.77, stroke=0.15),
}


def u_coverage(x: float, y: float, size: int, geom: dict) -> float:
    """返回点 (x,y) 落在 U 形描边内的比例（0/1，超采样时取平均）。"""
    cx = size / 2
    top = size * geom["top"]
    bottom = size * geom["bottom"]
    left = size * geom["left"]
    right = size * geom["right"]
    stroke = size * geom["stroke"]
    half = stroke / 2
    arc_cy = bottom - (right - left) / 2  # 底部半圆的圆心 y
    # 半圆环的中心线半径必须等于竖线中心到圆心的距离（arc_center），
    # 否则圆弧与竖线在连接处错开半个笔画，看起来像被截断。
    arc_center = (right - left) / 2

    # 两条竖线（从 top 到 arc_cy）
    if top <= y <= arc_cy and (
        abs(x - left) <= half or abs(x - right) <= half
    ):
        return 1.0
    # 底部半圆环（下半部分，y >= arc_cy），厚度与竖线一致：arc_center ± half
    if y >= arc_cy:
        d = math.hypot(x - cx, y - arc_cy)
        if arc_center - half <= d <= arc_center + half:
            return 1.0
    return 0.0


def draw_u(size: int, color: tuple, geom: dict) -> Image.Image:
    """在 size×size 透明画布上绘制抗锯齿的 U 描边。"""
    big = size * SS
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    px = img.load()
    for py in range(big):
        for px_ in range(big):
            x = px_ + 0.5
            y = py + 0.5
            hits = 0
            for sy in range(SS):
                for sx in range(SS):
                    if u_coverage(
                        px_ + (sx + 0.5) / SS,
                        py + (sy + 0.5) / SS,
                        big,
                        geom,
                    ):
                        hits += 1
            if hits:
                a = round(255 * hits / (SS * SS))
                px[px_, py] = (color[0], color[1], color[2], a)
    return img.resize((size, size), Image.LANCZOS)


def rounded_rect_mask(size: int, radius: float) -> Image.Image:
    """圆角矩形遮罩（L 模式），用于 Windows 彩色底的圆角。"""
    big = size * SS
    img = Image.new("L", (big, big), 0)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle(
        [0, 0, big - 1, big - 1], radius=radius * SS, fill=255
    )
    return img.resize((size, size), Image.LANCZOS)


def draw_rounded_border(size: int, color: tuple, inset: float, width: float) -> Image.Image:
    """绘制圆角矩形描边（透明填充），用于 macOS 模板图的外边框。"""
    big = size * SS
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    i = inset * SS
    box = [i, i, big - 1 - i, big - 1 - i]
    d.rounded_rectangle(
        box, radius=(size * 0.19) * SS, outline=color, width=max(1, round(width * SS))
    )
    return img.resize((size, size), Image.LANCZOS)


def gen_macos() -> Image.Image:
    """macOS 模板图：透明底 + 圆角边框 + 纯黑 U，44x44（2x 屏约 22pt）。

    边框与 U 同为纯黑描边（模板图只认 alpha），两者之间留空隙避免粘连。
    """
    size = 44
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    # 边框用半透明黑（alpha=180）：与 zoro 的 coverage 抗锯齿边框一致，
    # 避免实心线条在菜单栏里显得比 zoro 大一圈。
    img.alpha_composite(draw_rounded_border(size, (0, 0, 0, 160), inset=2.0, width=1.8))
    u = draw_u(size, (0, 0, 0), U_GEOM["macos"])
    img.alpha_composite(u)

    # 内容缩放：1.0 表示不缩放（线条粗细已单独调细以对齐 zoro 的视觉重量）。
    # 若需整体微调，改这个值即可（0.95 轻微缩小，1.0 原尺寸）。
    scale = 0.92
    inner = max(1, round(size * scale))
    shrunk = img.resize((inner, inner), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    offset = (size - inner) // 2
    out.alpha_composite(shrunk, (offset, offset))
    return out


def gen_windows() -> Image.Image:
    """Windows 彩色图：紫色圆角方块 + 白色 U，32x32。"""
    size = 32
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    bg = Image.new("RGBA", (size, size), PURPLE)
    img.paste(bg, (0, 0), rounded_rect_mask(size, size * 0.22))
    u = draw_u(size, WHITE, U_GEOM["windows"])
    img.alpha_composite(u)
    return img


if __name__ == "__main__":
    macos = gen_macos()
    windows = gen_windows()
    macos.save(ICONS / "tray-template.png")
    windows.save(ICONS / "tray-color.png")
    print(f"wrote {ICONS / 'tray-template.png'} ({macos.size})")
    print(f"wrote {ICONS / 'tray-color.png'} ({windows.size})")
