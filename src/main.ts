import './style.css';
import demoHex from './game/demo.hex?raw';
import { Arduboy, BTN, CYCLES_PER_FRAME } from './avr/machine';
import type { AvrState } from './avr/cpu';
import type { Ssd1306State } from './avr/display';
import { Buzzer } from './audio';
import { parseIntelHex } from './avr/hex';
import { isZip, readZip } from './avr/zip';
import {
  addRecent,
  clearRecent,
  listRecent,
  removeRecent,
  renameRecent,
  setFavorite,
  type RecentEntry,
  type RecentGame,
} from './history';
import { disassemble } from './disasm';

const FRAME_MS = 1000 / 60;
const EEPROM_PREFIX = 'arduboy-eeprom:';
const FX_SAVE_PREFIX = 'arduboy-fx-save:';
const LAST_GAME_KEY = 'arduboy-last';

const canvas = document.getElementById('screen') as HTMLCanvasElement;
const ctx = canvas.getContext('2d', { alpha: false })!;
const image = ctx.createImageData(128, 64);
const pixels = image.data;
let LIT = [0xe9, 0xf4, 0xff];
let DARK = [0x08, 0x0b, 0x10];
for (let i = 0; i < 128 * 64; i++) {
  pixels[i * 4] = DARK[0];
  pixels[i * 4 + 1] = DARK[1];
  pixels[i * 4 + 2] = DARK[2];
  pixels[i * 4 + 3] = 255;
}

const boy = new Arduboy();
const buttons = new Set<string>();
let controlMode: 'dpad' | 'joystick' = 'dpad';
try {
  const saved = localStorage.getItem('arduboy-control-mode');
  if (saved === 'joystick' || saved === 'dpad') controlMode = saved;
} catch {
  /* ignore */
}
const gameNameEl = document.getElementById('game-name')!;
const fpsEl = document.getElementById('fps')!;
const pauseButton = document.getElementById('pause') as HTMLButtonElement;
const hintEl = document.getElementById('hint')!;
const fileInput = document.getElementById('file') as HTMLInputElement;
const importInput = document.getElementById('import-file') as HTMLInputElement;
const dropEl = document.getElementById('drop')!;
const modeButton = document.getElementById('mode') as HTMLButtonElement;
const soundButton = document.getElementById('sound') as HTMLButtonElement;
const volumeInput = document.getElementById('volume') as HTMLInputElement;
const speedSelect = document.getElementById('speed') as HTMLSelectElement;
const themeSelect = document.getElementById('theme') as HTMLSelectElement;
const screenColorSelect = document.getElementById('screen-color') as HTMLSelectElement;
const lcdSelect = document.getElementById('screen-lcd') as HTMLSelectElement;
const screenFrame = document.querySelector('.screen-frame') as HTMLElement;
const rewindButton = document.getElementById('rewind') as HTMLButtonElement;
const sheetEl = document.getElementById('sheet') as HTMLElement;
const sheetTitle = document.getElementById('sheet-title') as HTMLElement;
const sheetBody = document.getElementById('sheet-body') as HTMLElement;
const dpadEl = document.querySelector('.dpad') as HTMLElement;
const joystickEl = document.getElementById('joystick') as HTMLElement;
const stickBase = document.getElementById('stick-base') as HTMLElement;
const stickKnob = document.getElementById('stick-knob') as HTMLElement;

const buzzer = new Buzzer();
let soundOn = true;
let volume = 70;
try {
  soundOn = localStorage.getItem('arduboy-sound') !== 'off';
  const raw = localStorage.getItem('arduboy-volume');
  const saved = raw === null ? NaN : Number(raw);
  if (Number.isFinite(saved) && saved >= 0 && saved <= 100) volume = saved;
} catch {
  /* ignore */
}
buzzer.enabled = soundOn;
buzzer.setVolume(volume / 100);
volumeInput.value = String(volume);

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
let speed = 1;
try {
  const savedSpeed = Number(localStorage.getItem('arduboy-speed'));
  if (SPEEDS.includes(savedSpeed)) speed = savedSpeed;
} catch {
  /* ignore */
}
speedSelect.value = String(speed);

const THEMES = ['dark', 'light', 'green', 'amber'];
let theme = 'dark';
try {
  const savedTheme = localStorage.getItem('arduboy-theme');
  if (savedTheme && THEMES.includes(savedTheme)) theme = savedTheme;
} catch {
  /* ignore */
}

