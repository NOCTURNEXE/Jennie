const { createCanvas, loadImage } = require('@napi-rs/canvas');
const fs = require('fs');
const axios = require('axios');

module.exports = async function handlePair(api, event, state) {
  const { threadID, messageID, senderID } = event;

  // Utils for this command
  const utils = {
    async sendMessage(message, attachment = null) {
      return new Promise((resolve) => {
        const messageObj = attachment ? 
          { body: message, attachment: fs.createReadStream(attachment) } : 
          { body: message };
        
        api.sendMessage(messageObj, threadID, (err, info) => {
          if (!err && info && info.messageID) {
            this.storeBotMessage(info.messageID);
          }
          if (attachment) this.cleanupFile(attachment);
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

    async getUserInfo(uid) {
      return new Promise((resolve, reject) => {
        api.getUserInfo(uid, (err, data) => {
          if (err) return reject(err);
          const user = data[uid];
          resolve({
            name: user.name,
            profilePic: user.thumbSrc || user.profileUrl
          });
        });
      });
    },

    async downloadImage(url) {
      const response = await axios.get(url, { responseType: 'arraybuffer' });
      return Buffer.from(response.data, 'binary');
    },

    drawCircularImage(ctx, img, x, y, radius) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(img, x - radius, y - radius, radius * 2, radius * 2);
      ctx.restore();
      
      // White border
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.stroke();
    },

    saveTempImage(buffer) {
      const tempPath = `./temp_${Date.now()}.png`;
      fs.writeFileSync(tempPath, buffer);
      return tempPath;
    }
  };

  // Command handler
  api.getThreadInfo(threadID, async (err, info) => {
    if (err) return await utils.sendMessage('❌ Failed to get group members');

    const members = info.participantIDs.filter(id => id !== senderID);
    if (members.length === 0) {
      return await utils.sendMessage('❌ No other members to pair with!');
    }

    const partner = members[Math.floor(Math.random() * members.length)];
    
    try {
      const user1Info = await utils.getUserInfo(senderID);
      const user2Info = await utils.getUserInfo(partner);

      // Create composite image
      const canvas = createCanvas(600, 250);
      const ctx = canvas.getContext('2d');

      // Background gradient
      const gradient = ctx.createLinearGradient(0, 0, 600, 250);
      gradient.addColorStop(0, '#FF6B9D');
      gradient.addColorStop(1, '#C06C84');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 600, 250);

      // Load and draw profile pictures
      const img1 = await loadImage(user1Info.profilePic);
      const img2 = await loadImage(user2Info.profilePic);

      utils.drawCircularImage(ctx, img1, 100, 125, 80);
      utils.drawCircularImage(ctx, img2, 500, 125, 80);

      // Draw heart
      ctx.fillStyle = '#FF0000';
      ctx.font = 'bold 80px Arial';
      ctx.textAlign = 'center';
      ctx.fillText('❤️', 300, 155);

      // Names
      ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
      ctx.shadowBlur = 4;
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 20px Arial';
      ctx.fillText(user1Info.name, 100, 220);
      ctx.fillText(user2Info.name, 500, 220);

      const buffer = canvas.toBuffer('image/png');
      const tempPath = utils.saveTempImage(buffer);
      
      await utils.sendMessage(`💕 Paired: ${user1Info.name} & ${user2Info.name}`, tempPath);

      state.pairHistory.set(threadID, { user1: senderID, user2: partner, time: Date.now() });
    } catch (error) {
      console.error('Pair error:', error);
      await utils.sendMessage('❌ Failed to create pair image');
    }
  });
};