# FSP röntgen + örnek çözüm – uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** FSP simülasyonuna gerçek röntgen görüntüsü ve değerlendirmeye ayrıntılı açıklama + baştan sona örnek eklemek.

**Architecture:** Görüntü eşlemesi vakadan ayrı bir JSON'da durur (vaka kimliği → görüntü); böylece eski denemeler de görüntüyü alır. Saf yardımcılar `fsp-xray.js` içinde, `node --test` ile sınanır. Örnek çözüm `fsp-ai` içinde ayrı `muster` işlemidir.

**Tech Stack:** Derlemesiz ES modülleri, Supabase Edge Function (Deno), Gemini.

**Spec:** docs/superpowers/specs/2027-01-01-fsp-roentgen-muster-design.md

## Global Constraints
- Arayüz, yorum ve commit Türkçe. Renkler yalnızca tasarım belirteçlerinden.
- CSP `img-src 'self'`: görüntüler `web/content/xray/` altında, en çok 1400 px JPEG.
- `web/sw.js` `CACHE` artırılır; yeni dosyalar `ASSETS`'e girer.
- Lisans: yalnızca CC0/PD/CC BY/CC BY-SA; kaynak ve değişiklik (kırpma) yazılır.

## Review Focus
- Eski rapor (yeni alanlar yok) → hatasız açılır.
- Sunucuda eski `fsp-ai` (`muster` bilinmiyor) → rapor durur, anlaşılır hata ve düğme kalır.
- Görüntüsü olmayan vaka → yazılı bulgu bugünkü gibi görünür.
- Tam sınav sürerken gizli bulgu hiçbir yerden açılamaz.
- Büyütülmüş görüntüde Esc / geri → yalnız görüntü kapanır, sınavdan çıkılmaz.

### Task 1: Görüntüler ve eşleme
**Files:** Create `web/content/xray/*.jpg`, `web/content/fsp-xray.json`, `web/js/fsp-xray.js`, `tests/fsp-xray.test.mjs`
**Interfaces:** Produces `splitBefund(text) → {roentgen, klinisch}`, `xrayFor(data, caseId) → image|null`; JSON `{images:{key:{file,art,alt,zeigt,credit,license,licenseUrl,source,changes}}, cases:{caseId:{img,hinweis?}}}`.
- [ ] Test: bulgu ayrımı; "Klinisch" ile başlayan metin; eşlemedeki her dosya var, lisans alanı dolu; bilinmeyen vaka `null`.
- [ ] Uygula, `node --test tests/fsp-xray.test.mjs` geçer.

### Task 2: Görüntüyü göster
**Files:** Modify `web/js/fsp.js` (`load`, `sideHtml`, `prepHtml`, `examSideHtml`, `reportHtml`, `onClick`, `fspBack`), `web/fsp-exam.css`, `web/sw.js`
- [ ] Ortak `befundHtml(caseId, c, mode)`; büyütme `<dialog>` ile.
- [ ] Tarayıcı: hazırlık, Teil 2, Teil 3, sonuç, görüntüsüz vaka, Esc.

### Task 3: Ayrıntılı değerlendirme ve örnek
**Files:** Modify `supabase/functions/fsp-ai/index.ts`, `web/js/fsp.js`
**Interfaces:** `evaluate` cevabında `korrekturen[].beispiel`, `fehlend_so[]`; `POST {action:'muster', part, case, konjunktiv}` → `{muster:{hinweis, dialog:[{rolle,text}], abschnitte:[{name,text}]}}`; istemci `report.muster` olarak saklar.
- [ ] Uygula; `deno check index.ts` geçer.
- [ ] Tarayıcı: sahte cevaplarla üç bölüm ve tam sınav; hata yolu; eski rapor.
