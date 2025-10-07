// commands/talk.js
module.exports = async function handleTalk(api, event, args, state) {
  const { threadID, messageID, senderID, body } = event;

  const utils = {
    async sendMessage(message) {
      return new Promise((resolve) => {
        api.sendMessage(message, threadID, (err, info) => {
          if (!err && info && info.messageID) {
            console.log('✅ Talk message sent with ID:', info.messageID);
            this.storeBotMessage(info.messageID);
          } else if (err) {
            console.error('❌ Error sending message:', err);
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
    }
  };

  console.log('Talk command received:', body);

  // If it's the initial talk command
  const prompt = args.slice(1).join(' ');
  
  if (!prompt) {
    return await utils.sendMessage(
      'Just type "talk your_message" to start chatting with me!\n\n' +
      '💡 **Tip**: After I reply, you can just reply to my message to continue the conversation!'
    );
  }

  try {
    // Initialize talk conversations map if it doesn't exist
    if (!state.talkConversations) {
      state.talkConversations = new Map();
    }

    const responseMsg = await utils.sendMessage('okay');
    
    if (responseMsg?.messageID) {
      // Store conversation data
      const talkData = {
        started: Date.now(),
        messageIDs: [responseMsg.messageID],
        userID: senderID,
        threadID: threadID,
        isActive: true,
        // Track ALL bot messages in this conversation chain
        allBotMessageIDs: [responseMsg.messageID]
      };
      
      state.talkConversations.set(threadID, talkData);
      console.log('✅ Talk conversation started for thread:', threadID);
      console.log('Stored bot message ID:', responseMsg.messageID);
      
      // Set timeout to clear conversation after 30 minutes
      setTimeout(() => {
        if (state.talkConversations.has(threadID)) {
          state.talkConversations.delete(threadID);
          console.log('🕐 Talk conversation cleaned up for thread:', threadID);
        }
      }, 30 * 60 * 1000);
    }
    
  } catch (error) {
    console.error('Talk error:', error);
    await utils.sendMessage('Error occurred!');
  }
};

// Handle talk conversation replies
module.exports.handleTalkConversation = async function handleTalkConversation(api, event, state) {
  const { threadID, messageID, senderID, body, messageReply } = event;
  
  console.log('🔄 Talk conversation handler called');
  
  // Check if there's an active talk conversation
  if (!state.talkConversations || !state.talkConversations.has(threadID)) {
    console.log('❌ No active talk conversation found');
    return false;
  }

  const talkData = state.talkConversations.get(threadID);
  
  // Check if this is a reply to ANY bot message (not just specific ones)
  if (!messageReply || messageReply.senderID !== api.getCurrentUserID()) {
    console.log('❌ Not a reply to bot or no message reply');
    return false;
  }

  console.log('✅ Reply to bot detected in talk conversation - responding with "okay"');

  const utils = {
    async sendMessage(message) {
      return new Promise((resolve) => {
        api.sendMessage(message, threadID, (err, info) => {
          if (!err && info && info.messageID) {
            console.log('✅ Talk reply sent with ID:', info.messageID);
            this.storeBotMessage(info.messageID);
          } else {
            console.error('❌ Error sending talk reply:', err);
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
    }
  };

  try {
    const responseMsg = await utils.sendMessage('okay');
    
    if (responseMsg?.messageID) {
      // Update conversation data - track ALL bot messages in this chain
      talkData.messageIDs.push(responseMsg.messageID);
      talkData.allBotMessageIDs.push(responseMsg.messageID);
      talkData.started = Date.now(); // Refresh timer
      
      // Keep only last 50 message IDs to prevent memory issues
      if (talkData.messageIDs.length > 50) {
        talkData.messageIDs = talkData.messageIDs.slice(-50);
      }
      if (talkData.allBotMessageIDs.length > 50) {
        talkData.allBotMessageIDs = talkData.allBotMessageIDs.slice(-50);
      }
      
      state.talkConversations.set(threadID, talkData);
      console.log('✅ Talk conversation updated with new message ID:', responseMsg.messageID);
      console.log('Total bot messages in chain:', talkData.allBotMessageIDs.length);
    }
    
    return true; // Message handled
    
  } catch (error) {
    console.error('Talk conversation error:', error);
    return false;
  }
};

// Check if message should trigger talk conversation
module.exports.shouldHandleAsTalkConversation = function shouldHandleAsTalkConversation(event, state) {
  const { threadID, messageReply } = event;
  
  console.log('🔍 Checking if should handle as talk conversation...');
  
  // Check if there's an active talk conversation
  if (!state.talkConversations || !state.talkConversations.has(threadID)) {
    console.log('❌ No active talk conversation');
    return false;
  }

  // Check if this is a reply to the bot (this is the key fix)
  if (!messageReply || messageReply.senderID !== BOT_UID) {
    console.log('❌ Not a reply to bot message');
    return false;
  }

  console.log('✅ Should handle as talk conversation');
  return true;
};