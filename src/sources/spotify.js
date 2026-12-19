const https = require('https');
const fs = require('fs');
const { writeFileAtomic, getSetting } = require('../settings');
const { parseDuration } = require('../format');


let _spotifyToken = null;
let _spotifyTokenExpiry = 0;

function httpsPost(url, headers, body) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const req = https.request(
            {
                hostname: parsed.hostname,
                path: parsed.pathname,
                method: 'POST',
                headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
            },
            (res) => {
                let data = '';
                res.on('data', (c) => (data += c));
                res.on('end', () => {
                    try { resolve(JSON.parse(data)); }
                    catch { reject(new Error('Spotify: invalid JSON')); }
                });
            }
        );
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

function httpsGet(url, headers = {}) {
    return new Promise((resolve, reject) => {
        https.get(url, { headers }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                return resolve(httpsGet(res.headers.location, headers));
            }
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => {
                try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
                catch { reject(new Error('Spotify: invalid JSON')); }
            });
        }).on('error', reject);
    });
}

async function getSpotifyToken() {
    if (_spotifyToken && Date.now() < _spotifyTokenExpiry) return _spotifyToken;

    const id      = process.env.SPOTIFY_CLIENT_ID;
    const secret  = process.env.SPOTIFY_CLIENT_SECRET;
    const refresh = process.env.SPOTIFY_REFRESH_TOKEN;

    if (!id || !secret) throw new Error('SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET not set in .env');
    if (!refresh) throw new Error('SPOTIFY_REFRESH_TOKEN not set. Run: node spotify-auth.js');

    const creds = Buffer.from(`${id}:${secret}`).toString('base64');
    const data  = await httpsPost(
        'https://accounts.spotify.com/api/token',
        { 'Authorization': `Basic ${creds}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        `grant_type=refresh_token&refresh_token=${encodeURIComponent(refresh)}`
    );

    if (!data.access_token) throw new Error(`Spotify auth failed: ${data.error_description ?? data.error}`);

    if (data.refresh_token && data.refresh_token !== refresh) {
        try {
            let env = fs.readFileSync('.env', 'utf8');
            env = env.replace(/SPOTIFY_REFRESH_TOKEN=.*/, `SPOTIFY_REFRESH_TOKEN=${data.refresh_token}`);
            writeFileAtomic('.env', env, 0o600);
            process.env.SPOTIFY_REFRESH_TOKEN = data.refresh_token;
        } catch {}
    }

    _spotifyToken = data.access_token;
    _spotifyTokenExpiry = Date.now() + (data.expires_in - 60) * 1000;
    return _spotifyToken;
}

async function spotifyGet(path) {
    const token = await getSpotifyToken();
    const { status, body } = await httpsGet(
        `https://api.spotify.com/v1${path}`,
        { Authorization: `Bearer ${token}` }
    );
    if (status === 401) { _spotifyToken = null; return spotifyGet(path); }
    if (status >= 400) throw new Error(`Spotify API error ${status}: ${body?.error?.message ?? ''}`);
    return body;
}

function parseSpotifyUrl(url) {
    const m = url.match(/open\.spotify\.com\/(track|album|playlist)\/([A-Za-z0-9]+)/);
    if (!m) return null;
    return { type: m[1], id: m[2] };
}

function spotifyTrackDesc(t, albumThumbnail = null) {
    if (!t || !t.name) return null;
    const thumbnail =
        t.album?.images?.[0]?.url ||
        albumThumbnail ||  // В списке треков Spotify может не вернуть обложку для каждой записи
        null;
    return {
        title: t.name,
        author: t.artists?.[0]?.name ?? 'Unknown',
        duration: t.duration_ms ? parseDuration(t.duration_ms / 1000) : '?:??',
        durationSec: t.duration_ms ? Math.round(t.duration_ms / 1000) : 0,
        url: null,
        spotifySearch: `${t.name} ${t.artists?.[0]?.name ?? ''}`.trim(),
        requestedBy: null,
        thumbnail,
        spotifyUrl: t.id ? `https://open.spotify.com/track/${t.id}` : null,
    };
}

async function spotifyEmbedEntity(kind, id) {
    const { html } = await httpsGetHtml(`https://open.spotify.com/embed/${kind}/${id}`, {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
    });
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    const ent = m && JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity;
    if (!ent) throw new Error('Spotify не отдал данные');
    const imgs = (ent.visualIdentity?.image ?? []).filter((i) => i.url);
    imgs.sort((a, b) => Math.abs((a.maxWidth || 300) - 640) - Math.abs((b.maxWidth || 300) - 640));
    return { ent, thumb: imgs[0]?.url ?? null };
}

function embedArtists(names) {
    return (names || '').replace(/\u00a0/g, ' ').split(/,\s*/)[0];
}

async function fetchSpotifyTrack(id) {
    try {
        const desc = spotifyTrackDesc(await spotifyGet(`/tracks/${id}`));
        return desc ? [desc] : [];
    } catch (err) {
        console.error('Spotify API track error (переходим на embed):', err.message);
    }
    const { ent, thumb } = await spotifyEmbedEntity('track', id);
    const desc = spotifyTrackDesc({
        id, name: ent.name || ent.title, duration_ms: ent.duration,
        artists: [{ name: ent.artists?.[0]?.name }],
    }, thumb);
    return desc ? [desc] : [];
}

async function fetchSpotifyAlbum(id) {
    try {
        const data = await spotifyGet(`/albums/${id}?market=ES`);
        const albumThumbnail = data.images?.[0]?.url ?? null;
        return (data.tracks?.items ?? []).map((t) => spotifyTrackDesc(t, albumThumbnail)).filter(Boolean);
    } catch (err) {
        console.error('Spotify API album error (переходим на embed):', err.message);
    }
    const { ent, thumb } = await spotifyEmbedEntity('album', id);
    return (ent.trackList ?? []).map((t) => spotifyTrackDesc({
        id: (t.uri || '').split(':').pop(), name: t.title, duration_ms: t.duration,
        artists: [{ name: embedArtists(t.subtitle) }],
    }, thumb)).filter(Boolean);
}

function httpsGetHtml(url, headers = {}) {
    return new Promise((resolve, reject) => {
        https.get(url, { headers }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                return resolve(httpsGetHtml(res.headers.location, headers));
            }
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => resolve({ status: res.statusCode, html: data }));
        }).on('error', reject);
    });
}

