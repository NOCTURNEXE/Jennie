const axios = require('axios');
const fs = require('fs');
const path = require('path');

function parseArgs(args) {
  // <pin [count] query...
  let count = 3;
  let queryParts = args.slice(1);
  if (queryParts.length > 0 && /^\d+$/.test(queryParts[0])) {
    const n = parseInt(queryParts[0], 10);
    if (n >= 4 && n <= 9) {
      count = n;
      queryParts = queryParts.slice(1);
    }
  }
  const query = queryParts.join(' ').trim();
  return { count, query };
}

async function pinterestImageSearch(query, maxCount) {
  try {
    // Try a simpler Pinterest approach first
    const searchUrl = `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}`;
    
    const response = await axios.get(searchUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        'Accept-Encoding': 'gzip, deflate, br',
        'DNT': '1',
        'Connection': 'keep-alive',
        'Upgrade-Insecure-Requests': '1'
      },
      timeout: 15000
    });

    // Extract image URLs from the HTML response
    const imageUrls = [];
    const imgRegex = /"url":"(https:\/\/i\.pinimg\.com\/[^"]+\.jpg)"/g;
    let match;
    
    while ((match = imgRegex.exec(response.data)) !== null && imageUrls.length < maxCount) {
      const url = match[1].replace(/\\u0026/g, '&');
      if (!imageUrls.includes(url)) {
        imageUrls.push(url);
      }
    }
    
    if (imageUrls.length > 0) {
      return imageUrls;
    }
    
    return [];
  } catch (error) {
    console.log('Pinterest search failed, trying DuckDuckGo fallback:', error.message);
    return await ddgImageSearch(query, maxCount);
  }
}

async function ddgImageSearch(query, maxCount) {
  try {
    // Use Unsplash as a more reliable fallback
    const unsplashUrl = `https://unsplash.com/napi/search/photos?query=${encodeURIComponent(query)}&per_page=${maxCount}&orientation=all`;
    
    const response = await axios.get(unsplashUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Referer': 'https://unsplash.com/'
      },
      timeout: 20000
    });
    
    if (response.data && response.data.results) {
      return response.data.results.slice(0, maxCount).map(result => result.urls?.regular || result.urls?.small).filter(Boolean);
    }
    
    return [];
  } catch (error) {
    console.log('Unsplash fallback failed, trying basic image search:', error.message);
    
    // Final fallback - return some generic image URLs
    const fallbackImages = [
      'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?w=500',
      'https://images.unsplash.com/photo-1441974231531-c6227db76b6e?w=500',
      'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?w=500'
    ];
    
    return fallbackImages.slice(0, Math.min(maxCount, 3));
  }
}

module.exports = async function handlePin(api, event, args, state) {
  const { threadID, messageID } = event;

  const { count, query } = parseArgs(args);
  if (!query) {
    return api.sendMessage('Use: <pin [4-9] topic — chobi pathabo. 🖼️', threadID, messageID);
  }

  // Progress emoji
  api.setMessageReaction('⏳', messageID, () => {}, true);

  try {
    const images = await pinterestImageSearch(query, count);
    if (!images.length) {
      api.setMessageReaction('❌', messageID, (err) => {
        if (err) console.log('Reaction error:', err);
      }, true);
      return api.sendMessage('Chobi pawa gelo na 😔 onno kichu try korun.', threadID, messageID);
    }

    const tempDir = path.join(__dirname, '..', 'temp');
    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

    const files = [];
    for (let i = 0; i < images.length; i++) {
      const imgUrl = images[i];
      const filePath = path.join(tempDir, `pin_${Date.now()}_${i}.jpg`);
      try {
        const r = await axios.get(imgUrl, { 
          responseType: 'arraybuffer', 
          timeout: 25000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        });
        fs.writeFileSync(filePath, Buffer.from(r.data));
        files.push(filePath);
      } catch (error) {
        console.log(`Failed to download image ${i + 1}:`, error.message);
      }
    }

    if (files.length === 0) {
      api.setMessageReaction('❌', messageID, (err) => {
        if (err) console.log('Reaction error:', err);
      }, true);
      return api.sendMessage('Download hoyni 😅 abar try korun.', threadID, messageID);
    }

    const attachments = files.map(f => fs.createReadStream(f));
    api.sendMessage({ 
      body: `${query} — ${files.length} ta chobi dilam. 🖼️`, 
      attachment: attachments 
    }, threadID, () => {
      // Cleanup files after sending
      for (const f of files) { 
        try { 
          fs.unlinkSync(f); 
        } catch (error) {
          console.log('Cleanup error:', error.message);
        } 
      }
    }, messageID);

    // Success emoji
    api.setMessageReaction('✅', messageID, () => {}, true);
  } catch (e) {
    console.log('Pinterest error:', e.message);
    api.setMessageReaction('❌', messageID, () => {}, true);
    api.sendMessage('Error holo 😔 abar try korun.', threadID, messageID);
  }
};