function colorOf(value: string): number[] | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const n = parseInt(match[1], 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function applyTheme(name: string): void {
  theme = THEMES.includes(name) ? name : 'dark';
  document.documentElement.dataset.theme = theme;
  themeSelect.value = theme;
  try {
    localStorage.setItem('arduboy-theme', theme);
  } catch {
    /* ignore */
  }
}

themeSelect.addEventListener('change', () => applyTheme(themeSelect.value));

/* The OLED tint and LCD filter are separate from the console theme. */
const SCREEN_COLORS: Record<string, { lit: string; dark: string }> = {
  white: { lit: '#e9f4ff', dark: '#080b10' },
  green: { lit: '#7dffa1', dark: '#04120a' },
  amber: { lit: '#ffc061', dark: '#0f0803' },
  blue: { lit: '#8fd0ff', dark: '#040f18' },
  violet: { lit: '#dcb6ff', dark: '#0c0714' },
};
const LCD_FILTERS = ['none', 'scan', 'grid', 'soft'];
let screenColor = 'white';
let lcdFilter = 'none';
try {
  const savedColor = localStorage.getItem('arduboy-screen-color');
  if (savedColor && savedColor in SCREEN_COLORS) screenColor = savedColor;
  const savedLcd = localStorage.getItem('arduboy-screen-lcd');
  if (savedLcd && LCD_FILTERS.includes(savedLcd)) lcdFilter = savedLcd;
} catch {
  /* ignore */
}

function applyScreen(redraw = true): void {
  const palette = SCREEN_COLORS[screenColor] ?? SCREEN_COLORS.white;
  LIT = colorOf(palette.lit) ?? LIT;
  DARK = colorOf(palette.dark) ?? DARK;
  canvas.style.setProperty('--glow', `rgba(${LIT[0]}, ${LIT[1]}, ${LIT[2]}, 0.35)`);
  screenFrame.dataset.lcd = lcdFilter;
  screenColorSelect.value = screenColor;
  lcdSelect.value = lcdFilter;
  if (redraw) {
    boy.display.dirty = true;
    draw();
  }
  try {
    localStorage.setItem('arduboy-screen-color', screenColor);
    localStorage.setItem('arduboy-screen-lcd', lcdFilter);
  } catch {
    /* ignore */
  }
}

screenColorSelect.addEventListener('change', () => {
  screenColor = screenColorSelect.value in SCREEN_COLORS ? screenColorSelect.value : 'white';
  applyScreen();
});

lcdSelect.addEventListener('change', () => {
  lcdFilter = LCD_FILTERS.includes(lcdSelect.value) ? lcdSelect.value : 'none';
  applyScreen();
});

/* ------------------------------------------------------------------ */
/* Controls and power saving                                          */
/* ------------------------------------------------------------------ */

let padScale = 100;
let padOpacity = 100;
let hand: 'right' | 'left' = 'right';
let vibrateOn = true;
let turbo = false;
let powerSaver = false;
try {
  const num = (key: string, min: number, max: number, fallback: number): number => {
    const saved = Number(localStorage.getItem(key));
    return Number.isFinite(saved) && saved >= min && saved <= max ? saved : fallback;
  };
  padScale = num('arduboy-pad-scale', 80, 140, 100);
  padOpacity = num('arduboy-pad-opacity', 40, 100, 100);
  hand = localStorage.getItem('arduboy-hand') === 'left' ? 'left' : 'right';
  vibrateOn = localStorage.getItem('arduboy-vibrate') !== 'off';
  turbo = localStorage.getItem('arduboy-turbo') === 'on';
  powerSaver = localStorage.getItem('arduboy-saver') === 'on';
} catch {
  /* ignore */
}

function applyControls(): void {
  const root = document.documentElement;
  root.style.setProperty('--pad-scale', String(padScale / 100));
  root.style.setProperty('--pad-opacity', String(padOpacity / 100));
  root.dataset.hand = hand;
  try {
    localStorage.setItem('arduboy-pad-scale', String(padScale));
    localStorage.setItem('arduboy-pad-opacity', String(padOpacity));
    localStorage.setItem('arduboy-hand', hand);
    localStorage.setItem('arduboy-vibrate', vibrateOn ? 'on' : 'off');
    localStorage.setItem('arduboy-turbo', turbo ? 'on' : 'off');
    localStorage.setItem('arduboy-saver', powerSaver ? 'on' : 'off');
  } catch {
    /* ignore */
  }
}

applyControls();

function buzz(ms = 8): void {
  if (!vibrateOn) return;
  navigator.vibrate?.(ms);
}

let running = true;
let eepromSaveTimer = 0;
let fxSaveTimer = 0;
let hasFxData = false;
let currentGame = 'demo';
let accumulator = 0;
let lastTime = performance.now();
let frameCounter = 0;
let fpsTimer = 0;
let drawTick = false;
let pausedByHide = false;

/* ------------------------------------------------------------------ */
/* Screen                                                             */
/* ------------------------------------------------------------------ */

function blit(pixelData: Uint8Array): void {
  for (let i = 0; i < 128 * 64; i++) {
    const on = pixelData[i] !== 0;
    const o = i * 4;
    pixels[o] = on ? LIT[0] : DARK[0];
    pixels[o + 1] = on ? LIT[1] : DARK[1];
    pixels[o + 2] = on ? LIT[2] : DARK[2];
  }
  ctx.putImageData(image, 0, 0);
}

speedSelect.addEventListener('change', () => {
  speed = Number(speedSelect.value);
  if (!SPEEDS.includes(speed)) speed = 1;
  accumulator = 0;
  lastTime = performance.now();
  try {
    localStorage.setItem('arduboy-speed', String(speed));
  } catch {
    /* ignore */
  }
});

function draw(): void {
  const display = boy.display;
  if (!display.dirty) return;
  blit(display.render());
}

/* ------------------------------------------------------------------ */
/* Buttons                                                            */
/* ------------------------------------------------------------------ */

function held(name: string): boolean {
  return buttons.has(name) || padButtons.has(name);
}

function buttonMask(): number {
  let mask = 0;
  if (held('up')) mask |= BTN.UP;
  if (held('right')) mask |= BTN.RIGHT;
  if (held('down')) mask |= BTN.DOWN;
  if (held('left')) mask |= BTN.LEFT;
  // Turbo taps A and B for the game while the player keeps them down.
  const fire = !turbo || Math.floor(performance.now() / 70) % 2 === 0;
  if (fire && held('a')) mask |= BTN.A;
  if (fire && held('b')) mask |= BTN.B;
  return mask;
}

function applyButtons(): void {
  boy.setButtons(buttonMask());
  document.querySelectorAll<HTMLElement>('[data-btn]').forEach((el) => {
    el.classList.toggle('on', held(el.dataset.btn!));
  });
}

/* gamepad -------------------------------------------------------------- */

const padButtons = new Set<string>();
let padSignature = '';

function pollGamepads(): void {
  if (!navigator.getGamepads) return;
  const next = new Set<string>();
  for (const pad of navigator.getGamepads()) {
    if (!pad || !pad.connected) continue;
    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    if (pad.buttons[12]?.pressed || ay < -0.5) next.add('up');
    if (pad.buttons[13]?.pressed || ay > 0.5) next.add('down');
    if (pad.buttons[14]?.pressed || ax < -0.5) next.add('left');
    if (pad.buttons[15]?.pressed || ax > 0.5) next.add('right');
    if (pad.buttons[0]?.pressed) next.add('a');
    if (pad.buttons[1]?.pressed) next.add('b');
  }
  const signature = [...next].sort().join(',');
  if (signature === padSignature) return;
  padSignature = signature;
  padButtons.clear();
  for (const name of next) padButtons.add(name);
  applyButtons();
}

const KEY_MAP: Record<string, string> = {
  ArrowUp: 'up',
  ArrowRight: 'right',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  KeyZ: 'a',
  KeyA: 'a',
  Enter: 'a',
  Space: 'a',
  KeyX: 'b',
  KeyS: 'b',
};

window.addEventListener('keydown', (event) => {
  const name = KEY_MAP[event.code];
  if (!name) return;
  event.preventDefault();
  if (!buttons.has(name)) {
    buttons.add(name);
    buzz();
    applyButtons();
  }
});

window.addEventListener('keyup', (event) => {
  const name = KEY_MAP[event.code];
  if (!name) return;
  event.preventDefault();
  buttons.delete(name);
  applyButtons();
});

document.querySelectorAll<HTMLElement>('[data-btn]').forEach((el) => {
  const name = el.dataset.btn!;
  const press = (event: PointerEvent) => {
    event.preventDefault();
    el.setPointerCapture?.(event.pointerId);
    buttons.add(name);
    buzz();
    applyButtons();
  };
  const release = (event: PointerEvent) => {
    event.preventDefault();
    buttons.delete(name);
    applyButtons();
  };
  el.addEventListener('pointerdown', press);
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('lostpointercapture', release);
  el.addEventListener('contextmenu', (event) => event.preventDefault());
});

/* ------------------------------------------------------------------ */
/* Control mode (D-pad / joystick)                                    */
/* ------------------------------------------------------------------ */

function applyMode(): void {
  const joystick = controlMode === 'joystick';
  dpadEl.hidden = joystick;
  joystickEl.hidden = !joystick;
  modeButton.textContent = joystick ? '방향키 모드' : '조이스틱 모드';
  modeButton.setAttribute('aria-pressed', String(joystick));
  try {
    localStorage.setItem('arduboy-control-mode', controlMode);
  } catch {
    /* ignore */
  }
}

modeButton.addEventListener('click', () => {
  controlMode = controlMode === 'joystick' ? 'dpad' : 'joystick';
  applyMode();
});

/* virtual joystick */
let stickPointerId: number | null = null;
const STICK_RADIUS = 50;
const STICK_DEAD = 14;
const STICK_DIRS = ['up', 'down', 'left', 'right'] as const;

function setStick(dx: number, dy: number): void {
  const dist = Math.hypot(dx, dy);
  let cx = dx;
  let cy = dy;
  if (dist > STICK_RADIUS) {
    cx = (dx / dist) * STICK_RADIUS;
    cy = (dy / dist) * STICK_RADIUS;
  }
  stickKnob.style.transform = `translate(${cx}px, ${cy}px)`;
  for (const d of STICK_DIRS) buttons.delete(d);
  if (cx > STICK_DEAD) buttons.add('right');
  if (cx < -STICK_DEAD) buttons.add('left');
  if (cy < -STICK_DEAD) buttons.add('up');
  if (cy > STICK_DEAD) buttons.add('down');
  applyButtons();
}

function stickCenter(): { x: number; y: number } {
  const r = stickBase.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function endStick(): void {
  if (stickPointerId === null) return;
  stickPointerId = null;
  stickKnob.style.transform = '';
  for (const d of STICK_DIRS) buttons.delete(d);
  applyButtons();
}

stickBase.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  if (stickPointerId !== null) return;
  stickPointerId = event.pointerId;
  stickBase.setPointerCapture?.(event.pointerId);
  const c = stickCenter();
  setStick(event.clientX - c.x, event.clientY - c.y);
});
stickBase.addEventListener('pointermove', (event) => {
  if (event.pointerId !== stickPointerId) return;
  event.preventDefault();
  const c = stickCenter();
  setStick(event.clientX - c.x, event.clientY - c.y);
});
stickBase.addEventListener('pointerup', (event) => {
  if (event.pointerId !== stickPointerId) return;
  event.preventDefault();
  endStick();
});
stickBase.addEventListener('pointercancel', (event) => {
  if (event.pointerId !== stickPointerId) return;
  endStick();
});
stickBase.addEventListener('lostpointercapture', () => {
  endStick();
});
stickBase.addEventListener('contextmenu', (event) => event.preventDefault());

