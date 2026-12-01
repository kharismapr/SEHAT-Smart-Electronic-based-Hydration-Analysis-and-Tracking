// SEHAT-only: synchronized GSR/PPG preprocessing and ExtraTrees regression.
// Model output is estimated fasting_duration_hr (hours), not hydration percentage.
#include <Arduino.h>
#include <Wire.h>
#include <MAX30105.h>
#include <spo2_algorithm.h>
#include <cmath>
#include <cstring>

#include "mpu9250_gyro.h"
#include "s1_features.h"
#include "et_sehat_only.h"
#include "sehat_oled.h"

#if defined(ARDUINO_SEEED_XIAO_ESP32C3) || defined(ARDUINO_XIAO_ESP32C3) || defined(CONFIG_IDF_TARGET_ESP32C3) || defined(ARDUINO_SEEED_XIAO_ESP32S3) || defined(ARDUINO_XIAO_ESP32S3)
constexpr uint8_t kSdaPin = D4, kSclPin = D5, kGsrPin = A0;
#else
constexpr uint8_t kSdaPin = 6, kSclPin = 7, kGsrPin = 2;
#endif
constexpr uint8_t kSensorHz = 50;
constexpr uint32_t kGsrPeriodUs = 19531;  // 51.2 Hz; add 1 us every fourth tick.
constexpr size_t kPending = 64;
constexpr bool kSerialDebug = false;  // 'd' still prints sensor registers.
constexpr uint32_t kDebugIntervalMs = 2000;
constexpr uint32_t kFifoProbeIntervalMs = 250;
constexpr uint8_t kMax30102Address = 0x57, kFifoOverflowRegister = 0x05;
constexpr uint32_t kContactThreshold = 30000;  // Same starting threshold as Unified.
constexpr uint32_t kOpticalTimeoutMs = 250, kSpo2ExpiryMs = 3000;
constexpr size_t kSpo2Window = 100, kSpo2Hop = 25;
static_assert(FreqS == 25 && BUFFER_SIZE == kSpo2Window,
              "SpO2 requires the Maxim 25-Hz, 100-sample algorithm");

static MAX30105 max30102;
static SehatOled oled;
static bool oled_ready = false;
static float latest_fasting_hours = NAN;
static bool has_max30102 = false, finish_requested = false;
static sehat_gsr::Processor gsr;
static sehat_ppg::Processor ppg;
struct PpgPoint { float ir, gyro; };
static float gsr_queue[kPending];
static PpgPoint ppg_queue[kPending];
static uint8_t gsr_missing_window[sehat_gsr::kWindowSamples] = {};
static uint8_t severe_motion_window[sehat_gsr::kWindowSamples] = {};
static uint64_t gsr_produced = 0, ppg_produced = 0, paired = 0, raw_index = 0;
static uint32_t next_gsr_us = 0, last_ppg_ms = 0, window_number = 0;
static float previous_ir = NAN, calibration_adc10 = NAN;
static sehat_gyro::Axes previous_gyro = {NAN, NAN, NAN};
static bool active = false, acquisition_enabled = false;
static bool first_check_pending = false;
static bool fifo_recovery_attempted = false;
static uint32_t debug_start_ms = 0, last_debug_ms = 0, last_fifo_probe_ms = 0;
static uint32_t check_calls = 0, fifo_samples = 0, raw_samples = 0;
static uint32_t max_check_us = 0, missed_gsr_samples = 0, last_ir = 0;
static float last_gsr_us = NAN;
static uint32_t last_red = 0, last_optical_ms = 0, last_spo2_ms = 0;
static bool have_optical_sample = false, spo2_valid = false;
static float latest_spo2 = NAN;
static uint32_t spo2_ir[kSpo2Window], spo2_red[kSpo2Window];
static size_t spo2_count = 0;
static uint8_t spo2_decimation = 0;
static uint32_t spo2_ir_sum = 0, spo2_red_sum = 0;

static float live_bpm = 0.0f, ppg_prev_filtered = 0.0f;
static float live_dc = NAN, live_ac = 0.0f;
static bool ppg_rising = false, have_live_peak = false;
static uint32_t last_peak_time_ms = 0;

