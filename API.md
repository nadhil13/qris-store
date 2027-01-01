# API

Handler Node tersedia di `api/`; preview memakai `server.js`. Respons inventori tidak boleh dicache. Lihat `DEPLOYMENT.md` untuk environment, bootstrap katalog, dan batas operasional.

## Inventori transaksional — `/api/inventory`

Di produksi semua operasi membutuhkan Redis REST. Kegagalan penyimpanan memberi 503. Adaptor pengembangan `node server.js` tanpa konfigurasi KV memakai memori sementara.

### GET

- Default atau `action=stock`: snapshot publik `{ok, stock: {revision, products, serverTime}}`. `products` memetakan ID ke stok tersedia; `null` berarti tidak terbatas.
- `action=order&id=…&capability=…`: satu order dengan kapabilitas pelanggan; kapabilitas salah memberi 404. Jangan membagikan URL kapabilitas atau mencatatnya pada analytics.
- `action=list` memerlukan token Bearer admin dan mengembalikan maksimal 200 pesanan terbaru. Simpan `stock.revision` dari respons pertama untuk memulai sinkronisasi.
- `action=list&since=N` memerlukan token yang sama. Server mengembalikan status terakhir hingga 200 pesanan yang berubah setelah revisi N, termasuk pesanan lama yang baru dibayar. Gunakan `nextRevision` sebagai N berikutnya. Jika nilainya lebih kecil dari `stock.revision`, masih ada halaman berikutnya. Jangan mengambil angka revisi dari permintaan stok terpisah. Setelah login ulang, mulai lagi tanpa `since`. Catatan lama tanpa revisi perubahan mulai ikut sinkronisasi saat statusnya berubah.

### POST

JSON dibatasi 64 KB. Klien boleh mengirim `expectedTotal` sebagai pemeriksaan harga sebelum kode unik. Server menghitung ulang total dan mengembalikan `PRICE_CHANGED` bila berbeda.

- `pos` menerima token pemilik atau kasir, `id`, `capability`, `items` dan `expectedTotal`. Server mencatat penjualan tunai lunas dan mengurangi stok sekaligus. POS memakai harga katalog tanpa ongkir, kemasan atau promo online.

- `reserve`: `id`, `capability`, `items`, `customer`, `shippingId`, `voucherCode`, `paymentMethod`. Item berisi `productId`, `variant`, `qty`, `note`; customer berisi `name`, `phone`, `address`. Metode `qris` atau `whatsapp`. ID dan kapabilitas dibuat kriptografis oleh klien dan dipersist sebelum request. Kuantitas integer 1–99, maksimum 100 baris, agregat per produk maksimum 99. Server membaca harga/varian dari katalog, menghitung total dan deadline 10 menit dari Redis TIME, lalu menyimpan hold serta pengurangan stok dalam satu Lua EVAL.
- Retry `reserve` harus memakai ID, kapabilitas, dan input yang sama. Perubahan input pada ID sama memberi 409 `IDEMPOTENCY_CONFLICT`. Jangan membuat ID baru setelah timeout ambigu.
- `cancel_own` menerima `id` dan `capability` dari reservasi pembeli. Kapabilitas yang tidak cocok menghasilkan 404. Server hanya melepas stok untuk pesanan `awaiting_payment` dengan reservasi yang masih berlaku. Pengulangan pada pesanan yang sudah dibatalkan mengembalikan status terakhir tanpa mengubah stok. Jika pembayaran atau kedaluwarsa sudah tercatat, server mengembalikan 409 `INVALID_TRANSITION`. Baca ulang pesanan sebelum menampilkan hasilnya.
- `confirm`: `id`, `reference` opsional; membutuhkan admin.
- `cancel` memerlukan admin, `id` dan catatan `note` opsional. Pembatalan mengembalikan stok sekali, termasuk untuk pesanan selesai. Pembatalan pesanan kedaluwarsa tidak mengembalikan stok lagi.
- `advance`: `id`, `expectedStatus` (`paid`, `processing`, atau `ready`); membutuhkan admin. Urutan berikutnya adalah processing, ready, completed.
- `adjust`: `productId`, `stock` (integer nonnegatif atau null), `expectedRevision`; membutuhkan admin. Mengubah stok *tersedia*, bukan total termasuk hold. Konflik revisi memberi 409; refresh dan minta keputusan admin lagi, jangan retry mutasi otomatis. Perubahan mode terbatas/tidak terbatas ditolak selama ada order aktif terkait.