applyMode();

/* ------------------------------------------------------------------ */
/* Sound                                                              */
/* ------------------------------------------------------------------ */

function applySound(): void {
  buzzer.enabled = soundOn;
  soundButton.textContent = soundOn ? '소리 끔' : '소리 켬';
  soundButton.setAttribute('aria-pressed', String(soundOn));
  volumeInput.disabled = !soundOn;
  if (!soundOn) buzzer.stop();
  try {
    localStorage.setItem('arduboy-sound', soundOn ? 'on' : 'off');
  } catch {
    /* ignore */
  }
}

soundButton.addEventListener('click', () => {
  soundOn = !soundOn;
  applySound();
  if (soundOn) buzzer.resume();
});

volumeInput.addEventListener('input', () => {
  volume = Number(volumeInput.value);
  buzzer.setVolume(volume / 100);
  try {
    localStorage.setItem('arduboy-volume', String(volume));
  } catch {
    /* ignore */
  }
});

// Browsers only allow audio after a user gesture.
window.addEventListener('pointerdown', () => buzzer.resume(), true);
window.addEventListener('keydown', () => buzzer.resume(), true);
applySound();

/* ------------------------------------------------------------------ */
/* Games                                                              */
/* ------------------------------------------------------------------ */

function eepromKey(name: string): string {
  return EEPROM_PREFIX + name;
}

function loadEeprom(name: string): void {
  try {
    const stored = localStorage.getItem(eepromKey(name));
    if (!stored) {
      boy.setEeprom(new Uint8Array(1024).fill(0xff));
      return;
    }
    const raw = atob(stored);
    const data = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
    boy.setEeprom(data);
  } catch {
    boy.setEeprom(new Uint8Array(1024).fill(0xff));
  }
}

function saveEeprom(): void {
  try {
    const data = boy.eeprom;
    let text = '';
    for (let i = 0; i < data.length; i++) text += String.fromCharCode(data[i]);
    localStorage.setItem(eepromKey(currentGame), btoa(text));
  } catch {
    /* storage may be full or blocked */
  }
}

boy.onEepromChange = () => {
  window.clearTimeout(eepromSaveTimer);
  eepromSaveTimer = window.setTimeout(saveEeprom, 400);
};

function fxSaveKey(name: string): string {
  return FX_SAVE_PREFIX + name;
}

function loadFxSave(name: string): Uint8Array | null {
  try {
    const stored = localStorage.getItem(fxSaveKey(name));
    if (!stored) return null;
    const raw = atob(stored);
    const data = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
    return data;
  } catch {
    return null;
  }
}

function saveFxSave(): void {
  if (!hasFxData) return;
  try {
    const data = boy.fxSave;
    let text = '';
    for (let i = 0; i < data.length; i++) text += String.fromCharCode(data[i]);
    localStorage.setItem(fxSaveKey(currentGame), btoa(text));
  } catch {
    /* storage may be full or blocked */
  }
}

boy.onFlashSaveChange = () => {
  if (!hasFxData) return;
  window.clearTimeout(fxSaveTimer);
  fxSaveTimer = window.setTimeout(saveFxSave, 500);
};

function startGame(hexText: string, name: string, fxData?: Uint8Array, fxSave?: Uint8Array): void {
  const flash = parseIntelHex(hexText);
  if (hasFxData) saveFxSave();
  window.clearTimeout(fxSaveTimer);
  currentGame = name;
  hasFxData = fxData !== undefined;
  boy.loadProgram(flash);
  loadEeprom(name);
  if (fxData) boy.loadFxData(fxData, loadFxSave(name) ?? fxSave);
  else boy.unloadFxData();
  gameNameEl.textContent = name;
  buzzer.stop();
  accumulator = 0;
  lastTime = performance.now();
  running = true;
  clearRewind();
  pauseButton.textContent = '일시정지';
  pauseButton.setAttribute('aria-pressed', 'false');
  draw();
}

function nameFromFile(fileName: string): string {
  return fileName.replace(/\.(hex|arduboy|zip)$/i, '') || '게임';
}

interface GameMeta {
  name: string;
  author?: string;
  version?: string;
}

/** Reads one game file and starts it. Returns the game metadata. */
async function openBytes(buffer: Uint8Array, fileName: string): Promise<GameMeta> {
  let name = nameFromFile(fileName);
  let author: string | undefined;
  let version: string | undefined;

    if (isZip(buffer)) {
      const entries = await readZip(buffer);
      const info = entries.find((entry) => entry.name.toLowerCase().endsWith('info.json'));
      const entryFor = (path: string): Uint8Array | undefined => {
        const want = path.toLowerCase();
        return entries.find((entry) => entry.name.toLowerCase() === want || entry.name.toLowerCase().endsWith('/' + want))?.data;
      };
      let fxData: Uint8Array | undefined;
      let fxSave: Uint8Array | undefined;
      if (info) {
        try {
          const text = new TextDecoder().decode(info.data);
          // Some packages ship info.json with trailing commas.
          const json = JSON.parse(text.replace(/,(\s*[}\]])/g, '$1'));
          if (typeof json.title === 'string' && json.title.trim()) name = json.title.trim();
          else if (typeof json.name === 'string' && json.name.trim()) name = json.name.trim();
          if (typeof json.author === 'string' && json.author.trim()) author = json.author.trim();
          if (typeof json.version === 'string' && json.version.trim()) version = json.version.trim();
          if (Array.isArray(json.binaries)) {
            for (const binary of json.binaries) {
              if (!fxData && typeof binary.flashdata === 'string') fxData = entryFor(binary.flashdata);
              if (!fxSave && typeof binary.flashsave === 'string') fxSave = entryFor(binary.flashsave);
            }
          }
        } catch {
          /* keep the file name */
        }
      }
      if (!fxData) fxData = entryFor('fxdata.bin') ?? entryFor('fxdata-data.bin');
      if (!fxSave) fxSave = entryFor('fxdata-save.bin');
      const hex = entries.find((entry) => entry.name.toLowerCase().endsWith('.hex'));
      if (!hex) throw new Error('.arduboy 파일 안에 .hex 가 없습니다');
    startGame(new TextDecoder().decode(hex.data), name, fxData, fxSave);
  } else {
    startGame(new TextDecoder().decode(buffer), name);
  }
  try {
    localStorage.setItem(LAST_GAME_KEY, name);
  } catch {
    /* ignore */
  }
  return { name, author, version };
}

