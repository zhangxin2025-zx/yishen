#!/usr/bin/env python3
"""补齐透明通道：qwen-image-2.1-pro 的图生图经常把透明底渲染成白底 RGBA。
若模型没有给出真正的透明通道，就用本地 rembg 对已经分离出的衣物图做一次抠图。
输入: stdin JSON {"image":"data:image/...;base64,..."}
输出: 一行 data:image/webp;base64,...（裁掉透明边、最长边 <= 900）
"""
import base64
import io
import json
import sys

from PIL import Image
from rembg import new_session, remove


def transparent_ratio(im: Image.Image) -> float:
    if "A" not in im.getbands():
        return 0.0
    alpha = im.getchannel("A")
    return sum(alpha.histogram()[:250]) / max(1, im.width * im.height)


def finish(im: Image.Image) -> bytes:
    """裁到不透明区域，缩到最长边 900，保存带 alpha 的 WebP。"""
    rgba = im.convert("RGBA")
    mask = rgba.getchannel("A").point(lambda a: 255 if a > 16 else 0)
    bbox = mask.getbbox()
    if bbox:
        pad = max(2, round(max(rgba.size) * 0.01))
        left, top, right, bottom = bbox
        rgba = rgba.crop((
            max(0, left - pad), max(0, top - pad),
            min(rgba.width, right + pad), min(rgba.height, bottom + pad),
        ))
    scale = min(1.0, 900 / max(1, max(rgba.size)))
    if scale < 1:
        rgba = rgba.resize((max(1, round(rgba.width * scale)), max(1, round(rgba.height * scale))), Image.LANCZOS)
    out = io.BytesIO()
    rgba.save(out, "WEBP", quality=88, method=4)
    return out.getvalue()


def main() -> None:
    req = json.load(sys.stdin)
    data_url = req["image"]
    if "," not in data_url:
        raise ValueError("invalid data URL")
    b64 = data_url.split(",", 1)[1]
    im = Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGBA")

    if transparent_ratio(im) < 0.05:
        # 模型只把背景重画成白/灰/棋盘格：本地分割模型重新生成 alpha。
        out = remove(im, session=new_session("u2net")).convert("RGBA")
        if transparent_ratio(out) < 0.05:
            raise RuntimeError("local matting produced no transparency")
        im = out

    webp = finish(im)
    sys.stdout.write("data:image/webp;base64," + base64.b64encode(webp).decode())


if __name__ == "__main__":
    main()
