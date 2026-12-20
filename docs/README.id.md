<!-- cloudpit-translation-banner -->
> **Sinkronisasi terjemahan** — Terjemahan ini mengikuti [README bahasa Inggris](../README.md) (`source-commit: 9d70b0b48`, `source-date: 2026-12-16`). Perintah instalasi, tabel agen, dan rujukan tangkapan layar mengikuti versi bahasa Inggris.

<div align="center">
  <h1>Cloudpit</h1>
  <p><b>Antarmuka web mandiri untuk tujuh agen pemrograman AI.</b><br>
  Jalankan di mesin tempat agen Anda bekerja, lalu gunakan proyek, sesi, dan konfigurasi agen
  Anda dari peramban desktop atau ponsel.</p>
  <p>
    <a href="https://github.com/yaleh/cloudpit/releases">Rilis</a> ·
    <a href="https://github.com/yaleh/cloudpit/issues">Masalah</a> ·
    <a href="./README.md">Dokumentasi</a> ·
    <a href="../CONTRIBUTING.md">Berkontribusi</a>
  </p>
  <p><sub><a href="../README.md">English</a> · <a href="./README.ru.md">Русский</a> · <a href="./README.de.md">Deutsch</a> · <a href="./README.ko.md">한국어</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.tr.md">Türkçe</a> · <a href="./README.es.md">Español</a> · <a href="./README.fr.md">Français</a> · <b>Bahasa Indonesia</b> · <a href="./README.it.md">Italiano</a></sub></p>
</div>

## Tangkapan layar utama

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./screenshots/chat-dark.png">
    <img src="./screenshots/chat-hero.png" alt="Percakapan Cloudpit dengan baris pemikiran, baris alat, dan komposer" width="1200">
  </picture>
</p>

<p align="center">
  <img src="./screenshots/mobile-chat.png" alt="Percakapan yang sama di ponsel" width="260">
</p>

Semua gambar di halaman ini dan di panduan berasal dari instans demo terisolasi yang sedang berjalan. Kumpulan lengkapnya, beserta rute dan tema setiap tangkapan, ada di [galeri tangkapan layar](./user/screenshots.md).

## Mengapa Cloudpit

Cloudpit menempatkan satu antarmuka web di atas agen pemrograman yang sudah Anda gunakan. Ia menemukan proyek dan percakapan yang sudah ada di mesin, mempertahankan pengaturan dan kredensial milik masing-masing agen, dan menambahkan hal-hal yang tidak diberikan terminal:

- **Tujuh agen, satu ruang kerja.** Claude Code, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek, dan Antigravity berbagi daftar sesi, pemilih model, dan transkrip yang sama.
- **Sesi resident.** Pertahankan proses agen tetap hidup di antara giliran alih-alih membayar waktu mulai pada setiap pesan, dengan bilah status, batas waktu menganggur, dan masukan yang sampai ke proses.
- **Tampilan di luar obrolan.** Berkas dan kontrol versi, sesi peramban, papan tugas, graf arsitektur, dan diagnostik adalah tab dalam sesi yang sama.
- **Gunakan dari mana saja.** Tata letak menyesuaikan ponsel, dan server dapat berada di belakang proxy terbalik serta TLS Anda sendiri.
- **Mandiri secara desain.** Berkas proyek, kredensial agen, dan transkrip tetap di tempat agen menyimpannya; Cloudpit mengindeksnya alih-alih memilikinya.

## Mulai cepat

Memerlukan **Node.js 22 atau lebih baru**, serta setidaknya satu CLI agen pemrograman yang terpasang dan sudah masuk.

```bash
npx @yalehwang/cloudpit
```

Atau pasang secara global agar tetap tersedia:

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

Buka `http://localhost:3001`. Peluncuran pertama membuat satu-satunya akun, lalu menjalankan wizard orientasi singkat untuk identitas git Anda dan login agen opsional. Proyek dan sesi yang ada ditemukan secara otomatis — tidak ada yang perlu diimpor.

