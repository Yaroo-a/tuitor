#!/usr/bin/env bash
# Composes character_master_reference.png from ./sprites (needs ImageMagick).
set -euo pipefail
cd "$(dirname "$0")/sprites"; A=(); F=Adwaita-Mono; G='#5c5b63'; K='#23262e'
b(){ A+=(-fill "$5" -draw "rectangle $1,$2 $3,$4");}; p(){ A+=(\( "$1.png" -filter point -resize "$4%" +repage \) -geometry "+$2+$3" -composite);}; t(){ A+=(-font $F -pointsize "${4:-19}" -fill '#C9CEDA' -annotate "+$1+$2" "$3");}
t 30 45 "SHADOW SPIRIT / character master reference" 30
b 30 110 430 890 $G; b 450 110 850 890 $G; b 870 110 1270 890 $K; b 1290 110 1890 640 $G; b 1290 680 1580 890 $K; b 1600 680 1890 890 '#E9E7E1'
t 30 95 "1  Front, 48x96, x8"; t 450 95 "2  Three-quarter, x8"; t 870 95 "2  Three-quarter, dark theme"; t 1290 95 "4  Face close-up, 64x64, x8"; t 1290 668 "6  Density x1, x2"; t 1600 668 "7  Silhouette"
p full_front 38 115 800; p full_three_quarter 458 115 800; p full_three_quarter 878 115 800; p face_closeup 1334 118 800
p full_three_quarter 1295 785 100; p full_three_quarter 1340 694 200; p portrait_neutral 1450 849 100; p portrait_neutral 1500 817 200
p sil_full_front 1595 694 200; p sil_full_three_quarter 1685 694 200; p sil_full_front 1770 785 100; p sil_portrait_neutral 1820 817 200
b 30 940 1890 1140 $K; t 30 927 "3  Portrait, 32x32, x5, with eye states"
i=0; for e in neutral curious happy correct thinking confused sad surprised; do p "portrait_$e" $((60+i*230)) 945 500; t $((90+i*230)) 1130 "$e" 16; i=$((i+1)); done
t 30 1177 "5  Palette"
i=0; for c in 0A0B0D 15171C 1E2026 2E323C 464C5B 626A7D FDE68A F59E0B B45309 99F6E4 14B8A6 0F766E E2E8F0; do x=$((30+i*143)); b $x 1190 $((x+133)) 1235 "#$c"; t $x 1256 "#$c" 14; i=$((i+1)); done
magick -size 1920x1280 xc:'#191b20' "${A[@]}" ../character_master_reference.png
