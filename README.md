<div align="center">

<img src="docs/images/cover.webp" alt="Atelier Nusantara, demo toko online dengan stok yang ditahan dan QRIS dinamis" width="100%">

# Atelier Nusantara

Demo toko online: stok ditahan saat checkout, dan nominal QRIS terisi otomatis.

<img src="https://img.shields.io/badge/JavaScript-F7DF1E?style=flat-square&logo=javascript&logoColor=black" alt="JavaScript">
<img src="https://img.shields.io/badge/Node.js-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js">
<a href="https://github.com/nadhil13/qris-store/actions/workflows/ci.yml"><img src="https://github.com/nadhil13/qris-store/actions/workflows/ci.yml/badge.svg" alt="Status CI"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2EA44F?style=flat-square" alt="License: MIT"></a>

<a href="https://qris-store.vercel.app/"><b>Demo</b></a> &nbsp;·&nbsp; <a href="#yang-tersedia">Fitur</a> &nbsp;·&nbsp; <a href="ARCHITECTURE.md">Arsitektur</a> &nbsp;·&nbsp; <a href="API.md">API</a> &nbsp;·&nbsp; <a href="DEPLOYMENT.md">Deployment</a>

</div>

Atelier Nusantara adalah toko daring untuk makanan, minuman, kriya, fashion, gadget, dan produk digital. Halaman toko memakai JavaScript di browser. API Node menangani reservasi stok, pesanan, pengaturan toko dan konfirmasi pembayaran.

## Yang tersedia

- Katalog multi-kategori dengan pencarian, filter, sorting, quick view, dan varian produk.
- Keranjang belanja, checkout, ringkasan pesanan, struk, dan pelacak status pesanan.
- QRIS dengan parser EMVCo dan generator payload nominal.
- Panel admin full-viewport untuk pesanan, katalog, stok, storefront, pembayaran, dan tools.
- Edit produk, tambah produk, hapus produk, serta kontrol status tersedia atau habis.
- Sinkronisasi perubahan antar-tab memakai `BroadcastChannel` dengan fallback event `storage`.
- GSAP dan ScrollTrigger untuk motion yang terarah, dengan fallback reduced motion.
- PWA manifest dan service worker untuk cache aset lokal.

## Menjalankan secara lokal

Jalankan perintah ini dari folder proyek dengan Node.js. Tanpa KV, server pengembangan menyimpan inventori di memori sampai proses berhenti.

```cmd
node scripts/build-assets.mjs
node server.js
```