Ada dua jalur pengemasan opsional dari repositori ini: runner sandbox Docker eksperimental (`npx @yalehwang/cloudpit sandbox ~/my-project`, lihat [docker/](../docker/)) dan aplikasi baki desktop Windows dari [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

Untuk pemasangan yang persisten, ikuti [Deployment](./admin/deployment.md), [Konfigurasi](./reference/configuration.md), dan [Data dan cadangan](./admin/data-and-backup.md).

## Agen yang didukung

Cloudpit menyertakan tujuh runtime penyedia. Sebuah sesi menjadi milik agen yang memulainya, dan CLI masing-masing agen menyimpan kredensial, konfigurasi, serta direktori transkripnya sendiri.

| Agen | Id runtime | Siklus hidup | Catatan |
| --- | --- | --- | --- |
| Claude | `claude` | per proses atau resident | CLI Claude Code; agen bawaan |
| Codex | `codex` | per proses atau resident | CLI OpenAI Codex |
| Cursor | `cursor` | hanya per proses | CLI Cursor |
| OpenCode | `opencode` | hanya per proses | CLI OpenCode |
| CodeBuddy | `codebuddy` | hanya resident | antarmuka baca-saja plus host ACP resident |
| DeepSeek | `dsh` | hanya resident | satu host DSH bersama |
| Antigravity | `agy` | hanya resident | katalog CLI Antigravity |

Tingkat penalaran, mode izin, katalog model, dan alur login tiap agen berbeda; [panduan penyedia dan model](./user/providers-and-models.md) memuat matriks kemampuan lengkap dan [rujukan penyedia](./reference/providers.md) menyimpan salinan yang stabil.

## Tur fitur

| Area | Yang Anda dapatkan | Panduan |
| --- | --- | --- |
| Obrolan dan komposer | Transkrip streaming dengan baris pemikiran dan alat, lampiran, saran balasan, dan komposer yang sadar izin | [Obrolan dan komposer](./user/chat-and-composer.md) |
| Sesi resident | Satu proses agen berumur panjang per sesi, dengan bilah status dan batas waktu menganggur | [Sesi resident](./user/resident-sessions.md) |
| Suara | Dikte melalui pengenal yang dapat dikonfigurasi, termasuk jalur tangkapan realtime | [Suara](./user/voice.md) |
| Berkas dan kontrol versi | Pohon proyek, editor kode, status git, cabang, riwayat, dan worktree | [Tab ruang kerja](./user/workspace-tabs.md) |
| Peramban | Sesi peramban yang dikendalikan agen dengan tampilan langsung dan kontrol | [Tab ruang kerja](./user/workspace-tabs.md) |
| Tugas | Integrasi TaskMaster opsional | [Tab ruang kerja](./user/workspace-tabs.md) |
| Plugin | Tab, layanan backend, dan integrasi pihak ketiga | [Pengaturan dan diagnostik](./user/settings-and-diagnostics.md) |
| Inferensi | Satu endpoint bersama dan dua profil tetap untuk fitur berbasis LLM yang bukan sesi pemrograman | [Penyedia dan model](./user/providers-and-models.md) |
| Cockpit | Tampilan perhatian tingkat armada untuk pekerjaan yang berjalan | [Cockpit](./user/cockpit.md) |
| Quay | Papan tugas sebuah proyek dan status yang dilalui pekerjaan | [Quay](./user/quay.md) |
| Arsitektur | Graf berkas dan entitas untuk sesi | [Arsitektur](./user/architecture.md) |
| Diagnostik | Kesehatan fitur, log, dan kegagalan terbaru | [Pengaturan dan diagnostik](./user/settings-and-diagnostics.md) |

## Permukaan ruang kerja

Di dalam sesi, bilah tab menampilkan tampilan berikut:

| Permukaan | Yang ditampilkan | Muncul saat |
| --- | --- | --- |
| Obrolan | Percakapan; selalu pertama | Selalu |
| Quay | Papan tugas proyek | Proyek memiliki `.quay/config.yml` |
| Arsitektur | Graf berkas dan entitas | Proyek memiliki indeks analisis ArchGuard |
| Berkas | Pohon proyek dan editor kode | Selalu |
| Kontrol versi | Status git, cabang, riwayat, dan worktree | Selalu |
| Peramban | Sesi peramban yang dibuka agen | Peramban diaktifkan di pengaturan |
| Tugas | Tugas TaskMaster | TaskMaster diaktifkan di pengaturan |
| Shell | Terminal di direktori proyek | Selalu; dinonaktifkan untuk sesi resident |
| Tab plugin | Tampilan milik setiap plugin yang aktif | Plugin terpasang dan aktif |

Pengaturan memiliki 14 bagian: Agen, Tampilan, Perangkat ini, Git, API & Token, Suara, Tugas, Inferensi, Cockpit, Peramban, Plugin, Notifikasi, Tentang, dan Diagnostik. [Pengaturan dan diagnostik](./user/settings-and-diagnostics.md) membahas masing-masing.

## Konfigurasi & data

Server membaca `SERVER_PORT` (bawaan `3001`), `HOST` (bawaan `0.0.0.0`; gunakan `127.0.0.1` agar tetap lokal), `DATABASE_PATH`, `CLOUDPIT_HOME`, dan direktori home khusus tiap penyedia. [Rujukan konfigurasi](./reference/configuration.md) mencantumkan kumpulan lengkapnya, nilai bawaannya, dan aturan prioritas.

Keadaan yang tahan lama berada di `~/.cloudpit`, atau `$CLOUDPIT_HOME` bila ditetapkan. `auth.db` menyimpan akun, indeks proyek dan sesi, pengaturan, token OAuth, dan keadaan observasi, di samping lampiran dan data suara. Kebijakan server adalah berkas terpisah di `~/.config/cloudpit/server.settings.json`.

Berkas proyek dan transkrip agen **tidak** dimiliki Cloudpit: keduanya tetap di direktori milik agen, dan indeks sesi hanya menunjuk ke sana. Lihat [Data dan cadangan](./admin/data-and-backup.md) untuk tata letak lengkap, apa yang perlu dicadangkan, dan cara pemulihan bekerja.

## Keamanan

Cloudpit adalah aplikasi **satu pengguna dan mandiri**. Pendaftaran pertama membuat satu-satunya akun; setiap permintaan berikutnya dibatasi pada token akun tersebut.

- **Dengarkan dan autentikasi.** `HOST=0.0.0.0` adalah bawaan agar ponsel di jaringan Anda dapat terhubung. Tetapkan `HOST=127.0.0.1` bila tidak diperlukan, dan pasang proxy terbalik dengan TLS di depannya sebelum mengekspos port. Lihat [Autentikasi dan akses](./admin/auth-and-access.md) dan [Deployment](./admin/deployment.md).
- **Kredensial agen tetap bersama agen.** Login ditulis ke penyimpanan kredensial milik masing-masing penyedia; Cloudpit tidak mem-proxy akun. Kunci API dan token akses pribadi Cloudpit berada di **Pengaturan → API & Token**.
- **Sesi resident berbagi batas kepercayaan server.** Proses agen resident berjalan sebagai pengguna sistem operasi server. Aktifkan mode resident hanya untuk proyek dan mesin yang Anda percaya.
- **Jaga kerahasiaan akar data.** `auth.db` memuat akun, kunci API, dan token OAuth; cadangkan dan batasi aksesnya seperti penyimpanan kredensial lainnya.

Lihat [Data dan cadangan](./admin/data-and-backup.md) untuk tata letak keadaan dan [Deployment](./admin/deployment.md) untuk pemasangan yang diperketat.

## Pengembangan

```bash
npm install
npm run dev        # server di :3001 plus server pengembangan Vite
npm run build      # bundel klien dan build server
npm test           # rangkaian uji server dan skrip
npm run typecheck  # proyek TypeScript root, server, dan skrip
```

Server dan skrip ditulis dalam TypeScript (atau JavaScript dengan pemeriksaan ketat di bawah `scripts/`) dengan klien React/Vite. Pekerjaan pengembangan dilacak sebagai catatan tugas, tujuan, dan keputusan di `tasks/`, `goals/`, dan `adr/`. Mulailah dari [CONTRIBUTING.md](../CONTRIBUTING.md), lalu [indeks dokumentasi](./README.md) dan [arsitektur runtime obrolan](./architecture/README.md).

Pemeriksaan dokumentasi adalah skrip Node biasa, misalnya `node scripts/docs-check.mjs --scope readme` dan `node scripts/docs-check.mjs --scope screenshots`.

## Rilis

Rilis dipotong dari `develop` oleh dua alur kerja yang dipicu secara manual di `.github/workflows/`:

1. **Release** — menaikkan versi dengan release-it, memperbarui [CHANGELOG.md](../CHANGELOG.md), memberi tag `vX.Y.Z`, membuat GitHub Release, dan menerbitkan `@yalehwang/cloudpit` ke npm.
2. **Desktop Release** — membangun aplikasi baki Windows dan runtime server lokal untuk tag tersebut, lalu melampirkannya ke rilis.

Riwayat rilis berada di [CHANGELOG.md](../CHANGELOG.md) dan di [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

## Pertanyaan umum (FAQ)

<details>
<summary>Apakah saya juga perlu langganan AI?</summary>

Ya. Cloudpit adalah antarmukanya, bukan modelnya. Anda membawa akun agen atau akses API Anda sendiri untuk Claude, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek, atau Antigravity.

</details>

<details>
<summary>Bisakah saya memakainya di ponsel?</summary>

Ya. Jalankan server di mesin Anda dan buka `http://<ip-anda>:3001` dari ponsel. Tata letak beralih ke header ringkas, pemilih tampilan di bawah, dan komposer seukuran ponsel.

</details>

<details>
<summary>Apakah Cloudpit menyimpan salinannya sendiri atas percakapan saya?</summary>

Ia menyimpan indeks, bukan transkrip kedua. Proyek dan sesi ditemukan dari direktori milik agen; menghapus basis data Cloudpit tidak menghapus transkrip tersebut.

</details>

<details>
<summary>Apakah perubahan yang saya buat di UI memengaruhi pengaturan agen saya?</summary>

Ya. Server MCP, izin, dan pengaturan penyedia yang Anda ubah di UI ditulis ke konfigurasi yang sama yang dibaca agen secara native, dan sebaliknya juga berlaku.

</details>

<details>
<summary>Di mana saya melaporkan bug?</summary>

Buka issue di [github.com/yaleh/cloudpit/issues](https://github.com/yaleh/cloudpit/issues). Sertakan versi rilis, penyedia yang terlibat, dan baris relevan dari log server.

</details>

## Hubungan dengan proyek asal

Cloudpit adalah fork dari [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui), diterbitkan ke npm sebagai [`@yalehwang/cloudpit`](https://www.npmjs.com/package/@yalehwang/cloudpit). Fork ini berpisah dari proyek asal pada `v1.37.3` dan sejak itu mengembangkan penyedia, runtime sesi, dan permukaan ruang kerjanya sendiri. Pekerjaan proyek asal setelah pemisahan tidak digabungkan secara otomatis, dan cakupan npm `@cloudcli-ai` serta image Docker yang dibangun darinya adalah milik proyek asal, bukan repositori ini. Riwayat khusus fork berada di [CHANGELOG.md](../CHANGELOG.md) dan di [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

---

GNU Affero General Public License v3.0 atau lebih baru (AGPL-3.0-or-later) — lihat [LICENSE](../LICENSE) untuk teks lengkapnya, termasuk ketentuan tambahan pada Bagian 7.

- [Shared Instance security model](./security/shared-instance.md) · [operations runbook](./operations/shared-instance.md)
