# IELTS Listening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cambridge 14–20 listening testleri, sesleri kullanıcının Cambridge klasöründen çalınarak, sınav ve pratik moduyla çözülebilir olsun.

**Architecture:** Testler `kelime-reading` biçiminde, `kind: "listening"` ile `reading_tests` tablosuna içe aktarılır. Ortak soru çizimi ve puanlama `app.js`'de kalır. Listening'e özgü kısımlar (liste, klasör bağlama, ses çubuğu, sınav akışı) yeni `web/js/listening.js` içinde, `initListening(ctx)` kalıbıyla durur.

**Tech Stack:** Düz ES modülleri, IndexedDB, File System Access API (`showDirectoryPicker`), HTMLAudioElement. İçerik hazırlığında `pdftotext`, `pdftoppm` ve Python (Pillow).

**Spec:** `docs/superpowers/specs/2026-12-07-ielts-listening-design.md`

## Global Constraints

- Telifli içerik (soru, transkript, görsel, ses) hiçbir izlenen dosyaya girmez. Test JSON'ları yalnızca `listening-tests/` klasöründe durur ve bu klasör gitignore'dadır.
- Yeni migration yok, `kelime-ai` değişmez.
- CSP `script-src 'self'` değişmez, harici kütüphane eklenmez.
- `content` en fazla 600 KB (gömülü görseller dahil).
- Tüm arayüz metinleri ve yorumlar Türkçe. Renkler `ds.css` token'larıyla verilir.
- `web/sw.js` içinde `CACHE` artırılır, `js/listening.js` dosyası `ASSETS` listesine eklenir.
- Projede test altyapısı yok. Doğrulama: içerik için Node doğrulama betiği, uygulama için tarayıcı önizlemesi (`web` launch config). Her denemeden önce SW kaydı silinir ve önbellek temizlenir.

## Review Focus

