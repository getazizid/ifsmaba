# Informatika · SMAN 1 Batu

Portal pengumpulan tugas sekolah berbasis Node.js, Express, dan MySQL. Portal siswa ada di `/` dan panel admin di `/admin`.

## Cara kerja

- Admin menambah dan mengubah siswa, kelas, serta status aktif. NISN disimpan sebagai teks 10 digit sehingga angka nol di depan tetap utuh.
- Dari **Data siswa → Impor Excel**, unduh templat `.xlsx`, isi lembar **Data Siswa**, lalu unggah kembali. Kolom wajib adalah **NISN**, **Nama**, dan **Kelas**. Kolom **Status** menerima **Aktif** atau **Nonaktif**. Jika kosong, siswa baru dibuat aktif dan siswa lama mempertahankan statusnya.
- Impor mencocokkan siswa berdasarkan NISN. Pembaruan data siswa mempertahankan pengumpulan dan nilainya. Jika ada baris yang tidak valid, sistem menampilkan nomor baris dan membatalkan impor. Batasnya 2.000 baris dan 2 MB per berkas.
- Admin membuat tugas berstatus draf atau terbit untuk seluruh kelas atau satu kelas. Tenggat diisi dan ditampilkan dalam WIB. Kosongkan tenggat untuk menerima pengumpulan tanpa batas waktu.
- Siswa masuk dengan NISN aktif dan kata sandi. Untuk akun yang belum pernah mengganti kata sandi, kata sandi awal sama dengan NISN (10 digit, termasuk nol di depan). Dari portal siswa, buka **Ubah kata sandi** untuk memilih kata sandi baru. Setiap tugas menerima satu gambar JPG, PNG, atau WebP hingga 5 MB, dengan catatan opsional. Aplikasi memeriksa akses kelas, tenggat, dan pengumpulan ganda sebelum mengunggah.
- Portal siswa menampilkan total nilai berbobot milik siswa yang sedang masuk. Nilai diberi label **Sementara** sampai bobot yang sudah dinilai mencapai 100%.
- Portal siswa dan panel admin memperbarui data otomatis saat tab aktif. Server mengirim pemberitahuan melalui SSE dan browser memeriksa ulang data secara berkala. Bagian yang sedang memiliki formulir terbuka atau file terpilih menunggu sampai aman diperbarui.
- Google Apps Script menyimpan gambar ke folder Google Drive yang dipilih. MySQL menyimpan ID gambar dan data pengumpulan. Admin melihat gambar melalui aplikasi tanpa membuat tautan Drive publik.
- Tombol **Pratinjau** membuka gambar dan formulir penilaian di panel kanan. Admin bisa menyimpan nilai tanpa meninggalkan pratinjau. Jika tugas belum ditautkan, pilih komponen nilai yang belum terhubung atau atur tautannya di **Komponen nilai**.
- Daftar, detail, dan pratinjau pengumpulan menampilkan nama serta NISN siswa. Di layar sempit, geser tabel ke samping untuk melihat kolom lain.
- Siswa bisa menghapus dan mengirim ulang jawaban miliknya sebelum tenggat. Jawaban yang sudah terkumpul terkunci saat tenggat lewat.
- Pemilih kelas di **Kelola tugas**, **Data siswa**, **Pengumpulan**, **Nilai siswa**, dan **Komponen nilai** mengikuti kelas dari data siswa dan diingat selama sesi admin. Tugas umum tetap tersedia di setiap kelas. Pengumpulan difilter berdasarkan kelas siswa.
- Komponen umum berlaku untuk semua kelas. Komponen khusus berlaku untuk kelas yang dipilih. Dalam satu kelas, gabungan bobot umum dan bobot khusus maksimal 100%. Rekap mengikuti kelas siswa saat ini. Jalankan `npm run db:init` sebelum memulai versi ini pada instalasi lama agar struktur komponen diperbarui. Komponen lama masuk ke cakupan **Semua kelas**.
- Nama dan bobot komponen nilai dapat diatur, misalnya UH 1, Tugas 1, dan Presentasi 1. Komponen bisa ditautkan ke tugas agar jawaban dan penilaiannya dapat dibuka bersama.
- Panel admin menyediakan tambah, baca, ubah, dan hapus untuk siswa, tugas, komponen, pengumpulan, dan nilai. Formulir penambahan dibuka sebagai pop-up. Admin dapat menambahkan pengumpulan secara manual atau mengganti gambar jawaban.
- Data yang dihapus masuk ke **Sampah** dan dapat dipulihkan oleh admin bersama jawaban atau nilai yang terkait. Foto jawaban tetap tersimpan di Drive. Tabel Sampah dibuat otomatis saat aplikasi dimulai.

