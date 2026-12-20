# Изменения облачной подготовительной сборки

1. Добавлен `render.yaml` для Render Blueprint: Docker web service, PostgreSQL 16, Frankfurt, health check, generated JWT secret, persistent uploads disk.
2. Добавлен `CLOUD_DEPLOY.md` с пошаговым развёртыванием и важными ограничениями.
3. В `server/index.js` заменён безусловный CORS на allowlist через `APP_ORIGINS`; same-origin и клиенты без Origin продолжают работать.
4. В `mobile/App.js` адрес API теперь берётся из `EXPO_PUBLIC_API_URL`, с прежним адресом Android-эмулятора как fallback для разработки.

Это подготовительная облачная сборка, а не подтверждение production-готовности. Полный smoke-test не пройден: в этой среде установка npm-зависимостей прервалась, и тест остановился на отсутствующем модуле `ws`.

5. Added idempotent database foundation for email verification, password reset, locale preferences, subscription records, push endpoints, moderation jobs and abuse signals.
6. Added starter translation dictionaries for English, Russian, German, Spanish and French.
7. Added server integration environment-variable template and `GLOBAL_FEATURES_PLAN.md`.
These are data/config foundations only; provider-backed feature flows remain to be implemented and tested.

8. Added Ukrainian (`uk`) translation dictionary in `server/public/i18n/uk.json` and included Ukrainian in the localization roadmap.

9. Added a six-language profile preference selector and persisted the selected locale through `PUT /api/me`; supported codes: en, ru, uk, de, es, fr. Full translation of every UI string is still pending.


## Email и безопасность
Добавлены email verification/resend, password reset, раздельные лимиты и начальные abuse signals. Для работы писем нужны SMTP_* и PUBLIC_BASE_URL. Email-проверка отдельно от фотопроверки.
