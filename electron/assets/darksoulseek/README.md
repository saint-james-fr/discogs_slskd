# darksoulseek — app icon assets

| File | Use |
| --- | --- |
| `darksoulseek.png` | Master artwork (menu bar source + Dock colour) |
| `darksoulseek-Template.png`, `darksoulseek-Template@2x.png` | macOS menu bar (`Tray.setTemplateImage(true)`) |
| `darksoulseek.icns` | `electron-builder` `mac.icon` → `darksoulseek.app` |
| `darksoulseek.ico` | `electron-builder` `win.icon` → `darksoulseek.exe` |

The web assets in `web/public/` come from this same master in full colour — never copy the menu bar
template there, it is greyscale by design:

| File | Use |
| --- | --- |
| `favicon.ico`, `favicon.png` | Browser tab, on a rounded `#05070c` tile |
| `apple-touch-icon.png` | iOS home screen (opaque, no alpha) |
| `logo.png` | In-app brand mark (`AppBrand.vue`), transparent |

```bash
cd electron/assets/darksoulseek
magick darksoulseek.png -fuzz 5% -trim +repage -resize 1024x1024 -background none -gravity center -extent 1024x1024 /tmp/sq.png
magick -size 512x512 xc:none -fill '#05070c' -draw "roundrectangle 0,0,511,511,116,116" /tmp/tile.png
magick /tmp/tile.png \( /tmp/sq.png -resize 470x470 -gravity center -extent 512x512 \) -composite /tmp/web.png
magick /tmp/web.png -resize 64x64 ../../../web/public/favicon.png
magick /tmp/web.png -resize 32x32 /tmp/i16.png
magick /tmp/web.png -resize 32x32 /tmp/i32.png
magick /tmp/web.png -resize 48x48 /tmp/i48.png
magick /tmp/i16.png /tmp/i32.png /tmp/i48.png ../../../web/public/favicon.ico
magick -size 180x180 xc:'#05070c' \( /tmp/sq.png -resize 168x168 -gravity center -extent 180x180 \) -composite ../../../web/public/apple-touch-icon.png
magick /tmp/sq.png -resize 112x112 ../../../web/public/logo.png
```

## Regenerate menu bar templates from master

Black silhouette on transparent (22 / 44 pt logical):

```bash
cd electron/assets/darksoulseek
magick darksoulseek.png \
  \( +clone -alpha set -channel A -evaluate set 100% +channel -colorspace gray -threshold 8% \) \
  -alpha off -compose CopyOpacity -composite \
  -fill black -colorize 100 \
  \( +clone -alpha extract \) \
  -alpha off -compose CopyOpacity -composite \
  -trim +repage \
  -resize 512x512 -gravity center -background none -extent 512x512 \
  /tmp/darksoulseek-template-sq.png
magick /tmp/darksoulseek-template-sq.png -resize 22x22 darksoulseek-Template.png
magick /tmp/darksoulseek-template-sq.png -resize 44x44 darksoulseek-Template@2x.png
```

## Regenerate `.icns`

```bash
cd electron/assets/darksoulseek
mkdir -p darksoulseek.iconset
magick darksoulseek.png -resize 16x16   -background "#000" -gravity center -extent 16x16   darksoulseek.iconset/icon_16x16.png
magick darksoulseek.png -resize 32x32   -background "#000" -gravity center -extent 32x32   darksoulseek.iconset/icon_16x16@2x.png
magick darksoulseek.png -resize 32x32   -background "#000" -gravity center -extent 32x32   darksoulseek.iconset/icon_32x32.png
magick darksoulseek.png -resize 64x64   -background "#000" -gravity center -extent 64x64   darksoulseek.iconset/icon_32x32@2x.png
magick darksoulseek.png -resize 128x128 -background "#000" -gravity center -extent 128x128 darksoulseek.iconset/icon_128x128.png
magick darksoulseek.png -resize 256x256 -background "#000" -gravity center -extent 256x256 darksoulseek.iconset/icon_128x128@2x.png
magick darksoulseek.png -resize 256x256 -background "#000" -gravity center -extent 256x256 darksoulseek.iconset/icon_256x256.png
magick darksoulseek.png -resize 512x512 -background "#000" -gravity center -extent 512x512 darksoulseek.iconset/icon_256x256@2x.png
magick darksoulseek.png -resize 512x512 -background "#000" -gravity center -extent 512x512 darksoulseek.iconset/icon_512x512.png
magick darksoulseek.png -resize 1024x1024 -background "#000" -gravity center -extent 1024x1024 darksoulseek.iconset/icon_512x512@2x.png
iconutil -c icns darksoulseek.iconset -o darksoulseek.icns
rm -rf darksoulseek.iconset
```
