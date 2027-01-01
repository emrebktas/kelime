# Admin paneli – tasarım

Tarih: 2027-01-01 · Durum: onaylandı (sohbette)

## Amaç
Uygulama sahibi kullanıcıları tek yerden görebilsin; gerektiğinde bir hesabı askıya alabilsin ve kişiye özel yapay zekâ sınırı koyabilsin. Panel, veriyi yetkisiz kimseye açmamalı.

## Yaklaşımlar
1. **Yetkiyi kendi denetleyen SQL fonksiyonları (seçildi):** depodaki kalıpla aynı. Gizli anahtar gerekmez, işlem ile kaydı aynı işlemde (transaction) yazılır.
2. Ayrı bir `admin` edge function: Supabase'in Auth Admin API'sini kullanır, ama yayınlanacak bir parça ve `service_role` ile çalışan yeni bir kapı daha ekler.
3. Supabase panosu: kod gerektirmez, ama çalışma verisini ve kişiye özel sınırı göstermez; herkese açık bir yetkisi yoktur.

## Görünenler
- **Liste:** ad, e-posta, kayıt, son giriş, son görülme, son 28 günde çalışma süresi ve eklenen kelime, son 24 saatte yapay zekâ ve FSP kullanımı, askı ve admin rozeti. Arama ve sıralama istemcide.
- **Kişi sayfası:** 28 günlük çalışma grafiği, desteleri (ad, rol, kart ve üye sayısı), içerik sayıları, sınırlar, bu kişiyle ilgili işlem kaydı.
- **İşlem kaydı:** son 200 işlem.
- Mesaj, yazı, okuma testi ve FSP metinleri hiçbir fonksiyondan dönmez; yalnızca sayıları döner.
- Panoda görünürlüğünü "Kimse" yapanlar da panelde görünür (kullanıcı kabul etti).

## İşlemler
- **Askıya al / geri aç:** `auth.users.banned_until` yazılır, oturumları silinir. Yeni giriş ve oturum yenileme hemen kapanır, yapay zekâ hemen kesilir. Elde kalan erişim anahtarı süresi dolana kadar (varsayılan 1 saat) senkronu çalıştırabilir.
- **Yapay zekâ sınırı:** kelime-ai ve fsp-ai için ayrı; boş = varsayılan, 0 = kapalı.
- İkisi de onay ister. Gerekçe isteğe bağlıdır. Admin kendini ve başka adminleri askıya alamaz.

## Güvenlik
- `admins` tablosu elle SQL ile doldurulur; depoda kimlik yoktur. Tablolarda RLS açık, politika yok, `anon` ve `authenticated` yetkisiz.
- Her fonksiyon önce `admin_check()` çağırır (42501). `is_admin()` parametre almaz; başkasının admin olup olmadığı sorulamaz.
- `SECURITY DEFINER` + `search_path = ''` + tam adlar. `EXECUTE` hem `public` hem `anon` rolünden geri alınır.
- `admin_log` satırları değiştirilemez ve silinemez (tetikleyici).
- İstemci menüyü yalnızca `is_admin()` doğruysa gösterir; yetki sayılmaz. Panel verisi cihazda saklanmaz, çıkışta ve hesap değişiminde silinir. Tüm metinler kaçışlı basılır.

## Uyumluluk
- Migration çalışmamışsa menü görünmez, uygulama eskisi gibi çalışır.
- Fonksiyonlar `ai_limits` tablosu yoksa bugünkü genel sınırı kullanır. Böylece SQL ve fonksiyonlar herhangi bir sırada yayınlanabilir.

## Kapsam dışı
Hesap silme (sahip olunan ortak desteler diğer üyelerden de silinir), özel içerik okuma, panelden admin ekleme, açık erişim anahtarını anında iptal etme.
