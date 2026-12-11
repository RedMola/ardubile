import { REG, VEC } from './registers';

/**
 * Peripherals that the CPU needs from the board.
 * Port numbers: 0 = A ... 5 = F.
 */
export interface AvrBoard {
  /** Bits that are pulled low by the hardware (pressed buttons). */
  externalInput(port: number): number;
  /** Called after a write to PORTx. */
  portWritten(port: number, value: number, ddr: number): void;
  /** Called for every byte clocked out of the SPI data register. Returns the byte clocked in. */
  spiTransfer(byte: number): number;
  /** Called after a plain I/O register write, for peripherals the board watches. */
  ioWritten?(address: number, value: number): void;
  eepromRead(address: number): number;
  eepromWrite(address: number, value: number): void;
}

const FLASH_SIZE = 0x8000;
const RAM_START = 0x100;
const RAM_END = 0xaff;
const MEM_SIZE = 0xb00;

// SREG bits
const C = 0x01;
const Z = 0x02;
const N = 0x04;
const V = 0x08;
const S = 0x10;
const H = 0x20;
const T = 0x40;
const I = 0x80;

const NO_STORE = -1;

/** Timer4 prescaler for CS43..CS40. */
const TIMER4_PRESCALE = [0, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384];

/** CPU state for a save state. */
export interface AvrState {
  mem: Uint8Array;
  sreg: number;
  sp: number;
  pc: number;
  cycles: number;
  inInterrupt: boolean;
  pending: number[];
}

export class Avr {
  readonly flash = new Uint8Array(FLASH_SIZE);
  readonly mem = new Uint8Array(MEM_SIZE);

  sreg = 0;
  sp = RAM_END;
  pc = 0;
  cycles = 0;

  /** True while the CPU is inside an interrupt routine. */
  inInterrupt = false;
  private pending: number[] = [];

  private t0phase = 0;
  private t1phase = 0;
  private t3phase = 0;
  private t4phase = 0;

  board: AvrBoard;

  constructor(board: AvrBoard) {
    this.board = board;
    this.reset();
  }

  reset(): void {
    this.mem.fill(0);
    this.sreg = 0;
    this.sp = RAM_END;
    this.pc = 0;
    this.cycles = 0;
    this.inInterrupt = false;
    this.pending.length = 0;
    this.t0phase = 0;
    this.t1phase = 0;
    this.t3phase = 0;
    this.t4phase = 0;
    this.mem[REG.SPL] = this.sp & 0xff;
    this.mem[REG.SPH] = this.sp >> 8;
  }

  loadFlash(bytes: Uint8Array): void {
    this.flash.fill(0xff);
    this.flash.set(bytes.subarray(0, Math.min(bytes.length, FLASH_SIZE)));
  }

  saveState(): AvrState {
    return {
      mem: this.mem.slice(),
      sreg: this.sreg,
      sp: this.sp,
      pc: this.pc,
      cycles: this.cycles,
      inInterrupt: this.inInterrupt,
      pending: this.pending.slice(),
    };
  }

  loadState(state: AvrState): void {
    this.mem.set(state.mem);
    this.sreg = state.sreg;
    this.sp = state.sp;
    this.pc = state.pc;
    this.cycles = state.cycles;
    this.inInterrupt = state.inInterrupt;
    this.pending = state.pending.slice();
    this.t0phase = 0;
    this.t1phase = 0;
    this.t3phase = 0;
    this.t4phase = 0;
  }

  /* ------------------------------------------------------------------ */
  /* Memory                                                             */
  /* ------------------------------------------------------------------ */

  read(addr: number): number {
    if (addr >= RAM_START) return addr <= RAM_END ? this.mem[addr] : 0;
    if (addr < 0x20) return this.mem[addr];
    switch (addr) {
      case 0x23:
        return this.readPin(2, 0x24, 0x25);
      case 0x26:
        return this.readPin(1, 0x27, 0x28);
      case 0x29:
        return this.readPin(3, 0x2a, 0x2b);
      case 0x2c:
        return this.readPin(4, 0x2d, 0x2e);
      case 0x2f:
        return this.readPin(5, 0x30, 0x31);
      case 0x3f: {
        // EECR: complete a pending EEPROM read
        const ec = this.mem[0x3f];
        if (ec & 0x01) {
          const ea = this.mem[0x41] | ((this.mem[0x42] & 0x03) << 8);
          this.mem[0x40] = this.board.eepromRead(ea);
        }
        return 0;
      }
      case 0x49: // PLLCSR: the PLL locks instantly
        return this.mem[0x49] & 0x02 ? this.mem[0x49] | 0x01 : this.mem[0x49];
      case 0x4d: // SPSR: every transfer is already finished
        return this.mem[0x4d] | 0x80;
      case 0x5d:
        return this.sp & 0xff;
      case 0x5e:
        return this.sp >> 8;
      case 0x5f:
        return this.sreg;
      default:
        return this.mem[addr];
    }
  }

