# Derkenar

lyldz’nin açık kaynak Android ve web uygulamalarını bir araya getiren katalog.

Canlı adres [derkenar.cloud.run](https://derkenar.cloud.run), kaynak depo [github.com/lyldz/derkenar](https://github.com/lyldz/derkenar).

`data/apps.json` dosyasında dokuz uygulama yer alır: Tam Vakti, Varak, Fasıla, ab, Yekün, Çuha, Evc, Rasıt ve Tesbik.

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
