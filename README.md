# «Сердце» — сайт знакомств + мобильное приложение

- `server/` — API (Node.js, Express, **PostgreSQL**, WebSocket) и сайт (раздаётся тем же сервером, ставится на телефон как PWA)
- `mobile/App.js` — клиент на Expo (Android/iOS), тот же API
- `docker-compose.yml`, `Caddyfile`, `backup.sh` — запуск «под ключ» с HTTPS и бэкапами
- `LAUNCH_CHECKLIST.md` — юридические и организационные шаги, которые код сделать не может

## Что умеет
- Регистрация только 18+, с обязательным согласием на политику и соглашение (факт и версия согласия сохраняются)
- Анкета, до 6 фото, верификация селфи с жестом + ручная проверка модератором (селфи удаляется после решения)
- Лента (только верифицированные), лайки, взаимные симпатии, чат в реальном времени по WebSocket
- Блокировки, жалобы, админка модератора (заявки, жалобы, бан)
- Удаление аккаунта с подтверждением паролем: стираются анкета, фото, симпатии, переписки, жалобы и файлы
- Страницы `/privacy.html` и `/terms.html` (шаблоны, нужны ваши реквизиты и проверка юриста)
- Хранилище файлов: диск или S3-совместимое (Yandex Object Storage, AWS S3, MinIO)

## Запуск на сервере (Docker, с HTTPS)
Нужны VPS с Docker и домен, A-запись которого указывает на IP сервера.
```
cp .env.example .env     # заполните DOMAIN, POSTGRES_PASSWORD, JWT_SECRET, ADMIN_*
docker compose up -d --build
```
Через минуту сайт откроется по https://ВАШ_ДОМЕН (сертификат Caddy получит сам). Войдите под `ADMIN_EMAIL`, чтобы видеть вкладку «Модерация».
Ежедневные бэкапы лежат в `./backups` (база + локальные фото, хранится 14 дней). **Копируйте их за пределы сервера** (rclone, rsync, S3).

Восстановление: `docker compose exec -T db pg_restore -U dating -d dating --clean --if-exists < backups/db-ДАТА.dump`

## Локальная разработка
```
cd server && npm install
DATABASE_URL=postgres://user@localhost/dating npm run dev     # нужна запущенная PostgreSQL
DATABASE_URL=postgres://user@localhost/dating_test npm test   # ВНИМАНИЕ: тест очищает таблицы, берите отдельную базу
```

## Мобильное приложение
```
npx create-expo-app@latest heart --template blank
cd heart
npx expo install expo-image-picker expo-secure-store
# замените App.js на mobile/App.js и укажите API_URL (https://ваш-домен) в начале файла
npx expo start
```
Сборка для магазинов: `eas build`.

## Известные ограничения
Нет восстановления пароля и подтверждения email, нет push-уведомлений, нет автоматической проверки фото на недопустимое содержимое. Подробнее в `LAUNCH_CHECKLIST.md`.
