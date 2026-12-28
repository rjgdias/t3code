"""Turns the generated Ipanema print in CREDITS.md into a theme background.

Needs numpy and Pillow. Usage: python landscape-rio.generate.py <source.png> <output.webp> <thumb.webp>
"""

import sys

import numpy as np
from PIL import Image, ImageFilter

CANVAS = 0x14

source, output, thumb = sys.argv[1:4]
image = Image.open(source).convert("L").resize((2400, 1500), Image.LANCZOS)
image = image.filter(ImageFilter.UnsharpMask(radius=1.6, percent=60, threshold=2))
tone = np.asarray(image, np.float32)
sky = np.median(tone[:500, 200:1500])
y = np.linspace(0, 1, 1500)[:, None]
# Only the empty sky settles on the canvas color; the palms at the right keep their detail.
detail = np.clip((np.abs(tone - sky) - 3) / 8, 0, 1)
below = np.clip((y - 0.45) / 0.15, 0, 1)
result = CANVAS + (tone - sky) * np.maximum(detail, below)
result = np.clip(result, 0, 160).astype(np.uint8)
picture = Image.fromarray(result).convert("RGB")
picture.save(output, quality=80, method=6)
picture.crop((900, 480, 2400, 980)).resize((600, 200), Image.LANCZOS).save(thumb, quality=80, method=6)
