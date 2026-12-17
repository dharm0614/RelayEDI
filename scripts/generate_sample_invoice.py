"""Render a sample McLane-style supplier invoice for the MVP demo."""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path("/workspace/frontend/public/sample-invoice.jpg")
OUT.parent.mkdir(parents=True, exist_ok=True)

WIDTH, HEIGHT = 1100, 1500
img = Image.new("RGB", (WIDTH, HEIGHT), "#f7f4ee")
draw = ImageDraw.Draw(img)

try:
    title_font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 36)
    heading_font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 20)
    body_font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 18)
    small_font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 15)
except OSError:
    title_font = heading_font = body_font = small_font = ImageFont.load_default()

draw.rectangle((0, 0, WIDTH, 130), fill="#1e2a3a")
draw.text((48, 38), "MCLANE COMPANY", font=title_font, fill="#f4efe6")
draw.text((48, 84), "Wholesale invoice  ·  convenience store delivery", font=small_font, fill="#c9d0d8")

draw.text((48, 160), "Bill to", font=heading_font, fill="#1a1714")
draw.text((48, 190), "Ridgeway Market  #14", font=body_font, fill="#1a1714")
draw.text((48, 216), "1847 State Route 9, Ridgeway, OH 43345", font=body_font, fill="#1a1714")

draw.text((700, 160), "Invoice INV-88421", font=heading_font, fill="#1a1714")
draw.text((700, 190), "Invoice date: 08/18/2026", font=body_font, fill="#1a1714")
draw.text((700, 216), "Terms: Net 7", font=body_font, fill="#1a1714")

headers = ["Item", "Pack", "Qty", "Unit", "Total"]
cols = [48, 560, 700, 820, 940]
y = 280
draw.rectangle((40, y, WIDTH - 40, y + 42), fill="#e8dcc8")
for x, label in zip(cols, headers):
    draw.text((x, y + 10), label, font=heading_font, fill="#1a1714")

items = [
    ("Coca-Cola Classic 20oz", "20oz", 24, 1.49, 35.76),
    ("Pepsi 20oz Bottle", "20oz", 24, 1.45, 34.80),
    ("Doritos Nacho Cheese 9.25oz", "9.25oz", 12, 3.29, 39.48),
    ("Lay's Classic Chips 8oz", "8oz", 12, 3.19, 38.28),
    ("Monster Energy Original 16oz", "16oz", 24, 2.15, 51.60),
    ("Red Bull Energy 8.4oz", "8.4oz", 12, 2.49, 29.88),
    ("Snickers Bar 1.86oz", "1.86oz", 36, 1.19, 42.84),
    ("Marlboro Red King Box", "20ct", 10, 9.85, 98.50),
    ("Bud Light 12pk Cans", "12pk", 8, 12.99, 103.92),
    ("Jack Links Original Beef Jerky", "3.25oz", 6, 5.49, 32.94),
]

y = 340
for i, (name, pack, qty, unit, total) in enumerate(items):
    if i % 2 == 0:
        draw.rectangle((40, y - 8, WIDTH - 40, y + 36), fill="#fffdf8")
    draw.text((cols[0], y), name, font=body_font, fill="#1a1714")
    draw.text((cols[1], y), pack, font=body_font, fill="#1a1714")
    draw.text((cols[2], y), str(qty), font=body_font, fill="#1a1714")
    draw.text((cols[3], y), f"${unit:.2f}", font=body_font, fill="#1a1714")
    draw.text((cols[4], y), f"${total:.2f}", font=body_font, fill="#1a1714")
    y += 44

grand = sum(row[4] for row in items)
draw.line((40, y + 8, WIDTH - 40, y + 8), fill="#cbbda8", width=2)
draw.text((700, y + 28), "Invoice total", font=heading_font, fill="#1a1714")
draw.text((940, y + 28), f"${grand:.2f}", font=heading_font, fill="#1a1714")

draw.text(
    (48, HEIGHT - 80),
    "Thank you for your business. Claims must be reported within 48 hours of delivery.",
    font=small_font,
    fill="#6a6156",
)

img.save(OUT, "JPEG", quality=92)
print(f"Wrote {OUT}")