- Klasör bağlı değil, izin reddedildi ya da mp3 bulunamadı: test sayfası çökmeden uyarı ve "Klasörü bağla" düğmesi göstermeli (Task 3'te doğrulanır).
- Sınav modunda sayfa yenilenir: cevaplar kaybolmamalı, "Part N'den devam et" sunulmalı (Task 4).
- Sınav modu sürerken cevap anahtarı, işaretler veya transkript görünmemeli (Task 4).
- Aynı JSON ikinci kez içe aktarılır: kopya oluşmamalı (Task 2).
- Pratik modunda metin kutusunda Boşluk'a basılır: sesi durdurmamalı, boşluk yazmalı (Task 3).

---

### Task 1: Cambridge 18 içeriği ve doğrulayıcı

**Files:**
- Modify: `.gitignore` (bölüme `listening-tests/` ekle)
- Create: `listening-tests/validate.mjs` (gitignore'lu)
- Create: `listening-tests/c18-t1.json` … `c18-t4.json` (gitignore'lu)

**Interfaces:**
- Produces: spec'teki biçimde JSON dosyaları: `parts[].audio` (Cambridge klasörüne göre göreli yol, `/` ayraçlı), `parts[].passage` (transkript), `groups[].image` (isteğe bağlı data URL).

- [ ] `validate.mjs <dosyalar…> --root <Cambridge yolu>`: Her dosya için kontrol eder: `kind === 'listening'`, 4 part var, soru numaraları tam olarak 1–40 ve tekrarsız, her sorunun `answer`'ı var, `gap` şablonundaki her `{{n}}` bir soruya karşılık geliyor, her `audio` dosyası diskte var, JSON boyutu ≤ 600 000 bayt. Hata bulursa çıkış kodu 1 olur.
- [ ] Doğrulayıcıyı geçersiz bir örnekle çalıştır (soru eksik): FAIL beklenir.
- [ ] Cambridge 18'in listening sayfalarını, audioscript'lerini ve cevap anahtarını `pdftotext -layout` ile çıkar. Harita veya diyagram içeren sayfaları `pdftoppm` ile görüntüye çevir. İlgili alanı kesip ~1000 px genişlikte, JPEG kalite 70 olarak base64'e gömül.
- [ ] Dört test JSON'unu yaz.
- [ ] `node listening-tests/validate.mjs listening-tests/c18-*.json --root "C:/Users/bktss/Desktop/Cambridge"` çalıştır: 4 dosya OK beklenir.
- [ ] `git status --short` çıktısında `listening-tests/` görünmemeli. Ardından yalnızca `.gitignore`'u commit et.

### Task 2: Listening listesi, gezinti, çoklu içe aktarma, band tablosu

**Files:**
- Create: `web/js/listening.js`
- Modify: `web/js/app.js`: `showReadings` filtresi, `readingResult` band seçimi, `data-act` switch, Esc ve Android geri dalları, `renderSidebar` aktif durum, `onRemoteChange`, içe aktarma
- Modify: `web/index.html` (kenar çubuğu girişi `#nav-listening`)

**Interfaces:**
- Produces: `initListening(ctx)` → `{ showListenings(), onOpen(test), onLeave() }`. `ctx` şunları içerir: `{ store, main, $, $$, esc, ic, ICON, toast, renderSidebar, setTitle, leaveStudy, openReading, state, readingResult }`.
- Produces: `LISTENING_BANDS = [[39,9],[37,8.5],[35,8],[32,7.5],[30,7],[26,6.5],[23,6],[18,5.5],[16,5],[13,4.5],[11,4],[8,3.5],[6,3],[4,2.5]]`. `readingResult(content, answers)` bu tabloyu `content.kind === 'listening'` iken kullanır.
- Produces: `state.view` değerleri `'listenings'` ve test sayfası için mevcut `'reading'`.

- [ ] `showReadings` yalnızca `kind !== 'listening'` testlerini listeler.
- [ ] `showListenings()`: başlık "Listening", alt satır "IELTS Listening · N test". Listede yalnızca listening testleri; kartlar Okuma'daki biçimde. Liste boşsa açıklayıcı bir boş durum gösterir.
- [ ] "+ Test ekle" (`data-act="listening-import"`) `multiple` dosya seçimi açar. Her dosya `normalizeReading` ile okunur. `title` aynı olan mevcut bir test varsa o dosya atlanır. Sonuçta "X test eklendi, Y zaten vardı" toast'ı gösterilir.
- [ ] Test sayfasında listening iken geri düğmesi ve Esc `listenings`'e döner.
- [ ] Önizlemede doğrula: c18 dosyalarını içe aktar → 4 test listelenir. Aynı dosyaları tekrar aktar → "0 test eklendi, 4 zaten vardı". Okuma listesinde bu testler görünmez. Konsolda hata yok.
- [ ] Commit: `Listening: liste, gezinti ve çoklu içe aktarma`

### Task 3: Klasör bağlama ve pratik modu ses çubuğu

**Files:**
- Modify: `web/js/listening.js`, `web/js/app.js` (`openReading` içine ses çubuğu yuvası `#ls-bar`), `web/css/app.css` veya `ds.css` (çubuk stili)

**Interfaces:**
- Produces: `getRootHandle({ prompt }) → FileSystemDirectoryHandle | null`. Tutamaç IndexedDB `kelime-listening` / store `handles` / key `root` içinde saklanır. `prompt: true` iken `requestPermission({mode:'read'})` çağrılır.
- Produces: `audioUrl(relPath) → Promise<string>`. Yolu `/` ile bölüp `getDirectoryHandle`/`getFileHandle` ile ilerler ve `URL.createObjectURL(file)` döndürür. Önceki URL'yi `revokeObjectURL` ile bırakır. Dosya yoksa `Error('Ses dosyası bulunamadı: <yol>')` fırlatır.

- [ ] Listening sayfasında "Cambridge klasörünü bağla" düğmesi; bağlıysa klasör adı ve "Değiştir" görünür. `showDirectoryPicker` yoksa: "Bu tarayıcı klasör erişimini desteklemiyor; Chrome ya da Edge kullan."
- [ ] Pratik çubuğu: oynat/durdur, −5 sn, +5 sn, konum çubuğu, süre etiketi. Part sekmesi değişince o part'ın sesi yüklenir.
- [ ] Boşluk tuşu, odak `input`, `select` veya `textarea` değilken oynat/durdur yapar.
- [ ] Hata durumu: izin yok ya da dosya yok → çubuğun yerinde uyarı ve "Klasörü bağla" düğmesi. Sayfa çalışmaya devam eder.
- [ ] Önizlemede doğrula: klasör bağlıyken Part 2 sesi yüklenir (`audio.duration > 0`). Bağlantı silinince uyarı görünür. Metin kutusunda Boşluk sesi durdurmaz.
- [ ] Commit: `Listening: Cambridge klasörü bağlama ve pratik modu ses çubuğu`

### Task 4: Başlangıç kartı, sınav modu, transkript

**Files:**
- Modify: `web/js/listening.js`, `web/js/app.js` (`openReading`: listening için zamanlayıcıyı gizle; kontrol sonrası bölme etiketi "Transkript")

**Interfaces:**
- Consumes: `audioUrl`, `getRootHandle` (Task 3), `readingResult` (Task 2).
- Produces: `answers._mode ∈ {'exam','practice'}` ve `answers._examPart` (sınavda en son başlayan part'ın indeksi). Bu alanlar puanlamada yok sayılır (`allQuestions` yalnızca soru anahtarlarına bakar).

- [ ] Hiç cevap ve mod yokken soruların yerine başlangıç kartı gösterilir: "Sınav modu" ("Dört part bir kez, durdurmadan çalar.") ve "Pratik modu" ("Sesi durdurup geri sarabilirsin.").
- [ ] Sınav: Part 1'den başlar, `ended` olayında sıradaki part çalar ve o part'ın soruları açılır. Çubukta yalnızca part adı ve geçen/kalan süre görünür. Son part bitince 2:00 geri sayım başlar; süre bitince ya da "Kontrol et"e basılınca puanlanır. Sınav sürerken "Kontrol et" düğmesi "Sınavı bitir" olarak görünür ve onay ister.
- [ ] Sınav sürerken transkript bölmesi ve işaretler görünmez.
- [ ] Yenileme veya geri dönüş: `_mode === 'exam'` ve sonuç yokken "Part N'in başından devam et" kartı çıkar (N = `_examPart + 1`).
- [ ] Kontrolden sonra bölme sekmeleri görünür hale gelir: "Transkript / Sorular". Transkript konuşmacı etiketleriyle gösterilir.
- [ ] "Cevapları sıfırla" `_mode` ve `_examPart`'ı da siler, başlangıç kartı geri gelir.
- [ ] Önizlemede doğrula (sesi `playbackRate = 16` ile hızlandırarak): sınav dört part'ı sırayla çalar, 2 dakikalık sayaç çıkar. Ortada yenilenince devam kartı görünür. Bitince band hesaplanır ve transkript açılır. Pratik modunda sonuçtan önce transkript yoktur.
- [ ] Commit: `Listening: sınav modu, başlangıç kartı ve transkript`

### Task 5: SW ve son kontrol

- [ ] `web/sw.js`: `CACHE` bir artırılır, `ASSETS` listesine `./js/listening.js` eklenir.
- [ ] Temiz önbellekle uçtan uca doğrulama ve ekran görüntüsü.
- [ ] Commit: `Listening: servis çalışanı sürümü`. Push etme; push kullanıcının onayıyla yapılır.

### Task 6: Kalan kitaplar (14, 15, 16, 17, 19, 20)

- [ ] Her kitap için Task 1'in içerik adımları uygulanır. Ses yolları kitap klasörlerindeki gerçek dosya adlarından alınır. Örneğin 14'te `C14T1S3.mp3` gibi adlar ve eksik dosyalar olabilir; eksikler kullanıcıya bildirilir.
- [ ] `node listening-tests/validate.mjs listening-tests/*.json --root …` çalıştır: tüm dosyalar OK beklenir.
- [ ] Kullanıcı dosyaları uygulamadan içe aktarır.
