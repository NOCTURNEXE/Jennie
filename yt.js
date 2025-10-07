const axios = require('axios');
const fs = require('fs');
const path = require('path');
const ytdl = require('@distube/ytdl-core');

module.exports = async function handleYouTube(api, event, command, state) {
  const { threadID, messageID, senderID, body } = event;

  const utils = {
    async sendMessage(message) {
      return new Promise((resolve) => {
        api.sendMessage(message, threadID, (err, info) => {
          if (!err && info && info.messageID) {
            this.storeBotMessage(info.messageID);
          }
          resolve(info);
        }, messageID);
      });
    },

    storeBotMessage(messageID) {
      if (!state.botMessages.has(threadID)) {
        state.botMessages.set(threadID, []);
      }
      state.botMessages.get(threadID).push(messageID);
    },

    cleanupFile(filePath) {
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch (error) {
        console.error('Error cleaning up file:', error);
      }
    },

    formatYoutubeDuration(seconds) {
      if (!seconds) return 'Unknown';
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      const secs = Math.floor(seconds % 60);
      
      if (hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
      } else {
        return `${minutes}:${secs.toString().padStart(2, '0')}`;
      }
    },

    formatViews(views) {
      if (!views) return 'N/A';
      if (views >= 1000000) return (views / 1000000).toFixed(1) + 'M';
      if (views >= 1000) return (views / 1000).toFixed(1) + 'K';
      return views.toString();
    },

    async reactToMessage(emoji) {
      try {
        await api.setMessageReaction(emoji, messageID, (err) => {
          if (err) console.log('Reaction error:', err);
          else console.log(`Reacted with ${emoji}`);
        });
      } catch (error) {
        console.log('Could not react to message:', error.message);
      }
    }
  };

  // Handle number selection (1-10) for video only
  if (['1','2','3','4','5','6','7','8','9','10'].includes(command)) {
    return await handleYouTubeSelection(command);
  }

  // Handle search for audio or video
  return await handleYouTubeSearch(command);

  async function handleYouTubeSearch(searchType) {
    // Extract search query from body
    const bodyText = body || '';
    const prefix = bodyText.split(' ')[0] || '';
    const searchQuery = bodyText.slice(prefix.length).trim();
    
    // Check if it's a direct YouTube URL
    const youtubeUrlRegex = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/;
    const urlMatch = searchQuery.match(youtubeUrlRegex);
    
    if (urlMatch) {
      // Direct URL provided
      const videoId = urlMatch[1];
      const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
      
      if (state.downloadQueue.has(threadID)) {
        return await utils.sendMessage('⏳ Already processing a download, please wait...');
      }

      state.downloadQueue.set(threadID, true);
      
      try {
        await utils.reactToMessage('⏳');
        
        await utils.sendMessage(`📥 Downloading from URL...`);
        
        if (searchType === 'audio') {
          await downloadAudioDirect(videoUrl, 'YouTube Audio');
        } else {
          await downloadVideoDirect(videoUrl, 'YouTube Video');
        }
      } catch (error) {
        console.error('YouTube direct download error:', error);
        state.downloadQueue.delete(threadID);
        await utils.reactToMessage('❌');
        await utils.sendMessage('❌ Failed to download from URL. Please try again.');
      }
      return;
    }
    
    if (!searchQuery) {
      const usageMessage = searchType === 'audio' ? 
        '❌ Please provide a search query or YouTube URL for audio\n\n' +
        'Usage: <yta song_name\n' +
        '       <yta https://youtube.com/watch?v=...\n' +
        'Example: <yta shape of you\n\n' +
        'I will download the audio directly!' :
        '❌ Please provide a search query or YouTube URL for video\n\n' +
        'Usage: <ytv video_name\n' +
        '       <ytv https://youtube.com/watch?v=...\n' +
        'Example: <ytv funny cats\n\n' +
        'I will show you 10 results and you can choose which video to download!';
      
      return await utils.sendMessage(usageMessage);
    }

    if (state.downloadQueue.has(threadID)) {
      return await utils.sendMessage('⏳ Already processing a download, please wait...');
    }

    state.downloadQueue.set(threadID, true);

    try {
      await utils.reactToMessage('⏳');
      await utils.sendMessage(`🔍 Searching YouTube for: "${searchQuery}"...`);

      // Use direct YouTube search
      const searchResults = await searchYouTubeDirect(searchQuery);

      if (!searchResults?.length) {
        state.downloadQueue.delete(threadID);
        await utils.reactToMessage('❌');
        return await utils.sendMessage('❌ No videos found for your search.');
      }

      // For audio, download the first result directly
      if (searchType === 'audio') {
        const firstVideo = searchResults[0];
        const videoUrl = firstVideo.url;
        
        if (!videoUrl) {
          throw new Error('No video URL found');
        }
        
        await utils.sendMessage(`🎵 Downloading: ${firstVideo.title}`);
        await downloadAudioDirect(videoUrl, firstVideo.title);
        return;
      }

      // For video, show 10 results for selection
      const videos = searchResults.slice(0, 10);
      
      let resultsMessage = `🎬 YouTube Search Results (1-10):\n\n`;
      
      videos.forEach((video, index) => {
        const duration = video.duration ? utils.formatYoutubeDuration(video.duration) : 'Unknown';
        const views = video.views ? utils.formatViews(video.views) : 'N/A';
        resultsMessage += `${index + 1}. ${video.title}\n`;
        resultsMessage += `   ⏱️ ${duration} | 👀 ${views} views\n`;
        resultsMessage += `   👤 ${video.uploader || 'Unknown'}\n\n`;
      });
      
      resultsMessage += `💡 Reply with <1 to <10 to download that video\n`;
      resultsMessage += `⏰ This menu will expire in 3 minutes`;

      const searchResultsMsg = await utils.sendMessage(resultsMessage);
      
      if (searchResultsMsg?.messageID) {
        const searchData = {
          videos: videos,
          searchMessageID: searchResultsMsg.messageID,
          timestamp: Date.now(),
          query: searchQuery,
          type: searchType
        };
        
        state.youtubeSearches.set(`${threadID}_${senderID}`, searchData);
        
        setTimeout(() => {
          if (state.youtubeSearches.has(`${threadID}_${senderID}`)) {
            api.unsendMessage(searchResultsMsg.messageID, (err) => {
              if (!err) console.log('🗑️ Auto-deleted YouTube search results');
            });
            state.youtubeSearches.delete(`${threadID}_${senderID}`);
          }
        }, 3 * 60 * 1000);
      }

      state.downloadQueue.delete(threadID);

    } catch (error) {
      console.error('YouTube search error:', error);
      state.downloadQueue.delete(threadID);
      await utils.reactToMessage('❌');
      await utils.sendMessage('❌ Failed to search YouTube. Please try again with different keywords.');
    }
  }

  async function handleYouTubeSelection(selection) {
    const searchKey = `${threadID}_${senderID}`;
    const searchData = state.youtubeSearches.get(searchKey);

    if (!searchData) {
      return await utils.sendMessage('❌ Search expired or not found. Please search again.');
    }

    if (Date.now() - searchData.timestamp > 3 * 60 * 1000) {
      state.youtubeSearches.delete(searchKey);
      const commandType = searchData.type === 'audio' ? 'yta' : 'ytv';
      return await utils.sendMessage(`❌ Search expired. Please search again with <${commandType}.`);
    }

    const videoIndex = parseInt(selection) - 1;
    
    if (isNaN(videoIndex) || videoIndex < 0 || videoIndex > 9) {
      return await utils.sendMessage('❌ Please select a number between 1-10.');
    }

    const selectedVideo = searchData.videos[videoIndex];
    
    if (!selectedVideo) {
      return await utils.sendMessage('❌ Invalid selection.');
    }

    if (state.downloadQueue.has(threadID)) {
      return await utils.sendMessage('⏳ Already processing a download, please wait...');
    }

    state.downloadQueue.set(threadID, true);

    try {
      if (searchData.searchMessageID) {
        api.unsendMessage(searchData.searchMessageID, (err) => {
          if (!err) console.log('🗑️ Deleted search results message');
        });
      }
      
      state.youtubeSearches.delete(searchKey);

      await utils.reactToMessage('📥');
      await utils.sendMessage(
        `📥 Downloading: ${selectedVideo.title}\n` +
        `⏳ This may take a while...`
      );

      const videoUrl = selectedVideo.url;
      
      if (!videoUrl) {
        throw new Error('No video URL found');
      }

      // Download video
      await downloadVideoDirect(videoUrl, selectedVideo.title);

    } catch (error) {
      console.error('YouTube download error:', error);
      state.downloadQueue.delete(threadID);
      await utils.reactToMessage('❌');
      await utils.sendMessage(
        '❌ Failed to download.\n' +
        'Possible issues:\n' +
        '• Video is too long\n' +
        '• Age-restricted content\n' +
        '• Network error\n\n' +
        'Try selecting a different video.'
      );
    }
  }

  // Download video using ytdl-core
  async function downloadVideoDirect(videoUrl, title) {
    const tempPath = path.join(__dirname, `../temp_yt_${Date.now()}.mp4`);
    try {
      await utils.reactToMessage('📥');
      
      return new Promise((resolve, reject) => {
        const videoStream = ytdl(videoUrl, {
          quality: 'highest',
          filter: format => format.container === 'mp4' && !format.qualityLabel || format.qualityLabel === '720p',
        });
        
        const writeStream = fs.createWriteStream(tempPath);
        let downloadedBytes = 0;
        
        videoStream.on('data', (chunk) => {
          downloadedBytes += chunk.length;
          // Check file size during download (200MB limit)
          if (downloadedBytes > 200 * 1024 * 1024) {
            videoStream.destroy();
            writeStream.end();
            fs.unlinkSync(tempPath);
            reject(new Error('File too large. Max 200MB.'));
          }
        });
        
        videoStream.pipe(writeStream);
        
        writeStream.on('finish', async () => {
          const stats = fs.statSync(tempPath);
          const fileSizeMB = stats.size / (1024 * 1024);
          
          if (fileSizeMB > 200) {
            fs.unlinkSync(tempPath);
            reject(new Error(`File too large (${fileSizeMB.toFixed(1)}MB). Max 200MB.`));
            return;
          }
          
          await utils.reactToMessage('📤');
          await sendVideo(title, tempPath, fileSizeMB);
          await utils.reactToMessage('✅');
          resolve();
        });
        
        writeStream.on('error', (error) => {
          utils.cleanupFile(tempPath);
          reject(error);
        });
        
        videoStream.on('error', (error) => {
          utils.cleanupFile(tempPath);
          reject(error);
        });
        
        // Timeout after 5 minutes
        setTimeout(() => {
          if (writeStream && !writeStream.closed) {
            videoStream.destroy();
            writeStream.end();
            utils.cleanupFile(tempPath);
            reject(new Error('Download timeout'));
          }
        }, 5 * 60 * 1000);
      });
      
    } catch (e) {
      console.log('Video download failed:', e.message);
      utils.cleanupFile(tempPath);
      await utils.reactToMessage('❌');
      throw new Error('Video download failed: ' + e.message);
    }
  }

  // Download audio using ytdl-core
  async function downloadAudioDirect(videoUrl, title) {
    const audioPath = path.join(__dirname, `../temp_yt_audio_${Date.now()}.mp3`);
    try {
      await utils.reactToMessage('📥');
      
      return new Promise((resolve, reject) => {
        const audioStream = ytdl(videoUrl, {
          quality: 'highestaudio',
          filter: 'audioonly',
        });
        
        const writeStream = fs.createWriteStream(audioPath);
        let downloadedBytes = 0;
        
        audioStream.on('data', (chunk) => {
          downloadedBytes += chunk.length;
          // Check file size during download (50MB limit)
          if (downloadedBytes > 50 * 1024 * 1024) {
            audioStream.destroy();
            writeStream.end();
            fs.unlinkSync(audioPath);
            reject(new Error('Audio file too large. Max 50MB.'));
          }
        });
        
        audioStream.pipe(writeStream);
        
        writeStream.on('finish', async () => {
          const stats = fs.statSync(audioPath);
          const fileSizeMB = stats.size / (1024 * 1024);
          
          if (fileSizeMB > 50) {
            fs.unlinkSync(audioPath);
            reject(new Error(`Audio file too large (${fileSizeMB.toFixed(1)}MB). Max 50MB.`));
            return;
          }
          
          await utils.reactToMessage('📤');
          await sendAudio(title, audioPath, fileSizeMB);
          await utils.reactToMessage('✅');
          resolve();
        });
        
        writeStream.on('error', (error) => {
          utils.cleanupFile(audioPath);
          reject(error);
        });
        
        audioStream.on('error', (error) => {
          utils.cleanupFile(audioPath);
          reject(error);
        });
        
        // Timeout after 5 minutes
        setTimeout(() => {
          if (writeStream && !writeStream.closed) {
            audioStream.destroy();
            writeStream.end();
            utils.cleanupFile(audioPath);
            reject(new Error('Download timeout'));
          }
        }, 5 * 60 * 1000);
      });
      
    } catch (e) {
      console.log('Audio download failed:', e.message);
      utils.cleanupFile(audioPath);
      await utils.reactToMessage('❌');
      throw new Error('Audio download failed: ' + e.message);
    }
  }

  async function sendVideo(title, filePath, fileSizeMB) {
    return new Promise((resolve) => {
      api.sendMessage({
        body: `✅ **${title}**\n` +
              `📁 Size: ${fileSizeMB.toFixed(1)}MB\n` +
              `🎬 Downloaded successfully from YouTube!`,
        attachment: fs.createReadStream(filePath)
      }, threadID, (err, info) => {
        utils.cleanupFile(filePath);
        state.downloadQueue.delete(threadID);
        
        if (!err && info && info.messageID) {
          utils.storeBotMessage(info.messageID);
        }
        resolve();
      });
    });
  }

  async function sendAudio(title, filePath, fileSizeMB) {
    return new Promise((resolve) => {
      api.sendMessage({
        body: `🎵 **${title}**\n` +
              `📁 Size: ${fileSizeMB.toFixed(1)}MB\n` +
              `🔊 Audio downloaded successfully from YouTube!`,
        attachment: fs.createReadStream(filePath)
      }, threadID, (err, info) => {
        utils.cleanupFile(filePath);
        state.downloadQueue.delete(threadID);
        
        if (!err && info && info.messageID) {
          utils.storeBotMessage(info.messageID);
        }
        resolve();
      });
    });
  }

  // Direct YouTube search function
  async function searchYouTubeDirect(query) {
    try {
      // Use a reliable YouTube search API
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
      const response = await axios.get(searchUrl, {
        timeout: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
        }
      });

      const html = response.data;
      
      // Extract video information using regex
      const videoRegex = /"videoRenderer":\s*({[^}]+"videoId"[^}]+})/g;
      const videos = [];
      let match;

      while ((match = videoRegex.exec(html)) !== null && videos.length < 10) {
        try {
          const videoData = JSON.parse(match[1]);
          if (videoData.videoId) {
            videos.push({
              title: videoData.title?.runs?.[0]?.text || 'Unknown Title',
              url: `https://www.youtube.com/watch?v=${videoData.videoId}`,
              duration: videoData.lengthText?.simpleText || null,
              views: videoData.viewCountText?.simpleText || null,
              uploader: videoData.ownerText?.runs?.[0]?.text || 'Unknown'
            });
          }
        } catch (e) {
          // Skip invalid video data
        }
      }

      return videos;
    } catch (error) {
      console.error('YouTube search error:', error);
      return [];
    }
  }
};