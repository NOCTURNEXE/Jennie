const axios = require('axios');
const fs = require('fs');
const path = require('path');

const AI_ENGINE_URL = process.env.AI_ENGINE_URL || 'http://localhost:5000';

module.exports = async function handleSpotify(api, event, args, state) {
  const { threadID, messageID, senderID, body } = event;

  // Extract search query from body
  const bodyText = body || '';
  const prefix = bodyText.split(' ')[0] || '';
  const searchQuery = bodyText.slice(prefix.length).trim();
  
  if (!searchQuery) {
    return api.sendMessage(
      '❌ Please provide a song name or artist\n\n' +
      'Usage: <spotify song_name\n' +
      'Example: <spotify shape of you\n\n' +
      'I will search and download the song for you!',
      threadID, messageID
    );
  }

  if (state.downloadQueue.has(threadID)) {
    return api.sendMessage('⏳ Already processing a download, please wait...', threadID, messageID);
  }

  state.downloadQueue.set(threadID, true);

  try {
    // Progress emoji
    api.setMessageReaction('⏳', messageID, (err) => {
      if (err) console.log('Reaction error:', err);
    }, true);
    api.sendMessage(`🔍 Searching for: "${searchQuery}"...`, threadID, messageID);

    // Use YouTube search as fallback since Spotify doesn't allow direct downloads
    let resp;
    try {
      resp = await axios.get(`${AI_ENGINE_URL}/yt/search`, { 
        params: { q: `${searchQuery} music` }, 
        timeout: 30000 
      });
    } catch (timeoutError) {
      console.log('AI Engine timeout, trying direct YouTube search...');
      // Fallback to direct YouTube search if AI engine is not responding
      resp = await axios.get(`https://www.youtube.com/results?search_query=${encodeURIComponent(searchQuery + ' music')}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        },
        timeout: 15000
      });
      
      // Parse YouTube HTML response for video links
      const videoRegex = /"videoId":"([a-zA-Z0-9_-]{11})"/g;
      const titleRegex = /"title":{"runs":\[{"text":"([^"]+)"}/g;
      const results = [];
      let match;
      
      while ((match = videoRegex.exec(resp.data)) !== null && results.length < 5) {
        const videoId = match[1];
        const titleMatch = titleRegex.exec(resp.data);
        const title = titleMatch ? titleMatch[1] : 'Unknown Title';
        
        results.push({
          url: `https://www.youtube.com/watch?v=${videoId}`,
          title: title,
          uploader: 'YouTube'
        });
      }
      
      resp = { data: { results } };
    }
    
    const searchResults = { entries: resp.data.results };

    if (!searchResults?.entries?.length) {
      state.downloadQueue.delete(threadID);
      api.setMessageReaction('❌', messageID, (err) => {
        if (err) console.log('Reaction error:', err);
      }, true);
      return api.sendMessage('❌ No songs found for your search.', threadID, messageID);
    }

    // Get the first result (most relevant)
    const song = searchResults.entries[0];
    const songUrl = song.url || song.webpage_url;
    
    if (!songUrl) {
      throw new Error('No song URL found');
    }
    
    api.sendMessage(`🎵 Downloading: ${song.title}`, threadID, messageID);
    api.setMessageReaction('📥', messageID, (err) => {
      if (err) console.log('Reaction error:', err);
    }, true);
    
    // Download as audio
    const audioPath = path.join(__dirname, `../temp_spotify_${Date.now()}.mp3`);
    
    try {
      let response;
      try {
        response = await axios.post(`${AI_ENGINE_URL}/yt/download`, { 
          url: songUrl, 
          type: 'audio' 
        }, { responseType: 'arraybuffer', timeout: 420000 });
        
        fs.writeFileSync(audioPath, Buffer.from(response.data));
      } catch (downloadError) {
        console.log('AI Engine download failed, trying alternative method...');
        // Fallback: Use yt-dlp directly if available, or provide instructions
        throw new Error('AI Engine not responding. Please ensure the Python AI engine is running on port 5000.');
      }
      const stats = fs.statSync(audioPath);
      const fileSizeMB = stats.size / (1024 * 1024);
      
      if (fileSizeMB > 50) {
        fs.unlinkSync(audioPath);
        throw new Error(`Audio file too large (${fileSizeMB.toFixed(1)}MB). Max 50MB.`);
      }
      
      api.setMessageReaction('📤', messageID, (err) => {
        if (err) console.log('Reaction error:', err);
      }, true);
      
      // Send the audio file
      api.sendMessage({
        body: `🎵 **${song.title}**\n` +
              `👤 Artist: ${song.uploader || 'Unknown'}\n` +
              `📁 Size: ${fileSizeMB.toFixed(1)}MB\n` +
              `🎧 Downloaded from Spotify search!`,
        attachment: fs.createReadStream(audioPath)
      }, threadID, (err, info) => {
        try { fs.unlinkSync(audioPath); } catch (e) {}
        state.downloadQueue.delete(threadID);
        if (!err && info && info.messageID) {
          // Store bot message for cleanup
          if (!state.botMessages.has(threadID)) {
            state.botMessages.set(threadID, []);
          }
          state.botMessages.get(threadID).push(info.messageID);
        }
      });
      
      api.setMessageReaction('✅', messageID, (err) => {
        if (err) console.log('Reaction error:', err);
      }, true);
      
    } catch (downloadError) {
      console.log('Spotify download failed:', downloadError.message);
      try { fs.unlinkSync(audioPath); } catch (e) {}
      api.setMessageReaction('❌', messageID, (err) => {
        if (err) console.log('Reaction error:', err);
      }, true);
      throw new Error('Failed to download song');
    }

  } catch (error) {
    console.error('Spotify search error:', error);
    state.downloadQueue.delete(threadID);
    api.setMessageReaction('❌', messageID, () => {}, true);
    api.sendMessage(
      '❌ Failed to search or download song.\n' +
      'Possible issues:\n' +
      '• Song not found\n' +
      '• Network error\n' +
      '• File too large\n\n' +
      'Try with a different song name.',
      threadID, messageID
    );
  }
};