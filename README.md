# 아두보이 에뮬레이터 (Arduboy Emulator)

안드로이드 폰의 브라우저에서 도는 아두보이(Arduboy) 에뮬레이터입니다.
홈 화면에 추가하면 앱처럼 전체 화면으로 실행되고, 한 번 열면 오프라인에서도 동작합니다.

## 되는 것

- ATmega32u4 CPU 에뮬레이션 (명령어, 스택, 인터럽트, 타이머 0/1)
- SSD1306 128x64 OLED (SPI, 페이지/수평 주소 모드, 반전, 상하/좌우 반전)
- 6개 버튼 (방향키, A, B) — 터치와 키보드
- 1KB EEPROM — 게임별로 브라우저에 저장 (최고 점수 등)
- Arduboy FX 플래시 메모리 — FX 게임의 데이터와 세이브 지원 (16MB)
- `.hex` 와 `.arduboy`(zip) 파일 열기, 끌어다 놓기
- 한국어 UI, 60fps

## APK 설치

`build/arduboy-emulator.apk` 를 폰으로 옮겨 설치합니다. (안드로이드 7.0 이상)
앱은 인터넷 권한이 없고, 모든 파일이 APK 안에 들어 있습니다.

APK 를 다시 만들려면 JDK 17, Android SDK(platform 34, build-tools 34), Gradle 8 이 필요합니다.

```bash
GRADLE=/path/to/gradle tools/build-apk.sh
```

APK 는 디버그 키로 서명되어 있어서, 스토어가 아닌 직접 설치(사이드로드)용입니다.

## 실행

```bash
npm install
npm run dev      # http://localhost:3000
npm run build    # dist/ 에 정적 파일 생성
```

## 안드로이드에 설치

1. Chrome 으로 배포된 주소를 엽니다.
2. 오른쪽 위 메뉴 → **홈 화면에 추가**.
3. 홈 화면 아이콘으로 전체 화면 실행. (PWA, 오프라인 지원)

## 게임 넣기

- **게임 열기** 버튼을 누르거나 화면에 파일을 끌어다 놓습니다.
- `.hex`: 아두이노가 만든 Intel HEX 파일.
- `.arduboy`: `info.json` 과 `.hex` 가 들어 있는 zip. 제목을 읽어서 표시합니다.

## 데모 게임

처음 열면 `ARDUBOY` 데모가 실행됩니다. A 로 시작, 좌우로 패들을 움직입니다.
데모 소스는 [tools/demo/Demo.ino](tools/demo/Demo.ino) 이고, 미리 컴파일한 파일은
[src/game/demo.hex](src/game/demo.hex) 입니다.

다시 컴파일하려면 avr-gcc, Arduino AVR 코어, Arduboy2 라이브러리가 필요합니다.

```bash
ARDUBOY2=~/Arduboy2 ARDUINO_CORE=~/ArduinoCore-avr tools/build-demo.sh
```

## 구조

| 경로 | 내용 |
| --- | --- |
| `src/avr/cpu.ts` | AVR CPU, 타이머, 인터럽트, EEPROM/SPI 레지스터 |
| `src/avr/registers.ts` | ATmega32u4 레지스터 주소 (avr-libc 에서 생성) |
| `src/avr/display.ts` | SSD1306 OLED |
| `src/avr/flash.ts` | FX 카트리지 SPI 플래시 (W25Q128) |
| `src/avr/machine.ts` | 아두보이 보드 연결 (핀, 버튼, SPI) |
| `src/avr/hex.ts`, `src/avr/zip.ts` | Intel HEX, `.arduboy` 읽기 |
| `src/main.ts`, `src/style.css` | 화면, 터치 버튼, 파일 열기, PWA |
| `android/` | APK 껍데기 (WebView, 전체 화면, 파일 선택) |

핀 배치는 Arduboy2 라이브러리(`Arduboy2Core.h`)와 같습니다:
CS=PD6, DC=PD4, RST=PD7, 방향키=PF4~PF7, A=PE6, B=PB4.

## 아직 안 되는 것

- 소리 (스피커, 타이머 3/4 PWM)
- USB 시리얼
- 네이티브 APK 는 아닙니다. 브라우저(PWA)로 설치합니다.

## 크레딧

데모는 Arduboy2 라이브러리(BSD 3-Clause, © 2016-2020 Scott Allen 외)와
Arduino AVR 코어(LGPL 2.1)로 컴파일했습니다.
