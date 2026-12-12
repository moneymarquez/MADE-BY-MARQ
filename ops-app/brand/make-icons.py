"""Builds the ops Home Screen, PWA and favicon icons (issue #73) from the one
source image, ops-app/brand/ops-logo-source.png (the black script M).

Run from the repo root: python3 ops-app/brand/make-icons.py
Needs Pillow. Every output is an opaque RGB PNG (iOS shows transparency as
black): the M, cropped from the source, centred on solid #FFFFFF.
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / 'ops-app/brand/ops-logo-source.png'
PUB = ROOT / 'ops-app/public'


def ink() -> Image.Image:
    """The source as greyscale on white, near-white flattened to pure white,
    cropped to the M."""
    src = Image.open(SRC).convert('RGBA')
    white = Image.new('RGBA', src.size, (255, 255, 255, 255))
    g = Image.alpha_composite(white, src).convert('L')
    g = g.point(lambda v: 255 if v >= 240 else (0 if v <= 15 else v))
    bbox = g.point(lambda v: 255 if v < 128 else 0).getbbox()
    return g.crop(bbox)


def icon(m: Image.Image, size: int, fill: float) -> Image.Image:
    """`fill`: share of the side the M's longer edge takes (the rest is padding)."""
    scale = size * fill / max(m.size)
    w, h = max(1, round(m.width * scale)), max(1, round(m.height * scale))
    small = m.resize((w, h), Image.LANCZOS)
    small = small.point(lambda v: 255 if v >= 245 else v)  # no grey halo
    out = Image.new('L', (size, size), 255)
    out.paste(small, ((size - w) // 2, (size - h) // 2))
    return out.convert('RGB')


def main() -> None:
    m = ink()
    regular = 0.66   # about 17% padding each side
    small = 0.76     # favicons: a little larger so the M reads at 16-32 px
    # Maskable: the whole M inside the central 80% circle. Its bounding box
    # diagonal must be at most 0.8 of the side.
    diag = (m.width ** 2 + m.height ** 2) ** 0.5 / max(m.size)
    maskable = 0.78 / diag
    out = {
        'icons/apple-touch-icon.png': icon(m, 180, regular),
        'icons/icon-192.png': icon(m, 192, regular),
        'icons/icon-512.png': icon(m, 512, regular),
        'icons/icon-maskable-512.png': icon(m, 512, maskable),
        'icons/favicon-32x32.png': icon(m, 32, small),
        'icons/favicon-16x16.png': icon(m, 16, small),
        'apple-touch-icon.png': icon(m, 180, regular),
        'apple-touch-icon-precomposed.png': icon(m, 180, regular),
        'favicon-32x32.png': icon(m, 32, small),
    }
    for name, img in out.items():
        img.save(PUB / name, optimize=True)
    icon(m, 48, small).save(PUB / 'favicon.ico', sizes=[(16, 16), (32, 32), (48, 48)],
                             append_images=[icon(m, 16, small), icon(m, 32, small)])


if __name__ == '__main__':
    main()
