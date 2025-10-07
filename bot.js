// Load env from .env if present (dev/local)
try { require('dotenv').config(); } catch (_) {}

// Safe no-op used as default callback for reactions
const safeNoop = () => {};


const login = require('@dongdev/fca-unofficial');
const fs = require('fs');
const path = require('path');
// New dependency check for moderation
const adminControl = require('./commands/admincontrol'); 
const handleReels = require('./commands/reels');

// Global state initialization
const globalState = {
  aiCooldown: new Map(),
  aiConversations: new Map(),
  youtubeSearches: new Map(),
  wordGames: new Map(),
  gameStates: new Map(),
  adminOnlyMode: new Map(),
  pairHistory: new Map(),
  downloadQueue: new Map(),
  botMessages: new Map(),
  chatCounts: new Map(),
  userSettings: new Map(),
  commandStats: new Map(),
  moderation: adminControl.getModerationData() // Link Moderation State
};

// Load config
const config = require('./config.json');

// Command cooldown tracking
const commandCooldowns = new Map();
const userCommandUsage = new Map();

// Store bot UID globally
let BOT_UID = null;

// --- UTILITY FUNCTIONS ---

function loadAppState() {
  try {
    const appStatePath = path.join(__dirname, 'appstate.json');
    if (!fs.existsSync(appStatePath)) {
      console.error('❌ appstate.json not found at', appStatePath);
      return null;
    }
    const raw = fs.readFileSync(appStatePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      console.error('❌ appstate.json is not an array. Please provide a valid appState cookie array.');
      return null;
    }
    if (parsed.length === 0) {
      console.error('❌ appstate.json array is empty.');
      return null;
    }
    // Workaround: library sets cookies on http://, which drops secure cookies; force secure=false
    const normalized = parsed.map((c) => ({
      key: c.key,
      value: c.value,
      domain: c.domain || '.facebook.com',
      path: c.path || '/',
      expires: c.expires || Date.now() + 60 * 60 * 24 * 365,
      secure: false,
      httponly: Boolean(c.httponly)
    }));
    return normalized;
  } catch (e) {
    console.error('❌ Failed to read/parse appstate.json:', e && e.message ? e.message : e);
    return null;
  }
}

function loadChatData() {
  try {
    if (fs.existsSync('chatData.json')) {
      const data = fs.readFileSync('chatData.json', 'utf8');
      const parsedData = JSON.parse(data);
      for (const [key, value] of Object.entries(parsedData)) {
        globalState.chatCounts.set(key, value);
      }
      console.log('✅ Chat data loaded.');
    }
  } catch (e) {
    console.error('❌ Error loading chat data:', e);
  }
}

function loadCommandStats() {
  try {
    if (fs.existsSync('commandStats.json')) {
      const data = fs.readFileSync('commandStats.json', 'utf8');
      const parsedData = JSON.parse(data);
      for (const [key, value] of Object.entries(parsedData)) {
        globalState.commandStats.set(key, value);
      }
      console.log('✅ Command stats loaded.');
    }
  } catch (e) {
    console.error('❌ Error loading command stats:', e);
  }
}

function saveChatData() {
  try {
    const data = JSON.stringify(Object.fromEntries(globalState.chatCounts), null, 2);
    fs.writeFileSync('chatData.json', data, 'utf8');
  } catch (e) {
    console.error('❌ Error saving chat data:', e);
  }
}

function saveCommandStats() {
  try {
    const data = JSON.stringify(Object.fromEntries(globalState.commandStats), null, 2);
    fs.writeFileSync('commandStats.json', data, 'utf8');
  } catch (e) {
    console.error('❌ Error saving command stats:', e);
  }
}

function updateCommandStats(command) {
  const key = `command_${command}`;
  const currentCount = globalState.commandStats.get(key) || 0;
  globalState.commandStats.set(key, currentCount + 1);
  
  // Save every 10 uses
  if ((currentCount + 1) % 10 === 0) saveCommandStats();
}