/** Wait for the game to draw something, then store a small preview. */
function captureThumbnail(name: string, entry: RecentEntry): void {
  let tries = 0;
  const timer = window.setInterval(() => {
    tries++;
    if (currentGame !== name || tries > 12) {
      window.clearInterval(timer);
      return;
    }
    const g = canvas.getContext('2d');
    if (!g) {
      window.clearInterval(timer);
      return;
    }
    const data = g.getImageData(0, 0, canvas.width, canvas.height).data;
    let lit = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 120) lit++;
    if (lit < 20) return;
    window.clearInterval(timer);
    void addRecent({ ...entry, thumbnail: canvas.toDataURL('image/png') });
  }, 250);
}

/** Opens game bytes from any source and files them in the library. */
async function openGameBuffer(buffer: Uint8Array, fileName: string): Promise<void> {
  closeSheet();
  const meta = await openBytes(buffer, fileName);
  const entry: RecentEntry = { ...meta, fileName, data: buffer.slice().buffer };
  try {
    await addRecent(entry);
    captureThumbnail(meta.name, entry);
  } catch {
    /* the library is optional */
  }
  hintEl.textContent = '방금 연 게임: ' + meta.name;
}

async function openFile(file: File): Promise<void> {
  try {
    await openGameBuffer(new Uint8Array(await file.arrayBuffer()), file.name);
  } catch (error) {
    hintEl.textContent = '게임을 열지 못했습니다: ' + (error as Error).message;
  }
}

/** Save the running game so the next start can continue it. */
function saveAutoState(): void {
  try {
    if (localStorage.getItem(LAST_GAME_KEY) !== currentGame) return;
    saveSnapshot('auto', true);
  } catch {
    /* ignore */
  }
}

/** Runs a game chosen in the library and continues its auto save. */
async function openFromLibrary(game: RecentGame): Promise<void> {
  closeSheet();
  try {
    const meta = await openBytes(new Uint8Array(game.data), game.fileName);
    const text = stateText(meta.name, 'auto');
    if (text) {
      try {
        const state = JSON.parse(text) as SavedState;
        if (state.game === meta.name && applySnapshot(state)) {
          hintEl.textContent = '이어서 시작: ' + meta.name;
          return;
        }
      } catch {
        /* start the game from the beginning */
      }
    }
    hintEl.textContent = '게임 실행: ' + meta.name;
  } catch (error) {
    hintEl.textContent = '게임을 열지 못했습니다: ' + (error as Error).message;
  }
}

/** Start with the game library in front of the demo. */
async function boot(): Promise<void> {
  startGame(demoHex, '데모 게임');
  hintEl.textContent = '보관함에서 게임을 누르면 실행됩니다.';
  await showLibrary();
}

/* ------------------------------------------------------------------ */
/* Sheet                                                              */
/* ------------------------------------------------------------------ */

function openSheet(title: string): HTMLElement {
  sheetTitle.textContent = title;
  sheetBody.replaceChildren();
  sheetEl.hidden = false;
  return sheetBody;
}

let confirmResolve: ((ok: boolean) => void) | null = null;

function closeSheet(): void {
  window.clearInterval(devTimer);
  sheetEl.hidden = true;
  const resolve = confirmResolve;
  confirmResolve = null;
  if (resolve) resolve(false);
}

/** A yes/no question inside the sheet. WebView has no window.confirm. */
function askConfirm(message: string, confirmLabel: string): Promise<boolean> {
  const body = openSheet('확인');
  const text = document.createElement('p');
  text.className = 'sheet-note';
  text.textContent = message;
  const row = document.createElement('div');
  row.className = 'confirm-row';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'mini-btn';
  cancel.textContent = '취소';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'mini-btn danger';
  ok.textContent = confirmLabel;
  row.append(cancel, ok);
  body.append(text, row);
  return new Promise((resolve) => {
    confirmResolve = resolve;
    cancel.addEventListener('click', () => {
      confirmResolve = null;
      closeSheet();
      resolve(false);
    });
    ok.addEventListener('click', () => {
      confirmResolve = null;
      closeSheet();
      resolve(true);
    });
  });
  
}


document.getElementById('sheet-close')!.addEventListener('click', closeSheet);
sheetEl.addEventListener('click', (event) => {
  if (event.target === sheetEl) closeSheet();
});

function sheetNote(text: string): void {
  const p = document.createElement('p');
  p.className = 'sheet-empty';
  p.textContent = text;
  sheetBody.append(p);
}

/* ------------------------------------------------------------------ */
/* Recent games                                                       */
/* ------------------------------------------------------------------ */

function moveKey(from: string, to: string): void {
  try {
    const value = localStorage.getItem(from);
    if (value === null) return;
    localStorage.setItem(to, value);
    localStorage.removeItem(from);
  } catch {
    /* ignore */
  }
}

/** Renames a game and moves its saves, states and last-game mark with it. */
async function renameGame(game: RecentGame, newName: string): Promise<void> {
  moveKey(EEPROM_PREFIX + game.name, EEPROM_PREFIX + newName);
  moveKey(FX_SAVE_PREFIX + game.name, FX_SAVE_PREFIX + newName);
  moveKey(STATE_PREFIX + game.name, STATE_PREFIX + newName);
  for (const slot of SLOTS) {
    const from = stateKey(game.name, slot);
    const to = stateKey(newName, slot);
    let text: string | null = null;
    try {
      text = localStorage.getItem(from);
    } catch {
      continue;
    }
    if (text === null) continue;
    try {
      const parsed = JSON.parse(text) as SavedState;
      parsed.game = newName;
      localStorage.setItem(to, JSON.stringify(parsed));
      localStorage.removeItem(from);
    } catch {
      moveKey(from, to);
    }
  }
  try {
    if (localStorage.getItem(LAST_GAME_KEY) === game.name) localStorage.setItem(LAST_GAME_KEY, newName);
  } catch {
    /* ignore */
  }
  if (currentGame === game.name) {
    currentGame = newName;
    gameNameEl.textContent = newName;
  }
  await renameRecent(game.name, newName);
  hintEl.textContent = '이름을 바꿨습니다: ' + newName;
}

function showRename(game: RecentGame): void {
  const body = openSheet('이름 바꾸기');
  const input = document.createElement('input');
  input.className = 'rename-input';
  input.value = game.name;
  input.maxLength = 40;
  const row = document.createElement('div');
  row.className = 'confirm-row';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'mini-btn';
  cancel.textContent = '취소';
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'mini-btn strong';
  save.textContent = '저장';
  row.append(cancel, save);
  body.append(input, row);
  cancel.addEventListener('click', closeSheet);
  save.addEventListener('click', () => {
    void (async () => {
      const name = input.value.trim();
      if (!name || name === game.name) {
        closeSheet();
        return;
      }
      await renameGame(game, name);
      await showLibrary();
    })();
  });
}

