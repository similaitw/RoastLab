
#include <Arduino.h>
#include <math.h>

#define PIN_CLK 18
#define PIN_DO  19
#define PIN_CS  27

#define BAUD_RATE 115200
#define SAMPLE_MS 500

float BT = NAN;
float AT = NAN;

uint32_t rawData = 0;
uint8_t fault = 0;

unsigned long lastSample = 0;

bool fahrenheit = false;
bool debugMode = false;

String channels = "1200";
String command = "";

// ===== MAX31855 溫度讀取 =====

void readTemperature() {

  uint32_t data = 0;

  digitalWrite(PIN_CLK, LOW);
  digitalWrite(PIN_CS, LOW);

  delayMicroseconds(10);

  for (int i = 0; i < 32; i++) {

    digitalWrite(PIN_CLK, HIGH);
    delayMicroseconds(5);

    data = (data << 1) | digitalRead(PIN_DO);

    digitalWrite(PIN_CLK, LOW);
    delayMicroseconds(5);
  }

  digitalWrite(PIN_CS, HIGH);

  rawData = data;
  fault = data & 0x07;

  // 冷接點溫度 AT

  int16_t internal = (data >> 4) & 0x0FFF;

  if (internal & 0x0800) {
    internal -= 4096;
  }

  AT = internal * 0.0625;

  // 熱電偶異常偵測

  if ((data & 0x00010000UL) || fault) {
    BT = NAN;
    return;
  }

  // 熱電偶溫度 BT

  int16_t value = (data >> 18) & 0x3FFF;

  if (value & 0x2000) {
    value -= 16384;
  }

  BT = value * 0.25;
}

// ===== 溫度輸出 =====

void printTemp(float value) {

  if (isnan(value)) {
    Serial.print("-1.00");
    return;
  }

  if (fahrenheit) {
    value = value * 1.8 + 32.0;
  }

  Serial.print(value, 2);
}

// ===== TC4 相容通訊 =====
// 格式：AT,ET,BT
// ET 未使用，固定輸出 -1.00

void sendArtisan() {

  printTemp(AT);

  Serial.print(",-1.00,");

  printTemp(BT);

  Serial.println();
}

// ===== 溫度除錯資訊 =====

void showTemperature() {

  Serial.print("# BT: ");

  if (isnan(BT)) {
    Serial.print("ERROR");
  } else {
    Serial.print(BT, 2);
    Serial.print(" C");
  }

  Serial.print(" | AT: ");
  Serial.print(AT, 2);
  Serial.print(" C");

  Serial.print(" | RAW: 0x");
  Serial.print(rawData, HEX);

  if (fault & 1) {
    Serial.print(" | OPEN CIRCUIT");
  }

  if (fault & 2) {
    Serial.print(" | SHORT TO GND");
  }

  if (fault & 4) {
    Serial.print(" | SHORT TO VCC");
  }

  Serial.println();
}

// ===== TC4 頻道設定 =====

void setChannels(String value) {

  value.trim();

  value.replace(",", "");
  value.replace(";", "");
  value.replace(" ", "");

  if (value.length() == 4) {

    bool valid = true;

    for (int i = 0; i < 4; i++) {

      if (value[i] < '0' || value[i] > '4') {
        valid = false;
      }
    }

    if (valid) {
      channels = value;
    }
  }

  Serial.print("# Active channels set to ");
  Serial.println(channels);
}

// ===== 指令處理 =====

void handleCommand(String cmd) {

  cmd.trim();
  cmd.toUpperCase();
  cmd.replace(';', ',');

  if (cmd == "READ") {

    debugMode = false;
    sendArtisan();
  }

  else if (cmd.startsWith("CHAN,")) {

    debugMode = false;
    setChannels(cmd.substring(5));
  }

  else if (cmd == "CHAN") {

    Serial.print("# Active channels set to ");
    Serial.println(channels);
  }

  else if (cmd == "UNITS,C") {

    fahrenheit = false;
    Serial.println("# OK");
  }

  else if (cmd == "UNITS,F") {

    fahrenheit = true;
    Serial.println("# OK");
  }

  else if (cmd.startsWith("FILT")) {

    Serial.println("# OK");
  }

  else if (cmd == "TEMP") {

    showTemperature();
  }

  else if (cmd == "DEBUG") {

    debugMode = true;
    Serial.println("# DEBUG ON");
  }

  else if (cmd == "STOP") {

    debugMode = false;
    Serial.println("# DEBUG OFF");
  }

  else if (
    cmd == "VER" ||
    cmd == "VERSION"
  ) {

    Serial.println("# RoastLab ESP32 V0.4");
  }
}

// ===== 初始化 =====

void setup() {

  Serial.begin(BAUD_RATE);

  pinMode(PIN_CLK, OUTPUT);
  pinMode(PIN_CS, OUTPUT);
  pinMode(PIN_DO, INPUT);

  digitalWrite(PIN_CLK, LOW);
  digitalWrite(PIN_CS, HIGH);

  command.reserve(128);

  delay(500);

  readTemperature();

  lastSample = millis();
}

// ===== 主迴圈 =====

void loop() {

  unsigned long now = millis();

  if (now - lastSample >= SAMPLE_MS) {

    lastSample = now;

    readTemperature();

    if (debugMode) {
      showTemperature();
    }
  }

  while (Serial.available() > 0) {

    char c = Serial.read();

    if (c == '\r' || c == '\n') {

      if (command.length() > 0) {

        handleCommand(command);
        command = "";
      }

    } else {

      if (command.length() < 127) {
        command += c;
      } else {
        command = "";
      }
    }
  }

  delay(1);
}
