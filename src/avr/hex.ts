const FLASH_SIZE = 0x8000;

/** Parse an Intel HEX file into a 32 KiB flash image. */
export function parseIntelHex(text: string): Uint8Array {
  const flash = new Uint8Array(FLASH_SIZE).fill(0xff);
  let base = 0;
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (line.length < 11 || line[0] !== ':') continue;
    const bytes = new Uint8Array((line.length - 1) >> 1);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(line.substr(1 + i * 2, 2), 16);
    }
    const len = bytes[0];
    const address = (bytes[1] << 8) | bytes[2];
    const type = bytes[3];
    if (bytes.length < 5 + len) continue;

    switch (type) {
      case 0x00: {
        for (let i = 0; i < len; i++) {
          const addr = (base + address + i) & 0xffff;
          if (addr < FLASH_SIZE) flash[addr] = bytes[4 + i];
        }
        break;
      }
      case 0x01:
        return flash;
      case 0x02:
        base = (((bytes[4] << 8) | bytes[5]) << 4) & 0xffff;
        break;
      case 0x04:
        base = (((bytes[4] << 8) | bytes[5]) << 16) & 0xffff;
        break;
      default:
        break;
    }
  }
  return flash;
}
