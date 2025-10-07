module.exports = async function handleTicTacToe(api, event, args, state) {
  const { threadID, messageID, senderID, mentions, body } = event;

  const utils = {
    sendMessage(message) {
      api.sendMessage(message, threadID, messageID);
    },

    async getUserInfo(uid) {
      return new Promise((resolve, reject) => {
        api.getUserInfo(uid, (err, data) => {
          if (err) return reject(err);
          const user = data[uid];
          resolve({ name: user.name });
        });
      });
    },

    displayBoard(board) {
      const display = board.map((cell, i) => {
        if (cell === 'X') return '❌';
        if (cell === 'O') return '⭕';
        return '⬜️';
      });

      return `${display[0]}${display[1]}${display[2]}\n` +
             `${display[3]}${display[4]}${display[5]}\n` +
             `${display[6]}${display[7]}${display[8]}`;
    },

    checkWinner(board) {
      const lines = [
        [0, 1, 2], [3, 4, 5], [6, 7, 8], // Rows
        [0, 3, 6], [1, 4, 7], [2, 5, 8], // Columns
        [0, 4, 8], [2, 4, 6] // Diagonals
      ];

      for (let line of lines) {
        const [a, b, c] = line;
        if (board[a] && board[a] === board[b] && board[a] === board[c]) {
          return board[a];
        }
      }
      return null;
    }
  };

  const gameKey = threadID;

  // Check if responding to game move
  if (!body.includes('@') && state.gameStates.has(gameKey)) {
    const moveMatch = body.match(/<ttt\s+(\d)/);
    if (moveMatch) {
      const move = parseInt(moveMatch[1]);
      if (move >= 1 && move <= 9) {
        return await processMove(move);
      }
    }
  }

  // Start new game
  if (!mentions || Object.keys(mentions).length === 0) {
    return utils.sendMessage('❌ Mention opponent: <ttt @user');
  }

  const opponent = Object.keys(mentions)[0];
  
  if (opponent === senderID) {
    return utils.sendMessage('❌ You cannot play against yourself!');
  }

  // Check if already in game
  for (let [key, game] of state.gameStates) {
    if (key === threadID) {
      const players = Object.values(game.players);
      if (players.includes(senderID) || players.includes(opponent)) {
        return utils.sendMessage('❌ One of you is already in an active game!');
      }
    }
  }

  try {
    const user1Info = await utils.getUserInfo(senderID);
    const user2Info = await utils.getUserInfo(opponent);

    state.gameStates.set(gameKey, {
      board: Array(9).fill(null),
      players: { X: senderID, O: opponent },
      playerNames: { X: user1Info.name, O: user2Info.name },
      currentTurn: 'X',
      started: Date.now(),
      lastMove: Date.now()
    });

    const boardDisplay = utils.displayBoard(Array(9).fill(null));
    
    utils.sendMessage(
      `🎮 Tic-Tac-Toe Started!\n\n` +
      `❌ ${user1Info.name} (Player X)\n` +
      `⭕ ${user2Info.name} (Player O)\n\n` +
      `${boardDisplay}\n\n` +
      `📍 ${user1Info.name}'s turn first!\n` +
      `🔢 Reply with: <ttt 1 to <ttt 9`
    );
  } catch (error) {
    console.error('TTT error:', error);
    utils.sendMessage('❌ Failed to start game');
  }

  async function processMove(move) {
    const game = state.gameStates.get(gameKey);
    if (!game) {
      return utils.sendMessage('❌ No active game found. Start a new game with <ttt @user');
    }

    // Check if game is stale
    if (Date.now() - game.lastMove > 30 * 60 * 1000) {
      state.gameStates.delete(gameKey);
      return utils.sendMessage('❌ Game expired due to inactivity.');
    }

    const currentPlayer = game.currentTurn;
    
    if (game.players[currentPlayer] !== senderID) {
      const currentPlayerInfo = await utils.getUserInfo(game.players[currentPlayer]);
      return utils.sendMessage(`❌ It's ${currentPlayerInfo.name}'s turn!`);
    }

    const index = move - 1;
    if (game.board[index] !== null) {
      return utils.sendMessage('❌ That position is already taken!');
    }

    // Make the move
    game.board[index] = currentPlayer;
    game.lastMove = Date.now();

    // Check win
    const winner = utils.checkWinner(game.board);
    
    if (winner) {
      const winnerInfo = await utils.getUserInfo(game.players[winner]);
      const winnerSymbol = winner === 'X' ? '❌' : '⭕';
      const boardDisplay = utils.displayBoard(game.board);
      
      utils.sendMessage(
        `🎉 ${winnerSymbol} ${winnerInfo.name} wins! 🎉\n\n` +
        `${boardDisplay}\n\n` +
        `🏆 Congratulations!`
      );
      state.gameStates.delete(gameKey);
      return;
    }

    // Check draw
    if (!game.board.includes(null)) {
      const boardDisplay = utils.displayBoard(game.board);
      utils.sendMessage(
        `🤝 It's a draw! 🤝\n\n` +
        `${boardDisplay}\n\n` +
        `🔄 Start a new game with <ttt @user`
      );
      state.gameStates.delete(gameKey);
      return;
    }

    // Next turn
    game.currentTurn = currentPlayer === 'X' ? 'O' : 'X';
    const nextPlayerInfo = await utils.getUserInfo(game.players[game.currentTurn]);
    const nextSymbol = game.currentTurn === 'X' ? '❌' : '⭕';
    const boardDisplay = utils.displayBoard(game.board);

    utils.sendMessage(
      `${nextSymbol} ${nextPlayerInfo.name}'s turn!\n\n` +
      `${boardDisplay}\n\n` +
      `🔢 Reply with: <ttt 1 to <ttt 9`
    );
  }
};