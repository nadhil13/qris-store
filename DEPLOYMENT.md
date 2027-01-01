# Deployment Guide

Storefront memakai aset statis dan handler Node di `api/`. Hosting statis saja tidak mendukung checkout atau admin inventori. Gunakan hosting dengan handler tersebut, misalnya Vercel, atau adaptor server yang setara. Preview lokal memakai `node server.js`, bukan server file Python.

## Environment server

Konfigurasikan secara privat di dashboard hosting:

- `KV_REST_API_URL` dan `KV_REST_API_TOKEN`, atau `UPSTASH_REDIS_REST_URL` dan `UPSTASH_REDIS_REST_TOKEN`.
- `INVENTORY_ADMIN_TOKEN`: secret acak kuat untuk akses admin. Jangan taruh dalam HTML, JavaScript publik, Git, atau chat.
- `NODE_ENV=production` untuk server produksi selain Vercel. `VERCEL_ENV=production` juga mengaktifkan pengamanan produksi.

Produksi tanpa KV menolak request settings/orders dengan 503, tidak memakai memori proses. Server pengembangan lokal tanpa KV memakai memori sementara. Data hilang saat proses berhenti. Token dimasukkan pada form admin dan hanya disimpan dalam memori halaman; reload memerlukan login ulang. Semua akses publik harus memakai HTTPS.

## Bootstrap dan migrasi

1. Cadangkan `atelier_settings` dan order lama sebelum rollout. Jangan menghapus `atelier_inventory_v1` untuk mengubah stok.
2. Sebelum login admin pertama, publikasikan katalog tepercaya ke `POST /api/settings` melalui klien HTTP privat dengan Bearer admin token. Payload katalog mengikuti `products` dan `catalogUpdatedAt` pada kontrak settings; lihat `api/settings.js`. Katalog browser tidak otomatis menjadi sumber tepercaya. Tanpa katalog server, inventori menolak operasi dengan `CATALOG_UNAVAILABLE`.
3. Pada akses inventori pertama, stok awal diambil sekali dari katalog server. Rekonsiliasikan pembelian/order lama terlebih dahulu: order legacy tidak otomatis diimpor sebagai reservasi atau dikurangi dari stok.
4. Masuk admin dan periksa stok. Setelah inisialisasi, perubahan katalog tidak mengatur ulang stok. Gunakan kontrol stok admin yang melakukan `adjust` dengan revisi snapshot. Produk baru harus diinisialisasi melalui operasi ini; stok yang belum diinisialisasi tidak dapat dibeli.
5. Uji dua checkout bersamaan dengan stok terbatas pada deployment staging, expiry, pembatalan, dan konfirmasi admin. Jangan memakai data pelanggan nyata untuk smoke test.

Setiap lingkungan yang memakai KV, termasuk development dan preview, menolak penulisan `/api/orders` legacy dengan 409. Pembacaan legacy dan perubahan settings memerlukan token admin. Mode development tanpa KV tetap dapat memakai memori untuk demo legacy; jangan hubungkan preview ke database produksi. Order inventori memakai endpoint terpisah. Pertahankan cadangan dan proses operasional untuk pesanan lama selama migrasi.

Serializer baru mencegah kerusakan state oleh nama ID, tetapi tidak memperbaiki record yang sudah rusak. Jika instalasi lama mengembalikan `INVENTORY_STATE_INVALID`, hentikan checkout, cadangkan kedua key, lalu rekonsiliasikan stok, hold, dan pesanan dari sumber tepercaya sebelum pemulihan terkontrol. Jangan menghapus key inventori atau menginisialisasi ulang stok secara membabi buta.

Pesanan baru menyimpan snapshot payload QRIS server. Perubahan QRIS merchant tidak mengubah instruksi pembayaran pesanan tersebut. Pesanan lama dengan snapshot kosong tidak diisi otomatis menggunakan QRIS terbaru; pelanggan mendapat pesan untuk menghubungi toko agar instruksi direkonsiliasi.

## Reservasi dan pembayaran

Checkout QRIS maupun WhatsApp menahan stok selama 10 menit berdasarkan waktu Redis. Harga, varian, ongkir, voucher, dan total dihitung server. Tarif standar berasal dari `api/inventory.js`. Atur tarif per wilayah, banner, voucher dan flash sale melalui **Storefront → Promo, voucher, dan tarif pengiriman**. Nama wilayah atau kode pos terpanjang yang cocok menentukan tarif. Kuota berlaku per kode voucher atau waktu mulai flash sale. Pembatalan atau kedaluwarsa mengembalikan kuota.

