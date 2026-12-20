// Хранилище файлов: локальный диск (по умолчанию) или S3-совместимое (AWS S3, Yandex Object Storage, MinIO и т.д.)
// Бакет приватный: файлы отдаёт наш сервер, прямых ссылок на бакет нет.
const fs = require('fs');
const path = require('path');

const KINDS = ['photos', 'selfies'];

function localDriver(dir) {
  for (const k of KINDS) fs.mkdirSync(path.join(dir, k), { recursive: true });
  const p = (kind, name) => path.join(dir, kind, path.basename(name));
  return {
    name: 'local',
    async put(kind, name, buf) { await fs.promises.writeFile(p(kind, name), buf); },
    async get(kind, name) {
      try {
        const size = (await fs.promises.stat(p(kind, name))).size; // сначала проверяем, что файл есть
        return { stream: fs.createReadStream(p(kind, name)), size };
      } catch { return null; }
    },
    async remove(kind, name) { await fs.promises.rm(p(kind, name), { force: true }); },
  };
}

function s3Driver(env) {
  const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  const client = new S3Client({
    region: env.S3_REGION || 'us-east-1',
    endpoint: env.S3_ENDPOINT || undefined,
    forcePathStyle: !!env.S3_ENDPOINT,
    credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
  });
  const Bucket = env.S3_BUCKET;
  const Key = (kind, name) => `${kind}/${path.basename(name)}`;
  return {
    name: 's3',
    async put(kind, name, buf) { await client.send(new PutObjectCommand({ Bucket, Key: Key(kind, name), Body: buf })); },
    async get(kind, name) {
      try {
        const r = await client.send(new GetObjectCommand({ Bucket, Key: Key(kind, name) }));
        return { stream: r.Body, size: r.ContentLength };
      } catch { return null; }
    },
    async remove(kind, name) { await client.send(new DeleteObjectCommand({ Bucket, Key: Key(kind, name) })).catch(() => {}); },
  };
}

function createStorage(env = process.env) {
  if (env.S3_BUCKET) {
    if (!env.S3_ACCESS_KEY || !env.S3_SECRET_KEY) throw new Error('S3_ACCESS_KEY и S3_SECRET_KEY обязательны вместе с S3_BUCKET');
    return s3Driver(env);
  }
  return localDriver(env.DATA_DIR || path.join(__dirname, 'data'));
}

module.exports = { createStorage };