float readGroveAdc10();
float readGsrUs();
void trackLiveHeartbeat(float ir);
void closeRecording(const char* reason);

void resetSpo2() {
  spo2_count = 0;
  spo2_decimation = 0;
  spo2_ir_sum = spo2_red_sum = 0;
  spo2_valid = false;
  latest_spo2 = NAN;
  last_spo2_ms = 0;
}

void resetLiveVitals() {
  resetSpo2();
  live_bpm = live_ac = ppg_prev_filtered = 0.0f;
  live_dc = NAN;
  ppg_rising = have_live_peak = false;
  last_peak_time_ms = 0;
  last_ir = last_red = last_optical_ms = 0;
  have_optical_sample = false;
}

bool freshSpo2() {
  return spo2_valid && have_optical_sample &&
      millis() - last_optical_ms <= kOpticalTimeoutMs &&
      millis() - last_spo2_ms <= kSpo2ExpiryMs;
}

void printSpo2() {
  if (freshSpo2()) Serial.printf("SpO2: %.0f %% | valid=1", latest_spo2);
  else Serial.print("SpO2: null | valid=0");
}

void addSpo2Sample(uint32_t ir, uint32_t red) {
  // Validate EVERY paired FIFO sample, before 50 -> 25 Hz downsampling.
  if (ir < kContactThreshold || red < kContactThreshold ||
      ir >= 0x3FFFF || red >= 0x3FFFF) {
    resetSpo2();
    return;
  }
  // Average each consecutive pair. Never use the 51.2-Hz interpolated IR here.
  spo2_ir_sum += ir;
  spo2_red_sum += red;
  if (++spo2_decimation < 2) return;
  spo2_ir[spo2_count] = spo2_ir_sum / 2;
  spo2_red[spo2_count++] = spo2_red_sum / 2;
  spo2_decimation = 0;
  spo2_ir_sum = spo2_red_sum = 0;
  if (spo2_count < kSpo2Window) return;

  // Isolate the active overlapping buffer from library scratch/mutation.
  uint32_t ir_window[kSpo2Window], red_window[kSpo2Window];
  std::memcpy(ir_window, spo2_ir, sizeof(ir_window));
  std::memcpy(red_window, spo2_red, sizeof(red_window));
  int32_t value = -999, algorithm_hr = -999;
  int8_t valid = 0, hr_valid = 0;
  maxim_heart_rate_and_oxygen_saturation(ir_window, kSpo2Window, red_window,
      &value, &valid, &algorithm_hr, &hr_valid);
  spo2_valid = valid == 1 && value >= 0 && value <= 100;
  latest_spo2 = spo2_valid ? static_cast<float>(value) : NAN;
  last_spo2_ms = millis();
  const size_t retained = kSpo2Window - kSpo2Hop;
  std::memmove(spo2_ir, spo2_ir + kSpo2Hop, retained * sizeof(uint32_t));
  std::memmove(spo2_red, spo2_red + kSpo2Hop, retained * sizeof(uint32_t));
  spo2_count = retained;
}

void updateLiveVitals(uint32_t ir, uint32_t red) {
  const uint32_t now = millis();
  if (have_optical_sample && now - last_optical_ms > kOpticalTimeoutMs)
    resetLiveVitals();
  last_optical_ms = now;
  have_optical_sample = true;
  last_ir = ir;
  last_red = red;
  trackLiveHeartbeat(static_cast<float>(ir));
  addSpo2Sample(ir, red);
}

void printSensorRegisters() {
  if (!has_max30102) {
    Serial.println("[MAX30102] Not detected; check wiring before starting.");
    return;
  }
  // These are diagnostic reads only.
  Serial.printf("[DBG] MAX30102: PART=0x%02X MODE=0x%02X SPO2=0x%02X "
                "FIFO_CFG=0x%02X LED_R=0x%02X LED_IR=0x%02X "
                "WR=%u RD=%u OVF=%u\n",
                max30102.readPartID(),
                max30102.readRegister8(kMax30102Address, 0x09),
                max30102.readRegister8(kMax30102Address, 0x0A),
                max30102.readRegister8(kMax30102Address, 0x08),
                max30102.readRegister8(kMax30102Address, 0x0C),
                max30102.readRegister8(kMax30102Address, 0x0D),
                static_cast<unsigned>(max30102.getWritePointer()),
                static_cast<unsigned>(max30102.getReadPointer()),
                static_cast<unsigned>(max30102.readRegister8(
                    kMax30102Address, kFifoOverflowRegister)));
  Serial.printf("[DBG] GSR: ADC10=%.2f kalibrasi=%.2f konduktansi=%.6f uS\n",
                readGroveAdc10(), calibration_adc10, readGsrUs());
}