  write(addr: number, value: number): void {
    value &= 0xff;
    if (addr >= RAM_START) {
      if (addr <= RAM_END) this.mem[addr] = value;
      return;
    }
    if (addr < 0x20) {
      this.mem[addr] = value;
      return;
    }
    switch (addr) {
      case 0x25:
        this.mem[0x25] = value;
        this.portChanged(2);
        return;
      case 0x28:
        this.mem[0x28] = value;
        this.portChanged(1);
        return;
      case 0x2b:
        this.mem[0x2b] = value;
        this.portChanged(3);
        return;
      case 0x2e:
        this.mem[0x2e] = value;
        this.portChanged(4);
        return;
      case 0x31:
        this.mem[0x31] = value;
        this.portChanged(5);
        return;
      case 0x35: // TIFR0, write one to clear
        this.mem[0x35] &= ~value & 0xff;
        return;
      case 0x36: // TIFR1, write one to clear
        this.mem[0x36] &= ~value & 0xff;
        return;
      case 0x38: // TIFR3, write one to clear
        this.mem[0x38] &= ~value & 0xff;
        return;
      case 0x39: // TIFR4, write one to clear
        this.mem[0x39] &= ~value & 0xff;
        return;
      case 0x3f: {
        // EECR
        if (value & 0x01) {
          const ea = this.mem[0x41] | ((this.mem[0x42] & 0x03) << 8);
          this.mem[0x40] = this.board.eepromRead(ea);
        }
        if (value & 0x02) {
          const ea = this.mem[0x41] | ((this.mem[0x42] & 0x03) << 8);
          this.board.eepromWrite(ea, this.mem[0x40]);
        }
        // the EEPROM is instant, so the busy flags never stick
        this.mem[0x3f] = 0;
        return;
      }
      case 0x4e: // SPDR: shift a byte out immediately
        this.mem[0x4e] = this.board.spiTransfer(value) & 0xff;
        this.mem[0x4d] |= 0x80;
        return;
      case 0x5d:
        this.sp = (this.sp & 0xff00) | value;
        return;
      case 0x5e:
        this.sp = (this.sp & 0x00ff) | (value << 8);
        return;
      case 0x5f:
        this.sreg = value;
        return;
      case 0x7a: // ADCSRA: finish the conversion at once
        this.mem[0x7a] = value & ~0x40;
        if (value & 0x40) {
          const sample = (Math.random() * 1024) | 0;
          this.mem[0x78] = sample & 0xff; // ADCL
          this.mem[0x79] = sample >> 8; // ADCH
          this.mem[0x7a] |= 0x10;
        }
        return;
      default:
        this.mem[addr] = value;
        this.board.ioWritten?.(addr, value);
        return;
    }
  }

  private readPin(port: number, ddrAddr: number, portAddr: number): number {
    const ddr = this.mem[ddrAddr];
    const latch = this.mem[portAddr];
    // Outputs read back their latch, inputs read the pull-up state
    const value = (ddr & latch) | (~ddr & latch & 0xff);
    return value & ~this.board.externalInput(port) & 0xff;
  }

  private portChanged(port: number): void {
    const latchAddr = [0x22, 0x28, 0x25, 0x2b, 0x2e, 0x31][port];
    const ddrAddr = [0x21, 0x27, 0x24, 0x2a, 0x2d, 0x30][port];
    this.board.portWritten(port, this.mem[latchAddr], this.mem[ddrAddr]);
  }

  private push(value: number): void {
    this.mem[this.sp] = value & 0xff;
    this.sp = (this.sp - 1) & 0xffff;
    if (this.sp < RAM_START) this.sp = RAM_END;
  }

  /** The return address goes on the stack low byte first, like the hardware. */
  private pushPC(pc: number): void {
    this.push(pc & 0xff);
    this.push((pc >> 8) & 0xff);
  }

  private popPC(): number {
    const high = this.pop();
    const low = this.pop();
    return low | (high << 8);
  }

  private pop(): number {
    this.sp = (this.sp + 1) & 0xffff;
    if (this.sp > RAM_END) this.sp = RAM_START;
    return this.mem[this.sp];
  }

  /* ------------------------------------------------------------------ */
  /* Interrupts                                                         */
  /* ------------------------------------------------------------------ */

  private raise(vector: number): void {
    if (!this.pending.includes(vector)) this.pending.push(vector);
  }

