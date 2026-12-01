#pragma once

#include <Adafruit_SSD1306.h>
#include <Wire.h>
#include <cmath>

class SehatOled {
 public:
  uint8_t begin() {
    ready_ = false;
    // Setup/manual retry only; never wait here during an active measurement.
    delay(100);  // Let the OLED supply settle before probing it.
    constexpr uint8_t addresses[] = {0x3C, 0x3D};
    for (uint8_t attempt = 0; attempt < 3; ++attempt) {
      for (uint8_t address : addresses) {
        Wire.beginTransmission(address);
        const uint8_t error = Wire.endTransmission();
        Serial.printf("[OLED] probe 0x%02X attempt=%u I2C=%u\n",
                      address, attempt + 1, error);
        if (error != 0) continue;
        const uint32_t bus_clock = Wire.getClock();
        const bool allocated = display_.begin(SSD1306_SWITCHCAPVCC, address, false, false);
        // Adafruit begin() checks buffer allocation, not I2C acknowledgement.
        // Check a command write at the same speed used for frame transfers.
        Wire.setClock(400000);
        Wire.beginTransmission(address);
        Wire.write(static_cast<uint8_t>(0x00));  // Command control byte.
        Wire.write(static_cast<uint8_t>(SSD1306_DISPLAYALLON_RESUME));
        Wire.write(static_cast<uint8_t>(SSD1306_DISPLAYON));
        const uint8_t command_error = Wire.endTransmission();
        Wire.setClock(bus_clock);
        ready_ = allocated && command_error == 0;
        Serial.printf("[OLED] 0x%02X buffer=%s command@400kHz=%u\n",
                      address, allocated ? "OK" : "FAILED", command_error);
        if (ready_) return address;
      }
      if (attempt < 2) delay(100);
    }
    return 0;
  }

  void show(const char* status, double bpm = NAN, double gsr_us = NAN,
            double spo2 = NAN) {
    if (!ready_) return;

    display_.clearDisplay();
    display_.setTextColor(SSD1306_WHITE);
    display_.setTextWrap(false);
    display_.setTextSize(1);
    display_.setCursor(0, 0);
    display_.print("SEHAT");
    display_.drawFastHLine(0, 10, kWidth, SSD1306_WHITE);
    drawReading("HR", bpm, 0, "bpm", 12);
    drawReading("SpO2", spo2, 0, "%", 27);
    drawReading("GSR", gsr_us, 1, "uS", 42);
    display_.setTextSize(1);
    display_.setCursor(0, 56);
    display_.print(status);
    // Transfer the frame quickly so the shared MAX30102 FIFO is serviced promptly.
    const uint32_t bus_clock = Wire.getClock();
    Wire.setClock(400000);
    display_.display();
    Wire.setClock(bus_clock);
  }

 private:
  void drawReading(const char* label, double value, uint8_t decimals,
                   const char* unit, int16_t y) {
    display_.setTextSize(1);
    display_.setCursor(0, y + 4);
    display_.print(label);
    display_.setTextSize(2);
    display_.setCursor(36, y);
    if (std::isfinite(value)) display_.print(value, decimals);
    else display_.print("--");
    display_.setTextSize(1);
    display_.setCursor(106, y + 4);
    display_.print(unit);
  }

  static constexpr int kWidth = 128, kHeight = 64;
  Adafruit_SSD1306 display_{kWidth, kHeight, &Wire, -1, 400000, 100000};
  bool ready_ = false;
};