Konfirmasi pembayaran oleh admin mengonsumsi reservasi tanpa pengurangan kedua. Pembatalan mengembalikan stok satu kali. Hold kedaluwarsa dikembalikan saat akses inventori berikutnya, maksimum 128 per panggilan; backlog dapat memberi 503 `RECLAIM_REQUIRED` dan perlu request ulang. Tidak ada janji pengembalian tepat pada detik expiry tanpa trafik.

Untuk penerusan notifikasi merchant, pasang `QRIS_WEBHOOK_SECRET` terpisah dari token admin di server dan pengirim. Ikuti [kontrak webhook](API.md) dan uji pengiriman ulang di lingkungan uji. Tanpa pengaturan ini, admin dapat mengonfirmasi setelah memeriksa mutasi merchant. Penerusan notifikasi Android tidak memverifikasi settlement langsung ke penyedia.

### Midtrans Snap

1. Gunakan basis data staging terpisah. Pasang `MIDTRANS_ENABLED=true`, `MIDTRANS_SERVER_KEY` dari akun sandbox dan `MIDTRANS_PRODUCTION=false` di server. Jangan menaruh Server Key di berkas publik.
2. Atur Payment Notification URL di akun Midtrans ke `https://domain-toko-anda/api/gateway`. Ganti domain dengan alamat HTTPS toko. Pesanan QRIS baru membuka [halaman pembayaran Snap](https://docs.midtrans.com/reference/backend-integration) dengan nilai pesanan dari server. Pesanan lama tetap memakai cara bayar awal.
3. Uji pembayaran di staging. Pastikan notifikasi bertanda tangan valid dan [status transaksi](https://docs.midtrans.com/reference/get-transaction-status) cocok sebelum pesanan berubah menjadi lunas. Uji pula notifikasi ulang dan transaksi yang melewati reservasi. Baca [panduan notifikasi Midtrans](https://docs.midtrans.com/docs/https-notification-webhooks). Pesanan Midtrans tidak dapat ditandai lunas secara manual.
4. Setelah pengujian sandbox, gunakan Server Key dan URL notifikasi produksi serta `MIDTRANS_PRODUCTION=true` hanya pada deployment produksi. Pastikan semua transaksi sandbox sudah dipisahkan. Pembatalan lokal tidak membatalkan tautan yang telanjur dibuka di penyedia dan tidak memicu pengembalian dana. Periksa antrean rekonsiliasi jika dana tiba sesudah pembatalan.

### Notifikasi dan pemantauan

Untuk mengirim notifikasi pesanan baru dan pembayaran melalui [Telegram Bot API](https://core.telegram.org/bots/api#sendmessage), pasang `TELEGRAM_BOT_TOKEN` dan `TELEGRAM_CHAT_ID` milik toko di server. Pesan memuat invoice, status dan total. Pengiriman bersifat upaya terbaik, sekali per status. Jika tidak dipakai, kosongkan keduanya.

Server menggunakan [Upstash Redis REST Pub/Sub](https://upstash.com/docs/redis/features/restapi) untuk SSE lintas instans. Izinkan respons streaming tanpa buffering pada `/api/events`. Koneksi berlangsung hingga 24 detik lalu tersambung lagi. Saat streaming gagal, aplikasi memakai pengecekan berkala dan menyegarkan data ketika tab kembali aktif. Server lokal menggunakan event proses yang sama.

Buka **Riwayat pembayaran** untuk mencari invoice, menyaring tanggal WIB, membuka waktu tiap tahap dan meninjau ketidaksesuaian. Total waktu dihitung dari jam merchant hingga server menerima tanda notifikasi dari layar pemilik yang aktif. Penerus notifikasi merchant dapat mengirim `merchantAt` berupa milidetik Unix. Midtrans menggunakan `settlement_time` jika tersedia. QR di halaman penyedia berada di luar pengamatan toko. Jam yang tidak tersedia tidak diisi dengan perkiraan.

Untuk nominal berbeda atau pembayaran terlambat, cocokkan invoice, referensi dan mutasi langsung di penyedia. Tombol **Catat hasil pemeriksaan** menutup kasus dan mencatat aktivitas tanpa menandai pembayaran lunas atau mengembalikan dana.

### Arsip dan pemulihan

Saat ada sedikitnya 400 catatan aktif, setiap reservasi baru bisa memindahkan hingga 100 pesanan selesai, batal atau kedaluwarsa yang sudah melewati jendela pembayaran dan berusia lebih dari 30 hari sejak perubahan terakhir. Saat mencapai 4.500 catatan, pesanan terminal yang melewati jendela pembayaran dapat segera dipindahkan. Limit pengaman 5.000 tetap berlaku jika seluruh catatan belum bisa diarsipkan.

Redis menyimpan arsip di `atelier_inventory_v1:archive` dengan indeks `:index` dan `:refs` di bawah kunci arsip. Riwayat dan laporan meliputi arsip. Ringkasan dan CSV cepat tetap memakai data sesi yang dimulai dengan 200 pesanan terbaru.

Saat inventori berisi pesanan dan pertama kali berubah pada hari UTC tersebut, server menyalin inventori aktif, pengaturan dan promo ke hash `atelier_inventory_v1:daily:<nomor-hari-Unix>` dengan masa simpan tujuh hari. Hari tanpa perubahan tidak membuat salinan. Cadangan ini berada di Redis yang sama. Aktifkan pula snapshot terpisah untuk seluruh basis data agar arsip, akun, antrean dan log dapat dipulihkan jika Redis hilang.

Uji pemulihan di Redis terisolasi. Muat snapshot lengkap, lalu bandingkan bidang `inventory`, `settings` dan `offers` dengan kunci aktif `atelier_inventory_v1`, `atelier_settings` dan `atelier_inventory_v1:offers`. Periksa urutan invoice, stok, reservasi, kuota, arsip dan setiap pembayaran sesudah waktu snapshot sebelum memindahkan trafik. Batasi akses cadangan karena berisi data pelanggan.

## Verifikasi

Lihat [hasil uji beban dan konfigurasi produksi](tests/checkout-load-results.md) untuk mengulang simulasi pembelian serentak dan memeriksa status akhir stok.

Setiap proses Node membatasi jalur inventori dan webhook ke 32 permintaan Redis REST aktif dan 1.024 permintaan yang menunggu. Anggaran tiap perintah adalah tujuh detik termasuk waktu antre dengan maksimum empat detik untuk akses jaringan. Batas ini berlaku per proses. Beberapa instans tetap memakai kuota Redis bersama. Saat kapasitas habis, operasi inventori dapat mengembalikan 503. Untuk mengulang reservasi, pertahankan ID, kapabilitas dan data awal. Untuk webhook, kirim ulang referensi transaksi yang sama.

`tests/run-inventory-redis.mjs` menjalankan Redis lokal terisolasi dan bridge REST loopback, tanpa persistence. Atur `INVENTORY_TEST_REDIS_SERVER` ke executable Redis tepercaya jika tidak memakai lokasi default sementara Windows. Alternatifnya, jalankan tes API dengan `INVENTORY_TEST_REDIS_URL` dan `INVENTORY_TEST_REDIS_TOKEN` pada Redis REST khusus tes. Kunci pengujian memakai namespace acak dan dibersihkan; jangan gunakan database produksi.

Lua telah diuji pada Redis nyata versi 5.0.14.1: konkurensi, retry idempoten, expiry, transisi, CAS, total kanonis, dan array kosong. Ini bukan verifikasi koneksi Upstash atau deployment pengguna. Ulangi tes pada staging dengan runtime/layanan target dan periksa backup, batas request, serta latensi.

## Cache dan rollout

Server Node hanya menyajikan entry storefront/PWA dan aset dalam direktori publik yang diizinkan; source backend, Git, dokumen internal, dan tes tidak tersedia lewat HTTP. Request API pada adaptor Node dibatasi 64 KiB sebelum parsing JSON. Pastikan reverse proxy/hosting juga menerapkan batas body dan trafik yang sesuai.

Daftar pesanan admin disimpan dalam memori halaman dan dibersihkan saat logout. Penyimpanan pembeli dipisahkan berdasarkan ID milik pembeli atau kapabilitas reservasi. Migrasi browser membuang salinan pesanan lain yang tersisa dari dashboard lama; ini bukan penghapusan data pada backend.

Naikkan `CACHE_NAME` pada `sw.js` saat aset berubah. Modul inventori/auth ikut precache, tetapi seluruh `/api/` selalu melewati cache. Offline hanya mendukung tampilan aset; checkout baru tidak dapat berhasil tanpa server. Uji reload pertama dan setelah service worker aktif.

Repository tidak mengatur secret, domain, provider settlement, atau deployment publik secara otomatis.