function getSpotifyCookieForGuild(guildId) {
    if (!guildId) return process.env.SPOTIFY_SP_DC || null;
    const accountNum = getSetting(guildId, 'spotifyAccount', null);
    if (accountNum) return process.env[`SPOTIFY_SP_DC_${accountNum}`] || null;
    return process.env.SPOTIFY_SP_DC || null;
}

async function fetchSpotifyPlaylist(id, guildId = null) {
    // Сначала пробуем получить плейлист через API с правами подключённого аккаунта
    try {
        const tracks = [];
        let path = `/playlists/${id}/tracks?limit=100&fields=next,items(track(name,artists,duration_ms,album(images)))`;
        while (path) {
            const data = await spotifyGet(path);
            for (const item of (data.items ?? [])) {
                if (item.track) { const d = spotifyTrackDesc(item.track); if (d) tracks.push(d); }
            }
            path = data.next ? data.next.replace('https://api.spotify.com/v1', '') : null;
        }
        if (tracks.length) return tracks;
    } catch (err) {
        console.error('Spotify API playlist error (переходим на embed):', err.message);
    }

    // Фолбэк на embed-страницу Spotify: для неё не нужен OAuth
    const embedHeaders = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
    };
    // От аккаунта в sp_dc зависит, какие закрытые плейлисты доступны на embed-странице
    // Для каждого сервера аккаунт выбирают через /settings spotify_account
    const spDc = getSpotifyCookieForGuild(guildId);
    if (spDc) {
        embedHeaders['Cookie'] = `sp_dc=${spDc}`;
    }
    const { status, html } = await httpsGetHtml(`https://open.spotify.com/embed/playlist/${id}`, embedHeaders);
    if (status >= 400) throw new Error(`Spotify embed недоступен (${status}) — если плейлист приватный, добавь SPOTIFY_SP_DC в .env`);

    const match = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) throw new Error('Не удалось найти данные плейлиста на странице Spotify');

    let json;
    try { json = JSON.parse(match[1]); } catch { throw new Error('Не удалось разобрать данные плейлиста'); }

    const entity = json?.props?.pageProps?.state?.data?.entity;
    const items = entity?.trackList ?? [];
    if (!items.length) throw new Error('Плейлист пуст или недоступен');

    return items.map((t) => ({
        title: t.title ?? 'Unknown',
        author: t.subtitle ?? 'Unknown',
        duration: t.duration ? parseDuration(t.duration / 1000) : '?:??',
        durationSec: t.duration ? Math.round(t.duration / 1000) : 0,
        url: null,
        spotifySearch: `${t.title ?? ''} ${t.subtitle ?? ''}`.trim(),
        requestedBy: null,
        thumbnail: entity.coverArt?.sources?.[0]?.url ?? null,
        spotifyUrl: t.uri ? `https://open.spotify.com/track/${t.uri.split(':').pop()}` : null,
        isTempFile: false,
    })).filter((t) => t.spotifySearch);
}

module.exports = { parseSpotifyUrl, fetchSpotifyTrack, fetchSpotifyAlbum, fetchSpotifyPlaylist };