function checkCooldown(userID, command, cooldownTime = 3000) {
  const now = Date.now();
  const key = `${userID}_${command}`;
  const lastUsed = commandCooldowns.get(key) || 0;
  
  if (now - lastUsed < cooldownTime) {
    return Math.ceil((cooldownTime - (now - lastUsed)) / 1000);
  }
  
  commandCooldowns.set(key, now);
  return 0;
}

function checkSpam(userID) {
  const now = Date.now();
  const userKey = `spam_${userID}`;
  const userUsage = userCommandUsage.get(userKey) || { count: 0, lastReset: now };
  
  // Reset counter every minute
  if (now - userUsage.lastReset > 60000) {
    userUsage.count = 0;
    userUsage.lastReset = now;
  }
  
  userUsage.count++;
  userCommandUsage.set(userKey, userUsage);
  
  return userUsage.count > 15; // More than 15 commands per minute = spam
}

// Check if message is a reply to the bot
function isReplyToBot(messageReply, botUID) {
  return messageReply && messageReply.senderID === botUID;
}

// Function to unsend bot messages (extracted for clean code)
async function unsendBotMessages(api, threadID, messageIDs) {
  if (!messageIDs || messageIDs.length === 0) return;
  
  let unsentCount = 0;
  for (const msgID of messageIDs) {
    try {
      await new Promise((resolve) => {
        api.unsendMessage(msgID, (err) => {
          if (!err) unsentCount++;
          resolve();
        });
      });
      await new Promise(resolve => setTimeout(resolve, 100)); // Small delay
    } catch (error) {
      console.error('❌ Error unsending message:', msgID, error);
    }
  }
  console.log(`🗑️ Unsended ${unsentCount} messages.`);
}

// Helper function to send and store messages
async function sendAndStoreMessage(api, message, threadID, messageID = null) {
  return new Promise((resolve) => {
    api.sendMessage(message, threadID, (err, info) => {
      if (!err && info && info.messageID) {
        storeBotMessage(threadID, info.messageID);
      }
      resolve(info);
    }, messageID);
  });
}

// Helper function to store bot messages
function storeBotMessage(threadID, messageID) {
  if (!globalState.botMessages.has(threadID)) {
    globalState.botMessages.set(threadID, []);
  }
  const threadMsgs = globalState.botMessages.get(threadID);
  threadMsgs.push(messageID);
  if (threadMsgs.length > 50) {
    threadMsgs.splice(0, threadMsgs.length - 50);
  }
}

