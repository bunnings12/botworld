"""Draw the BotWorld office mark and pack a multi-size Windows .ico."""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
SIZES = (16, 24, 32, 48, 64, 128, 256)


def draw_mark(size: int) -> Image.Image:
    scale = 8
    canvas = size * scale
    img = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    def p(value):
        return value * canvas / 256

    draw.rounded_rectangle((p(8), p(8), p(248), p(248)), radius=p(56), fill=(16, 22, 32, 255))
    draw.rounded_rectangle((p(18), p(18), p(238), p(238)), radius=p(48), fill=(24, 34, 48, 255))

    # Desk
    draw.rounded_rectangle((p(46), p(168), p(210), p(196)), radius=p(10), fill=(46, 196, 182, 255))
    draw.rectangle((p(62), p(196), p(78), p(222)), fill=(32, 140, 132, 255))
    draw.rectangle((p(178), p(196), p(194), p(222)), fill=(32, 140, 132, 255))

    # Body
    draw.rounded_rectangle((p(78), p(108), p(178), p(172)), radius=p(28), fill=(232, 244, 242, 255))
    # Head
    draw.ellipse((p(70), p(48), p(186), p(150)), fill=(244, 250, 248, 255))
    # Antenna
    draw.rectangle((p(122), p(28), p(134), p(56)), fill=(46, 196, 182, 255))
    draw.ellipse((p(114), p(16), p(142), p(44)), fill=(255, 196, 92, 255))
    # Eyes
    draw.ellipse((p(96), p(86), p(122), p(114)), fill=(22, 32, 44, 255))
    draw.ellipse((p(134), p(86), p(160), p(114)), fill=(22, 32, 44, 255))
    draw.ellipse((p(104), p(92), p(114), p(102)), fill=(255, 255, 255, 255))
    draw.ellipse((p(142), p(92), p(152), p(102)), fill=(255, 255, 255, 255))
    # Smile
    draw.arc((p(108), p(108), p(148), p(136)), start=20, end=160, fill=(22, 32, 44, 255), width=max(2, int(p(5))))
    # Cheeks
    draw.ellipse((p(84), p(112), p(104), p(128)), fill=(255, 168, 150, 220))
    draw.ellipse((p(152), p(112), p(172), p(128)), fill=(255, 168, 150, 220))

    return img.resize((size, size), Image.Resampling.LANCZOS)


def main():
    ASSETS.mkdir(exist_ok=True)
    images = [draw_mark(size) for size in SIZES]
    preview = draw_mark(256)
    preview.save(ASSETS / "botworld.png")
    preview.save(ROOT / "public" / "botworld.png")
    ico_path = ASSETS / "botworld.ico"
    images[-1].save(ico_path, format="ICO", sizes=[(size, size) for size in SIZES], append_images=images[:-1])
    images[-1].save(ROOT / "public" / "favicon.ico", format="ICO", sizes=[(size, size) for size in SIZES], append_images=images[:-1])
    print(f"Wrote {ico_path}")


if __name__ == "__main__":
    main()
