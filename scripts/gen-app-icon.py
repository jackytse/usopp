#!/usr/bin/env python3
"""生成 Windows/Linux 应用图标（icon.ico 与各尺寸 PNG）。

设计原则（用户 2026-12-05 明确）：
- 图标"太小"指的是**快捷方式方块整体**比其他应用（Edge）小一圈，
  不是方块里的字母 U 小。根因是原图方块只占画布 80%，四周有透明边距。
- macOS 的 icon.icns 沿用 git 原版，不由此脚本生成（U 带阴影、精致圆角）。
- 因此这里从原版 icns 的 1024 图取出图案，裁掉透明边距后放大到占画布 96%，
  完整保留原版 U 的形状与阴影，只消除外围透明留白。

生成：icon.png / 32x32.png / 64x64.png / 128x128.png /
128x128@2x.png / icon.ico（16/32/48/64/128/256 六档）。
依赖 Pillow（仅开发期生成图标用，非运行时依赖）。
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "src-tauri" / "icons"

# 放大后方块占画布比例（留 2% 边距，避免贴边被截断）
TARGET_FILL = 0.96


def load_source() -> Image.Image:
    """从原版 icns（git HEAD 版本）读取 1024 图并裁掉透明边距。"""
    icns = Image.open(ICONS / "icon.icns").convert("RGBA")
    bbox = icns.getchannel("A").point(lambda v: 255 if v >= 10 else 0).getbbox()
    if bbox is None:
        raise RuntimeError("原版图标无可见内容，无法生成")
    return icns.crop(bbox)


def gen(size: int, src: Image.Image) -> Image.Image:
    """把源图放大到占画布 TARGET_FILL，居中放在 size×size 透明画布上。"""
    target = max(1, round(size * TARGET_FILL))
    artwork = src.resize((target, target), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    offset = (size - target) // 2
    out.alpha_composite(artwork, (offset, offset))
    return out


if __name__ == "__main__":
    src = load_source()
    print(f"源图裁剪后: {src.size}")

    for name, size in [
        ("icon.png", 1024),
        ("128x128@2x.png", 256),
        ("128x128.png", 128),
        ("64x64.png", 64),
        ("32x32.png", 32),
    ]:
        gen(size, src).save(ICONS / name)
        print(f"wrote {name} ({size}x{size})")

    ico_sizes = [16, 32, 48, 64, 128, 256]
    master = gen(256, src)
    master.save(ICONS / "icon.ico", sizes=[(s, s) for s in ico_sizes])
    print(f"wrote icon.ico ({', '.join(str(s) for s in ico_sizes)})")
