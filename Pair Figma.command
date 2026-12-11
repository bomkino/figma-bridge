#!/bin/zsh
set -eu
code=$("$HOME/.local/bin/pitchdog" pair | /usr/bin/python3 -c 'import json,sys;print(json.load(sys.stdin)["code"])')
echo
echo "Your pairing code is  $code"
echo
echo "Enter these eight digits in Pair this Mac in the Figma panel."
echo "The code expires in five minutes."
