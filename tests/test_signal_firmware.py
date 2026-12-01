"""Host check of the actual sketch/serial encoder with Arduino API stubs."""
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from signal_protocol import parse_signal_line


@unittest.skipUnless(shutil.which('g++'), 'g++ is required for the host sketch check')
class SignalFirmwareTests(unittest.TestCase):
    def test_actual_sketch_compiles_and_emits_real_values_without_blocking(self):
        with tempfile.TemporaryDirectory(prefix='sehat-signal-') as tmp:
            directory = Path(tmp)
            (directory / 'Arduino.h').write_text('''#pragma once
#include <cstdint>
#include <cstddef>
#include <string>
#define ADC_11db 0
struct SerialStub {
  int capacity = 128;
  std::string output;
  void begin(int) {}
  int available() { return 0; }
  int availableForWrite() { return capacity; }
  int read() { return -1; }
  template<class... Args> void printf(const char*, Args...) {}
  void println(const char*) {}
  void println() {}
  void print(const char*) {}
  size_t write(const uint8_t* data, size_t length) {
    output.append(reinterpret_cast<const char*>(data), length); return length;
  }
};
static SerialStub Serial;
inline uint32_t millis() { return 1000; }
inline uint32_t micros() { return 1000000; }
inline int analogRead(int) { return 1000; }
inline void analogReadResolution(int) {}
inline void analogSetPinAttenuation(int, int) {}
inline void delay(int) {}
''', encoding='utf-8')
            (directory / 'Wire.h').write_text('''#pragma once
#include <cstdint>
struct WireStub {
  void begin(int, int) {}
  void setClock(int) {}
  void beginTransmission(uint8_t) {}
  void write(uint8_t) {}
  int endTransmission(bool = true) { return 0; }
  int requestFrom(uint8_t, uint8_t count) { return count; }
  int available() { return 6; }
  int read() { return 0; }
};
static WireStub Wire;
''', encoding='utf-8')
            (directory / 'MAX30105.h').write_text('''#pragma once
#include "Wire.h"
#define I2C_SPEED_STANDARD 100000
#define STORAGE_SIZE 4
struct MAX30105 {
  bool begin(WireStub&, int) { return true; }
  template<class... Args> void setup(Args...) {}
  int available() { return 0; }
  void nextSample() {}
  void clearFIFO() {}
  int check() { return 0; }
  uint32_t getFIFOIR() { return 0; }
  uint32_t getFIFORed() { return 0; }
  int readPartID() { return 0; }
  int readRegister8(int, int) { return 0; }
  int getWritePointer() { return 0; }
  int getReadPointer() { return 0; }
};
''', encoding='utf-8')
            (directory / 'spo2_algorithm.h').write_text('''#pragma once
#include <cstdint>
#define FreqS 25
#define BUFFER_SIZE 100
inline void maxim_heart_rate_and_oxygen_saturation(
    uint32_t*, int, uint32_t*, int32_t*, int8_t*, int32_t*, int8_t*) {}
''', encoding='utf-8')
            sketch = (ROOT / 'SEHAT_GSR_PPG_ESP32_ML/SEHAT_GSR_PPG_ESP32_ML.ino').as_posix()
            (directory / 'check.cpp').write_text(f'''#include <iostream>
#include "{sketch}"
int main() {{
  active = true;
  last_gsr_us = 2.345678f;
  Serial.capacity = 0;
  streamSignalSample(103456, 0); // Deliberately dropped, never blocks.
  Serial.capacity = 128;
  streamSignalSample(103457, 20);
  last_gsr_us = NAN;
  streamSignalSample(0, 40);
  last_gsr_us = 0.00001f;
  streamSignalSample(103458, 60);
  std::cout << Serial.output;
}}
''', encoding='utf-8')
            executable = directory / 'check.exe'
            result = subprocess.run(['g++', '-std=c++11', '-I', str(directory),
                                     str(directory / 'check.cpp'), '-o', str(executable)],
                                    capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr)
            output = subprocess.check_output([str(executable)], text=True, timeout=10)
            samples = [parse_signal_line(line) for line in output.splitlines()]
            self.assertEqual([sample['seq'] for sample in samples], [1, 2, 3])
            self.assertEqual(samples[0]['ir'], 103457)
            self.assertAlmostEqual(samples[0]['gsr'], 2.345678, places=6)
            self.assertIsNone(samples[1]['ir'])
            self.assertIsNone(samples[1]['gsr'])
            self.assertEqual(samples[2]['gsr'], 0.00001)


if __name__ == '__main__':
    unittest.main()
