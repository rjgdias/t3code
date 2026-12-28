"""Crops and recolors the public domain works in CREDITS.md into theme backgrounds.

Needs numpy and Pillow. Usage: python landscape-prints.generate.py <fjord|dusk|dawn> <source.jpg> <output.png>
"""

import sys

import numpy as np
from PIL import Image, ImageFilter

RECIPES = {
    "fjord": dict(
        box=(40, 330, 3360, 2405), keep=0.18, gamma=0.85, fade=(0.02, 0.42), levels=(0.06, 0.62),
        stops=[(0, "#101D29"), (0.45, "#2f536b"), (1, "#a9c9d6")], canvas=0,
    ),
    "dusk": dict(
        box=(20, 60, 3270, 2091), keep=0.38, gamma=0.95, fade=(0, 0.5), levels=(0.05, 0.80),
        stops=[(0, "#201820"), (0.5, "#7a4640"), (1, "#e0a27c")], canvas=0,
    ),
    "dawn": dict(
        box=(60, 70, 3300, 2095), keep=0, gamma=0.8, fade=(0.05, 0.46), levels=(0.28, 0.86),
        stops=[(0, "#7f8a70"), (0.6, "#c9c8b0"), (1, "#F6F1E5")], canvas=-1,
    ),
}


def rgb(color):
    return np.array([int(color[i : i + 2], 16) for i in (1, 3, 5)], np.float32)


name, source, output = sys.argv[1:4]
recipe = RECIPES[name]
image = Image.open(source).convert("RGB").crop(recipe["box"]).resize((2400, 1500), Image.LANCZOS)
if name == "dawn":
    image = image.filter(ImageFilter.GaussianBlur(0.7))
pixels = np.asarray(image, np.float32) / 255
luma = pixels @ np.array([0.299, 0.587, 0.114], np.float32)
low, high = recipe["levels"]
tone = np.clip((luma - low) / (high - low), 0, 1) ** recipe["gamma"]
positions = [stop[0] for stop in recipe["stops"]]
colors = np.array([rgb(stop[1]) for stop in recipe["stops"]])
graded = np.stack([np.interp(tone, positions, colors[:, i]) for i in range(3)], -1)
kept = np.minimum(pixels * 255 * 0.85, colors.max(0))
result = graded * (1 - recipe["keep"]) + recipe["keep"] * kept
canvas = colors[recipe["canvas"]]
y = np.linspace(0, 1, 1500)[:, None, None]
start, end = recipe["fade"]
top = np.clip((y - start) / (end - start), 0, 1) ** 1.3
bottom = np.clip((1 - y) / 0.14, 0, 1) * 0.45 + 0.55
result = canvas + (result - canvas) * top * bottom
result = np.clip(result, np.minimum(colors.min(0), canvas), colors.max(0))
Image.fromarray(result.astype(np.uint8)).save(output)
