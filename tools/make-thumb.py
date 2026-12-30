#!/usr/bin/env python3
"""生成单品缩略图：stdin JSON {"image":"data:image/...;base64,...","maxDim":240,"quality":72}
→ stdout 一行 data:image/webp;base64,...；失败时 stderr 说明原因并以非 0 退出。

用 Pillow 处理：最长边缩到 <= maxDim（不放大），保留透明通道，WebP 质量约 72、method 4。
`--check` 只检查 Pillow + WebP 是否可用（不读 stdin），供测试/部署自检。
"""
import base64
import io
import json
import re
import sys

MAX_INPUT_BYTES = 10 * 1024 * 1024
DATA_URI_RE = re.compile(r'^data:(image/[a-z0-9][a-z0-9.+-]*);base64,', re.I)


def fail(message, code=1):
    sys.stderr.write('make-thumb: ' + str(message) + '\n')
    raise SystemExit(code)


def check():
    try:
        from PIL import Image, features
    except Exception as exc:  # Pillow 没装：启动补图会降级跳过
        fail('Pillow unavailable: ' + str(exc), 2)
    try:
        webp_ok = bool(features.check('webp'))
    except Exception:
        webp_ok = False
    if not webp_ok:
        fail('Pillow has no WebP support', 2)
    sys.stdout.write('ok Pillow ' + str(getattr(Image, '__version__', '?')) + '\n')


def parse_request():
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
    except Exception as exc:
        fail('cannot read stdin: ' + str(exc))
    if len(raw) > MAX_INPUT_BYTES:
        fail('input too large')
    try:
        payload = json.loads(raw.decode('utf-8'))
    except Exception as exc:
        fail('invalid json: ' + str(exc))
    if not isinstance(payload, dict):
        fail('request must be a JSON object')
    image = payload.get('image')
    if not isinstance(image, str) or not image.startswith('data:'):
        fail('image must be a data URI')
    match = DATA_URI_RE.match(image)
    if not match:
        fail('only base64 image data URIs are supported')
    b64 = re.sub(r'\s+', '', image[match.end():])
    if not b64:
        fail('empty image data')
    try:
        raw_bytes = base64.b64decode(b64, validate=True)
    except Exception:
        fail('invalid base64 image data')
    if not raw_bytes:
        fail('empty image data')
    try:
        max_dim = int(payload.get('maxDim', 240))
    except Exception:
        fail('maxDim must be an integer')
    try:
        quality = int(payload.get('quality', 72))
    except Exception:
        fail('quality must be an integer')
    max_dim = max(8, min(4096, max_dim))
    quality = max(1, min(100, quality))
    return raw_bytes, max_dim, quality


def make_thumbnail(raw_bytes, max_dim, quality):
    try:
        from PIL import Image
    except Exception as exc:
        fail('Pillow unavailable: ' + str(exc), 2)
    try:
        im = Image.open(io.BytesIO(raw_bytes))
        if getattr(im, 'is_animated', False):
            try:
                im.seek(0)
            except Exception:
                pass
        im.load()
    except Exception as exc:
        fail('cannot decode image: ' + str(exc))

    # 有 alpha 的图保留透明通道；没有 alpha 的图转成 RGB，避免平白多出透明通道。
    has_alpha = im.mode in ('RGBA', 'LA', 'PA', 'RGBa', 'La') or (
        im.mode == 'P' and im.info.get('transparency') is not None
    )
    try:
        im = im.convert('RGBA' if has_alpha else 'RGB')
    except Exception as exc:
        fail('cannot convert image: ' + str(exc))

    width, height = im.size
    if width < 1 or height < 1:
        fail('image has invalid size')
    longest = max(width, height)
    if longest > max_dim:
        scale = max_dim / float(longest)
        new_width = max(1, int(round(width * scale)))
        new_height = max(1, int(round(height * scale)))
        # 防止浮点边界让最长边超过 max_dim。
        if max(new_width, new_height) > max_dim:
            if new_width >= new_height:
                new_height = max(1, int(round(new_height * max_dim / float(new_width))))
                new_width = max_dim
            else:
                new_width = max(1, int(round(new_width * max_dim / float(new_height))))
                new_height = max_dim
        try:
            resample = getattr(Image, 'Resampling', Image).LANCZOS
            im = im.resize((new_width, new_height), resample)
        except Exception as exc:
            fail('resize failed: ' + str(exc))

    out = io.BytesIO()
    try:
        im.save(out, format='WEBP', quality=quality, method=4)
    except Exception as exc:
        fail('WebP encode failed: ' + str(exc))
    data = out.getvalue()
    if not data:
        fail('WebP encoder returned empty output')
    return 'data:image/webp;base64,' + base64.b64encode(data).decode('ascii')


def main():
    if len(sys.argv) > 1 and sys.argv[1] == '--check':
        check()
        return
    raw_bytes, max_dim, quality = parse_request()
    thumb = make_thumbnail(raw_bytes, max_dim, quality)
    sys.stdout.write(thumb + '\n')


if __name__ == '__main__':
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:  # 兜底：任何异常都转成非 0 退出，别留半截 stdout
        fail('unexpected error: ' + str(exc), 1)
