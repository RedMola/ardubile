/**
 * SSD1306 128x64 monochrome OLED controller in SPI mode.
 * Covers the commands the Arduboy library sends, plus the usual
 * power and orientation commands used by homebrew games.
 */
/** Bits set in at least two of the three bytes. */
function majority(a: number, b: number, c: number): number {
  return (a & b) | (a & c) | (b & c);
}

/** Everything needed to restore the screen for a save state. */
export interface Ssd1306State {
  vram: Uint8Array;
  planes: Uint8Array[];
  planeIndex: number;
  grayPlanes: number;
  a8Count: number;
  column: number;
  page: number;
  columnStart: number;
  columnEnd: number;
  pageStart: number;
  pageEnd: number;
  addressMode: number;
  startLine: number;
  segmentRemap: boolean;
  comRemap: boolean;
  pendingCommand: number;
  commandArgsLeft: number;
  commandArgsSeen: number;
  displayOn: boolean;
  inverted: boolean;
  allPixelsOn: boolean;
  contrast: number;
}

export class Ssd1306 {
  readonly width = 128;
  readonly height = 64;

  /** Raw display RAM, page major: vram[page * 128 + column]. */
  readonly vram = new Uint8Array(128 * 8);
  /** Visible pixels, 1 = lit. */
  readonly pixels = new Uint8Array(128 * 64);
  /** Last three finished grayscale planes, combined on screen. */
  private readonly planes = [new Uint8Array(128 * 8), new Uint8Array(128 * 8), new Uint8Array(128 * 8)];
  private planeIndex = 0;
  private grayPlanes = 0;
  private a8Count = 0;

  private column = 0;
  private page = 0;
  private columnStart = 0;
  private columnEnd = 127;
  private pageStart = 0;
  private pageEnd = 7;
  private addressMode = 2; // 0 vertical, 1 horizontal, 2 page (power on default)
  private startLine = 0;
  private segmentRemap = false;
  private comRemap = false;

  private pendingCommand = -1;
  private commandArgsLeft = 0;
  private commandArgsSeen = 0;

  displayOn = false;
  inverted = false;
  allPixelsOn = false;
  contrast = 0xcf;
  dirty = true;

  reset(): void {
    this.vram.fill(0);
    this.pixels.fill(0);
    for (const plane of this.planes) plane.fill(0);
    this.planeIndex = 0;
    this.grayPlanes = 0;
    this.a8Count = 0;
    this.column = 0;
    this.page = 0;
    this.columnStart = 0;
    this.columnEnd = 127;
    this.pageStart = 0;
    this.pageEnd = 7;
    this.addressMode = 2;
    this.startLine = 0;
    this.segmentRemap = false;
    this.comRemap = false;
    this.pendingCommand = -1;
    this.commandArgsLeft = 0;
    this.commandArgsSeen = 0;
    this.displayOn = false;
    this.inverted = false;
    this.allPixelsOn = false;
    this.dirty = true;
  }

  /** A command byte arrived over SPI (D/C pin low). */
  command(byte: number): void {
    byte &= 0xff;

    if (this.commandArgsLeft > 0) {
      this.commandArgsLeft--;
      this.commandArgument(byte, this.commandArgsSeen++);
      if (this.commandArgsLeft === 0) this.pendingCommand = -1;
      return;
    }

    if (byte <= 0x0f) {
      this.column = (this.column & 0xf0) | byte;
      return;
    }
    if (byte >= 0x10 && byte <= 0x1f) {
      this.column = (this.column & 0x0f) | ((byte & 0x0f) << 4);
      return;
    }
    if (byte >= 0x40 && byte <= 0x7f) {
      this.startLine = byte & 0x3f;
      this.dirty = true;
      return;
    }
    if (byte >= 0xb0 && byte <= 0xb7) {
      this.page = byte & 0x07;
      return;
    }

    switch (byte) {
      case 0x81: // contrast
      case 0xd5: // clock divide
      case 0xd3: // display offset
      case 0xa8: // multiplex ratio
      case 0x8d: // charge pump
      case 0xda: // com pins
      case 0xdb: // vcom detect
      case 0xd9: // pre-charge
      case 0xad: // internal i2c
      case 0xd6: // zoom
        this.beginCommand(byte, 1);
        return;
      case 0x20: // memory addressing mode
        this.beginCommand(byte, 1);
        return;
      case 0x21: // column address range
      case 0x22: // page address range
        this.beginCommand(byte, 2);
        return;
      case 0x26: // scroll setup
      case 0x27:
      case 0x29:
      case 0x2a:
        this.beginCommand(byte, 6);
        return;
      case 0xa0:
        this.segmentRemap = false;
        this.dirty = true;
        return;
      case 0xa1:
        this.segmentRemap = true;
        this.dirty = true;
        return;
      case 0xc0:
        this.comRemap = false;
        this.dirty = true;
        return;
      case 0xc8:
        this.comRemap = true;
        this.dirty = true;
        return;
      case 0xa4:
        this.allPixelsOn = false;
        this.dirty = true;
        return;
      case 0xa5:
        this.allPixelsOn = true;
        this.dirty = true;
        return;
      case 0xa6:
        this.inverted = false;
        this.dirty = true;
        return;
      case 0xa7:
        this.inverted = true;
        this.dirty = true;
        return;
      case 0xae:
        this.displayOn = false;
        this.dirty = true;
        return;
      case 0xaf:
        this.displayOn = true;
        this.dirty = true;
        return;
      default:
        return;
    }
  }

  private beginCommand(command: number, args: number): void {
    this.pendingCommand = command;
    this.commandArgsLeft = args;
    this.commandArgsSeen = 0;
  }

