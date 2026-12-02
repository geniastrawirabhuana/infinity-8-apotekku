# INFINITY 8 — Invitation Manager

Invitation Manager adalah utilitas operasional panitia yang terpisah dari website undangan publik. Utilitas berjalan di komputer operator pada `127.0.0.1` dan tidak tersedia melalui Railway atau server publik.

## Menjalankan secara lokal

Gunakan Node.js 20 atau lebih baru. Dari PowerShell di folder proyek:

```powershell
$env:PUBLIC_BASE_URL = 'https://DOMAIN-PUBLIK-UNDANGAN'
npm.cmd run invitation-manager
```

Buka alamat `http://127.0.0.1:4178/` yang ditampilkan server. Jangan mengubah perintah website publik (`npm start`) untuk menjalankan utilitas ini. Server manager hanya bind ke `127.0.0.1`.

Nilai `INVITATION_TOKEN_SECRET` harus tersedia pada proses lokal melalui mekanisme secret yang disetujui panitia. Jangan menaruhnya di source code, `.env.example`, GitHub, spreadsheet, atau command yang tersimpan di shell history. Jika secret lama belum dipulihkan atau secret produksi belum diputuskan, jangan mengisi secret baru: form nama dan CSV tetap bisa digunakan, sementara `Generate Token` tetap nonaktif. Konfigurasi URL publik harus berupa origin HTTPS undangan yang benar.

**Penting:** secret yang dipakai manager harus sama dengan secret yang dipakai backend website publik. Kunci yang hanya valid formatnya belum tentu kunci yang benar. Mengganti kunci membuat seluruh token lama tidak valid.

## Menambahkan nama

- Tambahkan satu penerima pada form utama atau buka **Tambah banyak nama sekaligus** dan masukkan satu nama per baris.
- Sistem membuat ID kosong terkecil berurutan, `G001` sampai `G150`.
- Nama wajib diisi, maksimal 80 karakter Unicode, dan karakter kontrol ditolak. Nama duplikat diperbolehkan; ID duplikat ditolak.
- Nama dipangkas di ujung dan dinormalisasi ke Unicode NFC, sama seperti token. Pratinjau menampilkan nama input dan nama yang akan digunakan. Perubahan normalisasi memerlukan konfirmasi.
- Daftar dan token hanya berada di memori halaman. Refresh atau menutup tab menghapusnya. Ekspor hasil sebelum sesi selesai.

## Impor CSV opsional

Excel bukan input langsung. Ekspor lembar kerja sebagai **CSV UTF-8** terlebih dahulu, kemudian pilih file dari panel manager. Format yang diterima:

```csv
guestId,guestName
G001,PT Sejahtera Abadi
G002,"CV Maju, Bersama"
```

Atau satu kolom nama (dengan atau tanpa header `guestName`/`Nama Perusahaan`):

```csv
Nama Perusahaan
PT Sejahtera Abadi
CV Maju Bersama
```

Untuk format dua kolom, ID yang diberikan dipertahankan dan harus unik. Untuk format satu kolom, ID dibuat otomatis. Baris kosong diabaikan. Koma, tanda kutip CSV, BOM UTF-8, dan Unicode didukung. Setiap impor memiliki pratinjau; normalisasi nama harus ditinjau sebelum penambahan. Batas 150 berlaku untuk gabungan semua data pada sesi.

## Membuat, menyalin, dan mengekspor URL

1. Setelah konfigurasi secret dan URL publik tersedia, pilih **Generate Token**. Secret tidak pernah dikirim ke browser; server lokal menggunakan AES-256-GCM dan mengembalikan URL personal ke halaman manager.
2. Gunakan **Salin URL** pada baris penerima yang sesuai. Ekspor CSV tersedia dengan kolom `guestId,guestName,invitationUrl,status`.
3. File hasil ekspor memuat nama dan token personal: simpan dan bagikan hanya melalui kanal panitia yang disetujui. CSV di-escape dan nilai yang diawali karakter formula Excel diberi awalan teks untuk mengurangi formula injection.

Pembuatan token tidak menyimpan daftar atau token di database, disk server, `localStorage`, atau `sessionStorage`. File ekspor yang diunduh adalah salinan lokal yang dikelola operator.

## Mengedit dan menghapus

Data yang belum memiliki token dapat diedit atau dihapus. Mengubah nama setelah token dibuat meminta konfirmasi dan membuat token baru hanya untuk baris tersebut. Token lama tidak dapat dicabut satu per satu pada sistem stateless; tautan lama tetap dapat dipakai sampai kedaluwarsa dan dapat menampilkan nama sebelumnya. Mengganti secret membuat semua token lama tidak valid. Menghapus baris di manager juga tidak mencabut tautan yang sudah dibuat.

## Batas keamanan

Manager membatasi `Host` dan `Origin`, ukuran request, serta laju pembuatan token. Server lokal tidak menyediakan data tamu dari endpoint baca dan tidak mencatat nama atau token. Ini tetap utilitas untuk perangkat panitia yang dipercaya; tautan personal yang diteruskan orang lain tidak membuktikan identitas penerimanya.
