#!/usr/bin/env bash
# Cuts Source Han Sans CN (OFL 1.1) down to the glyphs the page's large Chinese type uses, at weight 600.
# The result is renamed: "Source" is a reserved font name, so a modified copy may not carry it.
#
#   python3 -m pip install fonttools brotli
#   bash site/subset-font.sh path/to/SourceHanSansCN-VF.ttf
#
# Font: https://github.com/adobe-fonts/source-han-sans (release branch, Variable/TTF/Subset)
set -euo pipefail

SOURCE="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
PYTHON="${PYTHON:-python3}"
cd "$(dirname "${BASH_SOURCE[0]}")"

node --input-type=module -e "
  import { display } from './copy.mjs';
  process.stdout.write([...new Set(display.join(''))].filter((c) => c > '\u2E7F').sort().join(''));
" > assets/fonts/han.txt

"$PYTHON" - "$SOURCE" <<'PY'
import sys
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

font = TTFont(sys.argv[1])
options = Options()
options.layout_features = ["palt", "kern"]
options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
options.notdef_outline = True
subsetter = Subsetter(options)
subsetter.populate(text=open("assets/fonts/han.txt", encoding="utf-8").read())
subsetter.subset(font)
font = instantiateVariableFont(font, {"wght": 600})
for record in list(font["name"].names):
    if record.nameID in (1, 3, 4, 6, 16, 17, 25):
        font["name"].removeNames(nameID=record.nameID)
for name_id, value in ((1, "SV Han"), (3, "SV Han 600"), (4, "SV Han"), (6, "SVHan-SemiBold")):
    font["name"].setName(value, name_id, 3, 1, 0x409)
font.flavor = "woff2"
font.save("assets/fonts/han.woff2")
PY
ls -l assets/fonts/han.woff2
