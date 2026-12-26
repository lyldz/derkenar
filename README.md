# lyldz uygulama kataloğu

lyldz’nin açık kaynak Android ve web uygulamalarını bir araya getiren katalog. Hedef adres [lyldzlab.cloud.run](https://lyldzlab.cloud.run).

`data/apps.json` dosyasında yedi uygulama yer alır: Tam Vakti, Varak, Fasıla, ab, Yekün, Çuha ve Evc.

## Yerel çalıştırma

Node.js 20 veya üzeri gerekir. Çalışma zamanı bağımlılığı yoktur.

```sh
npm start
npm test
node tests/ui.spec.mjs
```

Arayüz testi için Playwright ve Chromium kurulu olmalıdır.

## Barındırma

Cloud Run / Antigravity Apps Starter Tier için sunucu `0.0.0.0:${PORT:-8080}` adresini dinler.