Buka [toko lokal](http://localhost:3000/). Sesuaikan port bila `PORT` telah diatur.

Jangan membuka `index.html` langsung dengan `file://`, karena module JavaScript, service worker, dan beberapa fitur browser membutuhkan HTTP server.

## Verifikasi lokal

Jalankan pemeriksaan dasar setelah membangun aset.

```cmd
node --check scripts\app.js
node --check scripts\qris.js
node tests\run-tests.mjs
```

## Membuka admin

Atur `INVENTORY_ADMIN_TOKEN` di lingkungan server sebelum menjalankannya. Buka [panel admin lokal](http://localhost:3000/?admin=1) dan masukkan token tersebut. Lihat [panduan deployment](DEPLOYMENT.md) untuk konfigurasi server dan KV.

## QRIS dan pembayaran

Browser menggunakan data pesanan yang diterbitkan server untuk menjalankan langkah berikut.

1. Membaca payload QRIS EMVCo yang valid.
2. Mengubah QRIS statis menjadi payload dengan nominal dinamis.
3. Menghasilkan ulang CRC16 dan merender QR code.
4. Menampilkan alur pembayaran dan konfirmasi pesanan.

Admin dapat mengonfirmasi pembayaran secara manual. Untuk penerusan notifikasi merchant, lihat [API webhook QRIS](API.md). Toko mencatat waktu masuk dan durasi proses di panel Pembayaran.

Pembayaran resmi opsional memakai Midtrans Snap. Lihat [konfigurasi gateway, Telegram dan cadangan Redis](DEPLOYMENT.md#midtrans-snap). Panel **Riwayat pembayaran** memuat pencarian invoice, waktu tiap tahap dan rekonsiliasi. **Laporan & kasir** memuat omzet, produk terlaris, modal, pengeluaran, stok, akun, aktivitas dan transaksi POS. Isi modal setiap produk agar keuntungan bersih dapat dihitung.

Di atas katalog, pembeli dapat menyimpan favorit, melihat 20 pesanan terbaru di browser yang sama, membeli ulang dan mengunduh faktur PDF transaksi lunas. Checkout tetap bisa dilakukan tanpa login. Untuk berbagi keranjang, pilih **Akun keranjang**, buat kunci di perangkat pertama dan masukkan di perangkat kedua. Hanya produk, varian dan jumlah yang disinkronkan. Simpan kunci secara pribadi. Data keranjang server kedaluwarsa 30 hari sesudah pembaruan terakhir.

## Melanjutkan dan melacak pesanan

Simpan kode pesanan di layar QRIS. Bila tab tertutup, buka kembali toko di browser yang sama dan pilih **Lanjutkan pembayaran**. Keranjang juga menyediakan tombol ini. Waktu pembayaran tetap mengikuti batas awal 10 menit. Jika ada beberapa pesanan, buka **Lacak pesanan** dan pilih kode yang sesuai. Kode dapat dipakai saat menghubungi toko. Akses pelacak memerlukan data reservasi yang tersimpan di browser.

Untuk pesanan yang belum dibayar, pilih **Batalkan pesanan** lalu **Ya, batalkan**. Tunggu status **Dibatalkan** dan jangan gunakan QR lama. Jika saldo sudah terpotong, tunggu konfirmasi toko dan hindari membayar lagi. Dari struk, buka **Lacak pesanan** untuk mengikuti pembaruan dari toko sampai selesai.

## Batas realtime

Tab dalam satu browser menerima sinyal perubahan melalui `BroadcastChannel` atau event `storage`. Antarperangkat, layar pembayaran, pelacak dan dasbor menerima sinyal SSE dan mengambil status terbaru dari server. Pemeriksaan berkala tetap berjalan sebagai cadangan. Menghapus data browser dapat menghilangkan akses pembeli ke pelacak pesanan.

## Disclaimer demo dan QRIS

Katalog dan QRIS bawaan digunakan untuk demonstrasi. Status pesanan dan notifikasi Android tidak membuktikan settlement dari bank. Sebelum digunakan secara komersial, uji integrasi dengan penyedia dan cocokkan transaksi terhadap catatan merchant.

## Roadmap

- [x] Storefront multi-kategori dan checkout browser.
- [x] Workspace admin full-viewport.
- [x] Sinkronisasi antar-tab pada satu perangkat.
- [x] Parser dan generator payload QRIS EMVCo.
- [x] Autentikasi admin berbasis server.
- [x] Database katalog dan pesanan lintas perangkat dengan Redis.
- [x] Verifikasi Midtrans, pemantauan pembayaran dan antrean rekonsiliasi.
- [x] SSE, riwayat invoice dan pengarsipan otomatis.
- [x] Favorit, pembelian ulang, keranjang lintas perangkat dan faktur PDF.
- [x] Promo, zona pengiriman, laporan toko dan POS dengan akun kasir.
- [ ] Upload aset QRIS dengan validasi server.
- [x] Test suite otomatis dependency-free.
- [ ] Deployment pipeline.

Roadmap tidak menjanjikan tanggal rilis. Prioritas dapat berubah mengikuti kebutuhan implementasi.

## Struktur proyek

```text
index.html                 Halaman storefront dan shell admin
styles/main.css            Design system dan responsive layout
scripts/app.js             State, katalog, checkout, admin, dan realtime browser
scripts/qris.js            Parser dan generator QRIS EMVCo
scripts/vendor/            GSAP, ScrollTrigger, QR decoder, dan QR renderer
sw.js                      Service worker cache
manifest.json              Konfigurasi PWA
DESIGN.md                  Arah visual dan motion
qris/                      Aset QRIS lokal
```

## Dokumentasi

- [Architecture](ARCHITECTURE.md)
- [Deployment](DEPLOYMENT.md)
- [Demo runbook](DEMO.md)
- [Data model](DATA-MODEL.md)
- [Accessibility](ACCESSIBILITY.md)
- [Performance](PERFORMANCE.md)
- [Privacy](PRIVACY.md)
- [Terms of use](TERMS.md)
- [Support](SUPPORT.md)
- [Backend migration](MIGRATION.md)
- [Future API direction](API.md)
- [Security roadmap](SECURITY-ROADMAP.md)
- [Third-party notices](THIRD-PARTY-NOTICES.md)

## Arah desain

Atelier Nusantara memakai pendekatan **Editorial Commerce**: warna parchment, matcha, dan terracotta; tipografi display yang hangat; serta motion yang membantu orientasi tanpa mengambil alih konten. Detail keputusan visual tersedia di [DESIGN.md](DESIGN.md).

## Lisensi

Kode milik proyek ini dirilis di bawah [MIT License](LICENSE). Library pihak ketiga mengikuti lisensinya masing-masing. Lihat [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Panduan proyek

- Baca [CONTRIBUTING.md](CONTRIBUTING.md) sebelum membuka pull request.
- Baca [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) untuk standar interaksi.
- Gunakan [SECURITY.md](SECURITY.md) untuk melaporkan celah keamanan secara privat.
- Lihat [CHANGELOG.md](CHANGELOG.md) untuk perubahan yang sudah dicatat.
- Gunakan [template pull request](.github/PULL_REQUEST_TEMPLATE.md) dan template issue agar laporan dapat direproduksi.

## Kontak dan kontribusi

Perubahan yang memperbaiki aksesibilitas, ketahanan state, dokumentasi, dan pemisahan yang jelas antara demo frontend dan layanan produksi sangat diterima. Untuk perubahan besar, jelaskan masalah yang diselesaikan dan dampaknya pada alur storefront sebelum membuka pull request.

Pembuat: **Muhammad Nadhil Arsy Al-Wafi** &nbsp;·&nbsp; [Portfolio](https://nadhil-portfolio-five.vercel.app/) &nbsp;·&nbsp; [LinkedIn](https://www.linkedin.com/in/muhammadnadhilarsy/) &nbsp;·&nbsp; [nadhilarsy@gmail.com](mailto:nadhilarsy@gmail.com)
