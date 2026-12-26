# Freeze Frame

A [Millennium](https://steambrew.app) plugin that freezes animated Steam artwork while a game is running
(PLAY has turned into STOP), so Steam stops redrawing it on your GPU. It moves again when you quit.

Covers custom heroes, logos, vertical and horizontal grids and icons (APNG, animated WebP, GIF),
for Steam and non-Steam games, on desktop and in Big Picture.

## Install

    mkdir -p ~/.local/share/millennium/plugins
    cp xen.freeze-frame.star ~/.local/share/millennium/plugins/

Restart Steam, then enable **Freeze Frame** under Millennium settings > Plugins.

## Settings

| Setting | Default |
| --- | --- |
| What to freeze | All animated art (or only the running game's) |
| Frozen art shows as | Still frame (or hidden) |
| Banners, logos, vertical grids, horizontal grids, icons | All frozen |

## Build from source

    bun install
    bun run build

This compiles the plugin and installs it into Millennium's plugin folder. Then restart Steam.

## How it works

While no game runs, the plugin does nothing but check the running-games list.
During a game it watches Steam's windows for animated files under `/customimages/` and draws the
first frame in their place using CSS, without changing what Steam thinks it is showing.
(If the first frame is empty, as with logos that fade in, it uses a middle frame.)

## Status

Version 0.1.0. Tested in Chrome with stand-in Steam pages on Linux, not yet inside Steam itself.
Not for Steam Deck / Steam Machine Game Mode setups that use Decky Loader.
