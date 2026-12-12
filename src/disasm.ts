/** A small AVR disassembler, enough to read the code around the program counter. */

export interface Instruction {
  text: string;
  size: number;
}

function hex(value: number, digits = 2): string {
  return '0x' + value.toString(16).toUpperCase().padStart(digits, '0');
}

const SET_NAMES = ['sec', 'sez', 'sen', 'sev', 'ses', 'seh', 'set', 'sei'];
const CLEAR_NAMES = ['clc', 'clz', 'cln', 'clv', 'cls', 'clh', 'clt', 'cli'];

const SINGLE: Record<number, string> = {
  0x9400: 'com',
  0x9401: 'neg',
  0x9402: 'swap',
  0x9403: 'inc',
  0x9405: 'asr',
  0x9406: 'lsr',
  0x9407: 'ror',
  0x940a: 'dec',
};

/** Decodes the instruction at a byte address in the flash image. */
export function disassemble(flash: Uint8Array, addr: number): Instruction {
  const at = addr & 0xfffe;
  const w = (flash[at] ?? 0xff) | ((flash[at + 1] ?? 0xff) << 8);
  const w2 = (flash[at + 2] ?? 0xff) | ((flash[at + 3] ?? 0xff) << 8);
  const d5 = (w >> 4) & 0x1f;
  const r5 = (w & 0x0f) | ((w >> 5) & 0x10);
  const d4 = (w >> 4) & 0x0f;
  const k8 = ((w >> 4) & 0xf0) | (w & 0x0f);
  const word = (): Instruction => ({ text: '.word ' + hex(w, 4), size: 2 });
  const target = (words: number): string => hex((at + 2 + words * 2) & 0x7ffe, 4);

  if (w === 0x0000) return { text: 'nop', size: 2 };

  // Two word instructions come first.
  if ((w & 0xfe0f) === 0x9000) return { text: `lds r${d5}, ${hex(w2, 4)}`, size: 4 };
  if ((w & 0xfe0f) === 0x9200) return { text: `sts ${hex(w2, 4)}, r${d5}`, size: 4 };
  if ((w & 0xfe0e) === 0x940c) {
    const k = (((w >> 4) & 0x1f) << 17) | ((w & 1) << 16) | w2;
    const name = (w & 1) === 0 ? 'jmp' : 'call';
    return { text: `${name} ${hex(k, 4)}`, size: 4 };
  }

  // Load and store with a fixed register.
  const loadStore: Record<number, string> = {
    0x9001: 'ld r%%, Z+',
    0x9002: 'ld r%%, -Z',
    0x9004: 'lpm r%%, Z',
    0x9005: 'lpm r%%, Z+',
    0x9006: 'elpm r%%, Z',
    0x9007: 'elpm r%%, Z+',
    0x9009: 'ld r%%, Y+',
    0x900a: 'ld r%%, -Y',
    0x900c: 'ld r%%, X',
    0x900d: 'ld r%%, X+',
    0x900e: 'ld r%%, -X',
    0x900f: 'pop r%%',
    0x9201: 'st Z+, r%%',
    0x9202: 'st -Z, r%%',
    0x9209: 'st Y+, r%%',
    0x920a: 'st -Y, r%%',
    0x920c: 'st X, r%%',
    0x920d: 'st X+, r%%',
    0x920e: 'st -X, r%%',
    0x920f: 'push r%%',
  };
  const single = loadStore[w & 0xfe0f];
  if (single) return { text: single.replace('%%', String(d5)), size: 2 };

  // Added displacement: ldd and std.
  if ((w & 0xd000) === 0x8000) {
    const q = ((w >> 8) & 0x20) | ((w >> 7) & 0x18) | (w & 7);
    const base = (w & 0x08) !== 0 ? 'Y' : 'Z';
    const store = (w & 0x0200) !== 0;
    return {
      text: store ? `std ${base}+${hex(q)}, r${d5}` : `ldd r${d5}, ${base}+${hex(q)}`,
      size: 2,
    };
  }

  switch (w & 0xf000) {
    case 0x0000: {
      if ((w & 0xff00) === 0x0100) {
        return { text: `movw r${((w >> 4) & 0x0f) * 2}, r${(w & 0x0f) * 2}`, size: 2 };
      }
      if ((w & 0xff00) === 0x0200) {
        return { text: `muls r${16 + ((w >> 4) & 0x0f)}, r${16 + (w & 0x0f)}`, size: 2 };
      }
      if ((w & 0xfc00) === 0x0400) return { text: `cpc r${d5}, r${r5}`, size: 2 };
      if ((w & 0xfc00) === 0x0800) return { text: `sbc r${d5}, r${r5}`, size: 2 };
      if ((w & 0xfc00) === 0x0c00) return { text: `add r${d5}, r${r5}`, size: 2 };
      return word();
    }
    case 0x1000: {
      if ((w & 0xfc00) === 0x1000) {
        return { text: `cpse r${d5}, r${r5}`, size: 2 };
      }
      if ((w & 0xfc00) === 0x1400) return { text: `cp r${d5}, r${r5}`, size: 2 };
      if ((w & 0xfc00) === 0x1800) return { text: `sub r${d5}, r${r5}`, size: 2 };
      if ((w & 0xfc00) === 0x1c00) return { text: `adc r${d5}, r${r5}`, size: 2 };
      return word();
    }
    case 0x2000: {
      if ((w & 0xfc00) === 0x2000) return { text: `and r${d5}, r${r5}`, size: 2 };
      if ((w & 0xfc00) === 0x2400) return { text: `eor r${d5}, r${r5}`, size: 2 };
      if ((w & 0xfc00) === 0x2800) return { text: `or r${d5}, r${r5}`, size: 2 };
      if ((w & 0xfc00) === 0x2c00) return { text: `mov r${d5}, r${r5}`, size: 2 };
      return word();
    }
    case 0x3000:
      return { text: `cpi r${16 + d4}, ${hex(k8)}`, size: 2 };
    case 0x4000:
      return { text: `sbci r${16 + d4}, ${hex(k8)}`, size: 2 };
    case 0x5000:
      return { text: `subi r${16 + d4}, ${hex(k8)}`, size: 2 };
    case 0x6000:
      return { text: `ori r${16 + d4}, ${hex(k8)}`, size: 2 };
    case 0x7000:
      return { text: `andi r${16 + d4}, ${hex(k8)}`, size: 2 };
    case 0x9000: {
      const key = w & 0xfe0f;
      const named = SINGLE[key];
      if (named) return { text: `${named} r${d5}`, size: 2 };

      if ((w & 0xff8f) === 0x9408) {
        const s = (w >> 4) & 7;
        return { text: (w & 0x0080) === 0 ? SET_NAMES[s] : CLEAR_NAMES[s], size: 2 };
      }
      if (w === 0x9409) return { text: 'ijmp', size: 2 };
      if (w === 0x9419) return { text: 'eijmp', size: 2 };
      if (w === 0x9509) return { text: 'icall', size: 2 };
      if (w === 0x9519) return { text: 'eicall', size: 2 };
      if (w === 0x9508) return { text: 'ret', size: 2 };
      if (w === 0x9518) return { text: 'reti', size: 2 };
      if (w === 0x9588) return { text: 'sleep', size: 2 };
      if (w === 0x9598) return { text: 'break', size: 2 };
      if (w === 0x95a8) return { text: 'wdr', size: 2 };
      if (w === 0x95c8) return { text: 'lpm', size: 2 };
      if (w === 0x95d8) return { text: 'elpm', size: 2 };
      if (w === 0x95e8 || w === 0x95f8) return { text: 'spm', size: 2 };
      if ((w & 0xff00) === 0x9600) {
        const k = (w & 0x0f) | ((w >> 2) & 0x30);
        return { text: `adiw r${24 + ((w >> 4) & 3) * 2}, ${hex(k)}`, size: 2 };
      }
      if ((w & 0xff00) === 0x9700) {
        const k = (w & 0x0f) | ((w >> 2) & 0x30);
        return { text: `sbiw r${24 + ((w >> 4) & 3) * 2}, ${hex(k)}`, size: 2 };
      }
      if ((w & 0xff00) === 0x9800) return { text: `cbi ${hex(w & 0x1f)}, ${w & 7}`, size: 2 };
      if ((w & 0xff00) === 0x9900) return { text: `sbic ${hex(w & 0x1f)}, ${w & 7}`, size: 2 };
      if ((w & 0xff00) === 0x9a00) return { text: `sbi ${hex(w & 0x1f)}, ${w & 7}`, size: 2 };
      if ((w & 0xff00) === 0x9b00) return { text: `sbis ${hex(w & 0x1f)}, ${w & 7}`, size: 2 };
      if ((w & 0xfc00) === 0x9c00) return { text: `mul r${d5}, r${r5}`, size: 2 };
      return word();
    }
    case 0xa000:
      return word();
    case 0xb000: {
      const a = (w & 0x0f) | ((w >> 5) & 0x30);
      if ((w & 0xf800) === 0xb000) return { text: `in r${d5}, ${hex(a)}`, size: 2 };
      return { text: `out ${hex(a)}, r${d5}`, size: 2 };
    }
    case 0xc000: {
      const k = w & 0x0fff;
      return { text: `rjmp ${target(k & 0x800 ? k - 0x1000 : k)}`, size: 2 };
    }
    case 0xd000: {
      const k = w & 0x0fff;
      return { text: `rcall ${target(k & 0x800 ? k - 0x1000 : k)}`, size: 2 };
    }
    case 0xe000:
      return { text: `ldi r${16 + d4}, ${hex(k8)}`, size: 2 };
    default: {
      if ((w & 0xfc00) === 0xf000) {
        const k = (w >> 3) & 0x7f;
        const name = ['brcs', 'breq', 'brmi', 'brvs', 'brlt', 'brhs', 'brts', 'brie'][w & 7];
        return { text: `${name} ${target(k & 0x40 ? k - 0x80 : k)}`, size: 2 };
      }
      if ((w & 0xfc00) === 0xf400) {
        const k = (w >> 3) & 0x7f;
        const name = ['brcc', 'brne', 'brpl', 'brvc', 'brge', 'brhc', 'brtc', 'brid'][w & 7];
        return { text: `${name} ${target(k & 0x40 ? k - 0x80 : k)}`, size: 2 };
      }
      if ((w & 0xfe08) === 0xf800) return { text: `bld r${d5}, ${w & 7}`, size: 2 };
      if ((w & 0xfe08) === 0xfa00) return { text: `bst r${d5}, ${w & 7}`, size: 2 };
      if ((w & 0xfe08) === 0xfc00) return { text: `sbrc r${d5}, ${w & 7}`, size: 2 };
      if ((w & 0xfe08) === 0xfe00) return { text: `sbrs r${d5}, ${w & 7}`, size: 2 };
      return word();
    }
  }
}
