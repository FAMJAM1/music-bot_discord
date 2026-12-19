const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const { YTDLP, parseEntry } = require('./search');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);

// Для YouTube используем тот же SOCKS-прокси, что и Telegram-бот. Если порт закрыт, yt-dlp идёт напрямую
const YT_PROXY_PORT = 1089;
const CACHE_DIR = path.join(os.tmpdir(), 'fm-music');

function initCache() {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    for (const f of fs.readdirSync(CACHE_DIR)) { try { fs.unlinkSync(path.join(CACHE_DIR, f)); } catch {} }
}

function portUp(port) {
    return new Promise((resolve) => {
        const s = net.connect(port, '127.0.0.1');
        const done = (ok) => { s.destroy(); resolve(ok); };
        s.setTimeout(500, () => done(false));
        s.once('connect', () => done(true));
        s.once('error', () => done(false));
    });
}

async function ytArgs(target) {
    const a = ['--no-warnings', '--quiet', '--cookies', './cookies.txt', '--no-playlist'];
    if (/youtu\.?be|youtube\.com|^ytsearch/.test(target)) {
        // без PO-токена остальные клиенты рвут длинные файлы с 403; ему нужен JS-движок для n-challenge
        a.push('--js-runtimes', 'node', '--extractor-args', 'youtube:player_client=web_embedded');
        if (await portUp(YT_PROXY_PORT)) a.push('--proxy', `socks5://127.0.0.1:${YT_PROXY_PORT}`);
    }
    return a;
}

// Spotify-трек: варианты с YouTube (похожие по длительности), потом SoundCloud
async function searchCandidates(track) {
    const want = track.durationSec || 0;
    const out = [];
    for (const q of [`ytsearch6:${track.spotifySearch}`, `scsearch3:${track.spotifySearch}`]) {
        try {
            const { stdout } = await execFileAsync(YTDLP, [...await ytArgs(q), '--dump-json', '--flat-playlist', q],
                { timeout: 60_000, maxBuffer: 20 * 1024 * 1024 });
            for (const line of stdout.trim().split('\n').filter(Boolean)) {
                let d;
                try { d = JSON.parse(line); } catch { continue; }
                const e = parseEntry(d);
                const dur = Math.round(d.duration || 0);
                if (!e) continue;
                if (dur > 20 * 60) continue;                                          // сборники/стримы
                if (want && dur && Math.abs(dur - want) > Math.max(20, want / 10)) continue;
                if (dur && dur < 60 && want > 90) continue;                           // 30-сек превью SoundCloud
                out.push(e.url);
            }
        } catch (err) {
            console.error(`[search] ${q}: ${err.message.split('\n')[0]}`);
        }
        if (out.length >= 3) break;
    }
    return [...new Set(out)].slice(0, 6);
}

// Сначала качаем трек целиком. Если YouTube вернёт 403, успеем попробовать другой вариант из поиска
async function downloadTrack(track, signal) {
    const urls = track.url ? [track.url] : [];
    if (track.spotifySearch && (!track.url || track.fromSearch)) {
        for (const u of await searchCandidates(track)) if (!urls.includes(u)) urls.push(u);
    }
    if (!urls.length) throw new Error('ничего не нашлось');
    let lastErr = null;
    for (const u of urls) {
        if (signal.aborted) throw new Error('aborted');
        const base = path.join(CACHE_DIR, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
        try {
            const dl = (args) => execFileAsync(YTDLP, [...args, '-f', 'bestaudio/best', '--no-part',
                '--max-filesize', '200M', '--match-filter', '!is_live & duration <= 10800',
                '-o', `${base}.%(ext)s`, '--print', 'after_move:filepath', u], { timeout: 240_000, signal });
            const args = await ytArgs(u);
            let stdout;
            try {
                ({ stdout } = await dl(args));
            } catch (err) {
                const i = args.indexOf('--extractor-args');
                if (signal.aborted || i < 0) throw err;
                // web_embedded не видит ролики с запретом встраивания - тогда обычные клиенты
                args.splice(i, 2);
                ({ stdout } = await dl(args));
            }
            const file = stdout.trim().split('\n').pop();
            if (file && fs.existsSync(file) && fs.statSync(file).size > 10_000) {
                if (!track.url) { track.url = u; track.fromSearch = true; }
                return file;
            }
            lastErr = new Error('пустой файл');
        } catch (err) {
            if (signal.aborted) throw err;
            lastErr = err;
            console.error(`[download] ${track.title} <- ${u}: ${(err.stderr || err.message || '').trim().split('\n').pop()}`);
        }
    }
    // SoundCloud закрывает часть треков DRM: сам файл не получить, ищем ту же песню на YouTube
    if (/DRM/.test(String(lastErr?.message)) && !track.spotifySearch) {
        track.spotifySearch = `${track.author} ${track.title}`;
        track.url = null;
        return downloadTrack(track, signal);
    }
    throw lastErr || new Error('не скачалось');
}

module.exports = { CACHE_DIR, downloadTrack, initCache };
