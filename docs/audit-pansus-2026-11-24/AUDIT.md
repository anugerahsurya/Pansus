# Audit Pansus dan rancangan tindak lanjut

24 November 2026 · Portal pembaca dan Studio pengelola BPS Provinsi Sumatera Barat

**Prioritas pertama adalah mencegah pengelola menerapkan pemeriksaan lama atau kehilangan edit terakhir.** Keduanya dapat terjadi sebelum pengelola melihat hasil di laporan publik. Masalah tampilan yang paling terasa ialah letak baris data pertama pada ponsel. Pada Matching SBR, pengguna perlu menggulir melewati judul, pemilih kondisi, pencarian, dan enam tombol filter sebelum membaca progres satu orang.

[Buka rancangan interaktif pembaca, daftar Studio, pembaruan dan publikasi](rancangan.html). Rancangan memakai data ilustrasi, bisa dibuka secara lokal, dan tidak mengirim berkas. Pemilih layar dan templat di bagian atas membantu peninjauan desain.

## 1. Mengapa tampilan Studio berbeda

Pemisahnya adalah **templat dan izin pengguna**. Nama dashboard, umur dashboard, dan alamat publik tidak dipakai untuk memilih tata letak. Pada pengujian sebelum perubahan, Kustom seperti Matching SBR, PES, dan Susenas–Seruti memakai tabel unggahan yang sama. Kode Studio mengecualikan Assignment dari tab sumber, memberi tab pembaruannya nama “Unggah CSV”, dan menggambar formulir berkas tersendiri.

| Templat | Sebelum audit, sebagai admin | Bentuk yang sudah diterapkan di workspace | Aturan masukan yang tetap berlaku |
|---|---|---|---|
| Kustom, termasuk Matching SBR | Lima tab dan tabel | Lima tab dan tabel sumber | Satu slot per sumber fisik. Tabel hasil penggabungan tidak meminta berkas. Pengelola dapat menambah sumber. |
| Assignment, termasuk Pasaman Barat | Empat tab dan pemilih berkas tersendiri | Lima tab, tabel pembaruan, dan daftar dua sumber bawaan di Atur sumber | Satu atau dua berkas dalam satu pilihan. Ringkasan Sub-SLS dan rincian UB dikenali dari kolom. Rincian UB memiliki akses terbatas. |
| PES | Lima tab dan tabel | Lima tab dan tabel sumber | Mode otomatis meminta tiga ekspor, ditambah rincian SSLS opsional. Dalam mode per dataset, tiap sumber punya slot. |
| Susenas–Seruti | Lima tab dan tabel | Lima tab dan tabel sumber | Satu workbook atau mode berkas terpisah mengikuti profil sumber. |

Urutan yang dilihat pengelola dengan izin lengkap adalah **Editor → Perbarui data → Atur sumber → Pratinjau → Terbitkan & akses**. Atur sumber menampilkan daftar referensi untuk Assignment. Mengaktifkan penambahan sumber bebas ke templat tetap akan memerlukan keputusan produk tersendiri. Operator tetap mengikuti penugasan dashboard. Untuk Assignment, hak unggah tetap khusus admin/developer. Nama assignment dapat digunakan pada rincian terbatas. Assignment ID dan KBLI harus terus dikecualikan dari laporan pembaca dan ekspor.

Perubahan tampilan menggunakan komponen lintas dashboard. Dashboard lama memakai komponen yang sama pada saat dibuka setelah versi ini diterbitkan. Pekerjaan ini juga membetulkan panduan operator yang masih mengarahkan pembaca ke PNG untuk semua rincian.

## 2. Dasar pemeriksaan

| Lingkungan | Yang diperiksa | Arti hasil |
|---|---|---|
| Produksi, sesi anonim | Matching SBR melalui alamat pendek, kondisi rilis, filter 0%, pilihan unduhan, mode terang dan gelap. Lebar 1440, 768, 390 dan 320 piksel. | Bukti langsung tampilan pembaca pada rilis yang diamati. |
| Build lokal, akun uji dan data sintetis | Ringkasan, katalog, galeri, Studio, panduan, profil, editor, sumber, pembaruan, pratinjau, akses. Empat templat diuji pada empat lebar. Navigasi pembaca dan penolakan izin pengelolaan turut diperiksa. | Memungkinkan pembandingan antartemplat dan percobaan perubahan draf tanpa mengubah kegiatan nyata. |
| Implementasi dan pengujian | Komponen React, logika metrik, pengenalan berkas, pemeriksaan sebelum terapkan, akses rilis, serta pengujian ekspor. | Menjelaskan penyebab dan perilaku yang tidak seluruhnya terlihat di layar. |
| Prototipe | Pencarian dan penyaringan, pilihan templat, slot wajib/opsional, perubahan audiens dan tata letak responsif. | Desain untuk ditinjau sebelum implementasi sistem. Angka ilustrasi dan panjang judul berbeda dari produksi. |

