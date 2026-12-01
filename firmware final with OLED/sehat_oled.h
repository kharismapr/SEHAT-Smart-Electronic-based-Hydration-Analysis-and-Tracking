#pragma once

#include <Adafruit_SSD1306.h>
#include <Wire.h>
#include <cmath>
#include <cstdio>

class SehatOled {
 public:
  uint8_t begin() {
    constexpr uint8_t addresses[] = {0x3C, 0x3D};
    for (uint8_t address : addresses) {
      Wire.beginTransmission(address);
      if (Wire.endTransmission() != 0) continue;
      const uint32_t bus_clock = Wire.getClock();
      ready_ = display_.begin(SSD1306_SWITCHCAPVCC, address, false, false);
      Wire.setClock(bus_clock);
      return ready_ ? address : 0;
    }
    return 0;
  }

  void show(const char* status, double hours = NAN, double bpm = NAN,
            double gsr_us = NAN, double spo2 = NAN) {
    if (!ready_) return;

    display_.clearDisplay();
    display_.setTextColor(SSD1306_WHITE);
    display_.setTextWrap(false);
    display_.setTextSize(1);
    display_.setCursor(0, 0);
    display_.print("SEHAT");
    display_.setCursor(68, 0);
    display_.print("SpO2 ");
    if (std::isfinite(spo2)) {
      display_.print(spo2, 0);
      display_.print("%");
    } else {
      display_.print("--");
    }
    display_.drawFastHLine(0, 10, kWidth, SSD1306_WHITE);
    display_.setCursor(0, 15);
    display_.print("Est. last drinking time");
    display_.setTextSize(2);
    display_.setCursor(0, 25);
    if (std::isfinite(hours)) {
      display_.print(hours, 1);
      display_.print(" h");
    } else {
      display_.print("--");
    }

    char heart_rate[16] = "HR --";
    char conductance[16] = "GSR --";
    if (std::isfinite(bpm)) {
      std::snprintf(heart_rate, sizeof(heart_rate), "HR %.0f bpm", bpm);
    }
    if (std::isfinite(gsr_us)) {
      std::snprintf(conductance, sizeof(conductance), "GSR %.1f uS", gsr_us);
    }
    display_.setTextSize(1);
    display_.setCursor(0, 45);
    display_.print(heart_rate);
    display_.setCursor(62, 45);
    display_.print(conductance);
    display_.setCursor(0, 56);
    display_.print(status);
    // Transfer the frame quickly so the shared MAX30102 FIFO is serviced promptly.
    const uint32_t bus_clock = Wire.getClock();
    Wire.setClock(400000);
    display_.display();
    Wire.setClock(bus_clock);
  }

 private:
  static constexpr int kWidth = 128, kHeight = 64;
  Adafruit_SSD1306 display_{kWidth, kHeight, &Wire};
  bool ready_ = false;
};
