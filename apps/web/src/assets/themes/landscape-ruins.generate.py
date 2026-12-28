"""Draws landscape-ruins.webp: an original engraving-style landscape, computed from scratch.

Needs numpy and Pillow. Usage: python landscape-ruins.generate.py <output.png> [scale]
Scale 2 (the default) draws at twice the size and shrinks the result; 1 is a quick draft.
"""

import sys

import numpy as np
from PIL import Image, ImageDraw

WIDTH, HEIGHT = 2400, 1500
SCALE = int(sys.argv[2]) if len(sys.argv) > 2 else 2
W, H = WIDTH * SCALE, HEIGHT * SCALE
rng = np.random.default_rng(1764)
Y, X = np.mgrid[0:H, 0:W].astype(np.float32)
X /= H
Y /= H
ASPECT = W / H


def noise(fx, fy, octaves=4, seed=0):
    """Fractal value noise in -1..1, stretched to `fx` by `fy` cells per canvas height."""
    local = np.random.default_rng(seed)
    total = np.zeros((H, W), np.float32)
    amplitude, norm = 1.0, 0.0
    for _ in range(octaves):
        cells = (max(2, int(fx * ASPECT) + 2), max(2, int(fy) + 2))
        grid = Image.fromarray(local.uniform(-1, 1, cells[::-1]).astype(np.float32))
        total += amplitude * np.asarray(grid.resize((W, H), Image.BICUBIC))
        norm += amplitude
        amplitude, fx, fy = amplitude / 2, fx * 2, fy * 2
    return total / norm * 1.6


def ridge_line(base, height, seed, rough=1.0, octaves=7, start=2.2):
    local = np.random.default_rng(seed)
    xs = np.linspace(0, 1, W)
    line = np.zeros(W)
    amplitude, cells = 1.0, start
    for octave in range(octaves):
        knots = local.uniform(-1, 1, int(cells) + 3)
        line += amplitude * np.interp(xs * cells, np.arange(len(knots)), knots)
        amplitude *= 0.5 * rough
        cells *= 2.05
    return (base - height * (0.5 + 0.5 * line)).astype(np.float32)


warp = noise(5, 5, 3, 11) * 0.006 + noise(40, 40, 2, 12) * 0.0009
canvas = np.zeros((H, W), np.float32)


EVERYWHERE = (slice(0, H), slice(0, W))


def bounds(mask):
    rows, columns = np.flatnonzero(mask.any(axis=1)), np.flatnonzero(mask.any(axis=0))
    if not len(rows):
        return None
    return slice(rows[0], rows[-1] + 1), slice(columns[0], columns[-1] + 1)


def engrave(mask, tone_at, angle, pitch=0.0040, cross=0.62):
    """Fills `mask` with lines whose width follows the tone; bright areas get a second set.

    `tone_at` receives the slice being drawn, so a small shape costs only its own box.
    """
    area = bounds(mask)
    if area is None:
        return
    mask = mask[area]
    tone = np.clip(tone_at(area), 0, 1)

    def lines(theta, spacing, weight):
        phase = (X[area] * np.sin(theta) + Y[area] * np.cos(theta) + warp[area]) / spacing
        distance = np.abs(phase - np.round(phase)) * 2
        return np.clip((weight - distance) / 0.22 + 0.5, 0, 1)

    first = lines(angle, pitch, tone * 0.78 - 0.04)
    second = lines(angle + 1.05, pitch * 1.15, (tone - cross) * 1.1 - 0.02)
    ink = np.maximum(first, second * 0.85) * (0.42 + 0.58 * tone)
    canvas[area] = canvas[area] * (1 - mask) + ink * mask


def polygon(points):
    image = Image.new("L", (W, H))
    ImageDraw.Draw(image).polygon([(x * H, y * H) for x, y in points], fill=255)
    return np.asarray(image, np.float32) / 255


HORIZON = 0.665
speckle = noise(170, 170, 2, 5)