Admin memakai `Authorization: Bearer <INVENTORY_ADMIN_TOKEN>`. Token disimpan di memori halaman. Token salah memberi 401 dan konfigurasi kosong memberi 503. Respons berhasil menyertakan `ok: true`, snapshot `stock`, dan `order` atau `orders` sesuai operasi. Respons kesalahan menyertakan `ok: false` dan `code`.

Saat kode unik QRIS diaktifkan, server memilih tambahan Rp101 hingga Rp999 yang menghasilkan total berbeda dari reservasi aktif. Jika seluruh nominal yang mungkin sudah terpakai, respons 409 `UNIQUE_CODE_EXHAUSTED` membatalkan pembuatan reservasi baru tanpa mengurangi stok.

Browser admin dan toko menggunakan origin yang sama dengan API. Endpoint pesanan privat, perubahan pengaturan dan webhook tidak memberikan izin baca lintas origin untuk browser. GET pengaturan publik tetap tersedia lintas origin. Permintaan webhook langsung dari server atau aplikasi Android tetap memakai header autentikasi.

## Notifikasi pembayaran QRIS di `/api/qris-webhook`

GET publik mengembalikan status konfigurasi. Dengan token admin, GET juga menyertakan hingga 10 kejadian terbaru. `at` adalah waktu masuk ke handler dalam milidetik Unix. `durationMs` mengukur waktu hingga keputusan server, sebelum penyimpanan log. Log lama bisa tidak memiliki durasi.

Jika pembacaan log gagal, GET admin mengembalikan 503 `WEBHOOK_LOG_UNAVAILABLE`. Daftar kosong berarti tidak ada kejadian tersimpan. Status konfigurasi hanya menunjukkan bahwa kunci terpasang.

POST memerlukan header `X-Webhook-Secret` atau Bearer dengan nilai `QRIS_WEBHOOK_SECRET` dan isi maksimal 16 KiB. Contoh JSON untuk simulasi lokal dengan data fiktif

```json
{"amount":68300,"status":"paid","orderId":"inv_contoh","reference":"contoh-transaksi-01"}
```

- Nominal rupiah bulat positif wajib ada, termasuk saat mengirim `orderId` atau `invoice`. Semua pengenal yang dikirim harus cocok. Jika status dikirim, gunakan status sukses seperti `paid`. Teks notifikasi masuk seperti `Pembayaran QRIS diterima Rp68.300` juga didukung.
- Jika memakai beberapa kolom nominal, isikan jumlah yang sama pada semuanya. Kirim ID pesanan, invoice, dan referensi sebagai teks yang tidak kosong atau hilangkan kolom yang tidak digunakan. Batas panjangnya masing-masing 80, 64, dan 120 karakter. Server menolak pengenal yang bertentangan dengan 400 `INVALID_REQUEST`.
- Kirim `reference` unik dari sumber transaksi dan gunakan nilai yang sama setiap kali mengulang pengiriman. Pengulangan dengan referensi dan data yang cocok mengembalikan pesanan lama, termasuk setelah status maju. Referensi yang bertentangan menghasilkan 409.
- Tanpa ID dan invoice, server mencocokkan nominal dengan satu reservasi QRIS aktif. Tidak ada kecocokan menghasilkan 404. Beberapa kecocokan menghasilkan 409 `AMBIGUOUS_AMOUNT`. Nominal atau status yang tidak dapat dipastikan menghasilkan 400 `AMOUNT_NOT_FOUND`.
- Jika pembeli membatalkan QRIS, alokasi kode unik menghindari nominal tersebut sampai batas waktu awal. Selama periode itu, notifikasi yang hanya berisi nominal yang sama dengan pesanan aktif lain juga menghasilkan 409 `AMBIGUOUS_AMOUNT`. Cocokkan transaksi di GoPay Merchant sebelum mengonfirmasi manual. Pembatalan tidak mencabut salinan QRIS yang sudah disimpan dan tidak mengembalikan dana.
- Tanpa referensi, notifikasi berulang atau terlambat dapat tertukar dengan pesanan baru bernominal sama. Kode unik membantu membedakan pesanan aktif. Cocokkan transaksi yang meragukan dengan catatan merchant sebelum melakukan konfirmasi manual.

