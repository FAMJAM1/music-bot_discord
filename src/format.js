

// В ошибках yt-dlp бывают пути к файлам, параметры прокси и куки. В чат их не выводим
function safeErr(e) {
    const m = String(e?.message || '');
    if (e?.cmd || e instanceof SyntaxError || /Command failed|\/root|cookies|socks5|\/tmp/.test(m)) return 'не получилось загрузить';
    return m.slice(0, 200) || 'ошибка';
}

// Ноль в метаданных означает неизвестную длительность, а на таймере плеера это 0:00
function parseDuration(seconds, elapsed = false) {
    if (!seconds && !elapsed) return '?:??';
    seconds = Math.round(seconds);
    const m = Math.floor(seconds / 60);
    const s = String(Math.floor(seconds % 60)).padStart(2, '0');
    return `${m}:${s}`;
}

module.exports = { parseDuration, safeErr };