// --- COMMAND ROUTER FUNCTION ---
function routeCommand(api, event, args, command, state, config) {
  const { threadID, messageID, senderID } = event;

  // Check admin-only mode
  if (state.adminOnlyMode.get(threadID) && !config.adminUIDs.includes(senderID)) {
    if (command !== 'adminonly') {
      api.sendMessage('❌ Admin-only mode is active. Only admins can use commands.', threadID, messageID);
      return;
    }
  }

  // ========== YOUTUBE SELECTION HANDLER ==========
  if (['1','2','3','4','5','6','7','8','9','10'].includes(command)) {
    // Check if user has an active YouTube search
    const searchKey = `${threadID}_${senderID}`;
    if (state.youtubeSearches.has(searchKey)) {
      return require('./commands/yt')(api, event, command, state);
    }
    // If no active YouTube search, fall through to default handler
  }

  // Handle commands
  switch (command) {
    
    // ========== HELP & INFO COMMANDS ==========
    case 'help':
    case 'menu':
    case 'commands':
      return require('./commands/help')(api, event, state, config);
    
    case 'info':
    case 'botinfo':
    case 'status':
      return require('./commands/info')(api, event, state, config);

    // ========== GAME COMMANDS ==========
    case 'pair':
    case 'couple':
    case 'ship':
      return require('./commands/pair')(api, event, state);
    
    case 'ttt':
    case 'tictactoe':
      return require('./commands/ttt')(api, event, args, state);
    
    case 'word':
    case 'wordgame':
    case 'join':
    case 'wordjoin':
    case 'wordstart':
    case 'startword':
    case 'stop':
    case 'stopword':
    case 'endword':
      return require('./commands/word')(api, event, args, state);
    
    case 'quiz':
    case 'trivia':
      return require('./commands/quiz')(api, event, args, state);

    // ========== YOUTUBE COMMANDS ==========
    case 'ytv':
    case 'youtubevideo':
    case 'video':
      const videoCooldown = checkCooldown(senderID, 'ytv', 5000);
      if (videoCooldown > 0) {
        return api.sendMessage(`⏳ Please wait ${videoCooldown} seconds before using YouTube video command again.`, threadID, messageID);
      }
      return require('./commands/yt')(api, event, 'video', state);

    case 'yta':
    case 'youtubeaudio':
    case 'youtubemusic':
      const audioCooldown = checkCooldown(senderID, 'yta', 5000);
      if (audioCooldown > 0) {
        return api.sendMessage(`⏳ Please wait ${audioCooldown} seconds before using YouTube audio command again.`, threadID, messageID);
      }
      return require('./commands/yt')(api, event, 'audio', state);

    // ========== MEDIA & MUSIC COMMANDS ==========
    case 'play':
    case 'song':
    case 'music':
      const cooldown = checkCooldown(senderID, 'play', 5000);
      if (cooldown > 0) {
        return api.sendMessage(`⏳ Please wait ${cooldown} seconds before using play command again.`, threadID, messageID);
      }
      return require('./commands/play')(api, event, args, state);
    
    case 'reels':
    case 'reel':
    case 'instagram':
      return handleReels(api, event, args, state.downloadQueue, sendAndStoreMessage, storeBotMessage);
    
    case 'spotify':
    case 'sp':
      return require('./commands/spotify2')(api, event, args, state);

    // ========== AI & CHAT COMMANDS ==========
    case 'gemini':
    case 'googleai':
      return require('./commands/gemini')(api, event, args, state);
    
    case 'deepseek':
    case 'ds':
      return require('./commands/deepseek')(api, event, args, state);

    case 'ai':
    case 'chat':
    case 'ask':
    case 'bot':
      const aiCooldown = checkCooldown(senderID, 'ai', 3000);
      if (aiCooldown > 0) {
        return api.sendMessage(`⏳ Please wait ${aiCooldown} seconds before using AI command again.`, threadID, messageID);
      }
      return require('./commands/ai')(api, event, args, state);

    case 'gen':
    case 'generate':
    case 'ai-gen':
      const genCooldown = checkCooldown(senderID, 'gen', 10000); // 10 second cooldown
      if (genCooldown > 0) {
        return api.sendMessage(
          `⏳ Please wait ${genCooldown} seconds before generating again.`,
          threadID,
          messageID
        );
      }
     return require('./commands/gen')(api, event, args, state);

    case 'geni':
    case 'genimage':
      const geniCooldown = checkCooldown(senderID, 'geni', 10000);
      if (geniCooldown > 0) {
        return api.setMessageReaction('⏳', messageID, () => {}, true);
      }
        return require('./commands/geni')(api, event, args, state);

    case 'genci':
    case 'cinematic':
     const genciCooldown = checkCooldown(senderID, 'genci', 10000);
      if (genciCooldown > 0) {
       return api.setMessageReaction('⏳', messageID, () => {}, true);
  }
       return require('./commands/genci')(api, event, args, state);

    case 'image':
    case 'aiimage':
      return require('./commands/image')(api, event, args, state);

    case 'pin':
      return require('./commands/pin')(api, event, args, state);

    case 'greet':
    case 'hello':
      return require('./commands/greet')(api, event, args, state);

      case 'spotify':
        case 'music':
          return require('./commands/spotify2')(api, event, args, state);
    
        case 'v2a':
        case 'video2audio':
          return require('./commands/v2a')(api, event, args, state);
    
        case 'flux':
        case 'fluxai':
          return require('./commands/flux')(api, event, args, state);

    case 'nsfi':
      return require('./commands/nsfi')(api, event, args, state, config);

    case 'tts':
      return require('./commands/tts')(api, event, args, state);

    case 'clearai':
    case 'resetai':
    case 'newchat':
      if (state.aiConversations.has(threadID)) {
        state.aiConversations.delete(threadID);
        api.sendMessage('✅ AI conversation cleared! Start a new one with <ai', threadID, messageID);
      } else {
        api.sendMessage('❌ No active AI conversation to clear.', threadID, messageID);
      }
      return;

    // ========== TOOL & UTILITY COMMANDS ==========
    case 'pfp':
    case 'avatar':
    case 'profilepic':
      return require('./commands/pfp')(api, event, args, state);
    
    case 'uid':
    case 'id':
    case 'userid':
      return require('./commands/uid')(api, event, state);
    
    case 'leaderboard':
    case 'top':
    case 'rank':
      return require('./commands/leaderboard')(api, event, state);

    case 'weather':
    case 'temp':
      return require('./commands/weather')(api, event, args, state);

    case 'calc':
    case 'calculate':
    case 'math':
      return require('./commands/calc')(api, event, args, state);

    case 'translate':
    case 'tr':
      return require('./commands/translate')(api, event, args, state);

    // ========== GROUP MANAGEMENT ==========
    case 'antiout':
      return require('./commands/antiout')(api, event, args, state, config);

    case 'add':
      return require('./commands/add')(api, event, args, state, config);

    // ========== ADMIN COMMANDS ==========
    case 'adminonly':
    case 'adminmode':
      return require('./commands/adminonly')(api, event, args, state, config);
    
    case 'adminlist':
    case 'admins':
      return require('./commands/adminlist')(api, event, state, config);
      
    case 'kick':
      return adminControl.kick(api, event, args, config);
      
    case 'ban':
      return adminControl.ban(api, event, args, config);
      
    case 'unban':
      return adminControl.unban(api, event, args, config);
      
    case 'warn':
      return adminControl.warn(api, event, args, config);
      
    case 'clearchat':
      return adminControl.clearchat(api, event, args, config);

    case 'mute':
      return adminControl.mute(api, event, args, config);
      
    case 'unmute':
      return adminControl.unmute(api, event, args, config);

    case 'u':
    case 'unsend':
    case 'delete':
      if (!event.messageReply && !config.adminUIDs.includes(senderID)) {
          return api.sendMessage('❌ This command is only available for bot admins.', threadID, messageID);
      }
      if (!event.messageReply || event.messageReply.senderID !== BOT_UID) {
          if (config.adminUIDs.includes(senderID)) {
              return require('./commands/u')(api, event, state);
          }
      }
      break;

    case 'broadcast':
    case 'bc':
      if (!config.adminUIDs.includes(senderID)) {
        return api.sendMessage('❌ This command is only available for bot admins.', threadID, messageID);
      }
      return require('./commands/broadcast')(api, event, args, state);

    case 'eval':
    case 'execute':
      if (!config.adminUIDs.includes(senderID)) {
        return api.sendMessage('❌ This command is only available for bot admins.', threadID, messageID);
      }
      return require('./commands/eval')(api, event, args, state);

    case 'restart':
    case 'reboot':
      if (!config.adminUIDs.includes(senderID)) {
        return api.sendMessage('❌ This command is only available for bot admins.', threadID, messageID);
      }
      api.sendMessage('🔄 Bot is restarting...', threadID, messageID);
      setTimeout(() => {
        process.exit(0);
      }, 2000);
      return;

    // ========== FUN & MISCELLANEOUS COMMANDS ==========
    case 'joke':
    case 'funny':
      return require('./commands/joke')(api, event, state);

    case 'quote':
    case 'inspire':
      return require('./commands/quote')(api, event, state);

    case 'fact':
    case 'didyouknow':
      return require('./commands/fact')(api, event, state);

    case 'meme':
      return require('./commands/meme')(api, event, state);

    // ========== SETTINGS COMMANDS ==========
    case 'prefix':
      if (args[1]) {
        api.sendMessage('🔧 Prefix changing feature coming soon!', threadID, messageID);
      } else {
        api.sendMessage('ℹ️ Current prefix: <', threadID, messageID);
      }
      return;

    case 'stats':
    case 'statistics':
      return require('./commands/stats')(api, event, state);

    // ========== DEFAULT HANDLER ==========
    default:
      const unknownResponses = [
        `The command "<${command}" isn't available. Use <help to see all commands.`,
        `Command not found: <${command}. Type <help for available commands.`,
        `I don't recognize "<${command}". Check <help for the command list.`,
        `Unknown command: <${command}. Use <help to see what I can do!`
      ];
      const randomResponse = unknownResponses[Math.floor(Math.random() * unknownResponses.length)];
      api.sendMessage(randomResponse, threadID, messageID);
      break;
  }
}

