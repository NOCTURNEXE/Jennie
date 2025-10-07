const axios = require('axios');

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

async function callDeepseek(prompt) {
  const base = process.env.DEEPSEEK_API_URL || 'https://api.deepseek.com/v1/chat/completions';
  const key = process.env.DEEPSEEK_API_KEY || '';
  if (!key) return null;
  try {
    const resp = await axios.post(base, {
      model: 'deepseek-chat',
      messages: [
        { role: 'system', content: 'You are a flirty Bengali/Banglish group chat assistant. Keep replies 2-3 short lines.' },
        { role: 'user', content: prompt }
      ],
      temperature: 0.8,
      max_tokens: 80
    }, { headers: { Authorization: `Bearer ${key}` }, timeout: 12000 });
    const text = resp.data?.choices?.[0]?.message?.content?.trim();
    return text || null;
  } catch (e) {
    return null;
  }
}

module.exports = async function deepseekFlirty(api, event) {
  const { threadID, messageID, body } = event;
  const prefix = (body || '').split(' ')[0] || '<deepseek';
  const prompt = (body || '').slice(prefix.length).trim();

  const fallbackOpeners = [
    'Ki re handsome/pretty 😏 kire, ajke amar sathe adda? 💫',
    'Tomi ashle group ta lighting lage ✨ kotha bolbo?'
  ];

  if (!prompt) {
    return api.sendMessage(pick(fallbackOpeners), threadID, messageID);
  }

  const thinking = pick([
    'Ekto vabchi... 😉',
    'Hmm, interesting! 😌'
  ]);
  api.setMessageReaction('✨', messageID, () => {}, true);
  api.sendMessage(thinking, threadID, messageID);

  const ai = await callDeepseek(prompt);
  if (ai) {
    // Keep short
    const short = ai.split('\n').slice(0, 3).join('\n').slice(0, 220);
    return api.sendMessage(short, threadID, messageID);
  }

  const fallbacks = [
    'Upps, net ta jhamela 😅 kintu tumi khub sweet! ❤️',
    'Server busy 😪 kintu ami tomay miss kortesi! 💖'
  ];
  return api.sendMessage(pick(fallbacks), threadID, messageID);
};




