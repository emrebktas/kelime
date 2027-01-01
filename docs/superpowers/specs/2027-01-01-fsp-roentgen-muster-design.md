# FSP: röntgen görüntüsü ve ayrıntılı değerlendirme – tasarım

Tarih: 2027-01-01 · Durum: onaylandı (sohbette)

## Amaç
Simülasyonda aday, gerçek sınavdaki gibi röntgeni kendisi yorumlasın. Değerlendirme yalnızca yanlışı göstermesin; doğrusunu açıklasın ve sonunda baştan sona bir örnek versin.

## Yaklaşımlar
1. **Açık lisanslı gerçek röntgen (seçildi):** gerçekçi; her vakaya uygun görüntü bulunmaz.
2. Görselleri kullanıcı yükler: en uygun seçim, ama hazırlık yükü kullanıcıda.
3. Şematik çizim: vakaya birebir uyar, gerçek röntgen okumayı öğretmez.

## Görüntü
- Kaynak: Wikimedia Commons ve açık erişimli makaleler; yalnızca CC0, kamu malı, CC BY, CC BY-SA. NC/ND alınmaz. Hasta adı görünen yer kırpılır, ipucu veren ok/işaretli görüntü alınmaz.
- Görüntü yalnızca diş/bölge ve ana bulgu vakayla uyuşuyorsa eşlenir. Küçük farklar `hinweis` alanında yazılır ve yapay zekâya da iletilir.
- Eşleşmeyen vakalar ve yapay zekânın ürettiği vakalar bugünkü gibi yazılı kalır.
- Görünür: sınav hazırlığı, Teil 2, Teil 3. Dokununca büyür. Altında kaynak ve lisans yazar.
- Görüntü varsa yazılı **röntgen** bulgusu gizlenir; klinik bulgular hep görünür. Tek bölümde "Bulguyu göster" ile açılır, tam sınavda ancak sonuçta görünür.

## Değerlendirme
- `korrekturen`: ne yanlış, neden, kural ve ek örnek cümle (`beispiel`).
- `fehlend` düz metin listesi kalır (eski raporlar ve tam sınav özeti kullanıyor). Yeni `fehlend_so`: `{punkt, formulierung}`; eksik noktanın nasıl sorulacağı/söyleneceği.
- Rapordan sonra ayrı `muster` isteğiyle "Baştan sona örnek": Teil 1 tam görüşme, Teil 2 tam Arztbrief, Teil 3 sunum + sorular ve cevaplar. Hata olursa rapor etkilenmez, "Örneği hazırla" düğmesi kalır.
- Eski raporlar ve eski sunucu sürümü bozulmadan çalışır.

## Kapsam dışı
Kullanıcının görüntü yüklemesi, yapay zekâyla görüntü üretimi.

Güncelleme (2027-01-01): Teil 1'de de röntgen ve klinik bulgu görünür (sınavda yazılı röntgen bulgusu gizli, tek başına çalışmada açılır kutuda).