// --- MAIN MESSAGE HANDLER ---
async function handleMessage(api, event, state, config) {
  const { threadID, messageID, body, senderID, messageReply } = event;

  // Ignore messages from bots
  if (senderID === api.getCurrentUserID()) return;

  // 1. GLOBAL BAN CHECK (Kicks the user if they're banned)
  if (adminControl.checkBan(api, event)) {
      return; 
  }

  // 2. MUTE CHECK (Deletes the message if user is muted)
  if (adminControl.checkAndHandleMute(api, event)) {
      return; 
  }

  // 3. QUICK UNSEND: If someone replies to a bot message with <u, unsend that specific bot message
  if (
    messageReply &&
    messageReply.senderID === BOT_UID &&
    body && typeof body === 'string' && body.toLowerCase().startsWith('<u')
  ) {
    const repliedMessageId = messageReply.messageID;
    if (repliedMessageId) {
      api.unsendMessage(repliedMessageId, () => {});
    }
    return;
  }

  // Auto-detect Facebook/Instagram Reels links - IMPROVED
  if (body && (body.includes('facebook.com/reel') || 
             body.includes('facebook.com/share/r/') ||
             body.includes('instagram.com/reel') || 
             body.includes('instagram.com/p/') ||
             body.includes('fb.watch')) && 
             !body.startsWith('<')) {
  
  const urlMatch = body.match(/(https?:\/\/[^\s<]+)/);
  if (urlMatch) {
    handleReels(api, event, [], state.downloadQueue, sendAndStoreMessage, storeBotMessage);
    return;
  }
}

  // Update chat counts
  const key = `${threadID}-${senderID}`;
  const currentCount = state.chatCounts.get(key) || 0;
  state.chatCounts.set(key, currentCount + 1);
  if ((currentCount + 1) % 50 === 0) saveChatData();

  // ========== ENHANCED AI CONVERSATION HANDLING ==========
  if (isReplyToBot(messageReply, BOT_UID)) {
    if (state.aiConversations.has(threadID)) {
      const convoData = state.aiConversations.get(threadID);
      
      // FIXED: Allow anyone in group chats to continue AI conversation
      if (convoData.isGroupChat) {
        // Handle <u command for conversation unsend
        if (body && body.toLowerCase().startsWith('<u')) {
          try {
            await unsendBotMessages(api, threadID, convoData.messageIDs);
            state.aiConversations.delete(threadID);
            return;
          } catch (error) {
            console.error('❌ Error unsending messages:', error);
          }
        } else {
          // Handle AI conversation continuation for anyone in group
          try {
            const aiCommand = require('./commands/ai');
            if (aiCommand.handleAIConversation) {
              return aiCommand.handleAIConversation(api, event, convoData, state);
            }
          } catch (error) {
            console.error('❌ Error handling AI conversation:', error);
            api.sendMessage('❌ Failed to continue conversation. Please start a new one with <ai', threadID, messageID);
          }
          return;
        }
      }
      // For private chats, only allow the original user to continue
      else if (convoData.userID === senderID) {
        // Handle <u command for conversation unsend
        if (body && body.toLowerCase().startsWith('<u')) {
          try {
            await unsendBotMessages(api, threadID, convoData.messageIDs);
            state.aiConversations.delete(threadID);
            return;
          } catch (error) {
            console.error('❌ Error unsending messages:', error);
          }
        } else {
          // Handle AI conversation continuation for original user in private chat
          try {
            const aiCommand = require('./commands/ai');
            if (aiCommand.handleAIConversation) {
              return aiCommand.handleAIConversation(api, event, convoData, state);
            }
          } catch (error) {
            console.error('❌ Error handling AI conversation:', error);
            api.sendMessage('❌ Failed to continue conversation. Please start a new one with <ai', threadID, messageID);
          }
          return;
        }
      }
    } else if (body && body.toLowerCase().startsWith('<u')) {
      // Handle <u command even without active AI conversation (general unsend)
      const recentBotMessages = state.botMessages.get(threadID) || [];
      if (recentBotMessages.length > 0) {
        await unsendBotMessages(api, threadID, recentBotMessages.slice(-10)); // Last 10 messages
        state.botMessages.set(threadID, []);
      } else {
        api.sendMessage('❌ No recent bot messages found to unsend.', threadID, messageID);
      }
      return;
    }
  }

  // Check if it's a command
  if (!body || !body.startsWith('<')) return;

  // Spam protection
  if (checkSpam(senderID)) {
    api.sendMessage('⏳ Slow down! You\'re sending too many commands too fast.', threadID, messageID);
    return;
  }

  const args = body.slice(1).trim().split(' ');
  const command = args[0].toLowerCase();

  // Update command statistics
  updateCommandStats(command);

  // Route to command handler
  routeCommand(api, event, args, command, state, config);
}