void printDebugStatus() {
  if (!kSerialDebug || !acquisition_enabled ||
      millis() - last_debug_ms < kDebugIntervalMs) return;
  last_debug_ms = millis();
  const uint32_t elapsed_ms = last_debug_ms - debug_start_ms;
  const unsigned long until_window = paired < sehat_ppg::kWindow
      ? static_cast<unsigned long>(sehat_ppg::kWindow - paired)
      : static_cast<unsigned long>(sehat_ppg::kHop -
          ((paired - sehat_ppg::kWindow) % sehat_ppg::kHop));
  Serial.printf("[DBG] %s t=%lu s check=%lu FIFO_baru=%lu raw=%lu "
                "GSR=%lu PPG=%lu paired=%lu menuju_window=%lu "
                "IR=%lu GSR_us=%.6f GSR_terlewat=%lu check_max=%lu us\n",
                active ? "ACQUIRING" : "WAIT_FIFO",
                static_cast<unsigned long>(elapsed_ms / 1000),
                static_cast<unsigned long>(check_calls),
                static_cast<unsigned long>(fifo_samples),
                static_cast<unsigned long>(raw_samples),
                static_cast<unsigned long>(gsr_produced),
                static_cast<unsigned long>(ppg_produced),
                static_cast<unsigned long>(paired), until_window,
                static_cast<unsigned long>(last_ir), last_gsr_us,
                static_cast<unsigned long>(missed_gsr_samples),
                static_cast<unsigned long>(max_check_us));
  if (!active) {
    Serial.printf("[DBG] FIFO hardware WR=%u RD=%u OVF=%u; kirim 'd' untuk register lengkap.\n",
                  static_cast<unsigned>(max30102.getWritePointer()),
                  static_cast<unsigned>(max30102.getReadPointer()),
                  static_cast<unsigned>(max30102.readRegister8(
                      kMax30102Address, kFifoOverflowRegister)));
  }
}

float readGroveAdc10() {
  const int adc = analogRead(kGsrPin);
  return adc > 0 && adc < 4095
      ? static_cast<float>(adc) * (1023.0f / 4095.0f) : NAN;
}

// Seeed Grove no-finger calibration -> skin resistance -> conductance in uS.
float readGsrUs() {
  const float adc10 = readGroveAdc10();
  const float delta = calibration_adc10 - adc10;
  if (!std::isfinite(calibration_adc10) || !std::isfinite(adc10) ||
      delta <= 0.0f) return NAN;
  const float resistance_ohm =
      ((1024.0f + 2.0f * adc10) * 10000.0f) / delta;
  return std::isfinite(resistance_ohm) && resistance_ohm > 0.0f
      ? 1000000.0f / resistance_ohm : NAN;
}

void clearPpgBuffer() {
  if (!has_max30102) return;
  while (max30102.available()) {
    max30102.nextSample();
  }
}

void clearModelState() {
  active = false;
  acquisition_enabled = false;
  finish_requested = false;
  gsr.reset();
  ppg.reset();
  gsr_produced = ppg_produced = paired = raw_index = 0;
  previous_ir = NAN;
  previous_gyro = {NAN, NAN, NAN};
  first_check_pending = false;
  last_gsr_us = NAN;
}

void closeRecording(const char* reason) {
  // Keep raw optical acquisition continuous: dashboard vitals remain live.
  clearModelState();
  Serial.println(reason);
}

void resetRecording(const char* reason) {
  clearModelState();
  latest_fasting_hours = NAN;
  resetLiveVitals();
  clearPpgBuffer();
  if (has_max30102) max30102.clearFIFO();
  Serial.println(reason);
}