function rowButton(label: string, danger: boolean, action: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'slot-row';
  if (danger) button.classList.add('danger-text');
  button.textContent = label;
  button.addEventListener('click', action);
  return button;
}

function showLibraryActions(game: RecentGame): void {
  const body = openSheet(game.name);
  body.append(
    rowButton('이름 바꾸기', false, () => showRename(game)),
    rowButton('삭제', true, () => {
      void (async () => {
        if (!(await askConfirm(`${game.name}을(를) 목록에서 지울까요? 세이브는 남습니다.`, '지우기'))) return;
        await removeRecent(game.name);
        await showLibrary();
      })();
    }),
  );
}

function libraryRow(game: RecentGame, refresh: () => void): HTMLElement {
  const row = document.createElement('div');
  row.className = 'recent-row';
  if (game.thumbnail) {
    const thumb = document.createElement('img');
    thumb.className = 'recent-thumb';
    thumb.src = game.thumbnail;
    thumb.alt = '';
    row.append(thumb);
  }
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'recent-open';
  const nameEl = document.createElement('span');
  nameEl.className = 'recent-name';
  nameEl.textContent = (game.favorite ? '★ ' : '') + game.name;
  const metaEl = document.createElement('span');
  metaEl.className = 'recent-meta';
  const bits: string[] = [];
  if (game.author) bits.push(game.author);
  if (game.version) bits.push(game.version);
  bits.push(new Date(game.time).toLocaleDateString('ko-KR'));
  metaEl.textContent = bits.join(' · ');
  open.append(nameEl, metaEl);
  open.addEventListener('click', () => {
    void openFromLibrary(game);
  });

  const star = document.createElement('button');
  star.type = 'button';
  star.className = 'recent-icon';
  star.textContent = game.favorite ? '★' : '☆';
  star.title = '즐겨찾기';
  star.setAttribute('aria-label', '즐겨찾기');
  star.addEventListener('click', () => {
    void setFavorite(game.name, !game.favorite).then(() => {
      game.favorite = !game.favorite;
      refresh();
    });
  });

  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'recent-icon';
  more.textContent = '⋯';
  more.setAttribute('aria-label', '더 보기');
  more.addEventListener('click', () => showLibraryActions(game));

  row.append(open, star, more);
  return row;
}

function openFileButton(): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'mini-btn strong';
  button.textContent = '게임 파일 열기';
  button.addEventListener('click', () => fileInput.click());
  return button;
}

/** The library: every game, with search, sort, favorites and rename. */
async function showLibrary(): Promise<void> {
  const body = openSheet('게임 보관함');
  let games: RecentGame[] = [];
  try {
    games = await listRecent();
  } catch {
    sheetNote('목록을 열지 못했습니다.');
    return;
  }
  if (games.length === 0) {
    sheetNote('아직 연 게임이 없습니다. 게임 파일을 열어 보세요.');
    body.append(openFileButton());
    return;
  }

  type SortMode = 'recent' | 'name' | 'favorite';
  let query = '';
  let sort: SortMode = 'recent';

  const tools = document.createElement('div');
  tools.className = 'library-tools';
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'library-search';
  search.placeholder = '이름이나 작가로 찾기';
  const sortSelect = document.createElement('select');
  sortSelect.className = 'library-sort';
  const sorts: [SortMode, string][] = [
    ['recent', '최근순'],
    ['name', '이름순'],
    ['favorite', '즐겨찾기 먼저'],
  ];
  for (const [value, label] of sorts) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    sortSelect.append(option);
  }
  tools.append(search, sortSelect);
  const list = document.createElement('div');
  list.className = 'library-list';
  body.append(tools, list);

  const draw = (): void => {
    list.replaceChildren();
    const text = query.trim().toLowerCase();
    const shown = games.filter(
      (game) =>
        !text ||
        game.name.toLowerCase().includes(text) ||
        (game.author ?? '').toLowerCase().includes(text),
    );
    shown.sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name, 'ko');
      if (sort === 'favorite') return Number(b.favorite ?? false) - Number(a.favorite ?? false) || b.time - a.time;
      return b.time - a.time;
    });
    if (shown.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'sheet-empty';
      empty.textContent = '찾는 게임이 없습니다.';
      list.append(empty);
      return;
    }
    for (const game of shown) list.append(libraryRow(game, draw));
  };
  search.addEventListener('input', () => {
    query = search.value;
    draw();
  });
  sortSelect.addEventListener('change', () => {
    sort = sortSelect.value as SortMode;
    draw();
  });
  draw();

  body.append(openFileButton());
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'mini-btn';
  clear.textContent = '목록 모두 지우기';
  clear.addEventListener('click', () => {
    void (async () => {
      if (!(await askConfirm('게임 목록을 모두 지울까요? 세이브는 남습니다.', '지우기'))) return;
      await clearRecent();
      await showLibrary();
    })();
  });
  body.append(clear);
}

/* ------------------------------------------------------------------ */
/* Save state                                                         */
/* ------------------------------------------------------------------ */

const STATE_PREFIX = 'arduboy-state:';

interface SavedCpu extends Omit<AvrState, 'mem'> {
  mem: string;
}

interface SavedDisplay extends Omit<Ssd1306State, 'vram' | 'planes'> {
  vram: string;
  planes: string[];
}

interface SavedState {
  v: number;
  game: string;
  time?: number;
  cpu: SavedCpu;
  display: SavedDisplay;
  eeprom: string;
  fxSave: string | null;
}

type Slot = 'auto' | '1' | '2' | '3';

const SLOTS: Slot[] = ['auto', '1', '2', '3'];
const SLOT_NAMES: Record<Slot, string> = {
  auto: '자동 저장',
  '1': '1번 저장',
  '2': '2번 저장',
  '3': '3번 저장',
};

function stateKey(game: string, slot: Slot): string {
  return `${STATE_PREFIX}${game}:${slot}`;
}

/** Reads a slot, including the single slot that older versions wrote. */
function stateText(game: string, slot: Slot): string | null {
  const text = localStorage.getItem(stateKey(game, slot));
  if (text) return text;
  if (slot === '1') return localStorage.getItem(STATE_PREFIX + game);
  return null;
}

function stateTime(game: string, slot: Slot): number | null {
  const text = stateText(game, slot);
  if (!text) return null;
  try {
    return (JSON.parse(text) as SavedState).time ?? null;
  } catch {
    return null;
  }
}

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  return btoa(text);
}

function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const data = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
  return data;
}

function makeState(): SavedState | null {
  try {
    const cpu = boy.cpu.saveState();
    const display = boy.display.saveState();
    return {
      v: 1,
      game: currentGame,
      time: Date.now(),
      cpu: { ...cpu, mem: toBase64(cpu.mem) },
      display: { ...display, vram: toBase64(display.vram), planes: display.planes.map(toBase64) },
      eeprom: toBase64(boy.eeprom),
      fxSave: hasFxData ? toBase64(boy.fxSave) : null,
    };
  } catch {
    return null;
  }
}

