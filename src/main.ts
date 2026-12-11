import './style.css';
import demoHex from './game/demo.hex?raw';
import { Arduboy, BTN, CYCLES_PER_FRAME } from './avr/machine';
import { Buzzer } from './audio';
import { parseIntelHex } from './avr/hex';
import { isZip, readZip } from './avr/zip';

const FRAME_MS = 1000 / 60;
const EEPROM_PREFIX = 'arduboy-eeprom:';
const FX_SAVE_PREFIX = 'arduboy-fx-save:';

const canvas = document.getElementById('screen') as HTMLCanvasElement;
const ctx = canvas.getContext('2d', { alpha: false })!;
// The emulator always draws 128x64 here; the visible canvas may be larger.
const frameCanvas = document.createElement('canvas');
frameCanvas.width = 128;
frameCanvas.height = 64;
const frameCtx = frameCanvas.getContext('2d', { alpha: false })!;
const image = frameCtx.createImageData(128, 64);
const pixels = image.data;
const LIT = [0xe9, 0xf4, 0xff];
const DARK = [0x08, 0x0b, 0x10];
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
const hdButton = document.getElementById('hd') as HTMLButtonElement;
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
let hd = false;
try {
  const savedSpeed = Number(localStorage.getItem('arduboy-speed'));
  if (SPEEDS.includes(savedSpeed)) speed = savedSpeed;
  hd = localStorage.getItem('arduboy-hd') === 'on';
} catch {
  /* ignore */
}
speedSelect.value = String(speed);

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
  frameCtx.putImageData(image, 0, 0);
  if (hd) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(frameCanvas, 0, 0, canvas.width, canvas.height);
  } else {
    ctx.drawImage(frameCanvas, 0, 0);
  }
}

/** High resolution mode draws at the device pixel size of the screen. */
function resizeScreen(): void {
  if (!hd) {
    if (canvas.width !== 128 || canvas.height !== 64) {
      canvas.width = 128;
      canvas.height = 64;
    }
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const width = Math.max(128, Math.round(rect.width * dpr));
  const height = Math.max(64, Math.round(rect.height * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  ctx.imageSmoothingEnabled = false;
}

function applyHd(): void {
  hdButton.textContent = hd ? '기본 화면' : '고해상도';
  hdButton.setAttribute('aria-pressed', String(hd));
  resizeScreen();
  boy.display.dirty = true;
  draw();
  try {
    localStorage.setItem('arduboy-hd', hd ? 'on' : 'off');
  } catch {
    /* ignore */
  }
}

hdButton.addEventListener('click', () => {
  hd = !hd;
  applyHd();
});

window.addEventListener('resize', () => {
  resizeScreen();
  boy.display.dirty = true;
  draw();
});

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

function buttonMask(): number {
  let mask = 0;
  if (buttons.has('up')) mask |= BTN.UP;
  if (buttons.has('right')) mask |= BTN.RIGHT;
  if (buttons.has('down')) mask |= BTN.DOWN;
  if (buttons.has('left')) mask |= BTN.LEFT;
  if (buttons.has('a')) mask |= BTN.A;
  if (buttons.has('b')) mask |= BTN.B;
  return mask;
}

function applyButtons(): void {
  boy.setButtons(buttonMask());
  document.querySelectorAll<HTMLElement>('[data-btn]').forEach((el) => {
    el.classList.toggle('on', buttons.has(el.dataset.btn!));
  });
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

function fileNameOf(file: File): string {
  return file.name.replace(/\.(hex|arduboy|zip)$/i, '') || '게임';
}

async function openFile(file: File): Promise<void> {
  try {
    const buffer = new Uint8Array(await file.arrayBuffer());
    let name = fileNameOf(file);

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
    hintEl.textContent = '방금 연 게임: ' + name;
  } catch (error) {
    hintEl.textContent = '게임을 열지 못했습니다: ' + (error as Error).message;
  }
}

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

applyHd();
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
