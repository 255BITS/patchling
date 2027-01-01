# Use cases

Patchling applies diffs written by a model to files that already work. Your program can
test each edit and, if it fails, ask the model again with the reason. In these examples that
loop turns one sentence into a trained network and a page that runs it in the browser.

All three use the steps of the
[ParticleGAN example](https://github.com/255BITS/patchling-examples/tree/master/particlegan).
The large line on each page is the command for its sentence.

## Moving water for a game level

[![A page with a 3D water surface, sliders for roughness, tightness and tilt, and export buttons](images/particlegan-ocean.webp)](https://255bits.github.io/patchling-examples/particlegan/demos/ocean/)

[Move the water in your browser](https://255bits.github.io/patchling-examples/particlegan/demos/ocean/). It needs no key.

```sh
python train-particlegan.py "The way an ocean moves suitable for level design."
```

The network draws an ocean height map that loops over eight frames and is trained to repeat
without seams. Choose how rough, tight and tilted the waves are. Export the frames as a PNG
strip, or as JSON with every height, and use them to move a water mesh.

This one has the most left to learn. It scored 0.38, and two batches of its real training
data score 0.04. Lower is better. More training steps may help.

## Floor tiles for a dungeon

[![A page filled with mossy stone tiles, with sliders for moss, brightness and seams, and buttons that save a tile](images/particlegan-moss.webp)](https://255bits.github.io/patchling-examples/particlegan/demos/moss/)

[Make floor tiles in your browser](https://255bits.github.io/patchling-examples/particlegan/demos/moss/). It needs no key.

```sh
python train-particlegan.py "Mossy stone floors for a dungeon crawler tileset."
```

The network draws 32×32 color tiles that repeat across and down. Set the moss, brightness
and seams, or ask for a random tile. Save one tile or a 4×4 block as a PNG.

It scored 0.09, and its real training data scores 0.04.

## Firelight for a night scene

[![A page with a glowing pool of firelight, its eight frames, sliders for glow, flicker and lean, and a download button](images/particlegan-campfire.webp)](https://255bits.github.io/patchling-examples/particlegan/demos/campfire/)

[Play with the fire in your browser](https://255bits.github.io/patchling-examples/particlegan/demos/campfire/). It needs no key.

```sh
python train-particlegan.py "How a campfire flickers, for lighting a night scene in a game."
```

The network draws a pool of light, seen from above, that flickers over eight looping frames.
Set the glow, flicker and lean. Download the frames as a sprite sheet, in color or as a
grayscale lightmap.

It scored 0.04, and its real training data scores 0.05. A Rust version of the script made this
page with the [Rust crate](../rust/README.md). That version is not published. The Python
command follows the same steps, but its result will look different.

## What Patchling does in each run

The run starts from a small project that already trains and has a working page. The model
sends diffs for the training data, then the networks, then the page. A diff counts only if
the result passes a real check, such as a short training run or a browser that uses every
control. In the moss run, one version of the page froze the browser. The check caught it,
and the next request told the model why.

[Set up the example](https://github.com/255BITS/patchling-examples/tree/master/particlegan#set-up)
to try your own sentence. It has an offline run that needs no key. Your own sentence needs a
NanoGPT key, and each request is billed. A CUDA GPU makes training much faster.

For games, sites, comics and overlays you can edit in the browser, open the
[example gallery](https://255bits.github.io/patchling-examples/gallery.html).