void reportWindow(const sehat_gsr::Features& g,
                  const sehat_ppg::Features& p) {
  ++window_number;
  // Training accepts complete 30-second windows only. A GSR gap must be
  // internal and no longer than 0.25 s (12 samples at 51.2 Hz).
  if (g.window_samples != sehat_gsr::kWindowSamples ||
      p.window_samples != sehat_ppg::kWindow) return;
  size_t missing = 0, motion = 0, gap = 0;
  bool unresolved_gsr = false;
  const uint64_t first = paired + 1 - sehat_gsr::kWindowSamples;
  for (size_t i = 0; i < sehat_gsr::kWindowSamples; ++i) {
    const size_t slot = static_cast<size_t>((first + i) % sehat_gsr::kWindowSamples);
    missing += gsr_missing_window[slot];
    motion += severe_motion_window[slot];
    if (gsr_missing_window[slot]) {
      ++gap;
      if (i == 0 || i + 1 == sehat_gsr::kWindowSamples || gap > 12)
        unresolved_gsr = true;
    } else {
      gap = 0;
    }
  }
  if (!g.valid || missing * 20 > sehat_gsr::kWindowSamples ||
      unresolved_gsr || motion * 5 > sehat_gsr::kWindowSamples) {
    Serial.printf("Window %lu: no prediction (GSR or motion QC failed).\n",
                  static_cast<unsigned long>(window_number));
    return;
  }
  if (kSerialDebug) {
    Serial.printf("[DBG] fitur window %lu: GSR valid=%u mean=%.6f var=%.9f "
                  "entropy=%.6f; PPG status=%s HR=%.3f RMSSD=%.3f "
                  "SDNN=%.3f pNN50=%.3f peaks=%u available=%u\n",
                  static_cast<unsigned long>(window_number),
                  static_cast<unsigned>(g.valid), g.gsr_mean, g.gsr_var,
                  g.gsr_entropy, sehat_ppg::statusName(p.status), p.mean_hr,
                  p.rmssd, p.sdnn, p.pnn50,
                  static_cast<unsigned>(p.n_peaks),
                  static_cast<unsigned>(p.ppg_available));
    Serial.printf("[DBG] PPG diag: interp=%.3f gyro_missing=%.3f "
                  "high_motion=%.3f rr_rejected=%.3f bpm=%.1f\n",
                  p.ppg_interpolated_fraction, p.gyro_missing_fraction,
                  p.high_motion_fraction, p.rr_rejected_fraction, p.bpm);
  }
  // The SEHAT-only model skips unavailable PPG by returning NAN.
  // RR rejection and raw missingness must clear its availability flag.
  sehat_ppg::Features model_ppg = p;
  if (!p.ppg_quality_ok || p.ppg_interpolated_fraction > 0.05f)
    model_ppg.ppg_available = 0;
  float input[sehat_s1::feature_count] = {};
  if (!sehat_s1::makeModelInput(g, model_ppg, input)) {
    Serial.printf("Window %lu: no prediction (invalid GSR or feature vector).\n",
                  static_cast<unsigned long>(window_number));
    return;
  }
  const float hours = hydration_et_predict(input, sehat_s1::feature_count);
  if (!std::isfinite(hours)) {
    Serial.printf("Window %lu: no prediction (non-finite model output).\n",
                  static_cast<unsigned long>(window_number));
    return;
  }
  latest_fasting_hours = hours;
  // Bridge reads this SpO2 snapshot before committing the following ML line.
  Serial.print(">> ");
  printSpo2();
  Serial.println();
  Serial.printf("Window %lu: experimental SEHAT fasting-duration estimate = %.3f hours; "
                "HR=%.1f; GSR_mean=%.4f; RMSSD=%.1f; PPG available=%u; "
                "GSR interpolated=%u/%u; PPG status=%s\n",
                static_cast<unsigned long>(window_number), hours,
                p.mean_hr, g.gsr_mean, p.rmssd,
                static_cast<unsigned>(input[sehat_s1::ppg_available]),
                static_cast<unsigned>(g.interpolated_samples),
                static_cast<unsigned>(g.window_samples),
                sehat_ppg::statusName(p.status));
}