// --- BOT STARTUP ---
const loadedAppState = loadAppState();
if (!loadedAppState) {
  console.error('🔒 Bot cannot start without a valid appstate.json. Run login or update cookies.');
  process.exit(1);
}

login({ appState: loadedAppState }, { logLevel: 'silent', listenEvents: true, selfListen: false, forceLogin: false }, (err, api) => {
  if (err) return console.error('Login failed:', err);

  console.log('✅ Bot connected successfully!');
  
  // Get bot UID and store it
  BOT_UID = api.getCurrentUserID();
  console.log('🤖 Bot UID:', BOT_UID);

  // Wrap setMessageReaction to always pass a function callback
  if (api && typeof api.setMessageReaction === 'function') {
    const originalSetMessageReaction = api.setMessageReaction.bind(api);
    api.setMessageReaction = (emoji, messageID, callback, isAdd) => {
      const cb = typeof callback === 'function' ? callback : safeNoop;
      try {
        return originalSetMessageReaction(emoji, messageID, cb, isAdd);
      } catch (e) {
        console.error('setMessageReaction error:', e && e.message ? e.message : e);
        // Do not throw; swallow to avoid unhandled rejections from library
      }
    };
  }
  
  api.setOptions({
    listenEvents: true,
    logLevel: 'silent',
    selfListen: false
  });

  // Load all data
  loadChatData();
  loadCommandStats();

  api.listen((err, event) => {
    if (err) return console.error('Listen error:', err);
    if (event.type === 'event' && event.logMessageType === 'log:unsubscribe') {
      const threadID = event.threadID;
      const leftUserID = event.leftParticipantFbId || (event.logMessageData && event.logMessageData.leftParticipantFbId);
      const settings = globalState.userSettings.get(threadID) || {};
      if (settings.antiout && leftUserID) {
        api.addUserToGroup(leftUserID, threadID, (e) => {
          if (e) console.error('Antiout add back failed:', e);
        });
      }
      return;
    }
    if (event.type !== 'message' && event.type !== 'message_reply') return;

    handleMessage(api, event, globalState, config);
  });
});

