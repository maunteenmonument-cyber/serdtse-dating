#!/bin/sh
# Ежедневный бэкап базы (и локальных фото, если не используется S3). Хранит последние KEEP_DAYS дней.
# ВАЖНО: копируйте папку ./backups за пределы сервера (rclone, rsync, S3), иначе при потере сервера потеряются и бэкапы.
set -eu
while true; do
  STAMP=$(date +%Y%m%d-%H%M%S)
  if pg_dump -Fc -f "/backups/db-$STAMP.dump.tmp"; then
    mv "/backups/db-$STAMP.dump.tmp" "/backups/db-$STAMP.dump"
    [ -n "$(ls -A /data/photos 2>/dev/null)" ] && tar -czf "/backups/files-$STAMP.tar.gz" -C /data photos || true
    echo "$(date) бэкап $STAMP готов"
  else
    echo "$(date) ОШИБКА pg_dump" >&2
    rm -f "/backups/db-$STAMP.dump.tmp"
  fi
  find /backups -type f \( -name 'db-*.dump' -o -name 'files-*.tar.gz' \) -mtime +"${KEEP_DAYS:-14}" -delete
  sleep 86400
done
