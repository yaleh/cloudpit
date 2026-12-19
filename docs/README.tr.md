<!-- cloudpit-translation-banner -->
> **İngilizce [README](../README.md) çevirisidir.** `source-commit: 9d70b0b4878fa2b48e5097cdfcd17cf1b3e940e6` · `source-date: 2026-12-16` · Kurulum: `npx @yalehwang/cloudpit`.

<div align="center">
  <h1>Cloudpit</h1>
  <p><b>Yedi yapay zekâ kodlama ajanı için kendi sunucunda barındırılan bir web arayüzü.</b><br>
  Ajanlarının çalıştığı makinede çalıştır, sonra projelerini, oturumlarını ve ajan yapılandırmanı bir
  masaüstü tarayıcısından ya da telefondan kullan.</p>
  <p>
    <a href="https://github.com/yaleh/cloudpit/releases">Sürümler</a> ·
    <a href="https://github.com/yaleh/cloudpit/issues">Sorunlar</a> ·
    <a href="./README.md">Belgeler</a> ·
    <a href="../CONTRIBUTING.md">Katkıda bulunma</a>
  </p>
  <p><sub><a href="../README.md">English</a> · <a href="./README.ru.md">Русский</a> · <a href="./README.de.md">Deutsch</a> · <a href="./README.ko.md">한국어</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.ja.md">日本語</a> · <b>Türkçe</b></sub></p>
</div>

## Ana ekran görüntüsü

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./screenshots/chat-dark.png">
    <img src="./screenshots/chat-hero.png" alt="Düşünme satırları, araç satırları ve besteci içeren bir Cloudpit konuşması" width="1200">
  </picture>
</p>

<p align="center">
  <img src="./screenshots/mobile-chat.png" alt="Aynı konuşma bir telefonda" width="260">
</p>

Bu sayfadaki ve kılavuzlardaki her görsel, çalışan izole bir demo örneğinden alınmıştır. Her
ekran görüntüsünün alındığı rota ve tema ile birlikte tam küme
[ekran görüntüsü galerisinde](./user/screenshots.md) yer alır.

## Neden Cloudpit

Cloudpit, hâlihazırda kullandığın kodlama ajanlarının üzerine tek bir web arayüzü koyar. Makinede
zaten bulunan projeleri ve konuşmaları keşfeder, ajanların kendi ayarlarını ve kimlik bilgilerini
korur ve bir terminalin sana vermediği kısımları ekler:

- **Yedi ajan, tek çalışma alanı.** Claude Code, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek ve
  Antigravity aynı oturum listesini, model seçicisini ve transkripti paylaşır.
- **Kalıcı oturumlar.** Her mesajda başlangıç maliyeti ödemek yerine bir ajan sürecini turlar
  arasında canlı tut; durum çubuğu, boşta kalma üst sınırı ve sürece ulaşan girdiyle birlikte.
- **Sohbetin ötesindeki görünümler.** Dosyalar ve sürüm kontrolü, tarayıcı oturumları, görev
  panoları, bir mimari grafiği ve tanılama aynı oturumdaki sekmelerdir.
- **Her yerden kullan.** Düzen bir telefona uyum sağlar ve sunucu kendi ters vekil sunucun ve TLS'in
  arkasında durabilir.
- **Tasarımı gereği kendi sunucunda.** Proje dosyaları, ajan kimlik bilgileri ve transkriptler
  ajanların zaten tuttuğu yerde kalır; Cloudpit bunlara sahip olmak yerine dizinler.

## Hızlı başlangıç

**Node.js 22 veya daha yenisi** ve kurulup oturum açılmış en az bir kodlama ajanı CLI'si gerekir.

```bash
npx @yalehwang/cloudpit
```

Ya da global kur ve elinin altında tut:

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

`http://localhost:3001` adresini aç. İlk başlatma tek hesabı oluşturur, ardından Git kimliğin ve
isteğe bağlı ajan oturum açmaların için kısa bir ilk kurulum sihirbazı çalıştırır. Mevcut projeler
ve oturumlar otomatik olarak keşfedilir — içe aktarılacak bir şey yoktur.

