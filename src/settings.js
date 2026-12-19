const fs = require('fs');


const SETTINGS_FILE = './settings.json';

// Временный файл создаём в той же папке, чтобы заменить оригинал одним rename
// Если запись оборвётся, прежний settings.json или .env останется целым
function writeFileAtomic(file, data, mode = 0o644) {
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, data, { mode });
    fs.renameSync(tmp, file);
}

function loadSettings() {
    try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); }
    catch { return {}; }
}

function saveSetting(guildId, key, value) {
    const settings = loadSettings();
    if (!settings[guildId]) settings[guildId] = {};
    settings[guildId][key] = value;
    try { writeFileAtomic(SETTINGS_FILE, JSON.stringify(settings, null, 2)); } catch {}
}

function getSetting(guildId, key, defaultValue) {
    const settings = loadSettings();
    return settings[guildId]?.[key] ?? defaultValue;
}

module.exports = { writeFileAtomic, getSetting, saveSetting };