// Auto-save data periodically
setInterval(() => {
  saveChatData();
  saveCommandStats();
}, 5 * 60 * 1000); // Save every 5 minutes

// ==================== NEW COMMAND IMPLEMENTATIONS ====================

async function handleSpotify(api, event, args, state) {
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
    await api.setMessageReaction('⏳', messageID, safeNoop, true);
    await sendAndStoreMessage(api, `🔍 Searching for: "${searchQuery}"...`, threadID, messageID);

    // Use YouTube search as fallback since Spotify doesn't allow direct downloads
    const axios = require('axios');
    const AI_ENGINE_URL = process.env.AI_ENGINE_URL || 'http://localhost:5000';
    
    const resp = await axios.get(`${AI_ENGINE_URL}/yt/search`, { 
      params: { q: `${searchQuery} music` }, 
      timeout: 30000 
    });
    const searchResults = { entries: resp.data.results };

    if (!searchResults?.entries?.length) {
      state.downloadQueue.delete(threadID);
      await api.setMessageReaction('❌', messageID, safeNoop, true);
      return await sendAndStoreMessage(api, '❌ No songs found for your search.', threadID, messageID);
    }

    // Get the first result (most relevant)
    const song = searchResults.entries[0];
    const songUrl = song.url || song.webpage_url;
    
    if (!songUrl) {
      throw new Error('No song URL found');
    }
    
    await sendAndStoreMessage(api, `🎵 Downloading: ${song.title}`, threadID, messageID);
    await api.setMessageReaction('📥', messageID, safeNoop, true);
    
    // Download as audio
    const path = require('path');
    const fs = require('fs');
    const audioPath = path.join(__dirname, `temp_spotify_${Date.now()}.mp3`);
    
    try {
      const response = await axios.post(`${AI_ENGINE_URL}/yt/download`, { 
        url: songUrl, 
        type: 'audio' 
      }, { responseType: 'arraybuffer', timeout: 420000 });
      
      fs.writeFileSync(audioPath, Buffer.from(response.data));
      const stats = fs.statSync(audioPath);
      const fileSizeMB = stats.size / (1024 * 1024);
      
      if (fileSizeMB > 50) {
        fs.unlinkSync(audioPath);
        throw new Error(`Audio file too large (${fileSizeMB.toFixed(1)}MB). Max 50MB.`);
      }
      
      await api.setMessageReaction('📤', messageID, safeNoop, true);
      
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
          storeBotMessage(threadID, info.messageID);
        }
      });
      
      await api.setMessageReaction('✅', messageID, safeNoop, true);
      
    } catch (downloadError) {
      console.log('Spotify download failed:', downloadError.message);
      try { fs.unlinkSync(audioPath); } catch (e) {}
      await api.setMessageReaction('❌', messageID, safeNoop, true);
      throw new Error('Failed to download song');
    }

  } catch (error) {
    console.error('Spotify search error:', error);
    state.downloadQueue.delete(threadID);
    await api.setMessageReaction('❌', messageID, safeNoop, true);
    await sendAndStoreMessage(api,
      '❌ Failed to search or download song.\n' +
      'Possible issues:\n' +
      '• Song not found\n' +
      '• Network error\n' +
      '• File too large\n\n' +
      'Try with a different song name.',
      threadID, messageID
    );
  }
}

