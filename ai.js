const { GoogleGenerativeAI } = require('@google/generative-ai');
const path = require('path');

// Fix config path - go up one level from commands folder
const config = require('../config.json');

const genAI = new GoogleGenerativeAI(config.gemini.apiKey);

module.exports = async function handleAI(api, event, args, state) {
  const { threadID, messageID, senderID, body } = event;

  const utils = {
    async sendMessage(message) {
      return new Promise((resolve) => {
        api.sendMessage(message, threadID, (err, info) => {
          if (!err && info && info.messageID) {
            console.log('✅ Bot message sent with ID:', info.messageID);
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
    },

    checkCooldown() {
      const now = Date.now();
      const lastUsed = state.aiCooldown?.get(senderID) || 0;
      if (now - lastUsed < 3000) {
        return true;
      }
      if (!state.aiCooldown) state.aiCooldown = new Map();
      state.aiCooldown.set(senderID, now);
      return false;
    }
  };

  console.log('AI command received:', body);
  
  const prompt = args.slice(1).join(' ');
  if (!prompt) {
    return await utils.sendMessage(
      'Just type "<ai your_message" to start chatting with me!\n\n' +
      '💡 **Tip**: After I reply, you can just reply to my message to continue the conversation without using <ai command again!'
    );
  }

  if (utils.checkCooldown()) {
    return await utils.sendMessage('⏳ Hold on there speedy...');
  }

  try {
    const thinkingMsg = await utils.sendMessage('🤔 Thinking...');
    
    const response = await generateWittyResponse(prompt, []);
    
    const sentMsg = await utils.sendMessage(response);
    
    const storedMessageIDs = [];
    if (thinkingMsg?.messageID) {
      console.log('Storing thinking message ID:', thinkingMsg.messageID);
      storedMessageIDs.push(thinkingMsg.messageID);
    }
    if (sentMsg?.messageID) {
      console.log('Storing response message ID:', sentMsg.messageID);
      storedMessageIDs.push(sentMsg.messageID);
    }
    
    if (storedMessageIDs.length > 0) {
      // Check if it's a group chat
      const isGroupChat = threadID.length > 15; // Group IDs are typically longer
      
      const conversationData = {
        started: Date.now(),
        messageIDs: storedMessageIDs,
        userID: senderID,
        isGroupChat: isGroupChat,
        conversationHistory: [
          { role: 'user', content: prompt },
          { role: 'assistant', content: response }
        ],
        // Track all AI message IDs for reply detection
        allAIMessageIDs: [...storedMessageIDs],
        // Track the conversation thread
        threadID: threadID,
        // Mark this as an active AI conversation
        isActive: true,
        // Store bot UID for reply detection
        botUID: api.getCurrentUserID()
      };
      
      state.aiConversations.set(threadID, conversationData);
      console.log('✅ AI conversation started for thread:', threadID);
      console.log('Group chat:', isGroupChat);
      console.log('Stored message IDs for replies:', storedMessageIDs);
      console.log('Bot UID:', conversationData.botUID);
      
      // Set timeout to clear conversation after 30 minutes
      setTimeout(() => {
        if (state.aiConversations.has(threadID)) {
          state.aiConversations.delete(threadID);
          console.log('🕐 AI conversation cleaned up for thread:', threadID);
        }
      }, 30 * 60 * 1000);
    }
    
  } catch (error) {
    console.error('AI error:', error);
    await utils.sendMessage('My brain took a coffee break! ☕ Try again?');
  }

  async function generateWittyResponse(userMessage, conversationHistory) {
    try {
      const model = genAI.getGenerativeModel({ 
        model: "gemini-2.0-flash",
        generationConfig: {
          temperature: 0.95,
          topP: 0.9,
          topK: 50,
          maxOutputTokens: 150,
        }
      });
      
      let context = `You're a witty, sarcastic friend who roasts people in a funny way. NEVER mention you're an AI, bot, or assistant. Respond naturally like a human friend with humor and sarcasm. Use casual language and occasional emojis. Mix in some Bangla naturally.\n\n`;
      
      if (conversationHistory.length > 0) {
        context += "Previous conversation:\n";
        conversationHistory.forEach(msg => {
          context += `${msg.role === 'user' ? 'Friend' : 'You'}: ${msg.content}\n`;
        });
        context += "\n";
      }
      
      const promptText = `${context}Friend: ${userMessage}\n\nYou: `;
      
      const result = await model.generateContent(promptText);
      const response = await result.response;
      let text = response.text();
      
      text = text.replace(/\b(ai|bot|assistant|machine|artificial intelligence|language model)\b/gi, '');
      text = text.replace(/as an ai/gi, '');
      text = text.replace(/I'm an ai/gi, 'I');
      text = text.replace(/I am an ai/gi, 'I');
      
      return text.trim() || "Wow, you broke my brain with that one! 😵";
      
    } catch (error) {
      console.error('Gemini error:', error);
      
      const fallbacks = [
        "এতো সিরিয়াস হয়ে গেলি কেন? 😂",
        "তোর সাথে তর্ক করতে আমার mood ই নাই! 🥱",
        "আজকে brain ঠিকমত কাজ করতেছে না! 🤯",
        "এখনি charger লাগবে আমার! 🔋",
        "এইটা নিয়ে আর কথা বাড়াই না! 🙄"
      ];
      
      return fallbacks[Math.floor(Math.random() * fallbacks.length)];
    }
  }
};

// Enhanced AI conversation handler for group chats
module.exports.handleAIConversation = async function handleAIConversation(api, event, convoData, state) {
  const { threadID, messageID, senderID, body, messageReply } = event;
  
  console.log('🔄 ========== AI CONVERSATION HANDLER CALLED ==========');
  console.log('Thread ID:', threadID);
  console.log('Sender ID:', senderID);
  console.log('Message body:', body);
  console.log('Message Reply exists:', !!messageReply);
  console.log('Is group chat:', convoData.isGroupChat);
  console.log('All AI Message IDs:', convoData.allAIMessageIDs);
  console.log('Bot UID:', convoData.botUID);
  
  // Only handle group chats for continuous conversation
  if (!convoData.isGroupChat) {
    console.log('❌ Not a group chat, skipping continuous conversation');
    return false;
  }
  
  // Check if this is a reply to an AI message in the conversation chain
  if (!messageReply) {
    console.log('❌ No message reply detected');
    return false;
  }
  
  console.log('🔍 Reply details:', {
    replyMessageID: messageReply.messageID,
    replySenderID: messageReply.senderID,
    replyBody: messageReply.body
  });
  
  // Check if it's a reply to the bot
  const isReplyToBot = messageReply.senderID === convoData.botUID;
  console.log('Is reply to bot:', isReplyToBot);
  
  // Ensure allAIMessageIDs is an array
  const aiMessageIDsArray = Array.isArray(convoData.allAIMessageIDs) 
    ? convoData.allAIMessageIDs 
    : [];
  
  console.log('Checking if reply messageID is in tracked IDs...');
  console.log('Reply message ID:', messageReply.messageID);
  console.log('Tracked AI message IDs:', aiMessageIDsArray);
  
  // Check if this is a reply to any AI message in our conversation chain
  const isReplyToAIMessage = aiMessageIDsArray.includes(messageReply.messageID);
  console.log('Is reply to AI message:', isReplyToAIMessage);
  
  // Require reply to the bot AND to a tracked AI message to continue conversation
  if (!isReplyToBot) {
    console.log('❌ Not a reply to bot, ignoring');
    return false;
  }
  if (!isReplyToAIMessage) {
    console.log('❌ Reply is to bot but not to a tracked AI message, ignoring');
    return false;
  }
  
  console.log('✅ REPLY DETECTED TO BOT IN GROUP CHAT - CONTINUING CONVERSATION');
  
  const utils = {
    async sendMessage(message) {
      return new Promise((resolve) => {
        api.sendMessage(message, threadID, (err, info) => {
          if (!err && info && info.messageID) {
            console.log('✅ Conversation reply sent with ID:', info.messageID);
            this.storeBotMessage(info.messageID);
          } else {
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
    },

    checkCooldown() {
      const now = Date.now();
      const lastUsed = state.aiCooldown?.get(senderID) || 0;
      if (now - lastUsed < 3000) {
        return true;
      }
      if (!state.aiCooldown) state.aiCooldown = new Map();
      state.aiCooldown.set(senderID, now);
      return false;
    }
  };

  console.log('🎯 Handling AI conversation reply in group chat');
  
  if (utils.checkCooldown()) {
    console.log('⏳ Cooldown active, skipping');
    return await utils.sendMessage('⏳ Wait a sec...');
  }

  try {
    // Update conversation data timestamp to keep it alive
    convoData.started = Date.now();
    convoData.isActive = true;
    
    const thinkingMsg = await utils.sendMessage('🤔 Thinking...');
    
    const response = await generateWittyResponse(body, convoData.conversationHistory || []);
    
    const sentMsg = await utils.sendMessage(response);
    
    // Store all new message IDs
    const newMessageIDs = [];
    if (thinkingMsg?.messageID) newMessageIDs.push(thinkingMsg.messageID);
    if (sentMsg?.messageID) newMessageIDs.push(sentMsg.messageID);
    
    if (newMessageIDs.length > 0) {
      // Add the new AI message IDs to the tracking array
      const updatedAIMessageIDs = [...(convoData.allAIMessageIDs || []), ...newMessageIDs];
      
      const updatedMessageIDs = [...convoData.messageIDs, ...newMessageIDs];
      const updatedHistory = [
        ...convoData.conversationHistory,
        { role: 'user', content: body },
        { role: 'assistant', content: response }
      ];
      
      // Keep only last 10 messages for context and last 50 message IDs for tracking
      const finalHistory = updatedHistory.length > 10 ? updatedHistory.slice(-10) : updatedHistory;
      const finalMessageIDs = updatedMessageIDs.length > 50 ? updatedMessageIDs.slice(-50) : updatedMessageIDs;
      const finalAIMessageIDs = updatedAIMessageIDs.length > 50 ? updatedAIMessageIDs.slice(-50) : updatedAIMessageIDs;
      
      const updatedConvoData = {
        ...convoData,
        messageIDs: finalMessageIDs,
        conversationHistory: finalHistory,
        allAIMessageIDs: finalAIMessageIDs,
        isActive: true
      };
      
      state.aiConversations.set(threadID, updatedConvoData);
      console.log('✅ Group conversation updated with new message IDs:', newMessageIDs);
      console.log('Total AI messages being tracked:', finalAIMessageIDs.length);
    }
    
    console.log('✅ AI conversation handled successfully');
    return true; // Message handled
    
  } catch (error) {
    console.error('❌ AI Conversation error:', error);
    await utils.sendMessage('My brain froze for a sec! 🧊');
    return true; // Still handled, even with error
  }

  async function generateWittyResponse(userMessage, conversationHistory) {
    try {
      const model = genAI.getGenerativeModel({ 
        model: "gemini-2.0-flash",
        generationConfig: {
          temperature: 0.95,
          topP: 0.9,
          topK: 50,
          maxOutputTokens: 150,
        }
      });
      
      let context = `You're a witty, sarcastic friend who roasts people in a funny way. NEVER mention you're an AI, bot, or assistant. Respond naturally like a human friend with humor and sarcasm. Use casual language and occasional emojis. Mix in some Bangla naturally.\n\n`;
      
      if (conversationHistory.length > 0) {
        context += "Previous conversation:\n";
        conversationHistory.forEach(msg => {
          context += `${msg.role === 'user' ? 'Friend' : 'You'}: ${msg.content}\n`;
        });
        context += "\n";
      }
      
      const promptText = `${context}Friend: ${userMessage}\n\nYou: `;
      
      const result = await model.generateContent(promptText);
      const response = await result.response;
      let text = response.text();
      
      text = text.replace(/\b(ai|bot|assistant|machine|artificial intelligence|language model)\b/gi, '');
      text = text.replace(/as an ai/gi, '');
      text = text.replace(/I'm an ai/gi, 'I');
      text = text.replace(/I am an ai/gi, 'I');
      
      return text.trim() || "Wow, you broke my brain with that one! 😵";
      
    } catch (error) {
      console.error('Gemini error:', error);
      
      const fallbacks = [
        "এতো সিরিয়াস হয়ে গেলি কেন? 😂",
        "তোর সাথে তর্ক করতে আমার mood ই নাই! 🥱",
        "আজকে brain ঠিকমত কাজ করতেছে না! 🤯",
        "এখনি charger লাগবে আমার! 🔋",
        "এইটা নিয়ে আর কথা বাড়াই না! 🙄"
      ];
      
      return fallbacks[Math.floor(Math.random() * fallbacks.length)];
    }
  }
};

// New function to check if a message should trigger AI conversation
module.exports.shouldHandleAsAIConversation = function shouldHandleAsAIConversation(event, state) {
  const { threadID, messageReply } = event;
  
  console.log('🔍 Checking if should handle as AI conversation...');
  console.log('Thread ID:', threadID);
  console.log('Message Reply exists:', !!messageReply);
  
  // Check if there's an active AI conversation in this thread
  if (!state.aiConversations.has(threadID)) {
    console.log('❌ No active AI conversation in thread');
    return false;
  }
  
  const convoData = state.aiConversations.get(threadID);
  console.log('Found conversation data:', {
    isGroupChat: convoData.isGroupChat,
    isActive: convoData.isActive,
    botUID: convoData.botUID
  });
  
  // Only handle group chats for continuous conversation
  if (!convoData.isGroupChat) {
    console.log('❌ Not a group chat');
    return false;
  }
  
  // Check if this is a reply to the bot
  if (!messageReply) {
    console.log('❌ No message reply');
    return false;
  }
  
  console.log('Reply sender ID:', messageReply.senderID);
  console.log('Bot UID:', convoData.botUID);
  
  const isReplyToBot = messageReply.senderID === convoData.botUID;
  console.log('Is reply to bot:', isReplyToBot);
  
  if (!isReplyToBot) {
    console.log('❌ Not a reply to bot');
    return false;
  }
  
  console.log('✅ SHOULD HANDLE AS AI CONVERSATION - Group chat + reply to bot');
  return true;
};