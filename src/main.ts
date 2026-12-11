import './style.css';
import demoHex from './game/demo.hex?raw';
import { Arduboy, BTN, CYCLES_PER_FRAME } from './avr/machine';
import type { AvrState } from './avr/cpu';
import type { Ssd1306State } from './avr/display';
import { Buzzer } from './audio';
import { parseIntelHex } from './avr/hex';
import { isZip, readZip } from './avr/zip';
import { addRecent, clearRecent, listRecent, removeRecent, type RecentGame } from './history';

const FRAME_MS = 1000 / 60;
const EEPROM_PREFIX = 'arduboy-eeprom:';
const FX_SAVE_PREFIX = 'arduboy-fx-save:';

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
const dropEl = document.getElementById('drop')!;
const modeButton = document.getElementById('mode') as HTMLButtonElement;
const soundButton = document.getElementById('sound') as HTMLButtonElement;
const volumeInput = document.getElementById('volume') as HTMLInputElement;
const speedSelect = document.getElementById('speed') as HTMLSelectElement;
const themeSelect = document.getElementById('theme') as HTMLSelectElement;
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

const SPEEDS = [0.5, 1, 1.5, 2];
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

/** The screen colours live in CSS, so every theme can tint the OLED. */
function readScreenColors(): void {
  const style = getComputedStyle(document.documentElement);
  const lit = colorOf(style.getPropertyValue('--lit'));
  const dark = colorOf(style.getPropertyValue('--dark'));
  if (lit) LIT = lit;
  if (dark) DARK = dark;
}

function applyTheme(name: string, redraw = true): void {
  theme = THEMES.includes(name) ? name : 'dark';
  document.documentElement.dataset.theme = theme;
  themeSelect.value = theme;
  readScreenColors();
  if (redraw) {
    boy.display.dirty = true;
    draw();
  }
  try {
    localStorage.setItem('arduboy-theme', theme);
  } catch {
    /* ignore */
  }
}

themeSelect.addEventListener('change', () => applyTheme(themeSelect.value));

let running = true;
let eepromSaveTimer = 0;
let fxSaveTimer = 0;
let hasFxData = false;
let currentGame = 'demo';
let accumulator = 0;
let lastTime = performance.now();
let frameCounter = 0;
let fpsTimer = 0;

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
  if (held('a')) mask |= BTN.A;
  if (held('b')) mask |= BTN.B;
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
  pauseButton.textContent = '일시정지';
  pauseButton.setAttribute('aria-pressed', 'false');
  draw();
}

function nameFromFile(fileName: string): string {
  return fileName.replace(/\.(hex|arduboy|zip)$/i, '') || '게임';
}

/** Reads one game file and starts it. Returns the game name. */
async function openBytes(buffer: Uint8Array, fileName: string): Promise<string> {
  let name = nameFromFile(fileName);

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
  return name;
}