void addPairedSample(float conductance_us, const PpgPoint& point) {
  const size_t slot = static_cast<size_t>(paired % sehat_gsr::kWindowSamples);
  gsr_missing_window[slot] = !std::isfinite(conductance_us) || conductance_us <= 0.0f;
  severe_motion_window[slot] = std::isfinite(point.gyro) && point.gyro > 100.0f;
  sehat_gsr::Features g;
  sehat_ppg::Features p;
  const bool g_ready = gsr.addSample(conductance_us, g);
  const bool p_ready = ppg.addSample(point.ir, point.gyro, p);
  if (g_ready != p_ready) {
    resetRecording("Window synchronization lost; recording reset.");
    return;
  }
  if (g_ready) {
    reportWindow(g, p);
    if (finish_requested) closeRecording("Recording closed after a complete window.");
  }
}

void drainPairs() {
  while (active && paired < gsr_produced && paired < ppg_produced) {
    const size_t slot = static_cast<size_t>(paired % kPending);
    addPairedSample(gsr_queue[slot], ppg_queue[slot]);
    if (!active) return;
    ++paired;
  }
}

bool queueGsr(float value) {
  if (gsr_produced - paired >= kPending) return false;
  gsr_queue[gsr_produced % kPending] = value;
  ++gsr_produced;
  return true;
}

bool queuePpg(float ir, float gyro) {
  if (ppg_produced - paired >= kPending) return false;
  ppg_queue[ppg_produced % kPending] = {ir, gyro};
  ++ppg_produced;
  return true;
}

// A missed GSR ADC instant is represented as NaN at its scheduled index.
// The GSR extractor interpolates finite gaps as in the training pipeline.
void sampleGsrDue() {
  while (active) {
    const int32_t late = static_cast<int32_t>(micros() - next_gsr_us);
    if (late < 0) return;
    const float value = late < static_cast<int32_t>(kGsrPeriodUs)
        ? readGsrUs() : NAN;
    if (late >= static_cast<int32_t>(kGsrPeriodUs)) ++missed_gsr_samples;
    last_gsr_us = value;
    if (!queueGsr(value)) {
      resetRecording("GSR/PPG timing drift exceeded buffer; recording reset.");
      return;
    }
    // n samples have now been emitted; next instant is n * 19531.25 us.
    next_gsr_us += kGsrPeriodUs + (gsr_produced % 4 == 0 ? 1 : 0);
    drainPairs();
  }
}

void startRecording(float ir, const sehat_gyro::Axes& gyro) {
  gsr.reset();
  ppg.reset();
  gsr_produced = ppg_produced = paired = raw_index = 0;
  previous_ir = ir;
  previous_gyro = gyro;
  last_ppg_ms = millis();
  next_gsr_us = micros() + kGsrPeriodUs;
  active = true;
  queueGsr(readGsrUs());
  queuePpg(ir, sehat_gyro::magnitude(gyro));
  drainPairs();
  Serial.println("Recording: 51.2 Hz aligned samples; 30 s windows, 50% overlap.");
}

// MAX30102 delivers 50 Hz. Convert IR and gyro to the shared 51.2-Hz index
// by linear interpolation; 50/51.2 = 125/128 exactly.
void addSensorSample(float ir, const sehat_gyro::Axes& gyro) {
  ++raw_samples;
  if (!active) {
    if (!std::isfinite(ir)) return;  // Wait for the first real FIFO sample.
    startRecording(ir, gyro);
    return;
  }
  ++raw_index;
  last_ppg_ms = millis();
  while (active && ppg_produced * 125ULL <= raw_index * 128ULL) {
    const double fraction = static_cast<double>(
        ppg_produced * 125ULL - (raw_index - 1ULL) * 128ULL) / 128.0;
    const float aligned_ir = std::isfinite(ir) && std::isfinite(previous_ir)
        ? previous_ir + static_cast<float>(fraction * (ir - previous_ir)) : NAN;
    const sehat_gyro::Axes axes = {
        previous_gyro.x + static_cast<float>(fraction * (gyro.x - previous_gyro.x)),
        previous_gyro.y + static_cast<float>(fraction * (gyro.y - previous_gyro.y)),
        previous_gyro.z + static_cast<float>(fraction * (gyro.z - previous_gyro.z))
    };
    if (!queuePpg(aligned_ir, sehat_gyro::magnitude(axes))) {
      resetRecording("PPG/GSR timing drift exceeded buffer; recording reset.");
      return;
    }
    drainPairs();
  }
  previous_ir = ir;
  previous_gyro = gyro;
}

