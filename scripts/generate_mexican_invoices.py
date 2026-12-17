"""Render four Mexican-grocery wholesale invoices for OCR + match evaluation."""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT_DIR = Path("/workspace/backend/test/fixtures/invoices")
OUT_DIR.mkdir(parents=True, exist_ok=True)

WIDTH, HEIGHT = 1100, 1500

INVOICES = [
    {
        "file": "mexican-01-bebidas.jpg",
        "supplier": "DISTRIBUIDORA EL SOL",
        "number": "MX-10482",
        "bill_to": "Mercado Juarez #3",
        "address": "4121 S Pulaski Rd, Chicago, IL 60632",
        "items": [
            ("Jarritos Mango 12.5oz", "12.5oz", 24, 0.89, 21.36),
            ("Jarritos Mandarin 12.5oz", "12.5oz", 24, 0.89, 21.36),
            ("Mexican Coca-Cola 355ml glass", "355ml", 24, 1.15, 27.60),
            ("Jumex Mango Nectar 11.3oz", "11.3oz", 12, 1.29, 15.48),
            ("Topo Chico Mineral Water 12oz", "12oz", 12, 1.39, 16.68),
        ],
    },
    {
        "file": "mexican-02-snacks.jpg",
        "supplier": "BARCEL / SABRITAS CASH & CARRY",
        "number": "MX-10483",
        "bill_to": "Mercado Juarez #3",
        "address": "4121 S Pulaski Rd, Chicago, IL 60632",
        "items": [
            ("Takis Fuego 9.9oz", "9.9oz", 12, 3.49, 41.88),
            ("Barcel Chipotle peanuts", "2oz", 20, 0.99, 19.80),
            ("Sabritas Adobadas 2.0oz", "2oz", 20, 1.09, 21.80),
            ("Marinela Gansito 1.76oz", "1.76oz", 18, 0.85, 15.30),
            ("Gamesa Marias cookies 6.1oz", "6.1oz", 8, 1.79, 14.32),
        ],
    },
    {
        "file": "mexican-03-abarrotes.jpg",
        "supplier": "GOYA FOODS WHOLESALE",
        "number": "MX-10484",
        "bill_to": "Mercado Juarez #3",
        "address": "4121 S Pulaski Rd, Chicago, IL 60632",
        "items": [
            ("Goya Black Beans 15oz", "15oz", 24, 1.19, 28.56),
            ("Valentina Hot Sauce 12.5oz", "12.5oz", 12, 2.49, 29.88),
            ("Tajin Clasico 5oz", "5oz", 12, 2.99, 35.88),
            ("Cafe Bustelo Espresso 10oz", "10oz", 6, 5.49, 32.94),
            ("La Lechera Sweetened Condensed Milk", "14oz", 12, 2.29, 27.48),
        ],
    },
    {
        "file": "mexican-04-cerveza.jpg",
        "supplier": "CERVEZAS DEL NORTE",
        "number": "MX-10485",
        "bill_to": "Mercado Juarez #3",
        "address": "4121 S Pulaski Rd, Chicago, IL 60632",
        "items": [
            ("Modelo Especial 12pk", "12pk", 8, 16.99, 135.92),
            ("Corona Extra 12pk", "12pk", 6, 17.49, 104.94),
            ("Bimbo White Bread", "20oz", 10, 2.79, 27.90),
            ("Clamato Original 64oz", "64oz", 6, 3.99, 23.94),
            ("Chamoy sauce 12oz", "12oz", 8, 2.19, 17.52),
        ],
    },
]


def fonts():
    try:
        return (
            ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 32),
            ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 20),
            ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 18),
            ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 15),
        )
    except OSError:
        default = ImageFont.load_default()
        return default, default, default, default


def render(invoice):
    title_font, heading_font, body_font, small_font = fonts()
    img = Image.new("RGB", (WIDTH, HEIGHT), "#f7f4ee")
    draw = ImageDraw.Draw(img)
    draw.rectangle((0, 0, WIDTH, 130), fill="#3b1f14")
    draw.text((48, 38), invoice["supplier"], font=title_font, fill="#f4efe6")
    draw.text((48, 84), "Factura de mayoreo  ·  Mexican grocery", font=small_font, fill="#e2c7b3")
    draw.text((48, 160), "Bill to", font=heading_font, fill="#1a1714")
    draw.text((48, 190), invoice["bill_to"], font=body_font, fill="#1a1714")
    draw.text((48, 216), invoice["address"], font=body_font, fill="#1a1714")
    draw.text((700, 160), f"Invoice {invoice['number']}", font=heading_font, fill="#1a1714")
    draw.text((700, 190), "Invoice date: 08/20/2026", font=body_font, fill="#1a1714")
    draw.text((700, 216), "Terms: Net 7", font=body_font, fill="#1a1714")

    headers = ["Item", "Pack", "Qty", "Unit", "Total"]
    cols = [48, 560, 700, 820, 940]
    y = 280
    draw.rectangle((40, y, WIDTH - 40, y + 42), fill="#e8dcc8")
    for x, label in zip(cols, headers):
        draw.text((x, y + 10), label, font=heading_font, fill="#1a1714")

    y = 340
    for i, (name, pack, qty, unit, total) in enumerate(invoice["items"]):
        if i % 2 == 0:
            draw.rectangle((40, y - 8, WIDTH - 40, y + 36), fill="#fffdf8")
        draw.text((cols[0], y), name, font=body_font, fill="#1a1714")
        draw.text((cols[1], y), pack, font=body_font, fill="#1a1714")
        draw.text((cols[2], y), str(qty), font=body_font, fill="#1a1714")
        draw.text((cols[3], y), f"${unit:.2f}", font=body_font, fill="#1a1714")
        draw.text((cols[4], y), f"${total:.2f}", font=body_font, fill="#1a1714")
        y += 44

    grand = sum(row[4] for row in invoice["items"])
    draw.line((40, y + 8, WIDTH - 40, y + 8), fill="#cbbda8", width=2)
    draw.text((700, y + 28), "Invoice total", font=heading_font, fill="#1a1714")
    draw.text((940, y + 28), f"${grand:.2f}", font=heading_font, fill="#1a1714")
    draw.text(
        (48, HEIGHT - 80),
        "Gracias por su preferencia. Reclamos dentro de 48 horas de la entrega.",
        font=small_font,
        fill="#6a6156",
    )
    dest = OUT_DIR / invoice["file"]
    img.save(dest, "JPEG", quality=92)
    print(dest)


if __name__ == "__main__":
    for invoice in INVOICES:
        render(invoice)