Audit dilakukan pada Chrome. Waktu petugas menyelesaikan tugas, pengalaman aktual pengguna pembaca layar, performa pada ponsel fisik/jaringan lambat, dan beban produksi serentak belum diukur. Temuan kapasitas di bawah adalah rencana pengukuran. Tidak ada rilis, unggahan, pengaturan akses atau data produksi yang diubah saat audit.

## 3. Temuan dan kriteria selesai

P1 berarti berpotensi salah menerapkan data, kehilangan pekerjaan, atau salah membaca ukuran indikator. P2 berarti alur utama masih bisa selesai tetapi menuntut penafsiran atau pekerjaan tambahan. P3 adalah penyempurnaan yang dapat menyusul. Bukti “browser lokal” menggunakan data sintetis.

| ID | Prioritas dan bukti | Masalah serta dampak | Keputusan desain dan uji penerimaan untuk SOL |
|---|---|---|---|
| 01 | **P1 · Browser lokal, PES** | Periksa tiga berkas untuk **23 Nov, 09.00**, tunggu kata sandi, lalu ubah tanggal menjadi **24 Nov**. Formulir menampilkan 24 Nov, tetapi panel hasil dan konfirmasi masih milik 23 Nov. Pemeriksaan berakhir sebelum commit. | Ikat konfirmasi pada berkas, waktu, dan pemetaan yang diperiksa. Saat masukan berubah, tandai hasil lama dan sediakan **Periksa ulang**. Kata sandi dan tindakan terapkan baru muncul untuk hasil terkini. Uji ganti waktu, ganti satu berkas, respons lambat, dan buka pekerjaan lama dari riwayat. |
| 02 | **P1 · Browser lokal, Editor Kustom** | Ubah judul lalu segera klik breadcrumb Studio. Saat dashboard dibuka lagi, judul kembali ke nilai awal. Editor menjadwalkan simpan setelah 1,2 detik. | Pada navigasi dalam aplikasi, tunggu simpan yang berhasil atau berikan pilihan **Tetap mengedit** dan **Buang perubahan** jika simpan gagal. Tampilkan status dekat judul. Uji klik cepat, tombol Kembali, penutupan tab, koneksi gagal, dan konflik revisi. Pemulihan draf lokal untuk kasus penutupan tab harus terikat pengguna dan dashboard. |
| 03 | **P1 · Kode metrik dan widget** | Selisih dua rasio dihitung dengan pengurangan, lalu kartu memakai simbol %. Dari 40% ke 50%, pembaca bisa mengira perubahan relatifnya 10%. Nilai nol juga mendapat arah naik. | Untuk kasus ini tulis **Naik 10 poin persentase**. Untuk perubahan nol tulis **Tetap**. Untuk kondisi tanpa pembanding, tampilkan alasan dekat indikator, misalnya **Belum ada data 23 November**. Uji turun, tetap, penyebut kosong, cakupan berubah, beda definisi dan satu rilis saja. Pertahankan perbandingan H−1 kalender. |
| 04 | **P2 · Empat templat, sebelum dan sesudah** | Assignment mengharuskan pengelola mempelajari navigasi dan formulir lain untuk tugas yang sama. | **Sudah dibenahi di workspace.** Pertahankan pengujian matriks templat × izin. Admin Assignment dapat melihat referensi dua sumber, memilih satu atau dua berkas sekaligus dan meninjau hasil. Operator Assignment serta pembaca anonim tidak mendapat kontrol unggah. |
| 05 | **P2 · Browser produksi** | Posisi baris petugas pertama di Matching SBR adalah 684 px pada lebar 1440 dan 867 px pada lebar 390. Pada lebar 320 mencapai 994 px. Pengguna ponsel belum melihat isi tabel pada layar pertama setinggi 850 px. | Rancangan membawa total, rata-rata dan jumlah mencapai target ke atas. Pada ponsel, ganti deret filter dengan pemilih kelompok. Desktop memakai distribusi yang dapat diklik. Pertahankan waktu cek per petugas melalui rincian baris atau kolom yang dapat diakses. Targetkan baris pertama dalam tinggi layar 850 px pada lebar 390 dengan **judul dan data produksi yang sama**. |
| 06 | **P2 · Browser produksi dan kontrak ekspor** | Filter 0% berfungsi dan memberi dua baris. Pada saat yang sama, unduhan mewakili seluruh kondisi. Menu menyebut jenis berkas tetapi tidak menjelaskan perbedaan cakupan dengan daftar yang sedang difilter. | Letakkan teks **Seluruh petugas pada kondisi terpilih** bersama pilihan PNG/PDF. Tegaskan opsi SLS khusus PDF jika tersedia. Uji cari satu petugas, pilih 0%, ganti kondisi, unduh dua format, lalu cocokkan judul, tanggal, jumlah dan izin dengan rilis terpilih. |
| 07 | **P2 · Kode ringkasan PNG** | Bila pengelola belum menetapkan pengelompokan progres, ringkasan dapat memakai kolom persen pertama. Dashboard dengan beberapa persentase bisa menonjolkan indikator yang kebetulan berada di urutan pertama. Rata-rata per baris juga berbeda makna dari capaian berbobot target. | Tentukan indikator ringkasan di Studio atau gunakan definisi kartu yang sesuai. Tampilkan jenis agregasi dan penyebut, misalnya **Rata-rata 48 petugas yang memiliki angka**. Uji ubah urutan dua kolom persen, target tidak seragam, sumber tanpa indikator, angka kosong, dan lebih dari empat sumber. |
| 08 | **P2 · Browser lokal, akun pembaca** | Pembaca yang sudah masuk bisa memilih **Studio pengelola**, lalu melihat ajakan masuk sebagai admin/operator. Halaman itu tidak memberi tujuan yang berguna untuk perannya. | Tampilkan tujuan berdasarkan kemampuan akun. Beri akses katalog dan profil kepada pembaca. Untuk tautan Studio langsung dengan izin kurang, sediakan **Kembali ke katalog**. Uji pembaca, operator dengan dan tanpa penugasan, admin dan developer. Pertahankan pemeriksaan izin server. |
| 09 | **P2 · Browser lokal dan kode publikasi** | Alamat, hak baca, undangan, pengarsipan dan pemulihan rilis hadir bersama-sama. Pada mode berkode, Studio juga dapat menampilkan alamat pendek bagi pemegang sesi aktif. Pengelola mudah menyalin alamat yang berbeda dari kebutuhan penerima. | Tampilkan pratinjau **siapa dapat membaca**, **alamat yang dibagikan**, dan **siapa dapat menemukannya di katalog**. Sediakan satu aksi salin utama sesuai mode. Pisahkan pengarsipan dan pemulihan dari publikasi rutin. Uji seluruh mode dengan browser baru serta sesi yang diundang atau dicabut. |
| 10 | **P2 · Browser produksi dan komponen Select** | Pada pohon aksesibilitas, tombol pemilih kondisi terbaca sebagai tanggal dan versi saja. Nama “Kondisi data” melekat pada elemen select pendamping. Pembaca keyboard perlu menebak fungsi tombol. | Hubungkan nama bidang ke pemicu yang interaktif dan daftarnya. Uji nama serta nilai terpilih, Enter, panah, Escape, Tab kembali, dan fokus setelah memilih. Terapkan ke pemilih yang sama di katalog, sumber, editor dan publikasi. |
| 11 | **P2 · Kode hasil pemeriksaan** | Contoh hasil menjajarkan ID kolom serta nilai mentah. Persentase dan waktu harus dibaca berdampingan dengan pesan teknis. Arah tindakan “perbaiki pemetaan” baru tersedia untuk beberapa jenis kesalahan. | Kelompokkan hasil menurut **sumber → kolom → baris**. Gunakan label tampilan dan satuan, beri contoh nilai yang diterima, dan satu tindakan pemulihan yang relevan. Uji judul alternatif, kolom tambahan, kolom wajib hilang, tanggal Excel, dan alasan menerima peringatan. |
| 12 | **P2 · Kode profil unggah** | Profil rutin diturunkan dari unggahan yang sudah diterapkan. Sebagian pilihan mode dan berkas contoh ada dalam state komponen. Pindah tab dalam halaman dan kembali lain hari memiliki konsekuensi berbeda. | Bedakan **profil sumber tersimpan** dari **berkas lokal yang sedang dipilih**. Di kunjungan ulang, tampilkan profil terakhir yang benar-benar tersimpan dan jumlah wajib/opsional. Uji tutup/buka Studio sebelum dan sesudah terapkan, workbook versus berkas terpisah, PES otomatis, dan Kustom dengan tabel join. |
| 13 | **P3 · Studio lokal dan kode daftar** | Nama yang mirip harus dibedakan menggunakan judul, UUID penuh, slug, dan status yang bertumpuk. Tombol hapus mengambil tempat pada setiap baris aktif. | Susun kolom dashboard, status dan tindakan. Pertahankan pencarian ID lengkap dan akses ke UUID penuh. Tempatkan tindakan jarang dipakai di menu baris. Dialog Sampah tetap menyebut dashboard dan akibat pada tautan. Uji dua nama identik, pencarian tanpa hasil dan pemulihan. |
| 14 | **P3 · Panduan dan produk** | Panduan menyebut PNG memuat seluruh rincian wilayah. Pembaca sekarang mendapat PNG ringkas dan PDF detail. | **Teks panduan sudah diperbarui di workspace**, termasuk penjelasan Atur sumber dan Perbarui data. Saat label atau format berubah, masukkan panduan dan teks bantuan ke pemeriksaan rilis. |
| 15 | **P3 · Kode tabel dan rincian UB** | Tabel petugas/UB membatasi tinggi tampilan, tetapi masih merender semua baris yang lolos filter. Komponen rincian Assignment juga hanya mengambil data dari hook dan menghilang saat permintaannya gagal. | Ukur waktu hingga tabel bisa digunakan serta latensi pencarian pada 50, 500, dan 5.000 baris sintetis. Tambahkan paginasi atau virtualisasi bila hasil ukur membutuhkannya. Beri pengelola status memuat, kosong dan gagal beserta **Coba lagi**. Uji semua keadaan dengan peran yang berhak. |
| 16 | **P2 · Umpan balik pengguna laptop dan inspeksi CSS** | Navbar setinggi 70 px, sidebar selebar 218 px dan kontrol Studio setinggi 44 px mengambil banyak ruang sebelum pengguna mencapai pekerjaan utama. Pada laporan Matching SBR produksi di lebar 1440 px, baris petugas pertama berada di posisi 684 px. Angka terakhir mencakup seluruh konten di atas tabel. | Terapkan kepadatan laptop sekitar **80% dari tampilan saat audit**. Dahulukan navbar 56 px, sidebar 176 px dan kontrol visual 36 px. Verifikasi hasilnya pada viewport laptop dengan zoom browser 100%. |

