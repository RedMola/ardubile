#!/usr/bin/env bash
# Rebuild src/game/demo.hex from tools/demo/Demo.ino
# Needs avr-gcc, the Arduino AVR core and the Arduboy2 library:
#   https://github.com/arduino/ArduinoCore-avr/releases/tag/1.8.6
#   https://github.com/MLXXXp/Arduboy2
set -euo pipefail
AVR=${AVR_BIN:-avr-}
CORE=${ARDUINO_CORE:-$HOME/ArduinoCore-avr}
LIB=${ARDUBOY2:-$HOME/Arduboy2}
OUT=$(mktemp -d)
FLAGS="-Os -w -ffunction-sections -fdata-sections -flto -mmcu=atmega32u4 -DF_CPU=16000000L -DARDUINO=10813 \
-DARDUINO_AVR_LEONARDO -DARDUINO_ARCH_AVR -I$CORE/cores/arduino -I$CORE/variants/leonardo \
-I$CORE/libraries/EEPROM/src -I$LIB/src -Itools/demo"
for f in "$CORE"/cores/arduino/*.c; do ${AVR}gcc -c $FLAGS -std=gnu11 -x c "$f" -o "$OUT/$(basename "$f").o"; done
for f in "$CORE"/cores/arduino/*.cpp "$LIB"/src/*.cpp; do
  ${AVR}g++ -c $FLAGS -fno-exceptions -fno-threadsafe-statics -x c++ "$f" -o "$OUT/$(basename "$f").o"
done
${AVR}g++ -c $FLAGS -fno-exceptions -fno-threadsafe-statics -x c++ tools/demo/Demo.ino -o "$OUT/sketch.o"
${AVR}gcc $FLAGS -Wl,--gc-sections -flto -fuse-linker-plugin -o "$OUT/game.elf" "$OUT"/*.o -lm
${AVR}objcopy -O ihex -R .eeprom "$OUT/game.elf" src/game/demo.hex
${AVR}size "$OUT/game.elf"