async function openFile(file: File): Promise<void> {
  try {
    const buffer = new Uint8Array(await file.arrayBuffer());
    const name = await openBytes(buffer, file.name);
    try {
      await addRecent({ name, fileName: file.name, data: buffer.slice().buffer });
    } catch {
      /* the recent list is optional */
    }
    hintEl.textContent = '방금 연 게임: ' + name;
  } catch (error) {
    hintEl.textContent = '게임을 열지 못했습니다: ' + (error as Error).message;
  }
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

function closeSheet(): void {
  sheetEl.hidden = true;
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

async function showRecent(): Promise<void> {
  const body = openSheet('최근 게임');
  let games: RecentGame[] = [];
  try {
    games = await listRecent();
  } catch {
    sheetNote('목록을 열지 못했습니다.');
    return;
  }
  if (games.length === 0) {
    sheetNote('아직 연 게임이 없습니다.');
    return;
  }
  for (const game of games) {
    const row = document.createElement('div');
    row.className = 'recent-row';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'recent-open';
    open.textContent = game.name;
    open.addEventListener('click', () => {
      closeSheet();
      void (async () => {
        try {
          const name = await openBytes(new Uint8Array(game.data), game.fileName);
          hintEl.textContent = '방금 연 게임: ' + name;
          await addRecent({ name, fileName: game.fileName, data: game.data });
        } catch (error) {
          hintEl.textContent = '게임을 열지 못했습니다: ' + (error as Error).message;
        }
      })();
    });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'recent-del';
    del.textContent = '삭제';
    del.addEventListener('click', () => {
      void removeRecent(game.name).then(() => showRecent());
    });
    row.append(open, del);
    body.append(row);
  }
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'mini-btn';
  clear.textContent = '목록 모두 지우기';
  clear.addEventListener('click', () => {
    void clearRecent().then(() => showRecent());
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
  cpu: SavedCpu;
  display: SavedDisplay;
  eeprom: string;
  fxSave: string | null;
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

function saveSnapshot(): void {
  try {
    const cpu = boy.cpu.saveState();
    const display = boy.display.saveState();
    const state: SavedState = {
      v: 1,
      game: currentGame,
      cpu: { ...cpu, mem: toBase64(cpu.mem) },
      display: { ...display, vram: toBase64(display.vram), planes: display.planes.map(toBase64) },
      eeprom: toBase64(boy.eeprom),
      fxSave: hasFxData ? toBase64(boy.fxSave) : null,
    };
    localStorage.setItem(STATE_PREFIX + currentGame, JSON.stringify(state));
    hintEl.textContent = '상태를 저장했습니다: ' + currentGame;
  } catch {
    hintEl.textContent = '상태를 저장하지 못했습니다.';
  }
}

function loadSnapshot(): void {
  try {
    const text = localStorage.getItem(STATE_PREFIX + currentGame);
    if (!text) {
      hintEl.textContent = '저장한 상태가 없습니다: ' + currentGame;
      return;
    }
    const state = JSON.parse(text) as SavedState;
    if (state.game !== currentGame) {
      hintEl.textContent = '다른 게임의 상태입니다.';
      return;
    }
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
    hintEl.textContent = '상태를 불러왔습니다: ' + currentGame;
  } catch {
    hintEl.textContent = '상태를 불러오지 못했습니다.';
  }
}

/* ------------------------------------------------------------------ */
/* Save data and screenshot                                           */
/* ------------------------------------------------------------------ */

function clearGameSave(): void {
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

document.getElementById('recent')!.addEventListener('click', () => void showRecent());
document.getElementById('save-state')!.addEventListener('click', saveSnapshot);
document.getElementById('load-state')!.addEventListener('click', loadSnapshot);
document.getElementById('shot')!.addEventListener('click', captureScreen);
document.getElementById('clear-save')!.addEventListener('click', clearGameSave);

document.getElementById('load')!.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void openFile(file);
  fileInput.value = '';
});

document.getElementById('reset')!.addEventListener('click', () => {
  boy.powerOn();
  buzzer.stop();
  applyButtons();
  draw();
});

pauseButton.addEventListener('click', () => {
  running = !running;
  if (!running) buzzer.stop();
  pauseButton.textContent = running ? '일시정지' : '계속';
  pauseButton.setAttribute('aria-pressed', String(!running));
  lastTime = performance.now();
  accumulator = 0;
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
    accumulator += elapsed * speed;
    let steps = 0;
    const maxSteps = Math.ceil(3 * speed);
    while (accumulator >= FRAME_MS && steps < maxSteps) {
      boy.beginAudioFrame();
      boy.runFrame(CYCLES_PER_FRAME);
      const frame = boy.endAudioFrame();
      if (soundOn) buzzer.playFrame(frame.events, frame.cycles, speed);
      accumulator -= FRAME_MS;
      steps++;
      frameCounter++;
    }
    if (accumulator > FRAME_MS * (3 + speed)) accumulator = 0;
    draw();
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
  if (document.hidden) buzzer.stop();
});

applyTheme(theme, false);
startGame(demoHex, 'demo');
requestAnimationFrame(tick);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {
      /* offline install is a bonus, not a requirement */
    });
  });
}

if (import.meta.env.DEV) {
  (window as unknown as { arduboy: Arduboy }).arduboy = boy;
}