async function handleV2A(api, event, args, state) {
  const { threadID, messageID, senderID } = event;

  // Check if there's a video attachment in the message
  const attachments = event.attachments || [];
  const videoAttachment = attachments.find(att => att.type === 'video' || att.type === 'animated_image_video');

  if (!videoAttachment) {
    return api.sendMessage(
      '❌ Please reply to a video message to convert it to audio\n\n' +
      'Usage: Reply to any video with <v2a\n\n' +
      'I will extract the audio from the video and send it to you!',
      threadID, messageID
    );
  }

  if (state.downloadQueue.has(threadID)) {
    return api.sendMessage('⏳ Already processing a conversion, please wait...', threadID, messageID);
  }

  state.downloadQueue.set(threadID, true);

  try {
    await api.setMessageReaction('⏳', messageID, safeNoop, true);
    await sendAndStoreMessage(api, '🎬 Converting video to audio...', threadID, messageID);

    // Get the video URL
    const videoUrl = videoAttachment.url;
    
    if (!videoUrl) {
      throw new Error('No video URL found');
    }
    
    await api.setMessageReaction('📥', messageID, safeNoop, true);
    await sendAndStoreMessage(api, '📥 Downloading video...', threadID, messageID);
    
    // Download and convert to audio
    const axios = require('axios');
    const path = require('path');
    const fs = require('fs');
    const AI_ENGINE_URL = process.env.AI_ENGINE_URL || 'http://localhost:5000';
    const audioPath = path.join(__dirname, `temp_v2a_${Date.now()}.mp3`);
    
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
      
      await api.setMessageReaction('📤', messageID, safeNoop, true);
      await sendAndStoreMessage(api, '📤 Converting to audio...', threadID, messageID);
      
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
          storeBotMessage(threadID, info.messageID);
        }
      });
      
      await api.setMessageReaction('✅', messageID, safeNoop, true);
      
    } catch (downloadError) {
      console.log('V2A conversion failed:', downloadError.message);
      try { fs.unlinkSync(audioPath); } catch (e) {}
      await api.setMessageReaction('❌', messageID, safeNoop, true);
      throw new Error('Failed to convert video to audio');
    }

  } catch (error) {
    console.error('V2A conversion error:', error);
    state.downloadQueue.delete(threadID);
    await api.setMessageReaction('❌', messageID, safeNoop, true);
    await sendAndStoreMessage(api,
      '❌ Failed to convert video to audio.\n' +
      'Possible issues:\n' +
      '• Video format not supported\n' +
      '• Network error\n' +
      '• File too large\n\n' +
      'Try with a different video.',
      threadID, messageID
    );
  }
}