## Settings — `/api/settings`

GET publik membaca settings dan katalog kanonis. POST menggabungkan versi settings (`updatedAt`) dan katalog (`catalogUpdatedAt`, `products`) secara terpisah melalui Lua. Di produksi POST memerlukan Bearer admin token. Publish katalog tidak mengubah counter inventori yang sudah diinisialisasi. Tanpa KV, produksi memberi 503; mode memori hanya untuk pengembangan endpoint legacy ini.

## Legacy orders — `/api/orders`

Di produksi GET memerlukan admin; POST selalu ditolak 409 `LEGACY_ORDER_WRITES_DISABLED`. Jalur ini tidak mengubah inventori. Order lama memerlukan rekonsiliasi migrasi dan tidak otomatis menjadi hold.

## Pembayaran dan riwayat

- `POST /api/events` membuka SSE. Pembeli mengirim JSON berisi `id` dan `capability`. Pemilik atau kasir mengirim `{"admin":true}` dengan Bearer token. Pesan `ready` dan `changed` memicu pembacaan ulang inventori. Server tidak mengirim rincian pembeli melalui kanal ini.
- `GET /api/history?monitor=1&page=1&limit=20` memerlukan token pemilik. Pencarian `q` mencocokkan bagian nomor invoice. Filter `status`, `from` dan `to` menggunakan status pesanan dan tanggal pembuatan inklusif dalam format YYYY-MM-DD WIB. Batas halaman 100. Hasil mencakup `orders`, `total`, `archived` dan `revision`. Mode monitor menambahkan waktu QR, tanda terima admin, antrean pemeriksaan dan status konfigurasi.
- `POST /api/history` menerima aksi `display` dari pembeli dengan ID dan kapabilitas pesanan. Pemilik dapat mengirim `seen` dengan ID atau `resolve` dengan `key` dan `note` hingga 300 karakter. Waktu pertama yang tercatat dipertahankan.
- `POST /api/gateway` dengan `action=start`, `id` dan `capability` mengembalikan tautan Midtrans untuk reservasi yang masih berlaku. Endpoint yang sama menerima notifikasi Midtrans. Server memeriksa tanda tangan dan mengambil status langsung dari penyedia. Hanya settlement atau capture yang diterima dengan nominal, mata uang, invoice dan referensi sesuai yang dapat melunasi pesanan. Lihat [panduan aktivasi](DEPLOYMENT.md#midtrans-snap).
- `POST /api/qris-webhook` juga menerima waktu merchant opsional `merchantAt` dalam milidetik Unix. Kirim referensi dan invoice untuk menghindari ambiguitas. Nominal yang tidak cocok dan status terlambat masuk antrean pemeriksaan. Pesanan Midtrans dikecualikan dari pencocokan nominal otomatis dan konfirmasi manual.

## Operasional toko

- `GET /api/operations` memerlukan token pemilik atau kasir. Kasir hanya menerima peran dan nama sendiri. Pemilik juga menerima pengaturan modal dan biaya, akun kasir, ambang stok dan hingga 500 aktivitas terbaru. `POST` khusus pemilik menerima aksi `create_cashier`, `revoke_cashier`, `cost`, `expense` atau `threshold`.
- Kasir dapat memakai `list`, `pos`, `confirm` dan `advance` pada inventori. Hak pembatalan oleh staf dan pengubahan stok hanya untuk pemilik.
- `GET /api/offers` memuat promo dan wilayah layanan. `?admin=1` menambahkan kuota terpakai dan promo nonaktif. Perubahan lewat `POST` memerlukan token pemilik dengan revisi terbaru.
- `POST /api/cart-sync` menerima aksi `create`, `read`, `save`. Pembuatan menghasilkan kunci akses sekali tampil. Pembacaan dan perubahan memakai kunci sebagai Bearer token. Kirim `revision` dan `lines` saat menyimpan. Konflik versi menghasilkan 409. Data dibatasi 60 baris dan hanya memuat ID produk, varian dan jumlah.

Batasi trafik publik pada edge. Token pemilik dipakai bersama oleh pengelola yang memegang token tersebut. Untuk membedakan aktivitas kasir, berikan akun masing-masing melalui **Laporan & kasir → Akun & aktivitas**.
