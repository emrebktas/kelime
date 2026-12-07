# IELTS Listening bölümü — tasarım

## Amaç

Uygulamaya Okuma'nın yanında ayrı bir **Listening** bölümü eklenir. Cambridge IELTS kitaplarındaki listening testleri gerçek sesleriyle çözülür, puanlanır ve band skoru alınır. İçerik telifli olduğu için yalnızca kullanıcının kendi hesabında görünür. Hiçbir soru, transkript ya da ses repoya veya GitHub Pages'e girmez.

Kullanım yalnızca bilgisayarda (Chrome/Edge). Telefon desteği hedef değil.

## Hedefler

- Cambridge IELTS 14–20 Academic kitaplarındaki 28 test uygulamada hazır olur.
- İki çözme modu:
  - **Sınav modu:** Dört part sırayla ve bir kez çalar. Durdurma, geri sarma ve ileri atlama yoktur. Ses bitince cevaplar kontrol edilir.
  - **Pratik modu:** Sesi durdurup oynatmak, ±5 sn sarmak, part seçmek ve konum çubuğunu sürüklemek serbesttir.
- Kontrol sonrası doğru/yanlış işaretleri, doğru cevaplar ve Listening band skoru gösterilir. Her iki modda **transkript** de sonuçtan sonra açılır.
- Cevaplar ve sonuçlar mevcut senkron yapısıyla kullanıcının hesabında saklanır.

## Hedef olmayanlar

- Telefonda veya Android uygulamasında ses çalma.
- Seslerin Supabase'e yüklenmesi.
- 13 ve öncesi kitaplar (13'ün PDF'i taranmış görüntü; sonra ayrıca bakılır).
- Testi uygulama içinden yapay zekâyla PDF'ten üretmek (içeriği bu iş için elle hazırlıyoruz).

## Kaçınılacaklar

- Telifli içeriğin izlenen bir dosyaya girmesi (`web/content/`, `docs/` dahil). Test JSON'ları yalnızca gitignore'lu `listening-tests/` klasöründe durur.
- Sınav modunda cevap anahtarının ya da transkriptin ses bitmeden görünmesi.
- Mevcut Okuma testlerinin bozulması. Listening, Okuma'nın kodunu genişletir; Okuma'nın davranışı değişmez.

## Kısıtlar

- Supabase ücretsiz planı: 1 GB depolama. Sesler toplam ~1,1 GB, bu yüzden buluta gitmez.
- CSP `script-src 'self'`. Yeni harici kütüphane yok, yeni ağ adresi yok.
- `reading_tests.content` en fazla 600 KB. Gömülü harita/diyagram görselleri bu sınıra sığmalı (JPEG, ~1000 px genişlik).
- File System Access API (`showDirectoryPicker`) yalnızca Chromium tabanlı tarayıcılarda var. Klasör izni her oturumda bir kullanıcı tıklamasıyla yeniden onaylanır.

## Yaklaşımlar

1. **Sesler bilgisayarda, sorular hesapta (seçilen).** Sorular, cevap anahtarı ve transkript `reading_tests` tablosuna `kind: "listening"` olarak girer. Sesler kullanıcının bağladığı Cambridge klasöründen, kopyalanmadan çalınır.
   - Artısı: migration gerekmez, ses taşınmaz, sonuçlar yedeklenir.
   - Eksisi: her bilgisayarda klasörü bir kez bağlamak gerekir.
2. **Her şey tarayıcıda (Speaking gibi).** Paket ve sesler IndexedDB'ye kopyalanır. ~1,1 GB tarayıcıya yazılır, tarayıcı verisi silinirse sonuçlar da gider.
3. **Sesler sıkıştırılıp Supabase'e.** Her cihazda çalışır ama ffmpeg ve 1 GB sınırıyla uğraşmak gerekir. Telefon hedef olmadığı için gereksiz.

Kullanıcı 1'i seçti.

## Kararlaştırılanlar

- Veri yeri: `reading_tests` tablosu, `content.kind = "listening"`. Yeni migration yok, `kelime-ai` değişmez.
- Ses kaynağı: kullanıcının masaüstündeki `Cambridge` klasörü, uygulamada bir kez bağlanır.
- Kitaplar: 14–20 Academic, 28 test.
- Modlar: sınav + pratik, test başlarken seçilir. Transkript iki modda da sonuçtan sonra açılır.

## Tasarım

### İçerik biçimi

Mevcut `kelime-reading` biçimi genişletilir:

```json
{
  "format": "kelime-reading", "version": 1, "kind": "listening",
  "title": "Cambridge 18 · Listening Test 1",
  "source": "Cambridge IELTS 18 Academic",
  "minutes": 30,
  "parts": [{
    "title": "Part 1",
    "audio": "Cambridge IELTS BOOKS/Cambridge IELTS 18 Academic/Test 1 audios/Test 1 Part 1.mp3",
    "passage": [{ "label": "MAN", "text": "…transkript satırı…" }],
    "groups": [{ "type": "gap", "instructions": "…", "template": "… {{1}} …", "image": "data:image/jpeg;base64,…", "questions": [{ "n": 1, "answer": "…" }] }]
  }]
}
```