  private serviceInterrupt(): number {
    let best = 0;
    for (let i = 1; i < this.pending.length; i++) {
      if (this.pending[i] < this.pending[best]) best = i;
    }
    const vector = this.pending.splice(best, 1)[0];
    this.pushPC(this.pc);
    this.sreg &= ~I;
    this.inInterrupt = true;
    this.pc = vector * 2;
    return 4;
  }

  /* ------------------------------------------------------------------ */
  /* Execution                                                          */
  /* ------------------------------------------------------------------ */

  /** Run one instruction and return the number of cycles it took. */
  step(): number {
    if (this.pending.length > 0 && (this.sreg & I) !== 0) {
      return this.serviceInterrupt();
    }
    const pc = this.pc;
    const op = this.flash[pc << 1] | (this.flash[(pc << 1) | 1] << 8);
    this.pc = pc + 1;
    return this.execute(op);
  }

  private execute(op: number): number {
    const mem = this.mem;
    const hi = op >> 12;
    const d = (op >> 4) & 0x1f;
    const r = (op & 0x0f) | ((op >> 5) & 0x10);
    const K = ((op >> 4) & 0xf0) | (op & 0x0f);
    // immediate forms only reach r16..r31, encoded as 4 bits
    const dI = 16 + ((op >> 4) & 0x0f);

    switch (hi) {
      case 0x0: {
        if (op === 0x0000) return 1; // NOP
        if ((op & 0xff00) === 0x0100) {
          // MOVW
          const dd = ((op >> 4) & 0x0f) << 1;
          const rr = (op & 0x0f) << 1;
          mem[dd] = mem[rr];
          mem[dd + 1] = mem[rr + 1];
          return 1;
        }
        if ((op & 0xff00) === 0x0200) {
          // MULS
          const dd = 16 + ((op >> 4) & 0x0f);
          const rr = 16 + (op & 0x0f);
          const res = ((mem[dd] << 24) >> 24) * ((mem[rr] << 24) >> 24);
          this.writeMulResult(res);
          return 2;
        }
        if ((op & 0xff00) === 0x0300) {
          // MULSU / FMUL / FMULS / FMULSU
          const dd = 16 + ((op >> 4) & 0x07);
          const rr = 16 + (op & 0x07);
          const fractional = (op & 0x88) !== 0;
          // MULSU, FMULS and FMULSU take a signed first operand;
          // only FMULS takes a signed second operand.
          const aSigned = (op & 0x08) === 0 || (op & 0x80) !== 0;
          const bSigned = (op & 0x08) === 0 && (op & 0x80) !== 0;
          const a = aSigned ? (mem[dd] << 24) >> 24 : mem[dd];
          const b = bSigned ? (mem[rr] << 24) >> 24 : mem[rr];
          const product = a * b;
          // The carry flag comes from the product before the fractional shift
          this.writeMulResult(fractional ? product << 1 : product, fractional ? product : undefined);
          return 2;
        }
        if ((op & 0xfc00) === 0x0400) return this.opSub(mem[d], mem[r], true, NO_STORE); // CPC
        if ((op & 0xfc00) === 0x0800) return this.opSub(mem[d], mem[r], true, d); // SBC
        if ((op & 0xfc00) === 0x0c00) return this.opAdd(mem[d], mem[r], d, false); // ADD
        break;
      }
      case 0x1: {
        if ((op & 0xfc00) === 0x1000) {
          // CPSE
          if (mem[d] === mem[r]) return this.skipNext() + 1;
          return 1;
        }
        if ((op & 0xfc00) === 0x1400) return this.opSub(mem[d], mem[r], false, NO_STORE); // CP
        if ((op & 0xfc00) === 0x1800) return this.opSub(mem[d], mem[r], false, d); // SUB
        if ((op & 0xfc00) === 0x1c00) return this.opAdd(mem[d], mem[r], d, true); // ADC
        break;
      }
      case 0x2: {
        if ((op & 0xfc00) === 0x2000) {
          const res = mem[d] & mem[r]; // AND
          mem[d] = res;
          this.setZN(res);
          return 1;
        }
        if ((op & 0xfc00) === 0x2400) {
          const res = mem[d] ^ mem[r]; // EOR
          mem[d] = res;
          this.setZN(res);
          return 1;
        }
        if ((op & 0xfc00) === 0x2800) {
          const res = mem[d] | mem[r]; // OR
          mem[d] = res;
          this.setZN(res);
          return 1;
        }
        if ((op & 0xfc00) === 0x2c00) {
          mem[d] = mem[r]; // MOV
          return 1;
        }
        break;
      }
      case 0x3:
        return this.opSub(mem[dI], K, false, NO_STORE); // CPI
      case 0x4:
        return this.opSub(mem[dI], K, true, dI); // SBCI
      case 0x5:
        return this.opSub(mem[dI], K, false, dI); // SUBI
      case 0x6: {
        const res = mem[dI] | K; // ORI
        mem[dI] = res;
        this.setZN(res);
        return 1;
      }
      case 0x7: {
        const res = mem[dI] & K; // ANDI
        mem[dI] = res;
        this.setZN(res);
        return 1;
      }
      case 0x8:
      case 0xa: {
        // LDD / STD with displacement, base Y when bit 3 is set, else Z
        const q = ((op >> 8) & 0x20) | ((op >> 7) & 0x18) | (op & 0x07);
        const base = op & 0x0008 ? mem[28] | (mem[29] << 8) : mem[30] | (mem[31] << 8);
        const addr = (base + q) & 0xffff;
        if (op & 0x0200) {
          this.write(addr, mem[d]);
          return 2;
        }
        mem[d] = this.read(addr);
        return 2;
      }
      case 0x9:
        return this.execute9(op, d);
      case 0xb: {
        // IN / OUT
        const a = (op & 0x0f) | ((op >> 5) & 0x30);
        if (op & 0x0800) {
          this.write(a + 0x20, mem[d]);
          return 1;
        }
        mem[d] = this.read(a + 0x20);
        return 1;
      }
      case 0xc: {
        // RJMP
        let k = op & 0x0fff;
        if (k & 0x0800) k -= 0x1000;
        this.pc += k;
        return 2;
      }
      case 0xd: {
        // RCALL
        let k = op & 0x0fff;
        if (k & 0x0800) k -= 0x1000;
        this.pushPC(this.pc);
        this.pc += k;
        return 3;
      }
      case 0xe:
        mem[dI] = K; // LDI / SER
        return 1;
      case 0xf: {
        const bit = op & 0x07;
        if ((op & 0xfc00) === 0xf000) {
          // BRBS
          const k = this.branchOffset(op);
          if ((this.sreg >> bit) & 1) return this.takeBranch(k);
          return 1;
        }
        if ((op & 0xfc00) === 0xf400) {
          // BRBC
          const k = this.branchOffset(op);
          if (((this.sreg >> bit) & 1) === 0) return this.takeBranch(k);
          return 1;
        }
        if ((op & 0xfe08) === 0xf800) {
          // BLD
          if ((this.sreg >> 6) & 1) mem[d] |= 1 << bit;
          else mem[d] &= ~(1 << bit);
          return 1;
        }
        if ((op & 0xfe08) === 0xfa00) {
          // BST
          if ((mem[d] >> bit) & 1) this.sreg |= T;
          else this.sreg &= ~T;
          return 1;
        }
        if ((op & 0xfe08) === 0xfc00) {
          // SBRC
          if (((mem[d] >> bit) & 1) === 0) return this.skipNext() + 1;
          return 1;
        }
        if ((op & 0xfe08) === 0xfe00) {
          // SBRS
          if ((mem[d] >> bit) & 1) return this.skipNext() + 1;
          return 1;
        }
        break;
      }
      default:
        break;
    }
    return 1;
  }