# Sky: quiet at the top, a low glow behind the mountains.
glow = np.exp(-(((X - 0.92) / 0.62) ** 2) - ((HORIZON - Y) / 0.2) ** 2)
streaks = np.clip(noise(2.2, 17, 4, 21) - 0.12, 0, 1)
fade = np.clip((Y - 0.12) / 0.5, 0, 1)
sky = (glow * 0.40 + streaks * 0.36 * fade) * fade
engrave(np.ones((H, W), np.float32), lambda area: sky[area], 0.0, 0.0050)

# Mountains, from the palest and farthest to the nearest.
for base, height, seed, lift, contrast, rough in (
    (0.60, 0.25, 34, 0.24, 0.46, 1.05),
    (0.64, 0.16, 57, 0.18, 0.52, 1.1),
    (0.668, 0.075, 73, 0.10, 0.40, 1.1),
):
    crest = ridge_line(base, height, seed, rough)
    mask = np.clip((Y - crest[None, :]) * H, 0, 1) * (Y < HORIZON)
    depth = np.clip((Y - crest[None, :]) / 0.2, 0, 1)
    folds = noise(9, 5, 6, seed + 1)
    shifted = np.roll(folds, int(0.006 * H), axis=1)
    light = np.clip((folds - shifted) * 3.6, -0.6, 1)
    mist = np.clip((Y - (HORIZON - 0.075)) / 0.075, 0, 1)
    tone = lift + contrast * light * (1 - 0.6 * mist) + 0.16 * mist + 0.12 * np.exp(-depth * 24)
    engrave(mask, lambda area, tone=tone: tone[area], 0.95 if seed != 57 else -0.85, 0.0036)

# Lake: level lines, broken reflections and a bright path under the glow.
lake = (Y >= HORIZON).astype(np.float32)
ripples = noise(5, 85, 3, 91)
path = np.exp(-(((X - 0.9) / (0.10 + (Y - HORIZON) * 1.0)) ** 2))
shore = np.exp(-(Y - HORIZON) / 0.02)
water = 0.17 + 0.17 * ripples + path * (0.26 + 0.36 * ripples) + 0.12 * shore
engrave(lake, lambda area: water[area], 0.0, 0.0044)

# Low point of land across the water.
taper = np.clip(1 - np.abs(X[0] - 0.46) / 0.34, 0, 1) ** 0.5
crest = 0.680 - taper * (0.012 + 0.016 * (0.5 - ridge_line(0, 1, 101, 1.1, 8, 9)))
spit = np.clip((Y - crest[None, :]) * H, 0, 1) * (Y < 0.680)
woods = 0.08 + 0.2 * np.clip(noise(60, 60, 3, 102), 0, 1)
engrave(spit, lambda area: woods[area], 0.3, 0.003)

grass = noise(150, 60, 3, 131)
lumps = noise(9, 13, 4, 132)


def bank(crest, lift):
    mask = np.clip((Y - crest) * H, 0, 1)
    depth = Y - crest
    tone = lift + 0.20 * lumps + 0.26 * np.clip(grass, 0, 1) + 0.30 * np.exp(-np.clip(depth, 0, 1) / 0.012)
    tone *= np.clip(1.15 - depth * 1.7, 0.35, 1)
    engrave(mask, lambda area: tone[area], 0.42, 0.0038)


# The temple stands on the right bank.
right = np.interp(
    np.arange(W) / H,
    [0, 0.54, 0.66, 0.76, 0.85, 0.94, 1.1, 1.6],
    [1.2, 0.98, 0.88, 0.822, 0.784, 0.768, 0.806, 0.79],
).astype(np.float32)
right += ridge_line(0, 0.012, 141, 1.1, 8, 14)
bank(right[None, :], 0.24)


def project(px, py, pz):
    """Pinhole camera in front of the nearest corner; x follows the front, z the flank, y is up."""
    yaw = 0.47
    cx, cz = px * np.cos(yaw) - pz * np.sin(yaw), px * np.sin(yaw) + pz * np.cos(yaw)
    k = 0.0285 * 46 / (cz + 46)
    return 1.325 + cx * k, 0.700 - (py - 3.4) * k