Nilai berbobot dihitung dengan rumus `jumlah(nilai × bobot ÷ 100)`. Contoh, UH 1 dengan bobot 75% dan nilai 90 serta Tugas 1 dengan bobot 25% dan nilai 80 menghasilkan 87,5. Kolom kosong berarti belum dinilai dan belum menyumbang poin. Rekap menampilkan bobot yang sudah dinilai agar nilai sementara mudah dibedakan. Total bobot maksimal 100%. Atur total tepat 100% jika seluruh komponen harus mencakup nilai akhir.

## Siapkan MySQL dan Node.js

1. Gunakan Node.js versi 22.21 atau lebih baru dan MySQL. Buat database, misalnya `ruang_tugas`, beserta user MySQL khusus di menu **Databases** aaPanel. Beri user akses ke database aplikasi. Gunakan `utf8mb4` dan akses lokal dari VPS.
2. Ekstrak sumber aplikasi ke direktori proyek. Dari direktori tersebut buat `.env` dari `.env.example`. Di Linux jalankan `cp .env.example .env` lalu `chmod 600 .env`. Pemilik file harus sama dengan user yang menjalankan proyek, atau user proyek harus diberi akses baca yang sesuai.
3. Isi `APP_NAME`, `SCHOOL_NAME`, dan variabel `DB_*`. Buat dua rahasia acak yang berbeda dengan menjalankan perintah berikut dua kali. Pakai satu untuk `SESSION_SECRET` dan satu lagi untuk `DRIVE_SCRIPT_SECRET`.

   ```sh
   node -p "require('node:crypto').randomBytes(32).toString('hex')"
   ```

4. Pasang dependensi, siapkan tabel, dan buat akun admin dari direktori proyek.

   ```sh
   npm ci --omit=dev
   npm run db:init
   npm run admin:create -- admin
   ```

   Masukkan kata sandi kuat saat diminta. Jika username `admin` sudah ada, gunakan `npm run admin:create -- admin --reset` untuk mengganti kata sandinya. Jika akun lama bernama `demo`, gunakan `npm run admin:create -- admin --rename-from demo` untuk mengganti username dan kata sandi akun itu. Kedua perubahan meminta admin masuk kembali. Jangan simpan kata sandi admin di kode atau arsip distribusi.

## Hubungkan Google Drive

