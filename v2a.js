const axios = require('axios');
const fs = require('fs');
const path = require('path');

const AI_ENGINE_URL = process.env.AI_ENGINE_URL || 'http://localhost:5000';

module.exports = async function handleV2A(api, event, args, state) {
  const { threadID, messageID } = event;

  // Detect video either in this message or in the replied-to message
  const attachments = event.attachments || [];
  let videoAttachment = attachments.find(att => 
    att.type === 'video' || 
    att.type === 'animated_image_video' ||
    att.type === 'video_inline'
  );

  if (!videoAttachment && event.messageReply) {
    const replyAtt = (event.messageReply.attachments || []).find(att =>
      att.type === 'video' || att.type === 'animated_image_video' || att.type === 'video_inline'
    );
    if (replyAtt) videoAttachment = replyAtt;
  }

  if (!videoAttachment) {
    return api.sendMessage('ভিডিও রিপ্লাই করে <v2a দেন. ২-৩ লাইনের অডিও পাঠাবো. ✨', threadID, messageID);
  }

  if (state.downloadQueue.has(threadID)) {
    return api.sendMessage('⏳ Already processing a conversion, please wait...', threadID, messageID);
  }

  state.downloadQueue.set(threadID, true);

  try {
    api.setMessageReaction('⏳', messageID, () => {}, true);
    api.sendMessage('ডাউনলোড হচ্ছে... একটু অপেক্ষা করুন. ⏳', threadID, messageID);

    // Get the video URL
    const videoUrl = videoAttachment.url;
    
    if (!videoUrl) {
      throw new Error('No video URL found');
    }
    
    api.setMessageReaction('📥', messageID, () => {}, true);
    api.sendMessage('ভিডিও নেওয়া হচ্ছে... 📥', threadID, messageID);
    
    // Download and convert to audio
    const audioPath = path.join(__dirname, `../temp_v2a_${Date.now()}.mp3`);
    
    try {
      const response = await axios.post(`${AI_ENGINE_URL}/yt/download`, { 
        url: videoUrl, 
        type: 'audio' 
      }, { responseType: 'arraybuffer', timeout: 420000 });
      
      fs.writeFileSync(audioPath, Buffer.from(response.data));
      const stats = fs.statSync(audioPath);
      const fileSizeMB = stats.size / (1024 * 1024);
      
      if (fileSizeMB > 50) {
        fs.unlinkSync(audioPath);
        throw new Error(`Audio file too large (${fileSizeMB.toFixed(1)}MB). Max 50MB.`);
      }
      
      api.setMessageReaction('📤', messageID, () => {}, true);
      api.sendMessage('অডিও বানাচ্ছি... 📤', threadID, messageID);
      
      // Send the audio file
      api.sendMessage({
        body: `🎵 **Audio Extracted**\n` +
              `📁 Size: ${fileSizeMB.toFixed(1)}MB\n` +
              `🎧 Converted from video to audio!`,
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
      
      api.setMessageReaction('✅', messageID, () => {}, true);
      
    } catch (downloadError) {
      console.log('V2A conversion failed:', downloadError.message);
      try { fs.unlinkSync(audioPath); } catch (e) {}
      api.setMessageReaction('❌', messageID, () => {}, true);
      throw new Error('Failed to convert video to audio');
    }

  } catch (error) {
    console.error('V2A conversion error:', error);
    state.downloadQueue.delete(threadID);
    api.setMessageReaction('❌', messageID, () => {}, true);
    api.sendMessage('হচ্ছে না 😔 অন্য ভিডিও ট্রাই করুন বা নেট চেক করুন.', threadID, messageID);
  }
};