## 4. Keputusan desain

### Kepadatan laptop

Pengguna ingin lebih banyak isi dashboard terlihat dalam satu layar, terutama saat membuka Studio di laptop. Padatkan navbar menjadi satu baris dengan logo 32 px, jarak antarkelompok 16 px, dan tindakan akun yang sejajar. Gunakan ruang yang diperoleh dari sidebar untuk kolom tabel. Padatkan padding panel dan tombol secara proporsional di seluruh templat, sambil menjaga label panjang, angka progres, serta indikator fokus tetap terbaca. Penanda status dan garis keliling kartu mengikuti desain yang sudah disepakati.

Bandingkan versi awal dan hasil pada **1280 × 720, 1366 × 768, dan 1440 × 900**. Periksa tinggi navbar, lebar sidebar, dan posisi baris data atau input pertama. Hasil pada ketiga ukuran dicatat di §6. [Spesifikasi ukuran dan uji penerimaan di rencana implementasi](../../Rencana%20Implementasi%20Web%20Monitoring%20BPS.md#51-kepadatan-tampilan-laptop-sekitar-80)

### Layar dan komponen

**Laporan pembaca.** Tampilkan satker, judul, dan satu waktu kondisi dalam header bermotif ringan. Letakkan informasi terpenting sebelum tabel. Untuk data petugas, tiga angka awal menjawab jumlah petugas, rata-rata yang memiliki nilai, dan jumlah mencapai target. Untuk laporan berbasis wilayah, ikuti satuan dan agregasi yang dikonfigurasi pengelola. Jangan mengambil rata-rata persen wilayah sebagai capaian provinsi tanpa dasar pembobotan. Rancangan memperlihatkan varian petugas.

**Bentuk kartu dan ringkasan angka.** Ketiga indikator memakai satu bidang putih dan satu garis keliling netral yang sama tipis di semua sisi. Judul, angka dan keterangan dibedakan melalui ukuran huruf dan jarak. Hindari garis aksen berwarna pada satu sisi kartu, termasuk kartu baru di Studio, pratinjau dan laporan hasil unduh. Gunakan warna untuk menunjukkan nilai data atau status dengan label tertulis. [Contoh ringkasan final](ringkasan.png)

**Distribusi dan tabel.** Pakai urutan 0%, lebih dari 0 hingga di bawah 50%, 50 hingga di bawah 100%, lalu 100% atau lebih. “Belum ada angka” menampung data yang tidak dapat dihitung. Pada desktop, batang dapat dipilih dan mempunyai jumlah tertulis. Pada ponsel, pemilih kelompok berada di dekat pencarian. Tampilkan “2 dari 51 petugas” saat filter dipakai. Pencarian harus bekerja di dalam kelompok aktif. Jika tidak ada hasil, sediakan jalan kembali ke semua data.

**Daftar dan ruang kerja Studio.** Pertahankan identitas Pansus dan Plus Jakarta Sans. Gunakan satu tombol utama per tugas, tindakan sekunder berwarna dasar muda, dan fokus keyboard yang terlihat. Di daftar, nama ada di atas ID. Di pembaruan, waktu kondisi berada sebelum berkas, jumlah wajib berada di judul panel, lalu satu baris per kebutuhan unggah. Tiga sumber yang dideteksi sekaligus dapat menempati satu baris dengan nama ketiganya tertulis. Pada ponsel, susun label dan pemilih secara vertikal. Pakai target sentuh 44 px sebagai sasaran produk. Enam tombol kelompok pada produksi terukur 35 px.

**Editor dan penanganan kondisi gagal.** Tempatkan status **Menyimpan… / Tersimpan / Gagal menyimpan** di dekat judul. Saat gagal, pertahankan isi edit, tampilkan **Coba simpan lagi** dan beri jalan kembali. Panel pembaruan harus menyebut berkas serta waktu yang diperiksa di dekat kata sandi konfirmasi. Bila berubah, ganti konfirmasi dengan **Masukan berubah · Periksa ulang**. Kesalahan per kolom diletakkan pada sumber yang membutuhkan koreksi.

**Publikasi dan akses.** Tampilkan satu alamat untuk disalin berdasarkan cara penerima memperoleh akses. Pada mode langsung, jelaskan bahwa siapa pun yang punya alamat pendek dapat membuka laporan dan sebutkan data yang terlihat. Pada mode berkode, arahkan pengelola ke tautan berbagi. Pada undangan, tampilkan identitas penerima yang diizinkan. Pertahankan pembatasan dashboard personal dan perlakuan berbeda untuk rincian UB. Prototipe menggambarkan tiga pilihan yang relevan untuk data per petugas. Laporan agregat yang memenuhi syarat juga dapat memakai mode publik yang dapat ditemukan melalui katalog.

**Katalog, galeri, profil, dan pengguna.** Pertahankan pemisahan dashboard kegiatan dan contoh sintetis di katalog. Berikan satu aksi untuk menghapus filter saat hasil kosong. Di galeri gunakan nama tindakan yang konsisten ketika hasilnya sama-sama draf baru. Pada profil tempatkan aksi akun sehari-hari lebih dahulu. Pada pengelolaan pengguna, keputusan yang mengubah seluruh satker perlu memperlihatkan jangkauan sebelum disimpan. Pemeriksaan direktori pengguna berfokus pada implementasi dan izin unit. Akun admin uji menerima penolakan akses pada halaman itu.

## 5. Handoff pelaksanaan ke SOL

| Urutan | Paket dan lokasi awal di repositori | Syarat sebelum dianggap selesai |
|---|---|---|
| 1 | **Pemeriksaan dan konfirmasi** · temuan 01, 11, 12 · `apps/web/src/imports.tsx`, `apps/api/src/monitoring.ts`, `packages/adapters/index.ts` | Reproduksi PES 23→24 menjadi tes regresi. Waktu, sumber dan berkas yang diterapkan harus sama dengan hasil yang dikonfirmasi. Uji Assignment satu/dua berkas dan idempotensi ulang. |
| 2 | **Perlindungan draf** · 02 · `apps/web/src/editor.tsx`, `apps/web/src/studio.tsx` | Tes segera keluar setelah mengetik, simpan gagal, serta dua tab mengedit revisi yang sama. Isi terbaru harus tersimpan atau tersedia untuk dipulihkan sesuai pilihan pengguna. |
| 3 | **Makna indikator dan ekspor** · 03, 06, 07 · `packages/metrics/index.ts`, `packages/widgets/index.tsx`, `apps/web/src/portal.tsx`, `apps/api/src/exports.ts` | Cocokkan nilai web/PNG/PDF untuk rilis yang sama. Bedakan poin persentase, persen, jumlah, dan nilai kosong. Pertahankan ekspor rincian serta pemisahan informasi terbatas. |
| 4 | **Kepadatan laptop, laporan responsif dan kontrol** · 05, 10, 16 · `apps/web/src/common.tsx`, `packages/widgets/index.tsx`, `apps/web/src/select.tsx`, `apps/web/src/styles.css` | Ukur navbar 56 px serta posisi isi pertama pada tiga ukuran laptop di atas. Uji juga lebar 320/390/768 px, judul panjang, tema Sensus Ekonomi, operasi keyboard, dan zoom 200%. Tabel boleh bergulir di panelnya. |
| 5 | **Navigasi per peran dan publikasi** · 08, 09, 13 · `apps/web/src/common.tsx`, `apps/web/src/studio.tsx`, `apps/web/src/portal.tsx` | Uji akses anonim melalui alamat pendek dan berkode, penerima undangan, pembaca biasa dan pengelola, serta tautan setelah cabut, arsip, Sampah dan pemulihan. |
| 6 | **Cakupan antartemplat dan data besar** · 04, 14, 15 · `tests/e2e/monitoring.spec.ts`, `apps/web/src/assignment-details.tsx` | Pertahankan matriks templat × peran × jumlah berkas. Catat hasil pengukuran tabel sebelum memilih pendekatan performa. Jalankan build, unit dan E2E, lalu verifikasi deploy dengan data sintetis. |

### Bukti angka dan batas verifikasi

| Lebar Chrome | Posisi atas baris petugas pertama produksi | Tinggi header laporan | Gulir horizontal seluruh halaman |
|---|---:|---:|---:|
| 1440 px | 684 px | 291 px | 0 px |
| 768 px | 659 px | 236 px | 0 px |
| 390 px | 867 px | 289 px | 0 px |
| 320 px | 994 px | 347 px | 0 px |

Pada 320 px, tabel produksi selebar 336 px berada di panel 294 px. Gulir terjadi di dalam panel. Sampel kontras tulisan pada filter aktif terukur 10,72:1 dalam mode terang dan 8,84:1 dalam mode gelap. Pengukuran ini hanya berlaku untuk kontrol tersebut. Di prototipe final, baris pertama muncul pada posisi 682 px di lebar 390, termasuk navigasi peninjauan desain di atasnya. Ukur kembali pada implementasi dengan konten produksi untuk menilai dampak sebenarnya.

Build dan 18 pengujian unit berhasil. Seluruh 13 skenario E2E berhasil dalam pengujian lokal, termasuk unggah Assignment, izin operator/developer, pengenalan kolom, pemulihan kondisi unggahan yang sama, PNG, PDF, dan ZIP. Percobaan khusus untuk temuan 01 dan 02 menunjukkan dua jalur yang dapat lolos dari rangkaian pengujian tersebut.

## 6. Hasil implementasi dan verifikasi

24 November 2026 · Deployment Vercel `dpl_BQTXUCib4zyi6JrmWRgU7JgQxtJP`.

| Temuan | Perubahan yang diterbitkan |
|---|---|
| 01, 11, 12 | Perubahan tanggal, jam, berkas, atau pemetaan membatalkan konfirmasi dalam sesi saat perubahan dilakukan. Hasil menunjukkan waktu, berkas, dan pesan per sumber. Contoh baris menampilkan nama serta satuan kolom. Pengelola dapat menyimpan profil sumber sebelum impor. |
| 02 | Editor mencoba menyimpan draf sebelum meninggalkan dashboard. Kegagalan simpan memberi opsi tetap mengedit atau membuang perubahan. Edit lokal dapat dipulihkan berdasarkan akun dan dashboard. Revisi server yang berubah meminta peninjauan sebelum menyimpan. |
| 03, 06, 07 | Perubahan rasio tampil dengan poin persentase, kondisi tetap punya label sendiri, dan alasan pembanding tersedia di dekat indikator. Menu unduh menyatakan cakupan seluruh kondisi. Ringkasan menggunakan kelompok yang dikonfigurasi, kartu progres yang sesuai, atau satu kolom persen yang tersedia. |
| 04, 08, 09, 13, 14 | Empat templat berbagi tata letak Studio sesuai izin. Katalog menjadi tujuan pembaca yang membuka Studio tanpa izin. Publikasi menunjukkan audiens dan tautan yang sesuai. Daftar Studio memakai tabel dengan opsi Sampah per baris. Panduan operator mengikuti alur aktif. |
| 05, 10, 15, 16 | Ringkasan angka memakai satu bidang. Pemilih kelompok ponsel dan pemilih kondisi memakai kontrol bawaan yang bisa dioperasikan dengan keyboard. Tabel petugas dan UB menggunakan 100 baris per halaman saat data lebih banyak. Rincian UB menampilkan keadaan memuat, kosong, dan gagal. |

| Viewport | Navbar | Sidebar Studio | Tab Studio | Posisi awal baris petugas produksi |
|---|---:|---:|---:|---:|
| 1280 × 720 | 56 px | 176 px | 36 px | 598 px |
| 1366 × 768 | 56 px | 176 px | 36 px | 601 px |
| 1440 × 900 | 56 px | 176 px | 36 px | 603 px |
| 390 × 850 | 61 px | Menu lipat | 44 px | 776 px |
| 320 × 768 | 61 px | Menu lipat | 44 px | 910 px |

Pengukuran Studio dilakukan secara lokal. Pengukuran pembaca memakai Matching SBR produksi pada kondisi 24 November 2026 pukul 15.58 WIB. Dibanding audit awal, baris pertama naik 81 px di lebar 1440 dan 91 px di lebar 390. Pada lebar 320, pembaca masih perlu menggulir untuk mencapai baris pertama. Seluruh halaman bebas dari gulir horizontal pada lebar yang diuji, termasuk simulasi area 683 × 384 sebagai pendekatan reflow laptop pada zoom 200%. Filter 0% pada produksi menampilkan dua petugas. Unduhan Ringkasan PNG dari kondisi yang sama berhasil dengan ukuran 1650 × 800 px ketika filter tersebut aktif.

| Baris sintetis | Baris awal dirender | Petugas · buka / cari | Rincian UB · buka / cari |
|---|---:|---:|---:|
| 50 | 50 | 334 / 55 ms | 353 / 52 ms |
| 500 | 100 | 250 / 42 ms | 300 / 34 ms |
| 5.000 | 100 | 263 / 48 ms | 324 / 64 ms |

Angka di atas berasal dari satu rangkaian Chrome lokal dengan respons sintetis di browser. Pengujian mencakup pindah halaman, pencarian hingga baris terakhir, dan pemulihan rincian UB setelah respons gagal. Angka ini mengukur pengalaman di browser, belum mencakup waktu kueri database atau beban serentak.

Build produksi, 18 pengujian unit, dan 15 skenario E2E lulus. Dua skenario regresi baru meliputi perubahan tanggal sesudah pemeriksaan PES dan pemulihan draf saat simpan gagal. Skenario akses Matching SBR turut memeriksa halaman kedua tabel petugas dan reset halaman saat filter diterapkan. Uji beban staging, pemulihan cadangan produksi, pilot operator, dan opsi integrasi di rencana awal tetap dicatat sebagai pekerjaan operasional terpisah.