  private takeBranch(k: number): number {
    this.pc += k;
    // 32K devices always take the two-word branch timing
    return 2;
  }

  private skipNext(): number {
    const pc = this.pc;
    const op = this.flash[pc << 1] | (this.flash[(pc << 1) | 1] << 8);
    const size = this.isTwoWord(op) ? 2 : 1;
    this.pc += size;
    return size;
  }

  private isTwoWord(op: number): boolean {
    if ((op & 0xfe0f) === 0x9000 || (op & 0xfe0f) === 0x9200) return true; // LDS / STS
    if ((op & 0xfe0c) === 0x940c) return true; // JMP / CALL
    return false;
  }

  private branchOffset(op: number): number {
    let k = (op >> 3) & 0x7f;
    if (k & 0x40) k -= 0x80;
    return k;
  }

  private execute9(op: number, d: number): number {
    const mem = this.mem;
    const group = (op >> 8) & 0x0f;

    if (group <= 0x03) { // 0x9000-0x93FF: load, store, LDS and STS
      const store = (op & 0x0200) !== 0;
      const low = op & 0x0f;
      const z = () => mem[30] | (mem[31] << 8);
      const y = () => mem[28] | (mem[29] << 8);
      const setZ = (v: number) => {
        mem[30] = v & 0xff;
        mem[31] = (v >> 8) & 0xff;
      };
      const setY = (v: number) => {
        mem[28] = v & 0xff;
        mem[29] = (v >> 8) & 0xff;
      };
      switch (low) {
        case 0x0: {
          // LDS / STS with a 16 bit address
          const a = this.flash[this.pc << 1] | (this.flash[(this.pc << 1) | 1] << 8);
          this.pc += 1; // the second instruction word
          if (store) this.write(a, mem[d]);
          else mem[d] = this.read(a);
          return 2;
        }
        case 0x1: {
          const addr = z();
          if (store) this.write(addr, mem[d]);
          else mem[d] = this.read(addr);
          setZ((addr + 1) & 0xffff);
          return 2;
        }
        case 0x2: {
          const addr = (z() - 1) & 0xffff;
          setZ(addr);
          if (store) this.write(addr, mem[d]);
          else mem[d] = this.read(addr);
          return 2;
        }
        case 0x4:
        case 0x5: {
          if (store) return 1; // not a valid opcode
          const addr = z();
          mem[d] = this.flash[addr & 0x7fff];
          if (low === 0x5) setZ((addr + 1) & 0xffff);
          return 3;
        }
        case 0x6:
        case 0x7: {
          if (store) return 1;
          const addr = z() | ((mem[REG.RAMPZ] & 0xff) << 16);
          mem[d] = this.flash[addr & 0xffff];
          if (low === 0x7) {
            const next = (addr + 1) & 0xffffff;
            setZ(next & 0xffff);
            mem[REG.RAMPZ] = (next >> 16) & 0xff;
          }
          return 3;
        }
        case 0x9: {
          const addr = y();
          if (store) this.write(addr, mem[d]);
          else mem[d] = this.read(addr);
          setY((addr + 1) & 0xffff);
          return 2;
        }
        case 0xa: {
          const addr = (y() - 1) & 0xffff;
          setY(addr);
          if (store) this.write(addr, mem[d]);
          else mem[d] = this.read(addr);
          return 2;
        }
        case 0xc: {
          const addr = mem[26] | (mem[27] << 8);
          if (store) this.write(addr, mem[d]);
          else mem[d] = this.read(addr);
          return 2;
        }
        case 0xd: {
          const addr = mem[26] | (mem[27] << 8);
          if (store) this.write(addr, mem[d]);
          else mem[d] = this.read(addr);
          const next = (addr + 1) & 0xffff;
          mem[26] = next & 0xff;
          mem[27] = next >> 8;
          return 2;
        }
        case 0xe: {
          const addr = ((mem[26] | (mem[27] << 8)) - 1) & 0xffff;
          if (store) this.write(addr, mem[d]);
          else mem[d] = this.read(addr);
          mem[26] = addr & 0xff;
          mem[27] = addr >> 8;
          return 2;
        }
        case 0xf: {
          if (store) {
            // PUSH
            this.push(mem[d]);
          } else {
            // POP
            mem[d] = this.pop();
          }
          return 2;
        }
        default:
          return 1;
      }
    }

    switch (group) {
      case 0x4:
      case 0x5: {
        const z = mem[30] | (mem[31] << 8);
        if (op === 0x9409) return this.jumpIndirect(z, false); // IJMP
        if (op === 0x9419) return this.jumpIndirect(z | ((mem[REG.EIND] ?? 0) << 16), false); // EIJMP
        if (op === 0x9509) return this.jumpIndirect(z, true); // ICALL
        if (op === 0x9519) return this.jumpIndirect(z | ((mem[REG.EIND] ?? 0) << 16), true); // EICALL
        if ((op & 0xfe00) === 0x9400) {
          const low = op & 0x0f;
          if (low === 0x0 || low === 0x1 || low === 0x2 || low === 0x3 ||
              low === 0x5 || low === 0x6 || low === 0x7 || low === 0x0a) {
            return this.singleOperand(low, d);
          }
        }
        if ((op & 0xff0f) === 0x9408) {
          // BSET / BCLR
          const bit = (op >> 4) & 0x07;
          if (op & 0x0080) this.sreg &= ~(1 << bit);
          else this.sreg |= 1 << bit;
          return 1;
        }
        if (op === 0x9508) {
          // RET
          this.pc = this.popPC();
          this.inInterrupt = false;
          return 4;
        }
        if (op === 0x9518) {
          // RETI
          this.pc = this.popPC();
          this.sreg |= I;
          this.inInterrupt = false;
          return 4;
        }
        if (op === 0x9588) return 1; // SLEEP
        if (op === 0x9598) return 1; // BREAK
        if (op === 0x95a8) return 1; // WDR
        if ((op & 0xfe0c) === 0x940c) {
          // JMP / CALL
          const k =
            ((((op >> 4) & 0x1f) << 17) | ((op & 0x0001) << 16) |
              (this.flash[this.pc << 1] | (this.flash[(this.pc << 1) | 1] << 8))) & 0x7fff;
          this.pc += 1; // the second instruction word
          if (op & 0x0002) {
            this.pushPC(this.pc);
            this.pc = k;
            return 4;
          }
          this.pc = k;
          return 3;
        }
        break;
      }
      case 0x6: {
        // ADIW
        const dd = 24 + ((op >> 3) & 0x06);
        const k = (op & 0x0f) | ((op >> 2) & 0x30);
        const before = mem[dd] | (mem[dd + 1] << 8);
        const res = (before + k) & 0xffff;
        mem[dd] = res & 0xff;
        mem[dd + 1] = res >> 8;
        let f = this.sreg & ~(C | Z | N | V | S);
        if ((~before & res) & 0x8000) f |= C;
        if ((before & ~res) & 0x8000) f |= V;
        if (res & 0x8000) f |= N;
        if (res === 0) f |= Z;
        if (!!(f & N) !== !!(f & V)) f |= S;
        this.sreg = f;
        return 2;
      }
      case 0x7: {
        // SBIW
        const dd = 24 + ((op >> 3) & 0x06);
        const k = (op & 0x0f) | ((op >> 2) & 0x30);
        const before = mem[dd] | (mem[dd + 1] << 8);
        const res = (before - k) & 0xffff;
        mem[dd] = res & 0xff;
        mem[dd + 1] = res >> 8;
        let f = this.sreg & ~(C | Z | N | V | S);
        if ((res & ~before) & 0x8000) f |= C;
        if ((before & ~res) & 0x8000) f |= V;
        if (res & 0x8000) f |= N;
        if (res === 0) f |= Z;
        if (!!(f & N) !== !!(f & V)) f |= S;
        this.sreg = f;
        return 2;
      }
      case 0x8:
      case 0x9:
      case 0xa:
      case 0xb: {
        const a = (op >> 3) & 0x1f;
        const bit = op & 0x07;
        if (group === 0x8) {
          // CBI
          this.write(a + 0x20, this.read(a + 0x20) & ~(1 << bit));
          return 2;
        }
        if (group === 0x9) {
          // SBIC: skip when the bit is cleared
          if (((this.read(a + 0x20) >> bit) & 1) === 0) return this.skipNext() + 2;
          return 2;
        }
        if (group === 0xa) {
          // SBI
          this.write(a + 0x20, this.read(a + 0x20) | (1 << bit));
          return 2;
        }
        // SBIS: skip when the bit is set
        if ((this.read(a + 0x20) >> bit) & 1) return this.skipNext() + 2;
        return 2;
      }
      case 0xc:
      case 0xd:
      case 0xe:
      case 0xf: {
        // MUL
        const res = mem[d] * mem[(op & 0x0f) | ((op >> 5) & 0x10)];
        this.writeMulResult(res);
        return 2;
      }
      default:
        break;
    }
    return 1;
  }