def box(x0, x1, y0, y1, z0, z1, tones):
    front = [project(x, y, z0) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
    side = [project(x0, y, z) for y, z in ((y0, z0), (y0, z1), (y1, z1), (y1, z0))]
    top = [project(x, y1, z) for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]
    for face, tone, angle in ((top, tones[2], 0.1), (side, tones[1], 1.2), (front, tones[0], 0.0)):
        engrave(
            polygon(face),
            lambda area, tone=tone: tone + 0.10 * speckle[area] + 0.16 * lumps[area],
            angle,
            0.0027,
            0.6,
        )


def column(px, pz, height):
    """A Doric shaft of `height`; shorter than 8 it is a broken stump without its capital."""
    whole = height > 8
    x0, y0 = project(px, 1.2, pz)
    x1, y1 = project(px, 1.2 + height, pz)
    k = (y0 - y1) / height
    foot, neck = 0.68 * k, 0.68 * k * (1 - 0.22 * height / 8.2)
    rim = [
        (x1 + neck * t, y1 + (0 if whole else rng.uniform(-0.3, 0.6) * k))
        for t in np.linspace(-1, 1, 9)
    ]

    def shaft(area):
        across = np.clip((X[area] - x0) / foot, -1, 1)
        lit = np.sqrt(np.clip(1 - (across + 0.5) ** 2 / 1.9, 0, 1))
        flutes = 0.13 * np.cos(np.arcsin(across) * 11)
        joints = np.abs(((y0 - Y[area]) / k) % 2.05 - 1.025) > 0.98
        return 0.80 * lit - 0.10 + flutes - 0.3 * joints + 0.10 * speckle[area] + 0.10 * lumps[area]

    engrave(polygon([(x0 - foot, y0), *rim, (x0 + foot, y0)]), shaft, 1.5708, 0.0023, 0.66)
    if not whole:
        return
    for low, high, narrow, wide, tone in ((0, 0.45, 1, 1.6, 0.52), (0.45, 0.85, 1.75, 1.75, 0.74)):
        engrave(
            polygon(
                [
                    (x1 - neck * narrow, y1 - low * k),
                    (x1 - neck * wide, y1 - high * k),
                    (x1 + neck * wide, y1 - high * k),
                    (x1 + neck * narrow, y1 - low * k),
                ]
            ),
            lambda area, tone=tone: tone - 0.2 * (X[area] - x1) / neck + 0.1 * speckle[area],
            0.0,
            0.0024,
        )


STEP = 2.75
FRONT = [index * STEP - 6.9 for index in range(6)]
FLANK = [index * STEP for index in range(9)]
STONE = (0.62, 0.36, 0.80)

for grow, low, high in ((1.9, 0.0, 0.4), (1.45, 0.4, 0.8), (1.0, 0.8, 1.2)):
    box(FRONT[0] - grow, FRONT[-1] + grow, low, high, -grow, FLANK[-1] + grow, STONE)
for z, height in list(zip(FLANK, (0, 8.2, 5.4, 0.9, 3.0, 6.4, 0.9, 1.6, 4.0)))[:0:-1]:
    column(FRONT[-1], z, height)
for z, height in list(zip(FLANK, (0, 8.2, 8.2, 8.2, 8.2, 8.2, 5.2, 2.2, 6.6)))[:0:-1]:
    column(FRONT[0], z, height)
for low, high, out, end in ((10.05, 11.15, 0.8, FLANK[5] + 0.6), (11.15, 12.2, 0.8, FLANK[4] + 0.2)):
    box(FRONT[0] - out, FRONT[0] + out, low, high, -out, end, STONE)
box(FRONT[0] - 1.1, FRONT[0] + 1.1, 12.2, 12.6, -1.1, FLANK[3] + 1.4, STONE)
for x, height in list(zip(FRONT, (8.2, 8.2, 8.2, 8.2, 5.6, 8.2)))[::-1]:
    column(x, 0, height)
box(FRONT[0] - 0.8, FRONT[3] + 0.9, 10.05, 11.15, -0.8, 0.8, STONE)
box(FRONT[0] - 0.8, FRONT[3] + 0.1, 11.15, 12.2, -0.8, 0.8, STONE)
box(FRONT[0] - 1.1, FRONT[2] + 1.6, 12.2, 12.6, -1.1, 1.1, STONE)
gable = ((-1.1, 12.6), (6.6, 12.6), (6.9, 13.3), (5.9, 13.9), (5.5, 14.8), (4.9, 14.75))
engrave(
    polygon([project(FRONT[0] + x, y, -0.9) for x, y in gable]),
    lambda area: 0.5 + 0.12 * speckle[area] + 0.2 * lumps[area],
    0.0,
    0.0027,
)
for x, z, size in ((-8.6, -4.4, 0.95), (-4.6, -5.6, 0.7), (0.6, -4.8, 1.0), (2.6, -5.4, 0.6), (6.2, -4.4, 0.9)):
    box(x - size, x + size, 0.0, size, z - size * 0.6, z + size * 0.6, STONE)

front_bank = np.interp(
    np.arange(W) / H, [0, 0.2, 0.42, 0.62, 0.85, 1.2, 1.6], [0.80, 0.812, 0.845, 0.90, 0.945, 0.93, 0.905]
).astype(np.float32) + ridge_line(0, 0.012, 151, 1.1, 8, 16)


tufts = noise(75, 26, 3, 7)


def cypress(x, base, height, seed, light=1.0):
    local = np.random.default_rng(seed)
    t = np.linspace(0, 1, 260)
    girth = 0.078 * height * np.power(np.sin(np.pi * np.power(t, 0.62)), 0.75) * (1.04 - 0.55 * t) * 1.55
    ragged = lambda: 1 + 0.30 * np.interp(t * 34, np.arange(36), local.uniform(-1, 1, 36)) + 0.22 * local.uniform(-1, 1, 260)
    lean = 0.012 * height * np.sin(t * 2.2 + seed)
    ys = base - t * height
    mask = polygon([*zip(x + lean - girth * ragged(), ys), *zip((x + lean + girth * ragged())[::-1], ys[::-1])])

    def foliage(area):
        row = np.clip((base - Y[area]) / height, 0, 1)
        centre = x + 0.012 * height * np.sin(row * 2.2 + seed)
        across = np.clip((X[area] - centre) / (np.interp(row, t, girth) + 1e-4), -1, 1)
        return light * (0.22 + 0.30 * across + 0.42 * np.clip(tufts[area], -0.4, 1))

    trunk = [(-0.006, -0.05), (-0.006, 0.02), (0.008, 0.02), (0.008, -0.05)]
    engrave(
        polygon([(x + dx * height, base + dy * height) for dx, dy in trunk]),
        lambda area: np.float32(0.35),
        1.5708,
        0.0024,
    )
    engrave(mask, foliage, 1.35, 0.0027, 0.7)


for args in ((0.335, 0.835, 0.21, 4, 0.8), (0.395, 0.848, 0.17, 5, 0.75), (1.575, 0.80, 0.27, 6, 0.75), (1.535, 0.80, 0.19, 9, 0.7)):
    cypress(*args)
bank(front_bank[None, :], 0.20)
for args in ((0.085, 0.845, 0.44, 7), (0.165, 0.86, 0.36, 8), (0.245, 0.865, 0.27, 3), (0.018, 0.855, 0.33, 2)):
    cypress(*args)

# Darkness closes in from the top and the lower edge, where text and the composer sit.
veil = np.clip((Y - 0.06) / 0.42, 0, 1) ** 0.8 * np.clip((1.10 - Y) / 0.26, 0.25, 1)
grain = rng.normal(0, 0.006, (H, W)).astype(np.float32)
light = np.clip(canvas * veil + grain, 0, 1)
image = Image.fromarray((20 + light * 150).astype(np.uint8)).resize((WIDTH, HEIGHT), Image.BOX)
image.save(sys.argv[1])