function saveSnapshot(slot: Slot, silent = false): void {
  try {
    const state = makeState();
    if (!state) throw new Error('state');
    localStorage.setItem(stateKey(currentGame, slot), JSON.stringify(state));
    if (!silent) hintEl.textContent = `${SLOT_NAMES[slot]}에 저장했습니다: ${currentGame}`;
  } catch {
    if (!silent) hintEl.textContent = '상태를 저장하지 못했습니다.';
  }
}

function applySnapshot(state: SavedState): boolean {
  if (state.game !== currentGame) return false;
  boy.cpu.loadState({ ...state.cpu, mem: fromBase64(state.cpu.mem) });
  boy.display.loadState({
    ...state.display,
    vram: fromBase64(state.display.vram),
    planes: state.display.planes.map(fromBase64),
  });
  boy.setEeprom(fromBase64(state.eeprom));
  if (hasFxData && state.fxSave) boy.fx.setSave(fromBase64(state.fxSave));
  buzzer.stop();
  accumulator = 0;
  lastTime = performance.now();
  boy.display.dirty = true;
  draw();
  return true;
}

/* Rewind ------------------------------------------------------------- */

/** A short history of states, so a mistake can be taken back. */
const rewindStack: SavedState[] = [];
const REWIND_MAX = 20;
const REWIND_EVERY = 30;
let rewindCounter = 0;

function pushRewind(): void {
  const state = makeState();
  if (!state) return;
  rewindStack.push(state);
  if (rewindStack.length > REWIND_MAX) rewindStack.shift();
  rewindButton.disabled = false;
}

function clearRewind(): void {
  rewindStack.length = 0;
  rewindCounter = 0;
  rewindButton.disabled = true;
}

function rewind(): void {
  const state = rewindStack.pop();
  if (!state) {
    hintEl.textContent = '되돌릴 기록이 없습니다.';
    return;
  }
  if (!applySnapshot(state)) {
    clearRewind();
    hintEl.textContent = '되감기를 취소했습니다.';
    return;
  }
  hintEl.textContent = '되감았습니다. 위로 = 계속 진행';
  rewindButton.disabled = rewindStack.length === 0;
}

function loadSnapshot(slot: Slot, silent = false): void {
  const text = stateText(currentGame, slot);
  if (!text) {
    if (!silent) hintEl.textContent = '저장한 상태가 없습니다: ' + currentGame;
    return;
  }
  try {
    const state = JSON.parse(text) as SavedState;
    if (!applySnapshot(state)) {
      if (!silent) hintEl.textContent = '다른 게임의 상태입니다.';
      return;
    }
    if (!silent) hintEl.textContent = `${SLOT_NAMES[slot]}을 불러왔습니다: ${currentGame}`;
  } catch {
    if (!silent) hintEl.textContent = '상태를 불러오지 못했습니다.';
  }
}

function showSlots(mode: 'save' | 'load'): void {
  const body = openSheet(mode === 'save' ? '상태 저장' : '상태 불러오기');
  const note = document.createElement('p');
  note.className = 'sheet-note';
  note.textContent = mode === 'save' ? '저장할 칸을 고르세요. 같은 칸은 덮어씁니다.' : '불러올 칸을 고르세요.';
  body.append(note);
  for (const slot of SLOTS) {
    const time = stateTime(currentGame, slot);
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'slot-row';
    row.disabled = mode === 'load' && time === null;
    const label = document.createElement('span');
    label.textContent = SLOT_NAMES[slot];
    const when = document.createElement('span');
    when.className = 'slot-time';
    when.textContent = time ? new Date(time).toLocaleString('ko-KR') : '비어 있음';
    row.append(label, when);
    row.addEventListener('click', () => {
      if (mode === 'save') saveSnapshot(slot);
      else loadSnapshot(slot);
      closeSheet();
    });
    body.append(row);
  }
}

/* ------------------------------------------------------------------ */
/* Save data and screenshot                                           */
/* ------------------------------------------------------------------ */

async function clearGameSave(): Promise<void> {
  if (!(await askConfirm('이 게임의 세이브를 지울까요? 되돌릴 수 없습니다.', '지우기'))) return;
  try {
    localStorage.removeItem(eepromKey(currentGame));
    localStorage.removeItem(fxSaveKey(currentGame));
  } catch {
    /* ignore */
  }
  boy.setEeprom(new Uint8Array(1024).fill(0xff));
  if (hasFxData) boy.fx.setSave(new Uint8Array(0));
  hintEl.textContent = '세이브를 지웠습니다: ' + currentGame;
}

/* ------------------------------------------------------------------ */
/* Save data backup                                                   */
/* ------------------------------------------------------------------ */

const SAVE_PREFIXES = [EEPROM_PREFIX, FX_SAVE_PREFIX];

function collectSaves(): Record<string, string> {
  const saves: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !SAVE_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    saves[key] = localStorage.getItem(key) ?? '';
  }
  return saves;
}

function exportSaves(): void {
  const data = JSON.stringify({ v: 1, saves: collectSaves() });
  try {
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'arduboy-saves.json';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch {
    /* the text below is the fallback */
  }

  const body = openSheet('세이브 백업');
  const note = document.createElement('p');
  note.className = 'sheet-note';
  note.textContent = '아래 글을 복사해 두면 나중에 복원할 수 있습니다.';
  const area = document.createElement('textarea');
  area.className = 'backup-text';
  area.readOnly = true;
  area.value = data;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'mini-btn';
  copy.textContent = '복사';
  copy.addEventListener('click', () => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(data);
        copy.textContent = '복사됨';
      } catch {
        area.select();
        copy.textContent = '직접 복사해 주세요';
      }
    })();
  });
  body.append(note, area, copy);
}

async function importSaves(file: File): Promise<void> {
  let saves: Record<string, unknown>;
  try {
    const parsed = JSON.parse(await file.text()) as { saves?: Record<string, unknown> };
    saves = parsed.saves ?? {};
  } catch {
    hintEl.textContent = '백업 파일을 읽지 못했습니다.';
    return;
  }
  const entries = Object.entries(saves).filter(
    ([key, value]) => typeof value === 'string' && SAVE_PREFIXES.some((prefix) => key.startsWith(prefix)),
  );
  if (entries.length === 0) {
    hintEl.textContent = '복원할 세이브가 없습니다.';
    return;
  }
  if (!(await askConfirm(`${entries.length}개 세이브를 덮어쓸까요?`, '복원'))) return;
  try {
    for (const [key, value] of entries) localStorage.setItem(key, value as string);
  } catch {
    hintEl.textContent = '저장 공간이 부족합니다.';
    return;
  }
  loadEeprom(currentGame);
  if (hasFxData) {
    const saved = loadFxSave(currentGame);
    if (saved) boy.fx.setSave(saved);
  }
  hintEl.textContent = '세이브를 복원했습니다.';
}

/* ------------------------------------------------------------------ */
/* Fullscreen                                                         */
/* ------------------------------------------------------------------ */

const fullscreenButton = document.getElementById('fullscreen') as HTMLButtonElement;

function applyFullscreen(): void {
  fullscreenButton.textContent = document.fullscreenElement ? '전체 화면 끔' : '전체 화면';
}

async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    hintEl.textContent = '이 브라우저에서는 전체 화면을 쓸 수 없습니다.';
  }
}

