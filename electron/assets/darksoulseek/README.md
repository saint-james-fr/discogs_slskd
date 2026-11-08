# darksoulseek — app icon assets

| File | Use |
| --- | --- |
| `darksoulseek.png` | Master artwork (menu bar source + Dock colour) |
| `darksoulseek-Template.png`, `darksoulseek-Template@2x.png` | macOS menu bar (`Tray.setTemplateImage(true)`) |
| `darksoulseek.icns` | `electron-builder` `mac.icon` → `darksoulseek.app` |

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
