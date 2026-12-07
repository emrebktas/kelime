# IELTS deneme sınavı (Listening + Reading + Writing) — tasarım

## Amaç ve neden
Kullanıcı gerçek IELTS'e hazırlanıyor. Bölümleri tek tek çözebiliyor; eksik olan, üç bölümü gerçek sınav sırasıyla, sürelerle ve ara vermeden tek oturumda yaşamak (zaman baskısı, dayanıklılık). Sonunda her bölümün bandı ve Speaking hariç tahmini genel band görülmeli.

## Hedefler
- Bir Cambridge kitap+test seçilir ("Cambridge 17 · Test 2"); Listening → Reading → Writing arka arkaya, kesin sürelerle çalışır.
- Katı mod (kullanıcının seçimi A): başladıktan sonra duraklatma yok; süre dolunca bölüm kendiliğinden biter ve sonrakine geçilir.
- Sayfa kapanır/yenilenirse sınav kaldığı yerden sürer (kullanıcının açık isteği).
- Sonuç sayfası: Listening ve Reading doğru sayısı + band, Writing Task 1/Task 2 yapay zekâ bandları, Writing bandı, tahmini genel band (Speaking hariç). Sonradan her bölüm cevaplarıyla incelenebilir.

## Hedef dışı
- Speaking.
- Kağıt sınavdaki 10 dk cevap aktarma süresi (bilgisayarlı sınav düzeni: Listening sonunda 2 dk gözden geçirme; mevcut davranış).
- Deneme geçmişinin cihazlar arası senkronu (geçmiş bu cihazda tutulur; bölümlerin cevapları ve yazılar zaten senkronlanır).
- Deneme süresinin çalışma sayacına eklenmesi.

## Anti-hedefler
- Cambridge içeriği repoya ya da herkese açık bir yere girmemeli (Writing soruları dahil). İçerik yalnızca kullanıcının hesabına, mevcut "JSON dosyası seç" yoluyla girer.
- Sınav sürerken yanlışlıkla çıkış/kontrol ile sınav bozulmamalı; ama kullanıcı isterse sınavı bilinçli olarak bırakabilmeli.
- Var olan Listening/Reading/Writing pratik kullanımını bozmamalı.

## Kısıtlar
- Düz ES modülleri, derleme yok; yeni modül `web/js/mock.js` (+ gerekirse `mock.css`), `initX(ctx)` kalıbı; SW `ASSETS` listesine eklenir, `CACHE` artırılır.
- Migration yok, edge function değişikliği yok. Writing soruları mevcut `reading_tests` tablosunda `content.kind = 'writing'` olarak durur.
- Listening sesi kullanıcının bağladığı Cambridge klasöründen çalar; klasör bağlı değilse deneme başlamaz.
- Yapay zekâ raporu `kelime-ai` `essay` eylemiyle (günlük kota geçerli); başarısız olursa sonuç sayfası Writing'i "rapor bekliyor" gösterir ve yeniden deneme sunar.

## Yaklaşımlar
1. **Ayrı deneme katmanı + mevcut ekranlar (seçilen).** `mock.js` oturumu yönetir; Listening ve Reading bugünkü test ekranında çalışır, üstüne sınav kilitleri gelir; Writing için `mock.js` kendi basit iki görevli ekranını çizer ve yazıları normal essay olarak kaydeder. Puanlama, ses çubuğu ve yazı raporu yeniden kullanılır. Bedeli: test ekranına "deneme sürüyor" kontrolleri eklemek.
2. Üç bölümü kendi içinde çizen ayrı ekran. Kilitlemesi kolay ama soru gösterimi, puanlama ve ses çubuğu ikinci kez yazılır. Reddedildi.

Kullanıcı 1'i seçti.

## Tasarım

