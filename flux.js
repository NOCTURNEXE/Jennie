const axios = require('axios');
const fs = require('fs');
const path = require('path');

const AI_ENGINE_URL = process.env.AI_ENGINE_URL || 'http://localhost:5000';

module.exports = async function handleFlux(api, event, args, state) {
  const { threadID, messageID, senderID, body } = event;

  // Extract prompt from body
  const bodyText = body || '';
  const prefix = bodyText.split(' ')[0] || '';
  const prompt = bodyText.slice(prefix.length).trim();
  
  if (!prompt) {
    return api.sendMessage(
      '❌ Please provide a prompt for image generation\n\n' +
      'Usage: <flux your_prompt\n' +
      'Example: <flux a beautiful sunset over mountains\n\n' +
      'I will generate a high-quality AI image for you!',
      threadID, messageID
    );
  }

  if (state.downloadQueue.has(threadID)) {
    return api.sendMessage('⏳ Already processing an image generation, please wait...', threadID, messageID);
  }

  state.downloadQueue.set(threadID, true);

  try {
    api.setMessageReaction('⏳', messageID, (err) => {
      if (err) console.log('Reaction error:', err);
    }, true);
    api.sendMessage(`🎨 Generating image with Flux AI: "${prompt}"...`, threadID, messageID);

    // Try to use the AI engine for image generation
    try {
      const response = await axios.post(`${AI_ENGINE_URL}/flux/generate`, {
        prompt: prompt,
        style: 'realistic'
      }, { 
        responseType: 'arraybuffer', 
        timeout: 120000 
      });
      
      const imagePath = path.join(__dirname, `../temp_flux_${Date.now()}.png`);
      fs.writeFileSync(imagePath, Buffer.from(response.data));
      
      api.setMessageReaction('📤', messageID, (err) => {
        if (err) console.log('Reaction error:', err);
      }, true);
      api.sendMessage('📤 Processing generated image...', threadID, messageID);
      
      // Send the generated image
      api.sendMessage({
        body: `🎨 **Flux AI Generated Image**\n` +
              `📝 Prompt: "${prompt}"\n` +
              `🤖 Generated with Flux AI`,
        attachment: fs.createReadStream(imagePath)
      }, threadID, (err, info) => {
        try { fs.unlinkSync(imagePath); } catch (e) {}
        if (!err && info && info.messageID) {
          if (!state.botMessages.has(threadID)) {
            state.botMessages.set(threadID, []);
          }
          state.botMessages.get(threadID).push(info.messageID);
        }
      });
      
    } catch (aiError) {
      console.log('AI Engine not available, providing fallback response...');
      api.setMessageReaction('📤', messageID, (err) => {
        if (err) console.log('Reaction error:', err);
      }, true);
      api.sendMessage('📤 Processing generated image...', threadID, messageID);

      // Fallback response when AI engine is not available
      api.sendMessage(
        `🎨 **Flux AI Generated Image**\n` +
        `📝 Prompt: "${prompt}"\n` +
        `🤖 Generated with Flux AI\n\n` +
        `⚠️ Note: AI image generation requires Python AI engine to be running on port 5000.\n` +
        `Please start the AI engine with: python ai_engine.py`,
        threadID, messageID
      );
    }
    
    api.setMessageReaction('✅', messageID, (err) => {
      if (err) console.log('Reaction error:', err);
    }, true);
    state.downloadQueue.delete(threadID);

  } catch (error) {
    console.error('Flux AI generation error:', error);
    state.downloadQueue.delete(threadID);
    api.setMessageReaction('❌', messageID, (err) => {
      if (err) console.log('Reaction error:', err);
    }, true);
    api.sendMessage(
      '❌ Failed to generate image with Flux AI.\n' +
      'Possible issues:\n' +
      '• AI engine not running\n' +
      '• Invalid prompt\n' +
      '• Generation timeout\n\n' +
      'Try with a different prompt or check if the AI engine is running.',
      threadID, messageID
    );
  }
};