  private jumpIndirect(target: number, call: boolean): number {
    if (call) this.pushPC(this.pc);
    this.pc = target & 0xffff;
    return call ? 3 : 2;
  }

  private singleOperand(low: number, d: number): number {
    const mem = this.mem;
    const v = mem[d];
    switch (low) {
      case 0x0: {
        // COM
        const res = ~v & 0xff;
        mem[d] = res;
        let f = this.sreg & ~(Z | N | V | S);
        f |= C;
        if (res === 0) f |= Z;
        if (res & 0x80) f |= N;
        if (!!(f & N) !== !!(f & V)) f |= S;
        this.sreg = f;
        return 1;
      }
      case 0x1: {
        // NEG
        const res = (0x100 - v) & 0xff;
        mem[d] = res;
        let f = this.sreg & ~(C | Z | N | V | S | H);
        if (res !== 0) f |= C;
        if ((res | v) & 0x08) f |= H;
        if (res === 0x80) f |= V;
        if (res & 0x80) f |= N;
        if (res === 0) f |= Z;
        if (!!(f & N) !== !!(f & V)) f |= S;
        this.sreg = f;
        return 1;
      }
      case 0x2: {
        // SWAP
        mem[d] = ((v << 4) | (v >> 4)) & 0xff;
        return 1;
      }
      case 0x3: {
        // INC
        const res = (v + 1) & 0xff;
        mem[d] = res;
        let f = this.sreg & ~(Z | N | V | S);
        if (res === 0) f |= Z;
        if (res & 0x80) f |= N;
        if (res === 0x80) f |= V;
        if (!!(f & N) !== !!(f & V)) f |= S;
        this.sreg = f;
        return 1;
      }
      case 0x5: {
        // ASR
        const res = (v & 0x80) | (v >> 1);
        mem[d] = res;
        let f = this.sreg & ~(C | Z | N | V | S);
        if (v & 1) f |= C;
        if (res === 0) f |= Z;
        if (res & 0x80) f |= N;
        if (!!(f & N) !== !!(f & V)) f |= S;
        this.sreg = f;
        return 1;
      }
      case 0x6: {
        // LSR
        const res = v >> 1;
        mem[d] = res;
        let f = this.sreg & ~(C | Z | N | V | S);
        if (v & 1) f |= C | V | S;
        if (res === 0) f |= Z;
        this.sreg = f;
        return 1;
      }
      case 0x7: {
        // ROR
        const res = ((v >> 1) | ((this.sreg & C) << 7)) & 0xff;
        mem[d] = res;
        let f = this.sreg & ~(C | Z | N | V | S);
        if (v & 1) f |= C;
        if (res === 0) f |= Z;
        if (res & 0x80) f |= N;
        if (!!(f & N) !== !!(f & V)) f |= S;
        this.sreg = f;
        return 1;
      }
      case 0xa: {
        // DEC
        const res = (v - 1) & 0xff;
        mem[d] = res;
        let f = this.sreg & ~(Z | N | V | S);
        if (res === 0) f |= Z;
        if (res & 0x80) f |= N;
        if (res === 0x7f) f |= V;
        if (!!(f & N) !== !!(f & V)) f |= S;
        this.sreg = f;
        return 1;
      }
      default:
        return 1;
    }
  }

