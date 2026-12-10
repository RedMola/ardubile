/*
 * Arduboy Demo - the game that ships with this emulator.
 * Built with Arduboy2 (BSD 3-Clause, (c) 2016-2020 Scott Allen and others).
 *
 * Build: see tools/build-demo.sh
 */

#include <Arduboy2.h>
#include <EEPROM.h>

Arduboy2 arduboy;

constexpr uint8_t PADDLE_W = 26;
constexpr uint8_t PADDLE_Y = 56;
constexpr uint8_t BALL_R = 2;
constexpr uint8_t WALL = 5;      // top wall height
constexpr int16_t EEPROM_ADDR = 0;

enum State : uint8_t { TITLE, PLAY, OVER };

State state = TITLE;
int16_t paddleX = 51;
int16_t ballX = 64;
int16_t ballY = 30;
int8_t ballDX = 1;
int8_t ballDY = 1;
uint8_t speed = 1;
uint8_t score = 0;
uint8_t highScore = 0;
uint8_t frameSkip = 0;

void loadHighScore() {
  highScore = EEPROM.read(EEPROM_ADDR);
  if (highScore > 99) highScore = 0;
}

void saveHighScore() {
  EEPROM.update(EEPROM_ADDR, highScore);
}

void resetBall(bool toPaddle) {
  ballX = paddleX + PADDLE_W / 2;
  ballY = toPaddle ? PADDLE_Y - 8 : 20;
  ballDX = (random(0, 2) == 0) ? -1 : 1;
  ballDY = 1;
  speed = 1;
}

void startGame() {
  score = 0;
  paddleX = 51;
  resetBall(true);
  state = PLAY;
}

void setup() {
  arduboy.begin();
  arduboy.setFrameRate(60);
  loadHighScore();
  randomSeed(99 + arduboy.buttonsState());
}

void drawTitle() {
  arduboy.setTextSize(2);
  arduboy.setCursor(13, 12);
  arduboy.print(F("ARDUBOY"));
  arduboy.setTextSize(1);
  arduboy.setCursor(31, 36);
  arduboy.print(F("EMULATOR DEMO"));
  if ((arduboy.frameCount / 24) % 2 == 0) {
    arduboy.setCursor(37, 50);
    arduboy.print(F("PRESS A"));
  }
  arduboy.drawRect(0, 0, WIDTH, HEIGHT, WHITE);
}

void drawPlay() {
  arduboy.fillRect(0, 0, WIDTH, WALL, WHITE);
  arduboy.setCursor(2, 1);
  arduboy.print((int)score);
  arduboy.setCursor(WIDTH - 24, 1);
  arduboy.print(F("HI "));
  arduboy.print((int)highScore);

  arduboy.fillRect(paddleX, PADDLE_Y, PADDLE_W, 4, WHITE);
  arduboy.fillRect(ballX - BALL_R, ballY - BALL_R, BALL_R * 2, BALL_R * 2, WHITE);

  // decorative floor line
  for (uint8_t x = 0; x < WIDTH; x += 4) arduboy.drawPixel(x, HEIGHT - 1, WHITE);
}

void drawOver() {
  arduboy.setTextSize(1);
  arduboy.setCursor(37, 10);
  arduboy.print(F("GAME OVER"));
  arduboy.setCursor(41, 26);
  arduboy.print(F("SCORE "));
  arduboy.print((int)score);
  arduboy.setCursor(41, 36);
  arduboy.print(F("BEST  "));
  arduboy.print((int)highScore);
  if ((arduboy.frameCount / 24) % 2 == 0) {
    arduboy.setCursor(31, 52);
    arduboy.print(F("PRESS A"));
  }
}

void moveBall() {
  ballX += ballDX * speed;
  ballY += ballDY;

  if (ballX < BALL_R) {
    ballX = BALL_R;
    ballDX = 1;
  }
  if (ballX > WIDTH - BALL_R - 1) {
    ballX = WIDTH - BALL_R - 1;
    ballDX = -1;
  }
  if (ballY < WALL + BALL_R) {
    ballY = WALL + BALL_R;
    ballDY = 1;
  }

  // paddle
  if (ballDY > 0 && ballY + BALL_R >= PADDLE_Y && ballY + BALL_R <= PADDLE_Y + 5) {
    if (ballX >= paddleX - BALL_R && ballX <= paddleX + PADDLE_W + BALL_R) {
      ballY = PADDLE_Y - BALL_R;
      ballDY = -1;
      int16_t hit = (ballX - paddleX) * 2 / PADDLE_W - 1;
      ballDX = hit < 0 ? -1 : 1;
      score++;
      if (score > highScore) highScore = score;
      if (speed < 3 && score % 5 == 0) speed++;
    }
  }

  if (ballY > HEIGHT + 4) {
    if (score >= highScore) saveHighScore();
    state = OVER;
  }
}

void loop() {
  if (!arduboy.nextFrame()) return;
  arduboy.pollButtons();
  arduboy.clear();

  switch (state) {
    case TITLE:
      drawTitle();
      if (arduboy.justPressed(A_BUTTON) || arduboy.justPressed(B_BUTTON)) startGame();
      break;

    case PLAY:
      if (arduboy.pressed(LEFT_BUTTON)) paddleX -= 3;
      if (arduboy.pressed(RIGHT_BUTTON)) paddleX += 3;
      if (paddleX < 0) paddleX = 0;
      if (paddleX > WIDTH - PADDLE_W) paddleX = WIDTH - PADDLE_W;
      if (arduboy.justPressed(B_BUTTON)) resetBall(true);
      if (++frameSkip >= 1) {
        frameSkip = 0;
        moveBall();
      }
      drawPlay();
      break;

    case OVER:
      drawOver();
      if (arduboy.justPressed(A_BUTTON)) startGame();
      break;
  }

  arduboy.display();
}