- `parts[].audio`: Cambridge klasörüne göre göreli yol.
- `parts[].passage`: Listening'de **transkript**. Konuşmacı adı `label` olur.
- `groups[].image`: harita/plan/diyagram etiketleme için PDF'ten kesilmiş görsel (isteğe bağlı, her soru tipinde grubun üstünde gösterilir). Harita soruları `matching` tipiyle yazılır.
- Soru tipleri değişmez: `gap` (form/not/tablo/akış şeması/cümle tamamlama), `mcq`, `mcq_multi`, `matching`, `short`.

### İçeriğin hazırlanması (tek seferlik, Claude yapar)

- `pdftotext` ile her kitabın listening sayfaları, audioscript'leri ve cevap anahtarı çıkarılır. Claude bunları okuyup her test için bir JSON yazar.
- Harita/diyagram sayfaları PDF'ten görüntüye çevrilip ilgili alan kesilir ve JSON'a gömülür.
- Dosyalar `listening-tests/c<kitap>-t<test>.json` olarak kaydedilir. `.gitignore`'a `listening-tests/` eklenir.
- Her JSON'da kontrol: 40 soru, 1–40 eksiksiz, her sorunun cevabı var, ses dosyası klasörde gerçekten var.
- Önce tek kitap (Cambridge 18) hazırlanır ve uygulamada denenir. Biçim oturunca kalan kitaplar yapılır.

### Uygulama

**Kenar çubuğu ve liste:** Okuma'nın altında yeni bir **Listening** girişi (`headphones` ikonu). Yeni görünüm `listenings`: yalnızca `kind: "listening"` testleri listeler. Okuma listesi artık listening testlerini göstermez. "+ Test ekle" birden fazla JSON dosyasını tek seferde içe aktarabilir. Aynı başlıklı test zaten varsa atlanır.

**Ses klasörü:** Listening sayfasının üstünde "Cambridge klasörünü bağla" düğmesi. `showDirectoryPicker()` ile alınan klasör tutamacı küçük bir IndexedDB'de (`kelime-listening`, yalnızca yerel) saklanır. Sonraki oturumlarda izin `requestPermission` ile, ilk "Başlat" tıklamasında yeniden istenir. Klasör bağlı değilse ya da dosya bulunamazsa, test sayfasında anlaşılır bir uyarı ve "Klasörü bağla" düğmesi çıkar.

**Test sayfası:** Mevcut `openReading` ekranı kullanılır. `kind === "listening"` iken üst çubuğun altına bir ses çubuğu eklenir.

- Hiç cevap yokken önce bir başlangıç kartı görünür: "Sınav modu" ve "Pratik modu" düğmeleri ve her birinin bir cümlelik açıklaması.
- **Sınav modu:** Part 1'den başlayıp dört part arka arkaya çalar. Çalan part'ın soruları otomatik açılır, kullanıcı diğer part'lara bakabilir. Çubukta yalnızca çalan part ve geçen/kalan süre görünür, kontrol düğmesi yoktur. Son part bitince 2 dakikalık gözden geçirme süresi başlar. Süre dolunca ya da kullanıcı "Kontrol et"e basınca cevaplar puanlanır. Sayfa kapanır veya yenilenirse sınav yarıda kalır. Geri dönüldüğünde kaldığı part'ın başından devam etme seçeneği sunulur.
- **Pratik modu:** Oynat/durdur, ±5 sn, konum çubuğu ve part seçimi var. Part sekmesi değişince o part'ın sesi yüklenir.
- Okuma'daki 60 dakikalık zamanlayıcı Listening'de gizlenir.
- Mod, cevaplarla birlikte `answers._mode` olarak saklanır. "Cevapları sıfırla" modu da sıfırlar ve başlangıç kartı geri gelir.

**Sonuç:** Mevcut `readingResult` kullanılır, band tablosu `kind`'a göre seçilir. Listening tablosu (40 soru): 39→9, 37→8.5, 35→8, 32→7.5, 30→7, 26→6.5, 23→6, 18→5.5, 16→5, 13→4.5, 11→4, 8→3.5, 6→3, 4→2.5. Kontrolden sonra Okuma'daki "Metin / Sorular" bölmesi "Transkript / Sorular" olarak görünür.

**Klavye ve geri:** Esc listeye döner (mevcut `readings` dalı gibi). Pratik modunda Boşluk oynat/durdur yapar, ama yalnızca odak bir metin kutusunda değilken. Sınav modunda bu kısayol yoktur.

**Servis çalışanı:** `web/sw.js` içindeki `CACHE` sürümü artırılır. Yeni JS dosyası açılırsa `ASSETS` listesine eklenir.

### Kod yerleşimi

Listening'e özgü kod (`showListenings`, klasör bağlama, ses çubuğu, sınav akışı) yeni bir `web/js/listening.js` modülünde durur ve `german.js`/`speaking.js` gibi `initListening(ctx)` kalıbıyla bağlanır. Ortak puanlama ve soru çizimi `app.js`'de kalır ve `ctx` üzerinden verilir.

## Kurucuya kalanlar

- Ses çubuğunun görsel düzeni (`ds.css` token'larıyla).
- Sınav modunda part arası kısa duraklama olup olmayacağı (kitap seslerinde talimatlar zaten içinde).
- Harita görsellerinin tam kırpma ve sıkıştırma ayarı.
- Klasör izni reddedilirse hangi metnin gösterileceği.