  private opAdd(a: number, b: number, dest: number, useCarry: boolean): number {
    const carry = useCarry && this.sreg & C ? 1 : 0;
    const res = a + b + carry;
    const r8 = res & 0xff;
    let f = this.sreg & ~(C | Z | N | V | S | H);
    if ((a & 0x0f) + (b & 0x0f) + carry > 0x0f) f |= H;
    if (res > 0xff) f |= C;
    if (~(a ^ b) & (a ^ r8) & 0x80) f |= V;
    if (r8 & 0x80) f |= N;
    // ADC sets Z from the result alone; only SBC and CPC keep the old Z
    if (r8 === 0) f |= Z;
    if (!!(f & N) !== !!(f & V)) f |= S;
    this.sreg = f;
    if (dest !== NO_STORE) this.mem[dest] = r8;
    return 1;
  }

  private opSub(a: number, b: number, useCarry: boolean, dest: number): number {
    const oldZ = this.sreg & Z;
    const carry = useCarry && this.sreg & C ? 1 : 0;
    const res = a - b - carry;
    const r8 = res & 0xff;
    let f = this.sreg & ~(C | Z | N | V | S | H);
    if ((a & 0x0f) - (b & 0x0f) - carry < 0) f |= H;
    if (res < 0) f |= C;
    if ((a ^ b) & (a ^ r8) & 0x80) f |= V;
    if (r8 & 0x80) f |= N;
    // SBC, SBCI and CPC keep the old zero flag
    if (r8 === 0 && (!useCarry || oldZ)) f |= Z;
    if (!!(f & N) !== !!(f & V)) f |= S;
    this.sreg = f;
    if (dest !== NO_STORE) this.mem[dest] = r8;
    return 1;
  }

