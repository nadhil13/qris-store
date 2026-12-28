# Architecture

## Scope

Browser memuat halaman toko, stylesheet, modul JavaScript, pustaka lokal dan service worker. `server.js` melayani pengembangan lokal. Handler Node di `api/` menggunakan Redis REST untuk data produksi.

## Runtime flow

1. Browser membuka `index.html` melalui HTTP.
2. `scripts/app.js` memuat katalog default, membaca state browser, lalu merender storefront.
3. Pengguna menambah produk ke keranjang dan mengisi data checkout.
4. Server menghitung nominal dan menahan stok. `scripts/qris.js` membuat QR dari snapshot pesanan.
5. Konfirmasi admin atau notifikasi yang cocok di `api/qris-webhook.js` memperbarui status pesanan di inventori.
6. Layar pembayaran memeriksa API dan membuka struk saat menerima status lunas atau tahap pemenuhan berikutnya. Tab lain menerima sinyal melalui `BroadcastChannel` atau event `storage`.

## Boundaries

- `index.html` berisi markup storefront, modal checkout, dan shell admin.
- `styles/main.css` berisi token visual, responsive layout, focus state, dan motion fallback.
- `scripts/app.js` mengelola state, katalog, keranjang, checkout, admin, dan sinkronisasi browser.
- `scripts/qris.js` mengelola parsing, konversi, CRC16, dan rendering QRIS.
- `sw.js` mengelola cache aset statis. Cache bukan database.
- `scripts/vendor/` berisi library yang dibundel dan memiliki notice terpisah.

## State and persistence

Server menentukan harga, stok, tenggat dan status pesanan. Keranjang, kapabilitas reservasi, pesanan pembeli, dan salinan pengaturan tersimpan di browser. Token dan daftar pesanan admin berada di memori halaman. Tanpa KV, adaptor pengembangan memakai penyimpanan sementara. Lihat [API](API.md) untuk kontrak dan [deployment](DEPLOYMENT.md) untuk batas operasional.

## Realtime browser

Channel `atelier-nusantara-admin` mengirim domain `orders`, `products`, atau `store`. Pesan hanya menjadi sinyal untuk membaca ulang state dari storage. BroadcastChannel tidak mengirimkan data lintas perangkat dan tidak menggantikan database.

## QRIS boundary

Browser dapat memvalidasi payload EMVCo yang tersedia, mengganti mode statis ke dinamis, mengisi nominal, dan menghitung CRC16. Proses tersebut hanya menghasilkan payload. Provider pembayaran atau backend merchant tetap diperlukan untuk settlement dan verifikasi transaksi.