void flushRecording() {
  if (!active) {
    closeRecording("Recording closed; no complete window to finalize.");
    return;
  }
  drainPairs();
  if (!active) return;
  // Dashboard sends 'f' at 30 s. Allow up to 1 s for command/FIFO startup skew,
  // but NEVER send a partial window into the model.
  if (paired < sehat_ppg::kWindow &&
      paired + static_cast<uint64_t>(sehat_ppg::kFs) >= sehat_ppg::kWindow) {
    finish_requested = true;
    Serial.println("[DSP] Finishing the complete 30-second window before closing.");
    return;
  }
  closeRecording("Recording closed; uncovered partial window discarded.");
}

void calibrateWithoutFingers() {
  resetRecording("Calibrating Grove GSR without fingers...");
  float sum = 0.0f;
  for (uint8_t i = 0; i < 32; ++i) {
    sum += readGroveAdc10();
    delay(5);  // Acquisition is paused for deliberate calibration only.
  }
  calibration_adc10 = sum / 32.0f;
  if (has_max30102) {
    clearPpgBuffer();
    max30102.clearFIFO();
  }
  if (std::isfinite(calibration_adc10))
    Serial.printf("GSR calibration ADC10=%.2f. Attach electrodes.\n", calibration_adc10);
  else Serial.println("[GSR] Calibration failed (ADC rail/missing). Remove electrodes and send 'c'.");
}

// Reset penuh MAX30102 lalu konfigurasi ulang. setup() milik SparkFun sudah memanggil
// softReset(), mengaktifkan FIFO rollover, dan clearFIFO(), jadi pointer & OVF ikut bersih.
// Rollover SENGAJA dibiarkan aktif: FIFO tidak membeku saat penuh dan check() tidak "buta".
void configureMax30102() {
  resetLiveVitals();
  clearPpgBuffer();
  max30102.setup(0x1F, 1, 2, kSensorHz, 411, 4096);
  delay(50);
}

void diagnoseOled() {
  // A scan/reinitialization can block long enough to lose sensor samples.
  if (acquisition_enabled) {
    Serial.println("[OLED] Send 'f' or 'r' before running OLED diagnostics.");
    return;
  }
  const uint32_t bus_clock = Wire.getClock();
  Wire.setClock(100000);
  Serial.printf("[I2C] SDA=GPIO%u SCL=GPIO%u; scanning at 100 kHz\n",
                kSdaPin, kSclPin);
  unsigned found = 0;
  for (uint8_t address = 0x08; address <= 0x77; ++address) {
    Wire.beginTransmission(address);
    const uint8_t error = Wire.endTransmission();
    if (error == 0) {
      ++found;
      Serial.printf("[I2C] ACK 0x%02X\n", address);
    } else if (error != 2) {
      Serial.printf("[I2C] Bus error=%u at 0x%02X; scan stopped.\n", error, address);
      break;
    }
  }
  Serial.printf("[I2C] Devices found: %u\n", found);
  const uint8_t address = oled.begin();
  oled_ready = address != 0;
  if (oled_ready) {
    oled.show("OLED startup OK");
    Serial.printf("[OLED] Commands acknowledged at 0x%02X; check visible text.\n", address);
  } else {
    Serial.println("[OLED] Not ready. I2C=2 means address NACK; other errors indicate a bus problem.");
    Serial.println("[OLED] Run OLED/SEHAT_OLED_DIAGNOSTIC for an isolated 100-kHz test.");
  }
  Wire.setClock(bus_clock);
}