  private commandArgument(value: number, index: number): void {
    switch (this.pendingCommand) {
      case 0x81:
        this.contrast = value;
        break;
      case 0x20:
        this.addressMode = value & 0x03;
        break;
      case 0x21:
        if (index === 0) {
          this.columnStart = value & 0x7f;
        } else {
          this.columnEnd = value & 0x7f;
          if (this.columnEnd < this.columnStart) {
            const t = this.columnStart;
            this.columnStart = this.columnEnd;
            this.columnEnd = t;
          }
          this.column = this.columnStart;
        }
        break;
      case 0xa8:
        this.a8Count++;
        // Grayscale libraries switch the multiplex ratio for every plane.
        if (this.a8Count > 2) this.grayPlanes++;
        if (this.grayPlanes > 0 && value === 0) {
          this.planes[this.planeIndex].set(this.vram);
          this.planeIndex = (this.planeIndex + 1) % this.planes.length;
        }
        break;
      case 0x22:
        if (index === 0) {
          this.pageStart = value & 0x07;
        } else {
          this.pageEnd = value & 0x07;
          if (this.pageEnd < this.pageStart) {
            const t = this.pageStart;
            this.pageStart = this.pageEnd;
            this.pageEnd = t;
          }
          this.page = this.pageStart;
        }
        break;
      default:
        break;
    }
  }

  /** A data byte arrived over SPI (D/C pin high). */
  data(byte: number): void {
    if (this.column < 128 && this.page < 8) {
      this.vram[this.page * 128 + this.column] = byte & 0xff;
    }
    this.dirty = true;

    if (this.addressMode === 1) {
      // vertical: move down the page first, then the next column
      this.page++;
      if (this.page > this.pageEnd) {
        this.page = this.pageStart;
        this.column++;
        if (this.column > this.columnEnd) this.column = this.columnStart;
      }
    } else if (this.addressMode === 2) {
      // page: wrap inside the current page
      this.column++;
      if (this.column > this.columnEnd) this.column = this.columnStart;
    } else {
      // horizontal: fill the page, then the next one
      this.column++;
      if (this.column > this.columnEnd) {
        this.column = this.columnStart;
        this.page++;
        if (this.page > this.pageEnd) this.page = this.pageStart;
      }
    }
  }

  saveState(): Ssd1306State {
    return {
      vram: this.vram.slice(),
      planes: this.planes.map((plane) => plane.slice()),
      planeIndex: this.planeIndex,
      grayPlanes: this.grayPlanes,
      a8Count: this.a8Count,
      column: this.column,
      page: this.page,
      columnStart: this.columnStart,
      columnEnd: this.columnEnd,
      pageStart: this.pageStart,
      pageEnd: this.pageEnd,
      addressMode: this.addressMode,
      startLine: this.startLine,
      segmentRemap: this.segmentRemap,
      comRemap: this.comRemap,
      pendingCommand: this.pendingCommand,
      commandArgsLeft: this.commandArgsLeft,
      commandArgsSeen: this.commandArgsSeen,
      displayOn: this.displayOn,
      inverted: this.inverted,
      allPixelsOn: this.allPixelsOn,
      contrast: this.contrast,
    };
  }

  loadState(state: Ssd1306State): void {
    this.vram.set(state.vram);
    state.planes.forEach((plane, i) => this.planes[i]?.set(plane));
    this.planeIndex = state.planeIndex;
    this.grayPlanes = state.grayPlanes;
    this.a8Count = state.a8Count;
    this.column = state.column;
    this.page = state.page;
    this.columnStart = state.columnStart;
    this.columnEnd = state.columnEnd;
    this.pageStart = state.pageStart;
    this.pageEnd = state.pageEnd;
    this.addressMode = state.addressMode;
    this.startLine = state.startLine;
    this.segmentRemap = state.segmentRemap;
    this.comRemap = state.comRemap;
    this.pendingCommand = state.pendingCommand;
    this.commandArgsLeft = state.commandArgsLeft;
    this.commandArgsSeen = state.commandArgsSeen;
    this.displayOn = state.displayOn;
    this.inverted = state.inverted;
    this.allPixelsOn = state.allPixelsOn;
    this.contrast = state.contrast;
    this.dirty = true;
  }

  /** Convert display RAM into visible pixels for the canvas. */
  render(): Uint8Array {
    if (!this.dirty) return this.pixels;
    const px = this.pixels;
    px.fill(0);
    // Grayscale games overwrite the screen several times per frame. A pixel
    // from most of the last three planes shows as lit.
    const gray = this.grayPlanes > 0;
    const [p0, p1, p2] = this.planes;
    if (this.displayOn) {
      for (let page = 0; page < 8; page++) {
        for (let column = 0; column < 128; column++) {
          const at = page * 128 + column;
          let bits = this.allPixelsOn
            ? 0xff
            : gray
              ? majority(p0[at], p1[at], p2[at])
              : this.vram[at];
          if (this.inverted) bits = ~bits & 0xff;
          if (bits === 0) continue;
          if (gray) {
            const y = (7 - page) * 8;
            for (let bit = 0; bit < 8; bit++) {
              if (bits & (1 << bit)) px[(y + bit) * 128 + (127 - column)] = 1;
            }
            continue;
          }
          const x = this.segmentRemap ? column : 127 - column;
          for (let bit = 0; bit < 8; bit++) {
            if (bits & (1 << bit)) {
              const line = (page * 8 + bit + this.startLine) & 0x3f;
              const y = this.comRemap ? line : 63 - line;
              px[y * 128 + x] = 1;
            }
          }
        }
      }
    }
    this.dirty = false;
    return px;
  }
}
