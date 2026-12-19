const fs = require('fs');
const { parseDuration } = require('../format');
const { parseSpotifyUrl, fetchSpotifyTrack, fetchSpotifyAlbum, fetchSpotifyPlaylist } = require('./spotify');
const { fetchTelegramMedia } = require('./telegram');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);

const YTDLP = fs.existsSync('/root/FMvideo/venv/bin/yt-dlp') ? '/root/FMvideo/venv/bin/yt-dlp' : 'yt-dlp';

function parseEntry(d) {
    const url =
        d.webpage_url ||
        (d.url && d.url.startsWith('http') ? d.url : null) ||
        (d.id ? `https://www.youtube.com/watch?v=${d.id}` : null);
    if (!url || !isAllowedUrl(url)) return null;
    return {
        title:  d.title || d.fulltitle || d.alt_title || 'Unknown',
        author: d.uploader || d.channel || d.creator || d.artist || 'Unknown',
        url,
        duration: parseDuration(d.duration),
        durationSec: Math.round(d.duration || 0),
        spotifySearch: null,
        requestedBy: null,
        thumbnail: d.thumbnail ?? null,
        spotifyUrl: null,
        isTempFile: false,
    };
}

const YTDLP_BASE = ['--no-warnings', '--quiet', '--cookies', './cookies.txt'];

function classifyQuery(query) {
    if (/open\.spotify\.com\/(track|album|playlist)/.test(query)) return 'spotify';
    if (/youtu\.?be|youtube\.com/.test(query)) return 'youtube';
    if (/soundcloud\.com/.test(query)) return 'soundcloud';
    if (/tiktok\.com\/music\//.test(query)) return 'tiktok_music';
    if (/tiktok\.com/.test(query)) return 'tiktok';
    if (/t\.me\//.test(query)) return 'telegram';
    return 'search';
}

// Чекаем хост целиком: название сервиса может встретиться и в параметрах чужой ссылки
// Остальной ввод идёт в поиск, чтобы yt-dlp не принял его за опцию или адрес локальной службы
const ALLOWED_HOSTS = ['youtube.com', 'youtu.be', 'soundcloud.com', 'tiktok.com', 't.me', 'spotify.com'];
function isAllowedUrl(q) {
    // В ссылке с обратным слешем Node и yt-dlp могут по-разному определить хост
    if (/[\\\s\x00-\x1f]/.test(q.trim())) return false;
    try {
        const u = new URL(q.trim());
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
        if (u.username || u.password) return false;
        const h = u.hostname.toLowerCase();
        return ALLOWED_HOSTS.some((d) => h === d || h.endsWith('.' + d));
    } catch { return false; }
}

async function fetchTracks(query, guildId = null) {
    query = query.trim();
    let type = classifyQuery(query);
    if (type !== 'search' && !isAllowedUrl(query)) type = 'search';
    if (type !== 'search') query = new URL(query).href;  // Передаём в yt-dlp нормализованный URL

    if (type === 'spotify') {
        const parsed = parseSpotifyUrl(query);
        if (!parsed) throw new Error('Invalid Spotify URL');
        if (parsed.type === 'track')    return fetchSpotifyTrack(parsed.id);
        if (parsed.type === 'album')    return fetchSpotifyAlbum(parsed.id);
        if (parsed.type === 'playlist') return fetchSpotifyPlaylist(parsed.id, guildId);
    }

    if (type === 'tiktok_music') {
        throw new Error('Ссылки на звук TikTok не поддерживаются — скопируй ссылку на видео');
    }

    if (type === 'tiktok') {
        const { stdout } = await execFileAsync(YTDLP, [
            ...YTDLP_BASE, '--dump-json', '--no-playlist', '-f', 'bestaudio/best', query,
        ], { timeout: 90_000, maxBuffer: 20 * 1024 * 1024 });
        const entry = parseEntry(JSON.parse(stdout.trim()));
        return entry ? [entry] : [];
    }

    if (type === 'telegram') {
        return fetchTelegramMedia(query);
    }

    if (type === 'search') {
        const { stdout } = await execFileAsync(YTDLP, [
            ...YTDLP_BASE, '--dump-json', '--flat-playlist', `ytsearch5:${query}`,
        ], { timeout: 90_000, maxBuffer: 20 * 1024 * 1024 });
        return stdout.trim().split('\n').filter(Boolean)
            .map((l) => parseEntry(JSON.parse(l))).filter(Boolean);
    }

    if (/[?&]list=RD/.test(query)) {
        const cleanUrl = query.replace(/[?&]list=[^&]+/, '').replace(/[?&]si=[^&]+/, '');
        const { stdout } = await execFileAsync(YTDLP, [
            ...YTDLP_BASE, '--dump-json', '--no-playlist', cleanUrl,
        ], { timeout: 90_000, maxBuffer: 20 * 1024 * 1024 });
        const entry = parseEntry(JSON.parse(stdout.trim()));
        return entry ? [entry] : [];
    }

    // Для поиска другой записи нужно название трека. Без флага yt-dlp может упасть ещё на разборе метаданных
    const drmOk = /soundcloud\.com/.test(query) ? ['--ignore-no-formats-error'] : [];
    const isPlaylist = /[?&]list=/.test(query) || /soundcloud\.com\/.*\/sets\//.test(query);
    if (isPlaylist) {
        const { stdout } = await execFileAsync(YTDLP, [
            ...YTDLP_BASE, ...drmOk, '--dump-json', '--playlist-items', '1-50', query,
        ], { timeout: 180_000, maxBuffer: 100 * 1024 * 1024 });
        return stdout.trim().split('\n').filter(Boolean).map((l) => {
            try { return parseEntry(JSON.parse(l)); } catch { return null; }
        }).filter(Boolean);
    }

    const { stdout } = await execFileAsync(YTDLP, [
        ...YTDLP_BASE, ...drmOk, '--dump-json', '--no-playlist', query,
    ], { timeout: 90_000, maxBuffer: 20 * 1024 * 1024 });
    const entry = parseEntry(JSON.parse(stdout.trim()));
    return entry ? [entry] : [];
}

async function searchTracks(query) {
    const { stdout } = await execFileAsync(YTDLP, [
        ...YTDLP_BASE, '--dump-json', '--flat-playlist', `ytsearch5:${query}`,
    ], { timeout: 90_000, maxBuffer: 20 * 1024 * 1024 });
    return stdout.trim().split('\n').filter(Boolean)
        .map((l) => parseEntry(JSON.parse(l))).filter(Boolean);
}

module.exports = { YTDLP, parseEntry, fetchTracks, searchTracks };