void setup() {
  Serial.begin(115200);
  analogReadResolution(12);
  analogSetPinAttenuation(kGsrPin, ADC_11db);
  if (!Wire.begin(kSdaPin, kSclPin)) {
    Serial.println("[I2C] Wire.begin failed; verify selected board and GPIO configuration.");
    return;
  }
  Wire.setClock(100000);
  diagnoseOled();  // Show text before initializing any other sensor.
  has_max30102 = max30102.begin(Wire, I2C_SPEED_STANDARD);
  if (has_max30102) configureMax30102();
  else Serial.println("MAX30102 not detected; live optical data unavailable. Check wiring.");
  Serial.println(sehat_gyro::begin() ? "MPU-9250 ready." :
                 "MPU-9250 unavailable; using low-motion PPG filter.");
  // Same boot calibration/live-vitals flow as Unified; 's' starts ML windows.
  calibrateWithoutFingers();
  Serial.println("Send 'c' to recalibrate with GSR electrodes removed.");
  Serial.println("Attach electrodes/finger and send 's' to start; 'f' closes, 'r' resets.");
  Serial.println("Debug otomatis tiap 2 detik; kirim 'd' untuk register MAX30102/GSR.");
  Serial.println("Send 'o' while idle to scan I2C and retry OLED initialization.");
  Serial.println("Model output: estimated fasting duration in hours (SEHAT only).");
}

// Live BPM uses IR only; SpO2 validity never substitutes for ET/HRV quality.
void trackLiveHeartbeat(float ir_val) {
  if (!std::isfinite(ir_val) || ir_val < kContactThreshold || ir_val >= 0x3FFFF) {
    live_bpm = 0.0f;
    live_ac = ppg_prev_filtered = 0.0f;
    live_dc = NAN;
    ppg_rising = have_live_peak = false;
    return;
  }
  uint32_t now_ms = millis();
  if (have_live_peak && now_ms - last_peak_time_ms > 2500) {
    live_bpm = 0.0f;
    have_live_peak = false;
  }
  if (!std::isfinite(live_dc)) live_dc = ir_val;
  live_dc = 0.95f * live_dc + 0.05f * ir_val;
  live_ac = 0.7f * live_ac + 0.3f * (ir_val - live_dc);
  if (live_ac > ppg_prev_filtered && !ppg_rising) {
    ppg_rising = true;
  } else if (live_ac < ppg_prev_filtered && ppg_rising) {
    ppg_rising = false;
    if (ppg_prev_filtered > 20.0f) {
      uint32_t interval = now_ms - last_peak_time_ms;
      if (have_live_peak && interval >= 300 && interval <= 1800) {
        float instant_bpm = 60000.0f / static_cast<float>(interval);
        if (live_bpm <= 0.0f) live_bpm = instant_bpm;
        else live_bpm = 0.7f * live_bpm + 0.3f * instant_bpm;
      }
      last_peak_time_ms = now_ms;
      have_live_peak = true;
    }
  }
  ppg_prev_filtered = live_ac;
}