### İçerik
- Deneme seti = aynı kitap+test numarasıyla eşleşen üç satır: `Cambridge N · Listening Test k`, `Cambridge N · Reading Test k`, `Cambridge N · Writing Test k` (başlık deseniyle eşlenir).
- Yeni Writing test biçimi (gitignore'daki `writing-tests/` klasöründe üretilir):
  `{ format: 'kelime-writing', version: 1, kind: 'writing', title, source, minutes: 60, task1: { prompt, image }, task2: { prompt } }` — `image` Task 1 grafiğinin data-URL JPEG'i.
- `normalizeReading` `kind: 'writing'` kabul eder (parts yerine task1/task2 doğrular). Okuma listesi writing testlerini göstermez; Listening listesi zaten yalnız listening gösterir.
- Writing dosyaları deneme sayfasındaki "+ Test ekle" ile eklenir (çoklu seçim; aynı başlık atlanır). Bu sayfa listening/reading JSON'larını da kabul eder (doğru bölüme gider).
- Cambridge 14 T4 ve 15–19 için Writing JSON'ları üretilir (21 deneme seti). Kitap 20 Reading anahtarı olmadığından deneme dışı.

### Görünümler (`state.view`)
- `mocks`: Kenar çubuğunda "Deneme sınavı" girişi. Hazır setler (üç parçası olanlar; eksik parça varsa neyin eksik olduğu), "Başlat" düğmesi, bu cihazdaki geçmiş denemeler (tarih, L/R/W/genel band).
- Başlatma onayı: kurallar (yaklaşık 2 saat 40 dk, duraklatma yok, Reading/Writing süresi sayfa kapalıyken de akar), ses klasörü kontrolü. Seçilen Listening/Reading testinde önceki cevap/sonuç varsa sıfırlanacağı söylenir.
- `mock-writing`: üstte sınav çubuğu (bölüm adı, kalan süre, "Bölümü bitir"), Task 1 / Task 2 sekmeleri, her birinde soru (Task 1'de görsel), metin alanı, canlı kelime sayısı (mevcut sayaçla).
- `mock-result`: bandlar, her bölüm için "İncele" (Reading/Listening testini işaretli açar, Writing yazısını raporuyla açar).

### Oturum ve devam
- `localStorage['kelime.mock']`: `{ active: { set, startedAt, stage: 'listening'|'reading'|'writing'|'scoring', readingDeadline, writingDeadline, essayIds }, history: [...] }`.
- Uygulama açıldığında aktif deneme varsa doğrudan o bölüme gider.
- Listening: mevcut sınav modu (`_mode: 'exam'`, `_examPart`) kullanılır; sayfa kapanırsa yarıda kalan part'ın başından devam eder (ses kapalıyken çalmaya devam edemez). Gözden geçirme bitince cevaplar puanlanır, işaretler gösterilmez, Reading başlar.
- Reading ve Writing: mutlak bitiş zamanı (`Date.now()` tabanlı). Sayfa kapalıyken süre akar (katı mod). Açıldığında süre dolmuşsa bölüm o anda biter.
- Sekme/sayfa görünmezken de bitiş kontrolü saniyede bir ve `visibilitychange`'te yapılır.

### Kilitler (deneme sürerken)
- Test ekranında geri düğmesi, "Kontrol et", test menüsü, Esc ve Android geri tuşu deneme moduna yönlenir; Listening ses çubuğunda pratik kontrolleri gizli.
- Kenar çubuğu ve diğer gezinme: toast "Deneme sınavı sürüyor" ve gezinme yapılmaz.
- Sınav çubuğu menüsünde "Denemeyi bırak" (onaylı): oturum `history`'ye "yarıda bırakıldı" olarak düşer.
- Reading'de "Bölümü erken bitir" onaylı olarak var (gerçek sınavda da erken teslim edilebilir); Listening'de yok.
- Cevaplar ve doğru/yanlış işaretleri sınav bitene kadar gösterilmez.

### Puanlama
- Listening/Reading: mevcut `readingResult` ve band tabloları.
- Writing: Task 1 ve Task 2 ayrı essay olarak kaydedilir (`task1`/`task2`, soru metni, Task 1 görseli) ve her biri için mevcut AI raporu istenir. Writing bandı = (T1 + 2×T2) / 3, en yakın 0,5'e.
- Genel (Speaking hariç) = üç bandın ortalaması; IELTS yuvarlaması (x.25 → x.5, x.75 → x+1). "Speaking hariç tahmin" diye etiketlenir.

## Benim kararlarım (kullanıcı onaylamadı, düzeltilebilir)
- Reading/Writing süresi sayfa kapalıyken de akar; Listening yarıda kalan part'ın başından sürer.
- Deneme geçmişi yalnız bu cihazda.
- Reading'de erken bitirme var, Listening'de yok.
- Deneme süresi çalışma sayacına eklenmez.

## Uygulayıcıya kalanlar
- Sınav çubuğunun görünümü (tasarım sistemi token'larıyla), metin ve uyarı cümleleri.
- `mock.js` iç yapısı ve app.js'ye eklenecek kancaların tam yeri.