if (!document.documentElement.requestFullscreen) fullscreenButton.hidden = true;
fullscreenButton.addEventListener('click', () => void toggleFullscreen());
document.addEventListener('fullscreenchange', applyFullscreen);

function captureScreen(): void {
  const out = document.createElement('canvas');
  out.width = 512;
  out.height = 256;
  const g = out.getContext('2d')!;
  g.imageSmoothingEnabled = false;
  g.drawImage(canvas, 0, 0, out.width, out.height);
  const url = out.toDataURL('image/png');
  const download = document.createElement('a');
  download.href = url;
  download.download = currentGame + '.png';
  document.body.append(download);
  download.click();
  download.remove();

  const body = openSheet('화면 캡처');
  const img = document.createElement('img');
  img.className = 'sheet-image';
  img.src = url;
  img.alt = currentGame + ' 화면';
  const link = document.createElement('a');
  link.className = 'sheet-link';
  link.href = url;
  link.download = currentGame + '.png';
  link.textContent = 'PNG 다운로드';
  const note = document.createElement('p');
  note.className = 'sheet-note';
  note.textContent = '이미지를 길게 눌러 저장해도 됩니다.';
  body.append(img, link, note);
}

document.getElementById('recent')!.addEventListener('click', () => void showLibrary());
document.getElementById('rewind')!.addEventListener('click', rewind);
document.getElementById('save-state')!.addEventListener('click', () => showSlots('save'));
document.getElementById('load-state')!.addEventListener('click', () => showSlots('load'));
document.getElementById('shot')!.addEventListener('click', captureScreen);
document.getElementById('clear-save')!.addEventListener('click', () => void clearGameSave());
document.getElementById('export-saves')!.addEventListener('click', exportSaves);
document.getElementById('import-saves')!.addEventListener('click', () => importInput.click());

document.getElementById('load')!.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void openFile(file);
  fileInput.value = '';
});

importInput.addEventListener('change', () => {
  const file = importInput.files?.[0];
  if (file) void importSaves(file);
  importInput.value = '';
});

document.getElementById('reset')!.addEventListener('click', () => {
  boy.powerOn();
  buzzer.stop();
  applyButtons();
  draw();
});

/* ------------------------------------------------------------------ */
/* Control settings                                                   */
/* ------------------------------------------------------------------ */

function showControlsSettings(): void {
  const body = openSheet('조작 설정');

  const slider = (
    label: string,
    min: number,
    max: number,
    step: number,
    value: number,
    onInput: (value: number) => void,
  ): HTMLElement => {
    const row = document.createElement('label');
    row.className = 'setting-row';
    const text = document.createElement('span');
    text.textContent = label;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    const out = document.createElement('span');
    out.className = 'setting-value';
    out.textContent = String(value);
    input.addEventListener('input', () => {
      out.textContent = input.value;
      onInput(Number(input.value));
    });
    row.append(text, input, out);
    return row;
  };

  const toggle = (label: string, value: boolean, onChange: (on: boolean) => void): HTMLElement => {
    const row = document.createElement('div');
    row.className = 'setting-row';
    const text = document.createElement('span');
    text.textContent = label;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mini-btn';
    const paint = (on: boolean): void => {
      button.textContent = on ? '켜짐' : '꺼짐';
      button.setAttribute('aria-pressed', String(on));
    };
    paint(value);
    button.addEventListener('click', () => {
      const on = button.getAttribute('aria-pressed') !== 'true';
      paint(on);
      onChange(on);
    });
    row.append(text, button);
    return row;
  };

  body.append(
    slider('버튼 크기', 80, 140, 5, padScale, (value) => {
      padScale = value;
      applyControls();
    }),
    slider('버튼 투명도', 40, 100, 5, padOpacity, (value) => {
      padOpacity = value;
      applyControls();
    }),
    toggle('버튼 좌우 바꾸기', hand === 'left', (on) => {
      hand = on ? 'left' : 'right';
      applyControls();
    }),
    toggle('진동', vibrateOn, (on) => {
      vibrateOn = on;
      applyControls();
      buzz(12);
    }),
    toggle('A·B 연사', turbo, (on) => {
      turbo = on;
      applyControls();
    }),
    toggle('절전 모드', powerSaver, (on) => {
      powerSaver = on;
      applyControls();
    }),
  );
  const note = document.createElement('p');
  note.className = 'sheet-note';
  note.textContent = '절전 모드는 화면 그리기 횟수를 줄입니다. 게임 속도는 그대로입니다.';
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'mini-btn';
  back.textContent = '일시정지 메뉴로';
  back.addEventListener('click', showPauseMenu);
  body.append(note, back);
}

/* ------------------------------------------------------------------ */
/* Developer tools                                                    */
/* ------------------------------------------------------------------ */

let devTimer = 0;

function hexNum(value: number, digits = 2): string {
  return '0x' + value.toString(16).toUpperCase().padStart(digits, '0');
}

function dumpBytes(bytes: Uint8Array, base: number, rows: number): string {
  const lines: string[] = [];
  for (let r = 0; r < rows; r++) {
    const start = base + r * 16;
    if (start >= bytes.length) break;
    const parts: string[] = [];
    let ascii = '';
    for (let i = 0; i < 16; i++) {
      const at = start + i;
      if (at < bytes.length) {
        const value = bytes[at];
        parts.push(value.toString(16).toUpperCase().padStart(2, '0'));
        ascii += value >= 32 && value < 127 ? String.fromCharCode(value) : '.';
      } else {
        parts.push('  ');
        ascii += ' ';
      }
    }
    lines.push(hexNum(start, 4) + '  ' + parts.join(' ') + '  ' + ascii);
  }
  return lines.join('\n');
}