void loop() {
  while (Serial.available()) {
    const char command = static_cast<char>(Serial.read());
    if (command == 'c' || command == 'C') calibrateWithoutFingers();
    else if (command == 's' || command == 'S') {
      if (!has_max30102) {
        Serial.println("Cannot start: MAX30102 is not detected.");
      } else if (std::isfinite(calibration_adc10)) {
        latest_fasting_hours = NAN;
        clearPpgBuffer();
        resetRecording("Starting a new calibrated recording.");
        configureMax30102();   // FIFO kemungkinan sudah penuh selama menunggu 's'
        acquisition_enabled = true;
        window_number = 0;
        debug_start_ms = last_debug_ms = millis();
        last_fifo_probe_ms = millis();
        fifo_recovery_attempted = false;
        check_calls = fifo_samples = raw_samples = 0;
        max_check_us = missed_gsr_samples = last_ir = 0;
        first_check_pending = kSerialDebug;
        if (kSerialDebug)
          Serial.printf("[DBG] FIFO sesudah reset WR=%u RD=%u OVF=%u\n",
                        static_cast<unsigned>(max30102.getWritePointer()),
                        static_cast<unsigned>(max30102.getReadPointer()),
                        static_cast<unsigned>(max30102.readRegister8(
                            kMax30102Address, kFifoOverflowRegister)));
      } else Serial.println("Calibrate GSR with 'c' before starting.");
    }
    else if (command == 'd' || command == 'D') printSensorRegisters();
    else if (command == 'o' || command == 'O') diagnoseOled();
    else if (command == 'f' || command == 'F') flushRecording();
    else if (command == 'r' || command == 'R')
      resetRecording("Recording reset; GSR calibration retained.");
  }

  uint16_t received = 0;
  bool hardware_overflow = false;
  if (has_max30102) {
    if (millis() - last_fifo_probe_ms >= kFifoProbeIntervalMs) {
      last_fifo_probe_ms = millis();
      hardware_overflow = max30102.readRegister8(kMax30102Address, kFifoOverflowRegister) != 0;
    }
    const uint32_t check_started = micros();
    received = max30102.check();
    const uint32_t duration = micros() - check_started;
    if (duration > max_check_us) max_check_us = duration;
    ++check_calls;
    fifo_samples += received;
  }
  // SparkFun's software ring has STORAGE_SIZE entries (normally 4), much
  // smaller than the 32-entry hardware FIFO. Detect overwritten data early.
  if (hardware_overflow || received >= STORAGE_SIZE) {
    resetRecording("[DSP] FIFO samples lost; buffers reset. Send 's' to start a fresh window.");
  } else {
    if (active && millis() - last_ppg_ms > kOpticalTimeoutMs)
      resetRecording("PPG sample timeout; recording reset.");
    while (has_max30102 && max30102.available()) {
      if (active) sampleGsrDue();
      // Read both channels from the SAME FIFO slot, then advance exactly once.
      const uint32_t ir = max30102.getFIFOIR();
      const uint32_t red = max30102.getFIFORed();
      max30102.nextSample();
      updateLiveVitals(ir, red);  // Runs in idle too; raw 50 Hz, not interpolated.
      if (acquisition_enabled && std::isfinite(calibration_adc10)) {
        addSensorSample(ir == 0 || ir >= 0x3FFFF ? NAN : static_cast<float>(ir),
                        sehat_gyro::read());
        if (active) sampleGsrDue();
      }
    }
  }
  if (have_optical_sample && millis() - last_optical_ms > kOpticalTimeoutMs)
    resetLiveVitals();
  if (spo2_valid && !freshSpo2()) {
    spo2_valid = false;
    latest_spo2 = NAN;
  }
  if (have_live_peak && millis() - last_peak_time_ms > 2500) {
    live_bpm = 0.0f;
    have_live_peak = false;
  }

  // Same serial contract as Unified; serial_bridge.py posts this to the live API.
  static uint32_t last_live_status_ms = 0;
  if (millis() - last_live_status_ms >= 250) {
    last_live_status_ms = millis();
    const float current_gsr = readGsrUs();
    Serial.printf("[Live Stream] IR: %lu | BPM: %.1f | ",
                  static_cast<unsigned long>(last_ir),
                  live_bpm >= 35.0f && live_bpm <= 220.0f ? live_bpm : 0.0f);
    printSpo2();
    Serial.print(" | GSR: ");
    if (std::isfinite(current_gsr) && current_gsr > 0.0f)
      Serial.printf("%.4f uS", current_gsr);
    else Serial.print("null");
    Serial.printf(" | Active=%u\n", static_cast<unsigned>(active));
  }
  // Refresh after the MAX30102 FIFO has been drained. Avoid delay() here:
  // sensor acquisition and the shared I2C bus must keep running.
  static uint32_t last_oled_ms = 0;
  if (oled_ready && millis() - last_oled_ms >= 750) {
    last_oled_ms = millis();
    const float bpm = live_bpm >= 35.0f && live_bpm <= 220.0f ? live_bpm : NAN;
    const float spo2 = freshSpo2() ? latest_spo2 : NAN;
    const float gsr_us = readGsrUs();
    const char* status = !has_max30102 ? "PPG unavailable" :
        acquisition_enabled ? "Measuring..." :
        std::isfinite(latest_fasting_hours) ? "Result ready" : "Ready - send s";
    oled.show(status, bpm,
              std::isfinite(gsr_us) && gsr_us > 0.0f ? gsr_us : NAN, spo2);
  }
  printDebugStatus();
}