Bu depodan iki isteğe bağlı paketleme yolu gelir: deneysel Docker korumalı alan çalıştırıcısı
(`npx @yalehwang/cloudpit sandbox ~/my-project`, bkz. [docker/](../docker/)) ve
[GitHub Releases](https://github.com/yaleh/cloudpit/releases) üzerinden Windows masaüstü tepsi
uygulaması.

Kalıcı bir kurulum için [Dağıtım](./admin/deployment.md),
[Yapılandırma](./reference/configuration.md) ve
[Veri ve yedekleme](./admin/data-and-backup.md) adımlarını izle.

## Desteklenen ajanlar

Cloudpit yedi sağlayıcı çalışma zamanı gönderir. Bir oturum, onu başlatan ajana aittir ve her ajanın
CLI'si kendi kimlik bilgilerini, yapılandırmasını ve transkript dizinini korur.

| Ajan | Çalışma zamanı kimliği | Yaşam döngüsü | Notlar |
| --- | --- | --- | --- |
| Claude | `claude` | çalıştırma başına veya kalıcı | Claude Code CLI; varsayılan ajan |
| Codex | `codex` | çalıştırma başına veya kalıcı | OpenAI Codex CLI |
| Cursor | `cursor` | yalnızca çalıştırma başına | Cursor CLI |
| OpenCode | `opencode` | yalnızca çalıştırma başına | OpenCode CLI |
| CodeBuddy | `codebuddy` | yalnızca kalıcı | salt okunur yüzey ve kalıcı bir ACP ana bilgisayarı |
| DeepSeek | `dsh` | yalnızca kalıcı | tek bir paylaşılan DSH ana bilgisayarı |
| Antigravity | `agy` | yalnızca kalıcı | Antigravity CLI kataloğu |

Akıl yürütme düzeyleri, izin modları, model katalogları ve ajan başına oturum açma akışı farklıdır;
tam yetenek matrisi
[Sağlayıcılar ve modeller kılavuzunda](./user/providers-and-models.md), kararlı kopya ise
[Sağlayıcılar başvurusunda](./reference/providers.md) durur.

## Özellik turu

| Alan | Ne elde edersin | Kılavuz |
| --- | --- | --- |
| Sohbet ve besteci | Düşünme ve araç satırlarıyla akış transkriptleri, ekler, yanıt önerileri ve izin bilen bir besteci | [Sohbet ve besteci](./user/chat-and-composer.md) |
| Kalıcı oturumlar | Oturum başına tek uzun ömürlü ajan süreci; durum çubuğu ve boşta kalma üst sınırıyla | [Kalıcı oturumlar](./user/resident-sessions.md) |
| Ses | Yapılandırılabilir bir tanıyıcı üzerinden dikte; gerçek zamanlı yakalama yolu dahil | [Ses](./user/voice.md) |
| Dosyalar ve sürüm kontrolü | Proje ağacı, kod düzenleyici, Git durumu, dallar, geçmiş ve çalışma ağaçları | [Çalışma alanı sekmeleri](./user/workspace-tabs.md) |
| Tarayıcı | Canlı görünüm ve denetimlerle ajan tarafından yönetilen tarayıcı oturumları | [Çalışma alanı sekmeleri](./user/workspace-tabs.md) |
| Görevler | İsteğe bağlı TaskMaster entegrasyonu | [Çalışma alanı sekmeleri](./user/workspace-tabs.md) |
| Eklentiler | Üçüncü taraf sekmeler, arka uç hizmetleri ve entegrasyonlar | [Ayarlar ve tanılama](./user/settings-and-diagnostics.md) |
| Çıkarım | Kodlama oturumu olmayan LLM destekli özellikler için tek paylaşılan uç nokta ve iki sabit profil | [Sağlayıcılar ve modeller](./user/providers-and-models.md) |
| Cockpit | Çalışan işler için filo düzeyinde dikkat görünümü | [Cockpit](./user/cockpit.md) |
| Quay | Bir projenin görev panosu ve işin geçtiği durumlar | [Quay](./user/quay.md) |
| Mimari | Oturum için dosya ve varlık grafiği | [Mimari](./user/architecture.md) |
| Tanılama | Özellik sağlığı, günlükler ve son hatalar | [Ayarlar ve tanılama](./user/settings-and-diagnostics.md) |

## Çalışma alanı yüzeyleri

Bir oturumun içinde sekme şeridi şu görünümleri gösterir:

| Yüzey | Ne gösterir | Ne zaman görünür |
| --- | --- | --- |
| Sohbet | Konuşma; her zaman ilk | Her zaman |
| Quay | Projenin görev panosu | Projede `.quay/config.yml` varsa |
| Mimari | Dosya ve varlık grafiği | Projede bir ArchGuard analiz dizini varsa |
| Dosyalar | Proje ağacı ve kod düzenleyici | Her zaman |
| Sürüm kontrolü | Git durumu, dallar, geçmiş ve çalışma ağaçları | Her zaman |
| Tarayıcı | Ajanların açtığı tarayıcı oturumları | Ayarlarda tarayıcı etkinse |
| Görevler | TaskMaster görevleri | Ayarlarda TaskMaster etkinse |
| Kabuk | Proje dizininde bir terminal | Her zaman; kalıcı oturumlarda devre dışı |
| Eklenti sekmeleri | Etkin her eklentinin kendi görünümü | Eklenti kurulu ve etkinse |

Ayarların 14 bölümü vardır: Ajanlar, Görünüm, Bu cihaz, Git, API ve belirteçler, Ses, Görevler,
Çıkarım, Cockpit, Tarayıcı, Eklentiler, Bildirimler, Hakkında ve Tanılama.
[Ayarlar ve tanılama](./user/settings-and-diagnostics.md) her birini ele alır.

## Yapılandırma ve veri

Sunucu `SERVER_PORT` (varsayılan `3001`), `HOST` (varsayılan `0.0.0.0`; yerel kalmak için
`127.0.0.1` ayarla), `DATABASE_PATH`, `CLOUDPIT_HOME` ve sağlayıcıya özel ana dizinleri okur.
[Yapılandırma başvurusu](./reference/configuration.md) tam kümeyi, varsayılanlarını ve öncelik
kurallarını listeler.

Kalıcı durum `~/.cloudpit` altında, ayarlanmışsa `$CLOUDPIT_HOME` altında durur. `auth.db` hesabı,
proje ve oturum dizinini, ayarları, OAuth belirteçlerini ve gözlem durumunu ekler ve ses verilerinin
yanında tutar. Sunucu ilkesi `~/.config/cloudpit/server.settings.json` konumundaki ayrı bir dosyadır.

Proje dosyaları ve ajan transkriptleri Cloudpit'e **ait değildir**: ajanların kendi dizinlerinde
kalır ve oturum dizini yalnızca onlara işaret eder. Tam düzen, neyin yedekleneceği ve geri
yüklemenin nasıl işlediği için [Veri ve yedekleme](./admin/data-and-backup.md) bölümüne bak.

## Güvenlik

Cloudpit **tek kullanıcılı, kendi sunucunda barındırılan** bir uygulamadır. İlk kayıt tek hesabı
oluşturur; sonraki her istek o hesabın belirtecine kapsanır.

- **Bağla ve kimlik doğrula.** Varsayılan `HOST=0.0.0.0` olduğundan ağındaki bir telefon
  bağlanabilir. Buna gerek yoksa `HOST=127.0.0.1` ayarla ve portu dışarı açmadan önce önüne TLS'li
  bir ters vekil sunucu koy. Bkz. [Kimlik doğrulama ve erişim](./admin/auth-and-access.md) ve
  [Dağıtım](./admin/deployment.md).
- **Ajan kimlik bilgileri ajanlarda kalır.** Oturum açmalar her sağlayıcının kendi kimlik bilgisi
  deposuna yazılır; Cloudpit hesabı vekil olarak kullanmaz. Cloudpit'in kendi API anahtarları ve
  kişisel erişim belirteçleri **Ayarlar → API ve belirteçler** altında durur.
- **Kalıcı oturumlar sunucunun güven sınırını paylaşır.** Kalıcı bir ajan süreci sunucunun işletim
  sistemi kullanıcısı olarak çalışır. Kalıcı modu yalnızca güvendiğin projeler ve makineler için
  etkinleştir.
- **Veri kökünü özel tut.** `auth.db` hesabı, API anahtarlarını ve OAuth belirteçlerini içerir; onu
  herhangi bir kimlik bilgisi deposu gibi yedekle ve erişimi kısıtla.

Durum düzeni için [Veri ve yedekleme](./admin/data-and-backup.md), sağlamlaştırılmış bir kurulum
için [Dağıtım](./admin/deployment.md) bölümüne bak.

## Geliştirme

```bash
npm install
npm run dev        # :3001 üzerinde sunucu ve Vite geliştirme sunucusu
npm run build      # istemci paketi ve sunucu derlemesi
npm test           # sunucu ve betik test paketleri
npm run typecheck  # kök, sunucu ve betikler için TypeScript projeleri
```

Sunucu ve betikler TypeScript'tir (veya `scripts/` altında sıkı denetlenen JavaScript) ve bir
React/Vite istemcisiyle gelir. Geliştirme işi `tasks/`, `goals/` ve `adr/` altında görev, hedef ve
karar kayıtları olarak izlenir. [CONTRIBUTING.md](../CONTRIBUTING.md) ile başla, ardından
[belge dizini](./README.md) ve
[sohbet çalışma zamanı mimarisi](./architecture/README.md).

Belge kontrolleri düz Node betikleridir; örneğin
`node scripts/docs-check.mjs --scope readme` ve
`node scripts/docs-check.mjs --scope screenshots`.

## Sürüm yayınlama

Sürümler `develop` dalından `.github/workflows/` altındaki iki elle tetiklenen iş akışıyla kesilir:

1. **Release** — sürümü release-it ile yükseltir, [CHANGELOG.md](../CHANGELOG.md) dosyasını
   günceller, `vX.Y.Z` etiketini atar, GitHub Release'i oluşturur ve `@yalehwang/cloudpit`
   paketini npm'e yayınlar.
2. **Desktop Release** — o etiket için Windows tepsi uygulamasını ve yerel sunucu çalışma zamanını
   derler ve sürüme ekler.

Sürüm geçmişi [CHANGELOG.md](../CHANGELOG.md) dosyasında ve
[GitHub Releases](https://github.com/yaleh/cloudpit/releases) üzerinde yaşar.

## SSS

<details>
<summary>Ayrıca bir yapay zekâ aboneliğine ihtiyacım var mı?</summary>

Evet. Cloudpit model değil, arayüzdür. Claude, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek veya
Antigravity için kendi ajan hesabını ya da API erişimini getirirsin.

</details>

<details>
<summary>Telefonumda kullanabilir miyim?</summary>

Evet. Sunucuyu kendi makinende çalıştır ve telefondan `http://<ip-adresin>:3001` adresini aç. Düzen;
kompakt bir üst çubuğa, alt görünüm seçicisine ve telefona uygun bir besteciye geçer.

</details>

<details>
<summary>Cloudpit konuşmalarımın kendi kopyasını tutar mı?</summary>

İkinci bir transkript değil, bir dizin tutar. Projeler ve oturumlar ajanların kendi
dizinlerinden keşfedilir; Cloudpit veritabanını silmek o transkriptleri silmez.

</details>

<details>
<summary>Arayüzde yaptığım değişiklikler ajan kurulumumu etkiler mi?</summary>

Evet. Arayüzde değiştirdiğin MCP sunucuları, izinler ve sağlayıcı ayarları, ajanların yerel olarak
okuduğu aynı yapılandırmaya yazılır; bunun tersi de geçerlidir.

</details>

<details>
<summary>Bir hatayı nereye bildiririm?</summary>

[github.com/yaleh/cloudpit/issues](https://github.com/yaleh/cloudpit/issues) adresinde bir sorun
aç. Sürüm numarasını, ilgili sağlayıcıyı ve sunucu günlüğünden ilgili satırları ekle.

</details>

## Upstream ile ilişki

Cloudpit, [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui) projesinin bir
çatalıdır ve npm'de [`@yalehwang/cloudpit`](https://www.npmjs.com/package/@yalehwang/cloudpit)
olarak yayımlanır. Çatal, `v1.37.3` sürümünde upstream'den ayrıldı ve o zamandan beri kendi
sağlayıcılarını, oturum çalışma zamanını ve çalışma alanı yüzeylerini geliştirdi. Ayrılmadan
sonraki upstream çalışması otomatik olarak birleştirilmez ve `@cloudcli-ai` npm kapsamı ile ondan
derlenen Docker imajları upstream'e aittir, bu depoya değil. Çatala özgü geçmiş
[CHANGELOG.md](../CHANGELOG.md) dosyasında ve
[GitHub Releases](https://github.com/yaleh/cloudpit/releases) üzerinde yaşar.

---

GNU Affero General Public License v3.0 veya sonrası (AGPL-3.0-or-later) — Bölüm 7 kapsamındaki ek
koşullar dahil tam metin için [LICENSE](../LICENSE) dosyasına bak.

- [Shared Instance security model](./security/shared-instance.md) · [operations runbook](./operations/shared-instance.md)
