# Uji checkout serentak dan konfigurasi produksi

Pengujian lokal 28 Desember 2026 menggunakan Node 24.22.1 dalam mode produksi, Redis 5.0.14.1 sementara dan perantara HTTP lokal. Setiap putaran dimulai dari inventori kosong dan katalog contoh. Kode unik QRIS aktif. Token dan data pesanan dibuat khusus untuk pengujian. Tidak ada transaksi keuangan atau akses ke toko live.

## Hasil setelah perbaikan

| Pembeli | Stok awal | Checkout berhasil | Ditolak karena habis | Lunas | Dibatalkan | Stok akhir | p95 checkout | Permintaan campuran berhasil | p95 campuran |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 60 | 60 | 40 | 40 | 20 | 20 | 238 ms | 180/180 | 507 ms |
| 200 | 120 | 120 | 80 | 80 | 40 | 40 | 613 ms | 360/360 | 1.301 ms |
| 300 | 180 | 180 | 120 | 120 | 60 | 60 | 1.216 ms | 540/540 | 2.333 ms |
| 300 | 300 | 300 | 0 | 300 | 0 | 0 | 1.515 ms | 900/900 | 5.036 ms |

Setiap baris menunjukkan satu putaran akhir. p95 adalah waktu yang mencakup 95% permintaan HTTP dalam satu gelombang, termasuk penolakan stok yang diharapkan. Jumlah permintaan campuran mencakup satu konfirmasi atau pembatalan per pesanan, pengulangan tindakan yang sama dan satu pembacaan status. Dalam putaran 900 permintaan, puncak waktu respons tercatat 5.371 ms. Putaran sebelumnya juga lulus 900/900 dengan p95 5.028 ms.

Seluruh checkout dalam satu gelombang dikirim tanpa menunggu hasil checkout lain. Putaran dengan 180 stok memakai 300 koneksi baru untuk checkout. Tiga putaran lainnya memakai koneksi yang sudah terbuka. Di putaran terakhir, 600 dari 900 permintaan campuran memakai kembali koneksi. Untuk setiap putaran, tes juga mengulang satu checkout 20 kali, memeriksa keunikan invoice dan nominal, serta mencocokkan referensi, jumlah transisi, revisi inventori, pesanan dan stok akhir langsung di Redis. Tidak ada reservasi tertinggal.

## Masalah yang ditemukan

- Simulasi awal memakai satu alur eksekusi untuk klien dan toko. Pembuatan banyak koneksi dapat menghambat penerimaan permintaan. Pengujian akhir memisahkan server dari pembangkit beban dan membatasi koneksi perantara ke Redis. Hasil awal dan akhir memakai kondisi berbeda.
- Dalam pengujian 900 permintaan setelah pemisahan server, 46 respons gagal di jalur penyimpanan. Perbaikan membatasi akses Redis yang berjalan bersamaan dan menggabungkan konfirmasi identik yang sedang berjalan jika referensi tersedia. Setiap pengiriman tetap memerlukan autentikasi. Pengiriman yang datang kemudian diperiksa lagi oleh Redis.
- Pembacaan status dan pengulangan reservasi semula menulis ulang semua data. Server sekarang menulis hanya saat inisialisasi atau perubahan revisi, termasuk pengembalian stok saat kedaluwarsa.
- Uji batas 899 nominal memverifikasi penolakan sebelum stok dipotong, lalu penggunaan kembali slot setelah pembatalan. Kasus ini diuji dengan mesin lokal dan data contoh Redis secara terpisah dari pengujian HTTP.

## Pemeriksaan mode produksi

Tes HTTP membandingkan header halaman dengan konfigurasi Vercel, memeriksa larangan penyimpanan respons pesanan privat, serta memastikan reservasi, perubahan pengaturan dan konfirmasi QRIS gagal dengan 503 saat penyimpanan tidak tersedia. Respons privat yang diuji tidak memberikan izin baca lintas origin kepada browser. Pemeriksaan konfigurasi dan tes regresi ini tidak menguji infrastruktur Vercel live, firewall, kuota Upstash atau koneksi merchant.

Kapasitas produksi belum diukur. Inventori masih disimpan dalam satu dokumen Redis yang membesar seiring riwayat pesanan, dengan batas 5.000 catatan. Hasil di atas tidak mengukur toko yang mendekati batas itu, beban berjam-jam, atau latensi dari bank ke merchant. Pengukuran berhenti ketika respons API selesai.

## Mengulang pengujian

Atur `INVENTORY_TEST_REDIS_SERVER` ke lokasi executable Redis lokal. Peluncur membuat server sementara di loopback tanpa penyimpanan permanen dan membersihkannya saat selesai.

```sh
node --test tests/production-mode.test.mjs
node tests/run-inventory-redis.mjs --checkout 100 warm
node tests/run-inventory-redis.mjs --checkout 200 warm
node tests/run-inventory-redis.mjs --checkout 300 cold
node tests/run-inventory-redis.mjs --checkout 300 all-paid
```
