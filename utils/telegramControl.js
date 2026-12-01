const {
  createSession,
  listSessions,
  normalizeNumber
} = require('./sessionManager');

const API = 'https://api.telegram.org';

async function startTelegramControl({ sock, commands }) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const ownerId = String(process.env.TELEGRAM_OWNER_ID || '');

  if (!token || !/^\d+$/.test(ownerId)) {
    console.log('Telegram control disabled: check environment variables.');
    return;
  }

  let offset = 0;

  async function call(method, payload = {}) {
    const response = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await response.json();

    if (!data.ok) {
      throw new Error(data.description || 'Telegram API error');
    }

    return data.result;
  }

  async function send(chatId, message, keyboard) {
    const payload = {
      chat_id: chatId,
      text: message
    };

    if (keyboard) {
      payload.reply_markup = {
        keyboard,
        resize_keyboard: true
      };
    }

    return call('sendMessage', payload);
  }

  async function handle(message) {
    if (!message || !message.text) return;

    const senderId = String(message.from?.id || '');
    const chatId = String(message.chat?.id || '');

    // Only allow the owner in a private chat.
    if (
      senderId !== ownerId ||
      chatId !== ownerId ||
      message.chat?.type !== 'private'
    ) {
      return;
    }

    const input = message.text.trim();
    const [command, ...args] = input.split(/\s+/);
    const action = command.toLowerCase();

    if (action === '/start' || action === '/menu') {
      return send(
        chatId,
        '🤖 EMMY CONTROL HUB\n\nYour private control panel is ready.',
        [
          ['📊 Bot Status', '📱 My Sessions'],
          ['➕ Pair WhatsApp', '❓ Help']
        ]
      );
    }

    if (action === '/help' || input === '❓ Help') {
      return send(
        chatId,
        '📌 EMMY CONTROL COMMANDS\n\n' +
        '/status — Check bot status\n' +
        '/sessions — View active sessions\n' +
        '/pair 234XXXXXXXXXX — Pair an account you own or are authorised to link.\n\n' +
        'Keep pairing codes private.'
      );
    }

    if (action === '/status' || input === '📊 Bot Status') {
      return send(
        chatId,
        '📊 EMMYHENZ STATUS\n\n' +
        'Main WhatsApp: ' + (sock.user ? '🟢 Connected' : '🔴 Disconnected') + '\n' +
        'Commands loaded: ' + commands.size + '\n' +
        'Additional sessions: ' + listSessions().length
      );
    }

    if (action === '/sessions' || input === '📱 My Sessions') {
      const sessions = listSessions();

      if (!sessions.length) {
        return send(chatId, '📱 No additional sessions are active.');
      }

      return send(
        chatId,
        '📱 ACTIVE SESSIONS\n\n' +
        sessions.map(session =>
          `${session.number} — ${session.status}`
        ).join('\n')
      );
    }

    if (action === '/pair' || input === '➕ Pair WhatsApp') {
      const number = normalizeNumber(args[0] || '');

      if (!number || number.length < 8 || number.length > 15) {
        return send(
          chatId,
          'Usage: /pair 234XXXXXXXXXX\n\nUse international format without +, spaces or dashes.'
        );
      }

      if (listSessions().some(session => session.number === number)) {
        return send(chatId, 'A session for this number already exists.');
      }

      await send(chatId, `⏳ Starting pairing for ${number}...`);

      try {
        const session = await createSession(number, async (updated, event) => {
          if (event === 'pairing' && updated.pairingCode) {
            await send(
              chatId,
              `🔐 WhatsApp pairing code for ${number}:\n\n` +
              `${updated.pairingCode}\n\n` +
              'Enter it in WhatsApp → Linked Devices → Link with phone number.\n' +
              'Never share this code.'
            );
          }

          if (event === 'connected') {
            await send(chatId, `🟢 ${number} connected successfully.`);
          }

          if (event === 'error' || event === 'disconnected') {
            await send(
              chatId,
              `⚠️ Session update for ${number}: ${updated.error || updated.status}`
            );
          }
        });

        if (session.status === 'error') {
          await send(chatId, '❌ Pairing failed: ' + (session.error || 'Unknown error'));
        }
      } catch (error) {
        await send(chatId, '❌ Could not start pairing. Check the hosting logs.');
        console.error('Telegram pairing error:', error.message);
      }

      return;
    }

    return send(chatId, 'Unknown command. Send /help to see available commands.');
  }

  console.log('🤖 Telegram control panel starting...');

  // Remove any old webhook so polling can work.
  try {
    await call('deleteWebhook', { drop_pending_updates: false });
  } catch (error) {
    console.error('Telegram webhook setup error:', error.message);
  }

  while (true) {
    try {
      const updates = await call('getUpdates', {
        offset,
        timeout: 25,
        allowed_updates: ['message']
      });

      for (const update of updates) {
        offset = update.update_id + 1;

        try {
          await handle(update.message);
        } catch (error) {
          console.error('Telegram message error:', error.message);
        }
      }
    } catch (error) {
      console.error('Telegram polling error:', error.message);
      await new Promise(resolve => setTimeout(resolve, 4000));
    }
  }
}

module.exports = startTelegramControl;