  private setZN(value: number): void {
    let f = this.sreg & ~(Z | N | V | S);
    if (value === 0) f |= Z;
    if (value & 0x80) f |= N;
    if (!!(f & N) !== !!(f & V)) f |= S;
    this.sreg = f;
  }

  private writeMulResult(res: number, carryFrom = res): void {
    this.mem[0] = res & 0xff;
    this.mem[1] = (res >> 8) & 0xff;
    let f = this.sreg & ~(Z | C);
    if ((res & 0xffff) === 0) f |= Z;
    if (carryFrom & 0x8000) f |= C;
    this.sreg = f;
  }

  /* ------------------------------------------------------------------ */
  /* Timers                                                             */
  /* ------------------------------------------------------------------ */

  tickTimers(cycles: number): void {
    const cs = this.mem[0x45] & 0x07; // TCCR0B
    if (cs !== 0) {
      const prescale = cs === 1 ? 1 : cs === 2 ? 8 : cs === 3 ? 64 : cs === 4 ? 256 : 1024;
      this.t0phase += cycles;
      if (this.t0phase >= prescale) {
        const ticks = (this.t0phase / prescale) | 0;
        this.t0phase -= ticks * prescale;
        let tcnt = this.mem[0x46] + ticks;
        if (tcnt > 0xff) {
          tcnt &= 0xff;
          this.mem[0x35] |= 0x01; // TOV0
          if (this.mem[0x6e] & 0x01) this.raise(VEC.TIMER0_OVF);
        }
        this.mem[0x46] = tcnt;
      }
    }

    const cs1 = this.mem[0x81] & 0x07; // TCCR1B
    if (cs1 !== 0) {
      const prescale1 = cs1 === 1 ? 1 : cs1 === 2 ? 8 : cs1 === 3 ? 64 : cs1 === 4 ? 256 : 1024;
      this.t1phase += cycles;
      const ticks = (this.t1phase / prescale1) | 0;
      if (ticks > 0) {
        this.t1phase -= ticks * prescale1;
        this.tickTimer1(ticks);
      }
    }

    const cs4 = this.mem[0xc1] & 0x0f; // TCCR4B
    if (cs4 !== 0) {
      const prescale4 = TIMER4_PRESCALE[cs4];
      this.t4phase += cycles;
      const ticks = (this.t4phase / prescale4) | 0;
      if (ticks > 0) {
        this.t4phase -= ticks * prescale4;
        this.tickTimer4(ticks);
      }
    }

    const cs3 = this.mem[0x91] & 0x07; // TCCR3B
    if (cs3 !== 0) {
      const prescale3 = cs3 === 1 ? 1 : cs3 === 2 ? 8 : cs3 === 3 ? 64 : cs3 === 4 ? 256 : cs3 === 5 ? 1024 : 0;
      if (prescale3 !== 0) {
        this.t3phase += cycles;
        const ticks = (this.t3phase / prescale3) | 0;
        if (ticks > 0) {
          this.t3phase -= ticks * prescale3;
          this.tickTimer3(ticks);
        }
      }
    }
  }

