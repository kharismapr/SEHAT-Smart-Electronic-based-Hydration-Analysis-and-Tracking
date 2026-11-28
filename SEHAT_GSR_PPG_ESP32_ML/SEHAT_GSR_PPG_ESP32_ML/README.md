# SEHAT-only ESP32 firmware and dashboard

Open `SEHAT_GSR_PPG_ESP32_ML.ino` in Arduino IDE with an ESP32 board and the
SparkFun MAX3010x library installed (including `spo2_algorithm.h`). Like Unified,
XIAO ESP32-C3/S3 uses D4/D5 for I2C and A0 for GSR; ESP32 DevKit uses GPIO21/22
and GPIO34. On XIAO C3 these are the existing GPIO6/7/2 connections. An
MPU-9250/GY-9250 on the I2C bus is optional; without it the PPG filter uses
its low-motion branch.

Remove the GSR electrodes at boot: the sketch performs the same initial
open-circuit calibration as Unified. Live BPM/SpO2 starts without an ML session.
Use the dashboard Serial Bridge at 115200 baud, then its hardware controls:

- `c`: recalibrate with GSR electrodes removed; pauses the model session.
- `s`: start a fresh 30-second ML recording after attaching the sensors.
- `f`: finish the session; partial windows are discarded. If the first window
  needs at most one more second, complete it before closing to tolerate the
  dashboard countdown/start-command delay. Vitals continue streaming afterward.
- `r`: cancel/reset recording and optical buffers; retain GSR calibration.
- `d`: print sensor registers for troubleshooting.

Recalibrate after changing the GSR potentiometer, electrodes, or wiring.

Every 250 ms, `[Live Stream] IR: ... | BPM: ... | SpO2: ... | valid=... | GSR: ...`
uses the existing Unified/`scripts/serial_bridge.py` serial contract. Successful
full-window predictions keep `fasting-duration estimate = ...`, which the bridge
stores through `/api/measurements`; live readings use `/api/telemetry/live`.
An SpO2 snapshot immediately precedes each accepted prediction so history uses
the current oxygen reading, not a value from a previous session.

SpO2 uses paired red/IR FIFO readings at 50 Hz, averages consecutive pairs to
25 Hz, and runs the [SparkFun/Maxim algorithm](https://github.com/sparkfun/SparkFun_MAX3010x_Sensor_Library/blob/master/src/spo2_algorithm.h)
on 100 samples (four seconds), updating every 25 samples (one second).
It is telemetry only; the trained nine-feature Extra Trees interface is unchanged.
The contact threshold starts at 30000 counts on both channels, matching Unified;
adjust it only after checking readings on the actual sensor/LED configuration.
Missing contact, ADC rail, FIFO data loss, timeout, or an invalid algorithm result
clears SpO2 and emits `SpO2: null | valid=0`. No normal oxygen value is substituted.

The MAX30102 supplies 50-Hz IR data; it is linearly interpolated to a nominal
51.2-Hz shared time index. GSR ADC readings are scheduled at 51.2 Hz. The two
processors receive paired samples, create 1536-sample (30-second) windows,
and advance by 768 samples (15 seconds). Inference uses complete windows only.
Missed GSR ADC instants are stored as missing data. Inference skips windows with
more than 5% missing GSR, a gap longer than 12 samples, an edge gap, or more
than 20% samples above 100 deg/s gyroscope magnitude. PPG is marked unavailable
if its feature-quality check fails or more than 5% of its samples were repaired.
Prolonged sample loss, hardware FIFO overflow, or overwrite of the smaller
SparkFun software FIFO resets the recording; send `s` to begin again.

The SEHAT-only ExtraTrees input is, in order:

`gsr_mean, gsr_var, gsr_entropy, mean_hr, rmssd, sdnn, pnn50, n_peaks, ppg_available`

The existing `s1_features.h` applies the legacy S1 z-score. The
`et_sehat_only.h` wrapper reverses it, applies the SEHAT training Min-Max scaler,
and evaluates Extra Trees. Unavailable PPG (`ppg_available=0`) or nonfinite input
returns `NAN`; the sketch already skips nonfinite predictions. The output is
**estimated fasting duration in hours**.

Run all cells of `TRAIN_SEHAT_only.ipynb` from the repository root to train and
export. It uses only `Data Acquisition/sehat_raw_data` and contains its own
loading, QC, feature extraction, nested subject validation, and header export.
Its permanent outputs are `et_sehat_only.joblib` at the repository root and
`et_sehat_only.h` in this firmware folder. Evaluation tables and plots remain
inside the notebook; model metadata is stored in `pipeline.sehat_metadata_`.
The old hybrid helpers and experiment result folders are no longer needed.

The notebook checks joblib loading in a fresh Python process and compiles the
header with g++ C++11, comparing raw and legacy-wrapper predictions, including
vectors near tree thresholds. This is a host model check, not an ESP32 build.

The notebook filters each PPG window with an order-2 0.5–4 Hz bandpass and uses
HeartPy. The embedded PPG filter/peak detector differs, so numerical model
parity does not establish parity of the complete sensor pipeline. Evaluate
feature agreement and prediction error on the board before deployment.
