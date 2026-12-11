/**
 * SPI NOR flash chip used by the Arduboy FX cartridge (W25Q128, 16 MiB).
 * Covers the commands the ArduboyFX library sends, plus the usual
 * identification and erase commands.
 */
const FLASH_BYTES = 0x1000000;
const PAGE_BYTES = 256;

const CMD_READ = 0x03;
const CMD_FAST_READ = 0x0b;
const CMD_PAGE_PROGRAM = 0x02;
const CMD_SECTOR_ERASE = 0x20;
const CMD_BLOCK_ERASE = 0xd8;
const CMD_CHIP_ERASE = 0xc7;
const CMD_CHIP_ERASE_ALT = 0x60;
const CMD_JEDEC_ID = 0x9f;
const CMD_READ_STATUS = 0x05;
const CMD_READ_STATUS2 = 0x35;
const CMD_READ_STATUS3 = 0x15;
const CMD_WRITE_ENABLE = 0x06;
const CMD_WRITE_DISABLE = 0x04;
const CMD_RELEASE_POWER_DOWN = 0xab;

type Mode = 'ready' | 'address' | 'read' | 'dummy' | 'write' | 'id' | 'status' | 'ignore';

export class SpiFlash {
  /** The 16 MiB image is made only when a game needs it. */
  private data: Uint8Array | null = null;
  onSaveChange?: () => void;

  private mode: Mode = 'ready';
  private command = 0;
  private address = 0;
  private addressBytes = 0;
  private idIndex = 0;
  private writeEnabled = false;
  private selected = false;
  private saveDirty = false;
  private saveStart = 0;
  private saveLength = 0;

  /** Chip select is active low. */
  select(active: boolean): void {
    if (active && !this.selected) this.resetCommand();
    if (!active && this.selected && this.saveDirty) {
      this.saveDirty = false;
      this.onSaveChange?.();
    }
    this.selected = active;
  }

  get isLoaded(): boolean {
    return this.data !== null;
  }

  /** Put the data and save areas into the flash image. */
  loadData(
    dataPage: number,
    data: Uint8Array,
    savePage: number,
    saveBytes: number,
    save?: Uint8Array,
  ): void {
    if (!this.data) this.data = new Uint8Array(FLASH_BYTES);
    else this.data.fill(0xff);
    const dataStart = Math.max(0, Math.min(dataPage * PAGE_BYTES, FLASH_BYTES));
    const dataLength = Math.min(data.length, FLASH_BYTES - dataStart);
    if (dataLength > 0) this.data.set(data.subarray(0, dataLength), dataStart);

    this.saveStart = Math.max(0, Math.min(savePage * PAGE_BYTES, FLASH_BYTES));
    this.saveLength = Math.max(0, Math.min(saveBytes, FLASH_BYTES - this.saveStart));
    if (save && this.saveLength > 0) {
      this.data.set(save.subarray(0, this.saveLength), this.saveStart);
    }
    this.saveDirty = false;
    this.resetCommand();
  }

  /** Free the image when a game without FX data starts. */
  release(): void {
    this.data = null;
    this.saveStart = 0;
    this.saveLength = 0;
    this.saveDirty = false;
    this.resetCommand();
  }

  getSave(): Uint8Array {
    if (!this.data) return new Uint8Array(0);
    return this.data.slice(this.saveStart, this.saveStart + this.saveLength);
  }

  /** Overwrite the save area, for example to restore a saved state. */
  setSave(save: Uint8Array): void {
    if (!this.data || this.saveLength === 0) return;
    this.data.fill(0xff, this.saveStart, this.saveStart + this.saveLength);
    this.data.set(save.subarray(0, this.saveLength), this.saveStart);
    this.saveDirty = false;
  }

  /** Clock one byte in and return the byte clocked out. */
  transfer(byte: number): number {
    if (!this.selected) return 0xff;
    byte &= 0xff;
    switch (this.mode) {
      case 'ready':
        this.begin(byte);
        return 0xff;
      case 'address':
        this.address = ((this.address << 8) | byte) & 0xffffff;
        if (--this.addressBytes === 0) {
          if (this.command === CMD_READ) this.mode = 'read';
          else if (this.command === CMD_FAST_READ) this.mode = 'dummy';
          else if (this.command === CMD_PAGE_PROGRAM) {
            this.mode = this.writeEnabled ? 'write' : 'ignore';
          } else if (this.command === CMD_SECTOR_ERASE || this.command === CMD_BLOCK_ERASE) {
            if (this.writeEnabled) this.erase(this.command === CMD_BLOCK_ERASE ? 0x10000 : 0x1000);
            this.writeEnabled = false;
            this.mode = 'ignore';
          }
        }
        return 0xff;
      case 'dummy':
        this.mode = 'read';
        return 0xff;
      case 'read': {
        const value = this.data ? this.data[this.address] : 0xff;
        this.address = (this.address + 1) & 0xffffff;
        return value;
      }
      case 'write':
        this.program(byte);
        return 0xff;
      case 'id':
        return [0xef, 0x40, 0x18][this.idIndex++] ?? 0xff;
      case 'status':
        return this.writeEnabled ? 0x02 : 0x00;
      default:
        return 0xff;
    }
  }

  private begin(byte: number): void {
    this.command = byte;
    this.address = 0;
    switch (byte) {
      case CMD_READ:
      case CMD_FAST_READ:
      case CMD_PAGE_PROGRAM:
      case CMD_SECTOR_ERASE:
      case CMD_BLOCK_ERASE:
        this.addressBytes = 3;
        this.mode = 'address';
        return;
      case CMD_JEDEC_ID:
        this.idIndex = 0;
        this.mode = 'id';
        return;
      case CMD_READ_STATUS:
      case CMD_READ_STATUS2:
      case CMD_READ_STATUS3:
        this.mode = 'status';
        return;
      case CMD_WRITE_ENABLE:
        this.writeEnabled = true;
        this.mode = 'ignore';
        return;
      case CMD_WRITE_DISABLE:
        this.writeEnabled = false;
        this.mode = 'ignore';
        return;
      case CMD_CHIP_ERASE:
      case CMD_CHIP_ERASE_ALT:
        if (this.writeEnabled) {
          this.data?.fill(0xff);
          this.saveDirty = true;
        }
        this.writeEnabled = false;
        this.mode = 'ignore';
        return;
      case CMD_RELEASE_POWER_DOWN:
      default:
        this.mode = 'ignore';
        return;
    }
  }

  private program(value: number): void {
    if (!this.data || this.address >= FLASH_BYTES) return;
    const pageStart = this.address & ~(PAGE_BYTES - 1);
    this.data[this.address] &= value;
    if (this.inSave(this.address)) this.saveDirty = true;
    this.address = pageStart | ((this.address + 1) & (PAGE_BYTES - 1));
  }

  private erase(size: number): void {
    if (!this.data) return;
    const start = this.address & ~(size - 1);
    const end = Math.min(start + size, FLASH_BYTES);
    this.data.fill(0xff, start, end);
    if (this.saveLength > 0 && start < this.saveStart + this.saveLength && end > this.saveStart) {
      this.saveDirty = true;
    }
  }

  private inSave(address: number): boolean {
    return this.saveLength > 0 && address >= this.saveStart && address < this.saveStart + this.saveLength;
  }

  private resetCommand(): void {
    this.mode = 'ready';
    this.address = 0;
    this.addressBytes = 0;
  }
}
