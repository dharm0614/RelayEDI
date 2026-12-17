"""Rasterize RelayEDI search/favicon assets. Run from repo root: python3 frontend/scripts/generate-search-assets.py"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1] / "public"
FONT_BOLD = "/usr/share/fonts/truetype/macos/Inter-Bold.ttf"
BLACK = (10, 10, 10, 255)
WHITE = (255, 255, 255, 255)


def rounded_mark(size, radius_ratio=0.18):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    r = int(size * radius_ratio)
    draw.rounded_rectangle((0, 0, size - 1, size - 1), radius=r, fill=BLACK)
    font = ImageFont.truetype(FONT_BOLD, int(size * 0.58))
    letter = "R"
    bbox = draw.textbbox((0, 0), letter, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    x = (size - tw) / 2 - bbox[0]
    y = (size - th) / 2 - bbox[1] - size * 0.02
    draw.text((x, y), letter, font=font, fill=WHITE)
    return img


def og_image():
    w, h = 1200, 630
    img = Image.new("RGB", (w, h), (10, 10, 10))
    draw = ImageDraw.Draw(img)
    plate = Image.new("RGBA", (176, 176), (0, 0, 0, 0))
    ImageDraw.Draw(plate).rounded_rectangle((0, 0, 175, 175), radius=32, fill=WHITE)
    mark = rounded_mark(152).convert("RGBA")
    plate.paste(mark, (12, 12), mark)
    img.paste(plate, (80, (h - 176) // 2), plate)
    title = ImageFont.truetype(FONT_BOLD, 72)
    body = ImageFont.truetype("/usr/share/fonts/truetype/macos/Inter-Regular.ttf", 28)
    draw.text((300, 230), "RelayEDI", font=title, fill=(255, 255, 255))
    draw.text((300, 330), "Scan an invoice. Get an EDI file.", font=body, fill=(200, 200, 200))
    return img


def main():
    ROOT.mkdir(parents=True, exist_ok=True)
    mark_512 = rounded_mark(512)
    mark_512.save(ROOT / "favicon-512.png")
    mark_512.resize((192, 192), Image.Resampling.LANCZOS).save(ROOT / "favicon-192.png")
    mark_512.resize((144, 144), Image.Resampling.LANCZOS).save(ROOT / "favicon-144.png")
    mark_512.resize((96, 96), Image.Resampling.LANCZOS).save(ROOT / "favicon-96.png")
    mark_512.resize((48, 48), Image.Resampling.LANCZOS).save(ROOT / "favicon-48.png")
    mark_512.resize((180, 180), Image.Resampling.LANCZOS).save(ROOT / "apple-touch-icon.png")
    ico_sizes = [(16, 16), (32, 32), (48, 48)]
    mark_512.save(ROOT / "favicon.ico", sizes=ico_sizes)
    og_image().save(ROOT / "og-image.png", optimize=True)
    print("wrote brand assets in", ROOT)


if __name__ == "__main__":
    main()
