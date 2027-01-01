# Admin paneli – uygulama planı

**Hedef:** Yalnızca adminin gördüğü kullanıcı listesi, kişi sayfası, askıya alma ve yapay zekâ sınırı.

**Tasarım:** `docs/superpowers/specs/2027-01-01-admin-paneli-design.md`

**Kısıtlar:** Türkçe metin; `ds.css` değişkenleri; derleme adımı yok; commit, push ve canlı yayın kullanıcı istemeden yapılmaz.

## Görev 1: Migration
Dosyalar: `supabase/migrations/20270101000000_admin.sql`, `tests/admin-rpc.test.mjs`

Arayüz (hepsi `jsonb` döner, `is_admin` hariç):
- `is_admin() → boolean`
- `admin_users(p_days int = 28)`
- `admin_user(p_user uuid, p_days int = 28, p_tz text = 'UTC')`
- `admin_log_list(p_user uuid = null, p_limit int = 200)`
- `admin_suspend(p_user uuid, p_suspend boolean, p_reason text = '')`
- `admin_set_limits(p_user uuid, p_ai int = null, p_fsp int = null)`

Test (yerel Supabase'e doğrudan HTTP; sunucu tanımlı değilse atlanır):
- [x] oturumsuz ve normal kullanıcı her RPC'de ve üç tabloda reddedilir
- [x] `user_metadata` ile admin olunamaz
- [x] admin listeyi görür; yanıtta mesaj ve yazı metni yoktur
- [x] askı: giriş ve yenileme kapanır; geri açınca giriş çalışır
- [x] admin kendini ve başka admini askıya alamaz; olmayan kişi hata verir
- [x] sınır yazılır, geçersiz değer reddedilir, işlemler kayda düşer, kayıt silinemez

## Görev 2: Yapay zekâ fonksiyonları
Dosyalar: `supabase/functions/kelime-ai/index.ts`, `supabase/functions/fsp-ai/index.ts`
- [x] askı için ek denetim gerekmez: `auth.getUser` yasaklı hesabı ve silinmiş oturumu reddediyor (test edildi)
- [x] `ai_limits` satırı varsa o sınır, yoksa genel sınır; tablo yoksa genel sınır

## Görev 3: İstemci
Dosyalar: `web/js/admin.js`, `web/admin.css`, `web/js/sync.js`, `web/js/app.js`, `web/index.html`, `web/sw.js`
- [x] görünümler `admin`, `admin-user`, `admin-log`; `initAdmin(ctx)`, `showAdmin()`, `adminBack()`, `refreshAdmin()`
- [x] Esc ve Android geri tuşu; çıkışta ve yetki kalkınca ana sayfaya dönüş
- [x] `CACHE` v66, yeni dosyalar `ASSETS` içinde

## Görev 4: Tarayıcı denemesi
Admin ve normal hesap, migration yokken, mobil, açık ve koyu tema, zararlı ad metni, Esc.

## Gözden geçirme odağı
- kullanıcı adında HTML → metin olarak görünmeli
- yavaş yanıt gelirken başka sayfaya geçilmesi → eski yanıt ekranı ezmemeli
- yetki panel açıkken kalkarsa → ana sayfaya dönmeli
- hiç çalışmamış veya profili eksik kullanıcı → satır hatasız görünmeli
- sınırın 0 yapılması → "kapalı" sayılmalı, varsayılana düşmemeli