async function handleFlux(api, event, args, state) {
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
    await api.setMessageReaction('⏳', messageID, safeNoop, true);
    await sendAndStoreMessage(api, `🎨 Generating image with Flux AI: "${prompt}"...`, threadID, messageID);

    // For now, use a simple text response since we're avoiding Python
    // In a real implementation, you would call an AI service here
    await api.setMessageReaction('📤', messageID, safeNoop, true);
    await sendAndStoreMessage(api, '📤 Processing generated image...', threadID, messageID);

    // Simulate image generation with a text response for now
    await sendAndStoreMessage(api,
      `🎨 **Flux AI Generated Image**\n` +
      `📝 Prompt: "${prompt}"\n` +
      `🤖 Generated with Flux AI\n\n` +
      `⚠️ Note: AI image generation requires Python AI engine to be running.\n` +
      `For now, this is a placeholder response.`,
      threadID, messageID
    );
    
    await api.setMessageReaction('✅', messageID, safeNoop, true);
    state.downloadQueue.delete(threadID);

  } catch (error) {
    console.error('Flux AI generation error:', error);
    state.downloadQueue.delete(threadID);
    await api.setMessageReaction('❌', messageID, safeNoop, true);
    await sendAndStoreMessage(api,
      '❌ Failed to generate image with Flux AI.\n' +
      'Possible issues:\n' +
      '• AI engine not running\n' +
      '• Invalid prompt\n' +
      '• Generation timeout\n\n' +
      'Try with a different prompt or check if the AI engine is running.',
      threadID, messageID
    );
  }
}

// Export for testing or other modules
module.exports = {
  globalState,
  checkCooldown,
  updateCommandStats,
  getBotUID: () => BOT_UID
};

console.log('🚀 Bot.js loaded with full moderation system!');