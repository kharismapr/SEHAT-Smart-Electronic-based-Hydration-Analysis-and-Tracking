# Firmware final SEHAT

Folder ini berisi satu sketch ESP32 untuk membaca MAX30102 (PPG dan SpO2), Grove GSR, dan gyro MPU-9250 opsional. Firmware mengirim telemetri lewat Serial dan memperkirakan **durasi puasa dalam jam** dengan model Extra Trees di perangkat. Angka ini bukan persentase hidrasi atau diagnosis klinis.

## Isi folder

| File | Fungsi |
| --- | --- |
| `SEHAT_GSR_PPG_ESP32_ML.ino` | Akuisisi sensor, kontrol sesi, telemetri, dan inferensi. |
| `et_sehat_only.h` | Model Extra Trees yang sudah diekspor ke C++. |
| `s1_features.h` | Menyusun sembilan fitur masukan dari hasil pemrosesan GSR dan PPG. |
| `s1_scaler.h` | Statistik skala S1 yang dipakai antarmuka fitur/model. |
| `gsr_preprocessing_esp32.h` | Pemrosesan GSR dan ekstraksi fiturnya. |
| `ppg_preprocessing_esp32.h` | Pemrosesan PPG dan ekstraksi fitur denyut/HRV. |
| `mpu9250_gyro.h` | Pembacaan gyro untuk menilai gangguan gerak; sensor ini opsional. |
| `sehat_oled.h` | Tampilan OLED 128x64 untuk HR/BPM, SpO2, konduktansi GSR, dan status sesi. |
| `SEHAT_OLED_Example.ino.txt` | Contoh OLED tersimpan sebagai teks agar tidak menambahkan `setup()`/`loop()` kedua saat sketch utama dikompilasi. |

Semua header harus tetap satu folder dengan file `.ino` saat dibuka di Arduino IDE.

## Perangkat dan persiapan

- Pilih board ESP32 yang sesuai. Sketch menggunakan `D4`/`D5` untuk I2C dan `A0` untuk GSR pada XIAO ESP32-C3/S3. Pada cabang board lainnya, konstanta di sketch memakai GPIO `6`/`7`/`2`; sesuaikan dengan wiring board yang dipakai.
- Sambungkan MAX30102 ke bus I2C. MPU-9250/GY-9250 boleh dipasang pada bus yang sama. Sambungkan keluaran Grove GSR ke pin analog yang dipilih.
- Pasang **SparkFun MAX3010x Pulse and Proximity Sensor Library**, yang menyediakan `MAX30105.h` dan `spo2_algorithm.h`, **Adafruit SSD1306** beserta dependensi **Adafruit GFX**, serta board package XIAO ESP32 yang sesuai. Serial berjalan pada **115200 baud**.
- Hubungkan OLED I2C pada bus XIAO yang sama dengan MAX30102: SDA `D4`, SCL `D5`, beserta catu daya dan ground sesuai modul. Header mencoba alamat `0x3C` dan `0x3D`. Jika layar tidak ditemukan, akuisisi tetap berjalan tanpa OLED.
- Saat boot, lepaskan elektroda GSR untuk kalibrasi awal. Pasang kembali elektroda dan jari setelah pesan kalibrasi muncul. Kalibrasi ulang jika potensiometer, elektroda, atau wiring GSR berubah.

## Penggunaan

Buka `SEHAT_GSR_PPG_ESP32_ML.ino`, pilih board dan port di Arduino IDE, lalu unggah. Perintah berikut dapat dikirim melalui Serial Monitor atau dashboard melalui `scripts/serial_bridge.py`:

| Perintah | Fungsi |
| --- | --- |
| `c` | Kalibrasi ulang GSR dengan elektroda dilepas. |
| `s` | Mulai sesi pengukuran ML baru. |
| `f` | Akhiri sesi; window yang belum lengkap dibuang, dengan toleransi singkat untuk window pertama seperti di sketch. |
| `r` | Reset sesi tanpa menghapus kalibrasi GSR. |
| `d` | Cetak register sensor untuk diagnosis. |

BPM dan SpO2 dikirim berkala sebagai `[Live Stream]` meski sesi ML belum dimulai. Inferensi memakai window **30 detik** atau **1536 sampel**, dengan langkah **15 detik** atau **768 sampel**; hanya window lengkap yang diproses. Hasil window dikirim sebagai `fasting-duration estimate` dalam jam. Serial bridge Python meneruskan telemetri ke `/api/telemetry/live` dan hasil pengukuran ke `/api/measurements` pada server lokal.

OLED memakai nilai sensor yang sama dengan telemetri Serial dan diperbarui sekitar setiap 750 ms, setelah pembacaan FIFO MAX30102. Tiga baris utama menampilkan HR (bpm), SpO2 (%), dan GSR (uS) dengan angka besar, beserta status sesi di bagian bawah. Pembacaan yang tidak valid muncul sebagai `--`. Estimasi durasi tidak ditampilkan di OLED; inferensi dan pengiriman hasilnya melalui Serial tetap berjalan. Transfer layar memakai clock I2C 400 kHz sementara, lalu mengembalikan clock sebelumnya.

Urutan input model adalah `gsr_mean, gsr_var, gsr_entropy, mean_hr, rmssd, sdnn, pnn50, n_peaks, ppg_available`. Header model menerima keluaran `s1_features.h`, mengembalikan skala lama, menerapkan skala model, lalu menghitung prediksi. Jika PPG tidak tersedia atau input tidak valid, model menghasilkan `NAN` dan sketch melewatkan prediksi window itu. SpO2 hanya untuk telemetri, bukan fitur model.

## Batasan dan asal model

`et_sehat_only.h` menyatakan model diekspor dari `TRAIN_SEHAT_only.ipynb`, tetapi notebook tersebut **tidak ada dalam repository saat ini**. Header dan hasil di `sehat_only_results/` tetap dapat diperiksa; prosedur pelatihan ulang dari notebook itu belum tersedia di checkout ini. Script dan tes lama di `scripts/` serta `tests/` masih menunjuk folder firmware sebelumnya dan perlu disesuaikan sebelum dipakai untuk memverifikasi folder ini.

Pemeriksaan numerik model pada komputer tidak membuktikan kesamaan seluruh pemrosesan sinyal Python dan ESP32. Uji akuisisi, fitur, dan galat prediksi pada board serta sensor yang dipakai sebelum menafsirkan hasil perangkat.