1. Buat folder privat khusus pengumpulan di **My Drive** pada akun sekolah. Salin ID dari bagian setelah `/folders/` pada alamat folder.
2. Buat proyek mandiri di Google Apps Script. Salin isi [Code.gs](google-apps-script/Code.gs) ke editor Apps Script.
3. Buka **Project Settings → Script properties**. Tambahkan `FOLDER_ID` dengan ID folder dan `SHARED_SECRET` dengan nilai yang sama persis dengan `DRIVE_SCRIPT_SECRET` di `.env`. [Dokumentasi Script properties](https://developers.google.com/apps-script/guides/properties#manage_script_properties_manually)
4. Pilih **Deploy → New deployment → Web app**. Set **Execute as** ke **Me**, **Who has access** ke **Anyone**, lalu beri izin akses Drive. Akses **Anyone** memberi server VPS akses ke endpoint tanpa login Google. Setiap permintaan tetap membutuhkan rahasia aplikasi. Folder Drive tetap privat. Akun Google Workspace yang membatasi opsi **Anyone** perlu kebijakan yang memungkinkan konfigurasi ini. [Dokumentasi deployment Apps Script](https://developers.google.com/apps-script/guides/web#deploy_a_script_as_a_web_app)
5. Salin URL deployment yang berakhiran `/exec` ke `DRIVE_SCRIPT_URL`. Uji dari VPS dengan `npm run drive:check`. Perintah ini mengunggah gambar uji kecil, memeriksa isinya, lalu memindahkannya ke sampah di Drive.

## Jalankan di aaPanel

1. Ubah `.env` ke `NODE_ENV=production`, `HOST=127.0.0.1`, dan `PORT=3000`. Set `TRUST_PROXY=1` saat aaPanel menjadi satu-satunya reverse proxy ke Node.js.
2. Di **Website → Node Project**, tambahkan proyek. Pilih direktori hasil ekstraksi, versi Node.js, start command `npm start`, dan port yang sama dengan `PORT`. Gunakan satu instance dan user tanpa hak root.
3. Tambahkan domain, aktifkan **Mapping** untuk reverse proxy, lalu pasang SSL dan aktifkan pengalihan ke HTTPS. Pastikan proxy meneruskan `X-Forwarded-Proto` dari koneksi HTTPS ke Node.js. Cookie sesi produksi membutuhkan HTTPS. [Dokumentasi Node Project aaPanel](https://www.aapanel.com/docs/Function/Node.html)
4. Untuk Nginx, pastikan batas unggahan pada server atau lokasi proxy sekurangnya `client_max_body_size 8m;` dan batas tunggu setidaknya `proxy_read_timeout 60s;`. Jika arahan itu telah ada di blok yang sama, sesuaikan nilainya. Port Node.js cukup tersedia di loopback.
5. Cek `https://domain-anda/health` untuk memverifikasi aplikasi dan akses MySQL. Masuk ke panel admin, tambah satu siswa dan satu tugas, lalu uji pengumpulan sampai gambar bisa dibuka dari panel admin.

Untuk menjalankan lokal, salin `.env.example` ke `.env` dan biarkan `NODE_ENV=development` serta `TRUST_PROXY=0`. Setelah MySQL dan akun admin siap, jalankan `npm start` dan buka `http://127.0.0.1:3000`.

## Verifikasi dan operasional

- `npm test` menjalankan pengujian perhitungan, tenggat, dan adapter Drive. Isi `TEST_MYSQL_PORT` untuk turut menjalankan pengujian HTTP dengan server MySQL lokal di port itu. Opsi `TEST_MYSQL_USER` dan `TEST_MYSQL_PASSWORD` menentukan akun uji. Akun tersebut harus bisa membuat dan menghapus skema uji dengan nama acak.
- Minta siswa segera mengganti kata sandi awal. Batasi distribusi data NISN karena NISN juga dipakai sebagai kata sandi awal. Rincian nilai tiap komponen, daftar siswa, dan gambar jawaban tersedia di panel admin.
- Cadangkan database dan folder Drive. Jangan pindahkan atau hapus gambar jawaban yang masih dirujuk aplikasi. Jika unggah gagal saat kelas mengirim bersamaan, periksa log proyek, kapasitas Drive, dan batas layanan Apps Script. [Kuota Apps Script](https://developers.google.com/apps-script/guides/services/quotas)

## Hapus data dan pembaruan

- Penghapusan siswa juga menghapus nilai dan pengumpulannya. Penghapusan tugas menghapus pengumpulannya dan melepaskan tautan tugas dari komponen nilai. Penghapusan komponen juga menghapus nilai pada komponen itu.
- Saat pengumpulan dihapus atau gambar diganti, aplikasi menjadwalkan pemindahan berkas lama ke sampah Drive. Permintaan yang gagal dicoba ulang oleh server.
- Untuk memperbarui instalasi lama, cadangkan database dan Drive, ganti berkas aplikasi, lalu jalankan `npm ci --omit=dev` dan `npm run db:init` sebelum menyalakan ulang proyek. Inisialisasi menyiapkan tabel antrean penghapusan serta kolom kata sandi siswa di database yang sama. Sesi siswa lama perlu masuk kembali. Perbarui juga `Code.gs` melalui **Deploy → Manage deployments → Edit → New version** agar URL `/exec` tetap sama.
- Untuk mengganti nama pada instalasi lama, ubah `.env` menjadi `APP_NAME="Informatika"` dan `SCHOOL_NAME="SMAN 1 Batu"`. Gunakan nilai database dan rahasia yang sudah ada.
