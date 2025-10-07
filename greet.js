module.exports = async function greetFlirty(api, event) {
  const { threadID, messageID } = event;
  const lines = [
    'Hiyaa 😘 kemon acho? Amar sathe chat korbe? ✨',
    'Oi shona 💖 tor hasi ta khub cute! Ar ektu kotha hobe?'
  ];
  const msg = lines[Math.floor(Math.random() * lines.length)];
  api.sendMessage(msg, threadID, messageID);
};




