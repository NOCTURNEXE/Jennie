const axios = require('axios');
const fs = require('fs');
const path = require('path');
const ytdl = require('@distube/ytdl-core');

module.exports = async function handleSpotifyLite(api, event, args, state) {
  const { threadID, messageID, body } = event;

  const bodyText = body || '';
  const prefix = bodyText.split(' ')[0] || '';
  const searchQuery = bodyText.slice(prefix.length).trim();

  if (!searchQuery) {
    return api.sendMessage('Use: <spotify ganer nam — audio dibo. 🎵', threadID, messageID);
  }

  if (state.downloadQueue.has(threadID)) {
    return api.sendMessage('Wait korun, ekta download cholche. ⏳', threadID, messageID);
  }

  state.downloadQueue.set(threadID, true);

  try {
    api.setMessageReaction('⏳', messageID, () => {}, true);
    api.sendMessage(`Khujchi: "${searchQuery}"... 🔎`, threadID, messageID);

    const ytResp = await axios.get(`https://www.youtube.com/results?search_query=${encodeURIComponent(searchQuery + ' audio')}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      },
      timeout: 15000
    });

    const videoRegex = /"videoId":"([a-zA-Z0-9_-]{11})"/g;
    const titleRegex = /"title":\{"runs":\[\{"text":"([^\"]+)"\}/g;
    const results = [];
    let match;
    while ((match = videoRegex.exec(ytResp.data)) !== null && results.length < 1) {
      const videoId = match[1];
      const titleMatch = titleRegex.exec(ytResp.data);
      const title = titleMatch ? titleMatch[1] : 'Unknown Title';
      results.push({ url: `https://www.youtube.com/watch?v=${videoId}`, title, uploader: 'YouTube' });
    }

    if (!results.length) {
      state.downloadQueue.delete(threadID);
      api.setMessageReaction('❌', messageID, () => {}, true);
      return api.sendMessage('Pawa gelo na 😔 onno nam try korun.', threadID, messageID);
    }

    const song = results[0];
    const songUrl = song.url;
    api.sendMessage(`Downloading: ${song.title} 🎵`, threadID, messageID);
    api.setMessageReaction('📥', messageID, () => {}, true);

    const audioPath = path.join(__dirname, `../temp_sp_${Date.now()}.mp3`);

    try {
      await new Promise((resolve, reject) => {
        const stream = ytdl(songUrl, { quality: 'highestaudio', filter: 'audioonly' });
        const write = fs.createWriteStream(audioPath);
        let downloadedBytes = 0;
        stream.on('data', chunk => {
          downloadedBytes += chunk.length;
          if (downloadedBytes > 50 * 1024 * 1024) {
            try { stream.destroy(); } catch(e) {}
            try { write.end(); } catch(e) {}
            try { fs.unlinkSync(audioPath); } catch(e) {}
            reject(new Error('Audio too large'));
          }
        });
        stream.on('error', err => { try { fs.unlinkSync(audioPath); } catch(e) {} ; reject(err); });
        write.on('finish', resolve);
        write.on('error', err => { try { fs.unlinkSync(audioPath); } catch(e) {} ; reject(err); });
        stream.pipe(write);
        setTimeout(() => {
          try { stream.destroy(); write.end(); } catch(e) {}
          reject(new Error('Timeout'));
        }, 5 * 60 * 1000);
      });

      const stats = fs.statSync(audioPath);
      const fileSizeMB = stats.size / (1024 * 1024);
      if (fileSizeMB > 50) {
        try { fs.unlinkSync(audioPath); } catch(e) {}
        throw new Error('Audio file too large');
      }

      api.setMessageReaction('📤', messageID, () => {}, true);
      api.sendMessage({
        body: `🎵 ${song.title}\n📁 ${fileSizeMB.toFixed(1)}MB`,
        attachment: fs.createReadStream(audioPath)
      }, threadID, (err, info) => {
        try { fs.unlinkSync(audioPath); } catch(e) {}
        state.downloadQueue.delete(threadID);
        if (!err && info && info.messageID) {
          if (!state.botMessages.has(threadID)) state.botMessages.set(threadID, []);
          state.botMessages.get(threadID).push(info.messageID);
        }
      });

      api.setMessageReaction('✅', messageID, () => {}, true);

    } catch (e) {
      try { fs.unlinkSync(audioPath); } catch(_) {}
      api.setMessageReaction('❌', messageID, () => {}, true);
      state.downloadQueue.delete(threadID);
      return api.sendMessage('Download hoyni 😔 abar try korun.', threadID, messageID);
    }

  } catch (e) {
    state.downloadQueue.delete(threadID);
    api.setMessageReaction('❌', messageID, () => {}, true);
    api.sendMessage('Error hoyeche, pore abar korun. 😅', threadID, messageID);
  }
};