  /**
   * Timer4, the 10 bit timer. Arduino's micros() uses it with a 64 prescaler
   * and a top of OCR4C, so games that time themselves need the overflow.
   */
  private tickTimer4(ticks: number): void {
    const mem = this.mem;
    const top = mem[0xd1] || 0xff; // OCR4C
    const phase = (mem[0xc3] & 0x01) !== 0; // WGM40: phase and frequency correct
    const period = phase ? Math.max(2, top * 2) : top + 1;
    const total = mem[0xbe] + ticks;
    const wraps = (total / period) | 0;
    mem[0xbe] = total % period;
    if (wraps > 0) {
      mem[0x39] |= 0x01; // TOV4
      if (mem[0x72] & 0x01) this.raise(VEC.TIMER4_OVF);
    }
  }

  /** Timer3, used by the tone libraries: CTC mode with compare A. */
  private tickTimer3(ticks: number): void {
    const mem = this.mem;
    let tcnt = mem[0x94] | (mem[0x95] << 8);
    const ocr3a = mem[0x98] | (mem[0x99] << 8);
    const wgm = ((mem[0x91] >> 1) & 0x0c) | (mem[0x90] & 0x03);
    const top = wgm === 4 || wgm === 15 ? ocr3a : 0xffff;

    if (top < 0xffff) {
      const period = top + 1;
      const total = tcnt + ticks;
      const wraps = (total / period) | 0;
      tcnt = total % period;
      if (wraps > 0) {
        mem[0x38] |= 0x02; // OCF3A
        if (wgm === 15) mem[0x38] |= 0x01; // TOV3
        if (mem[0x71] & 0x02) this.raise(VEC.TIMER3_COMPA);
        if (wgm === 15 && mem[0x71] & 0x01) this.raise(VEC.TIMER3_OVF);
      }
    } else {
      const total = tcnt + ticks;
      if (total > 0xffff) {
        mem[0x38] |= 0x01; // TOV3
        if (mem[0x71] & 0x01) this.raise(VEC.TIMER3_OVF);
      }
      tcnt = total & 0xffff;
    }

    mem[0x94] = tcnt & 0xff;
    mem[0x95] = tcnt >> 8;
  }

  /** Timer1 in normal, CTC and fast PWM modes, including compare A. */
  private tickTimer1(ticks: number): void {
    const mem = this.mem;
    let tcnt = mem[0x84] | (mem[0x85] << 8);
    const ocr1a = mem[0x88] | (mem[0x89] << 8);
    const wgm = ((mem[0x81] >> 1) & 0x0c) | (mem[0x80] & 0x03);
    const top = wgm === 4 || wgm === 15 ? ocr1a : 0xffff;

    if (top < 0xffff) {
      const period = top + 1;
      const total = tcnt + ticks;
      const wraps = (total / period) | 0;
      tcnt = total % period;
      if (wraps > 0) {
        mem[0x36] |= 0x02; // OCF1A: the counter reached TOP
        if (wgm === 15) mem[0x36] |= 0x01; // TOV1
        if (mem[0x6f] & 0x02) this.raise(VEC.TIMER1_COMPA);
        if (wgm === 15 && mem[0x6f] & 0x01) this.raise(VEC.TIMER1_OVF);
      }
    } else {
      const total = tcnt + ticks;
      if (total > 0xffff) {
        mem[0x36] |= 0x01; // TOV1
        if (mem[0x6f] & 0x01) this.raise(VEC.TIMER1_OVF);
      }
      tcnt = total & 0xffff;
    }

    mem[0x84] = tcnt & 0xff;
    mem[0x85] = tcnt >> 8;
  }
}