function showDevTools(): void {
  setRunning(false);
  const body = openSheet('개발자 도구');

  const status = document.createElement('p');
  status.className = 'dev-status';

  const stepRow = document.createElement('div');
  stepRow.className = 'dev-row';
  const stepFrame = document.createElement('button');
  stepFrame.type = 'button';
  stepFrame.className = 'mini-btn';
  stepFrame.textContent = '1프레임';
  const resume = document.createElement('button');
  resume.type = 'button';
  resume.className = 'mini-btn';
  resume.textContent = '계속하기';
  stepRow.append(stepFrame, resume);

  const dis = document.createElement('pre');
  dis.className = 'hexdump';

  const memRow = document.createElement('div');
  memRow.className = 'dev-row';
  const areaSelect = document.createElement('select');
  areaSelect.className = 'library-sort';
  for (const [value, label] of [
    ['ram', 'RAM'],
    ['eeprom', 'EEPROM'],
    ['flash', '플래시'],
  ] as const) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    areaSelect.append(option);
  }
  const addrInput = document.createElement('input');
  addrInput.className = 'dev-addr';
  addrInput.value = '0x0100';
  const down = document.createElement('button');
  down.type = 'button';
  down.className = 'mini-btn';
  down.textContent = '−0x60';
  const up = document.createElement('button');
  up.type = 'button';
  up.className = 'mini-btn';
  up.textContent = '+0x60';
  memRow.append(areaSelect, addrInput, down, up);

  const mem = document.createElement('pre');
  mem.className = 'hexdump';

  let area: 'ram' | 'eeprom' | 'flash' = 'ram';
  let base = 0x100;

  const bytesOf = (): Uint8Array =>
    area === 'ram' ? boy.cpu.mem : area === 'eeprom' ? boy.eeprom : boy.cpu.flash;

  const refresh = (): void => {
    const cpu = boy.cpu;
    status.textContent = `PC ${hexNum(cpu.pc, 4)} · SP ${hexNum(cpu.sp, 4)} · SREG 0b${cpu.sreg
      .toString(2)
      .padStart(8, '0')} · ${cpu.cycles.toLocaleString('ko-KR')} 사이클`;
    let addr = cpu.pc & 0xfffe;
    const lines: string[] = [];
    for (let i = 0; i < 8; i++) {
      const ins = disassemble(cpu.flash, addr);
      lines.push(`${i === 0 ? '▶' : ' '} ${hexNum(addr, 4)}  ${ins.text}`);
      addr = (addr + ins.size) & 0x7ffe;
    }
    dis.textContent = lines.join('\n');
    const bytes = bytesOf();
    base = Math.max(0, Math.min(base, Math.max(0, bytes.length - 0x60))) & 0xffff;
    addrInput.value = hexNum(base, 4);
    mem.textContent = dumpBytes(bytes, base & ~0xf, 6);
  };

  stepFrame.addEventListener('click', () => {
    boy.beginAudioFrame();
    boy.runFrame(CYCLES_PER_FRAME);
    boy.endAudioFrame();
    boy.display.dirty = true;
    draw();
    refresh();
  });
  resume.addEventListener('click', () => {
    setRunning(true);
    closeSheet();
  });
  areaSelect.addEventListener('change', () => {
    area = areaSelect.value as typeof area;
    base = area === 'ram' ? 0x100 : 0;
    refresh();
  });
  addrInput.addEventListener('change', () => {
    const parsed = Number.parseInt(addrInput.value.replace(/^0x/i, ''), 16);
    if (Number.isFinite(parsed)) base = parsed;
    refresh();
  });
  down.addEventListener('click', () => {
    base = Math.max(0, base - 0x60);
    refresh();
  });
  up.addEventListener('click', () => {
    base += 0x60;
    refresh();
  });

  body.append(status, stepRow, dis, memRow, mem);
  const note = document.createElement('p');
  note.className = 'sheet-note';
  note.textContent = '프로그램 카운터 주변의 코드와 메모리입니다. 1프레임씩 실행할 수 있습니다.';
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'mini-btn';
  back.textContent = '일시정지 메뉴로';
  back.addEventListener('click', showPauseMenu);
  body.append(note, back);
  refresh();
  window.clearInterval(devTimer);
  devTimer = window.setInterval(() => {
    if (!sheetEl.hidden) refresh();
  }, 500);
}

function setRunning(next: boolean): void {
  running = next;
  if (!next) buzzer.stop();
  pauseButton.textContent = next ? '일시정지' : '계속';
  pauseButton.setAttribute('aria-pressed', String(!next));
  lastTime = performance.now();
  accumulator = 0;
}

function showPauseMenu(): void {
  const body = openSheet('일시정지');
  const actions: [string, () => void][] = [
    ['계속하기', () => {
      setRunning(true);
      closeSheet();
    }],
    ['상태 저장', () => showSlots('save')],
    ['상태 불러오기', () => showSlots('load')],
    ['되감기', () => {
      rewind();
      closeSheet();
    }],
    ['화면 캡처', () => captureScreen()],
    ['조작 설정', () => showControlsSettings()],
    ['개발자 도구', () => showDevTools()],
    ['처음부터 다시', () => {
      boy.powerOn();
      buzzer.stop();
      draw();
      closeSheet();
    }],
  ];
  for (const [label, action] of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'slot-row';
    button.textContent = label;
    button.addEventListener('click', action);
    body.append(button);
  }
}

pauseButton.addEventListener('click', () => {
  if (running) {
    setRunning(false);
    showPauseMenu();
  } else {
    setRunning(true);
  }
});

/* drag and drop */
let dragDepth = 0;
window.addEventListener('dragenter', (event) => {
  event.preventDefault();
  dragDepth++;
  dropEl.hidden = false;
});
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('dragleave', (event) => {
  event.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropEl.hidden = true;
});
window.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  dropEl.hidden = true;
  const file = event.dataTransfer?.files?.[0];
  if (file) void openFile(file);
});

/* ------------------------------------------------------------------ */
/* Main loop                                                          */
/* ------------------------------------------------------------------ */

function tick(now: number): void {
  requestAnimationFrame(tick);
  pollGamepads();

  const elapsed = Math.min(now - lastTime, 100);
  lastTime = now;

  if (running) {
    // Turbo needs a new button mask every frame.
    if (turbo) applyButtons();
    accumulator += elapsed * speed;
    let steps = 0;
    const maxSteps = Math.ceil(4 * speed);
    while (accumulator >= FRAME_MS && steps < maxSteps) {
      boy.beginAudioFrame();
      boy.runFrame(CYCLES_PER_FRAME);
      const frame = boy.endAudioFrame();
      if (soundOn) buzzer.playFrame(frame.events, frame.cycles, speed);
      accumulator -= FRAME_MS;
      steps++;
      frameCounter++;
      rewindCounter++;
      if (rewindCounter >= REWIND_EVERY) {
        rewindCounter = 0;
        pushRewind();
      }
    }
    if (accumulator > FRAME_MS * (4 + speed)) accumulator = 0;
    if (powerSaver) {
      drawTick = !drawTick;
      if (drawTick) draw();
    } else {
      draw();
    }
  }

  fpsTimer += elapsed;
  if (fpsTimer >= 500) {
    fpsEl.textContent = Math.round((frameCounter * 1000) / fpsTimer) + ' fps';
    frameCounter = 0;
    fpsTimer = 0;
  }
}

document.addEventListener('visibilitychange', () => {
  lastTime = performance.now();
  accumulator = 0;
  if (document.hidden) {
    if (running) {
      pausedByHide = true;
      setRunning(false);
    }
    saveAutoState();
    buzzer.stop();
  } else if (pausedByHide) {
    pausedByHide = false;
    setRunning(true);
  }
});

window.addEventListener('pagehide', saveAutoState);

applyTheme(theme);
applyScreen(false);
void boot();
requestAnimationFrame(tick);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {
      /* offline install is a bonus, not a requirement */
    });
  });
}

/* Bridge for the Android shell: open a shared file, stop in background. */

type BridgeWindow = Window & {
  arduboyOpenGame?: (name: string, base64: string) => void;
  arduboyAppPause?: () => void;
  arduboyAppResume?: () => void;
};

const bridge = window as BridgeWindow;

bridge.arduboyOpenGame = (name: string, base64: string): void => {
  void (async () => {
    try {
      await openGameBuffer(fromBase64(base64), name);
    } catch (error) {
      hintEl.textContent = '게임을 열지 못했습니다: ' + (error as Error).message;
    }
  })();
};

bridge.arduboyAppPause = (): void => {
  if (running) {
    pausedByHide = true;
    setRunning(false);
  }
  saveAutoState();
  buzzer.stop();
};

bridge.arduboyAppResume = (): void => {
  lastTime = performance.now();
  accumulator = 0;
  if (pausedByHide) {
    pausedByHide = false;
    setRunning(true);
  }
};

if (import.meta.env.DEV) {
  (window as unknown as { arduboy: Arduboy }).arduboy = boy;
}
