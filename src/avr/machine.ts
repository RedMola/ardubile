import { Avr, AvrBoard } from './cpu';
import { Ssd1306 } from './display';
import { SpiFlash } from './flash';

export const BTN = {
  UP: 1,
  RIGHT: 2,
  DOWN: 4,
  LEFT: 8,
  A: 16,
  B: 32,
} as const;

const CYCLES_PER_FRAME = 16000000 / 60;

/** An Arduboy: ATmega32u4 + SSD1306 OLED + six buttons + 1K EEPROM. */
export class Arduboy implements AvrBoard {
  readonly cpu: Avr;
  readonly display = new Ssd1306();
  readonly fx = new SpiFlash();
  readonly eeprom = new Uint8Array(1024);

  private buttons = 0;
  private chipSelect = false;
  private dataMode = false;

  /** Called after the game writes to EEPROM. */
  onEepromChange?: (eeprom: Uint8Array) => void;
  /** Called after the game writes to the FX save area. */
  onFlashSaveChange?: () => void;

  constructor() {
    this.cpu = new Avr(this);
    this.fx.onSaveChange = () => this.onFlashSaveChange?.();
  }

  loadProgram(flash: Uint8Array): void {
    this.cpu.loadFlash(flash);
    this.powerOn();
  }

  powerOn(): void {
    this.cpu.reset();
    this.display.reset();
    this.chipSelect = false;
    this.dataMode = false;
    this.fx.select(false);
  }

  setButtons(mask: number): void {
    this.buttons = mask & 0x3f;
  }

  setEeprom(data: Uint8Array): void {
    this.eeprom.fill(0xff);
    this.eeprom.set(data.subarray(0, 1024));
  }

  /**
   * Put FX data and save data into the cartridge flash.
   * The game uses the pages patched into its interrupt vectors when they
   * are present; otherwise the data sits below the standard save page.
   */
  loadFxData(data: Uint8Array, save?: Uint8Array): void {
    const flash = this.cpu.flash;
    const dataKey = flash[0x14] | (flash[0x15] << 8);
    const saveKey = flash[0x18] | (flash[0x19] << 8);
    // The save area sits at the top of the flash in whole 4 KiB sectors.
    // Packages made without patched vectors place the data just below it.
    const saveBytes = Math.max(4096, Math.ceil((save?.length ?? 1) / 4096) * 4096);
    const savePage = saveKey === 0x9518 ? (flash[0x1a] << 8) | flash[0x1b] : 0x10000 - saveBytes / 256;
    const dataPage = dataKey === 0x9518 ? (flash[0x16] << 8) | flash[0x17] : savePage - Math.ceil(data.length / 256);
    this.fx.loadData(dataPage, data, savePage, saveBytes, save);
  }

  /** Let go of the 16 MiB flash image when no FX data is loaded. */
  unloadFxData(): void {
    this.fx.release();
  }

  get fxSave(): Uint8Array {
    return this.fx.getSave();
  }

  /** Run one video frame worth of cycles. */
  runFrame(cycles = CYCLES_PER_FRAME): void {
    const cpu = this.cpu;
    const target = cpu.cycles + cycles;
    let last = cpu.cycles;
    let count = 0;
    while (cpu.cycles < target) {
      cpu.cycles += cpu.step();
      if ((++count & 31) === 0) {
        const delta = cpu.cycles - last;
        last = cpu.cycles;
        cpu.tickTimers(delta);
      }
    }
    const delta = cpu.cycles - last;
    if (delta > 0) cpu.tickTimers(delta);
  }

  /* AvrBoard ------------------------------------------------------- */

  externalInput(port: number): number {
    const b = this.buttons;
    switch (port) {
      case 2: // B button on PB4
        return b & BTN.B ? 0x10 : 0;
      case 4: // A button on PE6
        return b & BTN.A ? 0x40 : 0;
      case 5: // dpad on PF4..PF7
        return (
          (b & BTN.UP ? 0x80 : 0) |
          (b & BTN.RIGHT ? 0x40 : 0) |
          (b & BTN.LEFT ? 0x20 : 0) |
          (b & BTN.DOWN ? 0x10 : 0)
        );
      default:
        return 0;
    }
  }

  portWritten(port: number, value: number, _ddr: number): void {
    if (port !== 3) return; // the OLED and the FX flash live on PORTD
    this.fx.select((value & 0x02) === 0); // flash chip select is PD1
    const resetHigh = (value & 0x80) !== 0;
    if (!resetHigh) {
      this.chipSelect = false;
      this.display.reset();
      return;
    }
    this.chipSelect = (value & 0x40) === 0;
    this.dataMode = (value & 0x10) !== 0;
  }

  spiTransfer(byte: number): number {
    if (this.chipSelect) {
      if (this.dataMode) this.display.data(byte);
      else this.display.command(byte);
    }
    return this.fx.transfer(byte);
  }

  eepromRead(address: number): number {
    return this.eeprom[(address & 0x3ff) as number];
  }

  eepromWrite(address: number, value: number): void {
    this.eeprom[address & 0x3ff] = value & 0xff;
    this.onEepromChange?.(this.eeprom);
  }
}

export { CYCLES_PER_FRAME };
