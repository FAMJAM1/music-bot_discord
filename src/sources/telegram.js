const path = require('path');
const os = require('os');
const fs = require('fs');
const { parseDuration } = require('../format');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);


let _tgClient = null;

async function getTgClient() {
    if (_tgClient) return _tgClient;
    const { TelegramClient } = require('telegram');
    const { StringSession } = require('telegram/sessions');
    const apiId   = parseInt(process.env.TG_API_ID);
    const apiHash = process.env.TG_API_HASH;
    const session = process.env.TG_SESSION;
    if (!apiId || !apiHash || !session)
        throw new Error('TG_API_ID, TG_API_HASH или TG_SESSION не найдены в .env — запусти node tg-auth.js');
    const client = new TelegramClient(new StringSession(session), apiId, apiHash, { connectionRetries: 3 });
    await client.connect();
    _tgClient = client;
    return client;
}

function parseTgUrl(url) {
    // У t.me/c/... числовой ID, у публичной ссылки - имя канала. Ниже проверяем тип
    const m = url.match(/t\.me\/(?:c\/(\d+)|([^/?]+))\/(\d+)/);
    if (!m) return null;
    return { channel: m[1] ? parseInt(m[1]) : m[2], messageId: parseInt(m[3]) };
}

async function fetchTelegramMedia(url) {
    const parsed = parseTgUrl(url);
    if (!parsed) throw new Error('Неверная ссылка Telegram — нужна ссылка на конкретное сообщение');

    // Сессия принадлежит личному аккаунту. Отсекаем закрытые чаты и чекаем, что имя ведёт
    // на публичный канал или группу, иначе в Discord могут попасть файлы из лички
    if (typeof parsed.channel !== 'string') throw new Error('Только публичные каналы и группы Telegram');
    const client = await getTgClient();
    const ent = await client.getEntity(parsed.channel);
    if (ent?.className !== 'Channel' || !ent.username) throw new Error('Только публичные каналы и группы Telegram');
    const messages = await client.getMessages(ent, { ids: [parsed.messageId] });
    const msg = messages[0];
    if (!msg)        throw new Error('Сообщение не найдено');
    if (!msg.media)  throw new Error('В сообщении нет медиафайла');

    const size = Number(msg.media.document?.size?.toString?.() ?? msg.media.document?.size ?? 0);
    if (size > 50 * 1024 * 1024) throw new Error('Файл больше 50 МБ');
    const tmpFile = path.join(os.tmpdir(), `fm-tg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    await client.downloadMedia(msg.media, { outputFile: tmpFile });
    // Расширению файла из Telegram доверять нельзя: внутри может быть плейлист со ссылками
    // на локальные файлы. Перед воспроизведением чекаем формат через ffprobe
    try {
        const { stdout } = await execFileAsync('ffprobe', ['-v', 'error', '-show_entries', 'format=format_name',
            '-of', 'default=nw=1:nk=1', tmpFile], { timeout: 20_000 });
        if (!/^(mp3|ogg|flac|wav|aac|asf|matroska,webm|mov,mp4,m4a,3gp,3g2,mj2)$/.test(stdout.trim())) throw new Error('format');
    } catch {
        try { fs.unlinkSync(tmpFile); } catch {}
        throw new Error('Это не аудиофайл');
    }

    // Telegram хранит данные о треке в атрибутах документа
    let title  = 'Telegram Audio';
    let author = String(parsed.channel);
    let duration = '?:??';
    let durationSec = 0;
    let tgUrl = url;

    const doc = msg.media.document;
    if (doc?.attributes) {
        for (const attr of doc.attributes) {
            if (attr.title)     title    = attr.title;
            if (attr.performer) author   = attr.performer;
            if (attr.duration)  { duration = parseDuration(attr.duration); durationSec = Math.round(attr.duration); }
        }
    }
    if (title === 'Telegram Audio' && msg.message) {
        title = msg.message.split('\n')[0].slice(0, 100) || 'Telegram Audio';
    }

    return [{
        title,
        author,
        duration,
        durationSec,
        url: tmpFile,
        spotifySearch: null,
        requestedBy: null,
        thumbnail: null,
        spotifyUrl: null,
        tgUrl,
        isTempFile: true,
    }];
}

module.exports = { fetchTelegramMedia };
