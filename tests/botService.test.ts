import { test } from 'node:test';
import assert from 'node:assert/strict';
import pino from 'pino';
import { SofiaBot, PreProccessChatMsg } from '../src/services/botService';
import { UserService } from '../src/services/userService';

/** A bot without WhatsApp, AI or a database. Names in history are used as is and there is no prompt changelog. */
function setup() {
  const users = Object.create(UserService.prototype) as UserService;
  Object.assign(users, {
    store: { toolCallHist: { trailsFor: async () => new Map() } },
    generateUserStringFromJid: async (jid: string) => jid,
    promptChangelogPath: 'does-not-exist.json',
  });
  return new SofiaBot(pino({ level: 'silent' }), { registerChatTools() { } } as any, { user: users } as any);
}

let n = 0;
const msg = (user: string, text: string): PreProccessChatMsg => ({ id: `m${++n}`, user, time: 1791550000 + n, text });
const summarise = (items: any[]) => items.map(i => i.role == 'system' ? `NOTE: ${i.content}` : `${i.role}: ${(i.content as string).split('\n').slice(0, 2).join(' ')}`);

test('messages sent while Sofia was replying are unseen and moved after her reply with a note', async () => {
  const bot = setup();
  const q = msg('john', 'sofia when is the test');
  bot.markSeen('chat', [q]); // Sofia started replying to John
  const history = [q, msg('AI', 'Friday!'), msg('mary', 'what about chem'), msg('AI', 'Bring a calculator')];

  const unseen = bot.unseenMessages('chat', history);
  assert.equal(unseen.known, true);
  assert.deepEqual(unseen.messages.map(m => m.text), ['what about chem']);

  const [formatted] = await bot.formatHistory(history, unseen.messages);
  assert.deepEqual(summarise(formatted), [
    'user: john: sofia when is the test',
    'assistant: Friday!\n\nBring a calculator'.split('\n').slice(0, 2).join(' '),
    "NOTE: The messages below were sent while you were still replying, so you hadn't seen them yet.",
    'user: mary: what about chem',
  ]);

  bot.markSeen('chat', history);
  assert.deepEqual(bot.unseenMessages('chat', history).messages, []);
});

test('messages after Sofia\'s reply keep their order without a note', async () => {
  const bot = setup();
  const q = msg('john', 'sofia when is the test');
  bot.markSeen('chat', [q]);
  const history = [q, msg('AI', 'Friday!'), msg('john', 'thanks')];
  const unseen = bot.unseenMessages('chat', history);
  assert.deepEqual(unseen.messages.map(m => m.text), ['thanks']);
  assert.deepEqual(summarise((await bot.formatHistory(history, unseen.messages))[0]), ['user: john: sofia when is the test', 'assistant: Friday!', 'user: john: thanks']);
});

test('without a record (e.g. after a restart) the messages after Sofia\'s last message are unseen', () => {
  const bot = setup();
  const history = [msg('john', 'hi'), msg('AI', 'hello'), msg('mary', 'sofia?')];
  assert.deepEqual(bot.unseenMessages('chat', history), { messages: [history[2]], known: false });
  assert.deepEqual(bot.unseenMessages('chat', history.slice(0, 2)).messages, []);
});

test('messages sent during a reply are handed to the model once, with a note', async () => {
  const bot = setup();
  const q = msg('azlan', 'remember the repo link');
  bot.markSeen('chat', [q]);
  const history = [q, msg('AI', 'Saving that'), msg('azlan', 'Okay Sofia?')];
  (bot as any).loadChat = async () => history;
  assert.deepEqual(summarise(await bot.messagesDuringReply('chat')), [
    "NOTE: New messages arrived while you were replying. You haven't responded to them yet. Answer them in this reply if they need it.",
    'user: azlan: Okay Sofia?',
  ]);
  assert.deepEqual(await bot.messagesDuringReply('chat'), []); // Now seen, so the queued run won't reply again
});

test('group info matches participants to users, labels Sofia, masks unknown people, and is cached', async () => {
  const bot = setup();
  const users: { [jid: string]: any } = {
    '6590000001@s.whatsapp.net': { id: 'user-azlan', name: 'Azlan', description: 'GDGoC member, class chairperson' },
    '6590000002@s.whatsapp.net': { id: 'user-mary', name: 'Mary', description: '' },
  };
  (bot.db as any).user.getUserByJid = async (jid: string) => users[jid] ?? null;
  let fetches = 0;
  bot.sock = {
    user: { id: '6599999999:1@s.whatsapp.net', lid: '100000000000099:1@lid' },
    groupMetadata: async () => {
      fetches++;
      return {
        id: '123@g.us', subject: 'GDGoC NYP Core', desc: 'Planning DevFest',
        participants: [
          { id: '100000000000001@lid', phoneNumber: '6590000001@s.whatsapp.net', admin: 'superadmin' },
          { id: '100000000000002@lid' }, // phone number only known through the LID mapping
          { id: '100000000000003@lid' }, // not a user, no mapping
          { id: '100000000000099@lid' }, // Sofia
        ],
      };
    },
    signalRepository: { lidMapping: { getPNForLID: async (lid: string) => lid == '100000000000002@lid' ? '6590000002:3@s.whatsapp.net' : null } },
  } as any;

  const info = await bot.getGroupInfo('123@g.us');
  assert.deepEqual(info, {
    id: '123@g.us', name: 'GDGoC NYP Core', description: 'Planning DevFest',
    participants: [
      { name: 'Azlan', userId: 'user-azlan', description: 'GDGoC member, class chairperson', admin: true },
      { name: 'Mary', userId: 'user-mary', description: '', admin: false },
      { name: 'Unknown (0003)', userId: null, description: null, admin: false },
      { name: 'You (Sofia)', userId: null, description: null, admin: false },
    ],
  });
  await bot.getGroupInfo('123@g.us');
  assert.equal(fetches, 1, 'cached');

  const { formatGroupInfo } = await import('../src/services/ai');
  assert.equal(formatGroupInfo(info), [
    'Group Chat: GDGoC NYP Core (123@g.us)',
    'Group Description: Planning DevFest',
    'Participants (4):',
    '- Azlan (user ID user-azlan) [admin]: GDGoC member, class chairperson',
    '- Mary (user ID user-mary)',
    '- Unknown (0003)',
    '- You (Sofia)',
  ].join('\n'));
  // Long descriptions are cut so big groups don't fill the prompt
  const long = formatGroupInfo({ ...info, description: '', participants: [{ name: 'A', userId: 'a', description: 'x'.repeat(300), admin: false }] });
  assert.match(long, /Group Description: \(none\)\nParticipants \(1\):\n- A \(user ID a\): x{200}\.\.\.$/);
});

test('files are sent as photos when they are PNG or JPEG, everything else as documents', async () => {
  const bot = setup();
  const messages: any[] = [];
  bot.sock = { sendMessage: async (jid: string, content: any) => { messages.push({ jid, ...content, image: content.image ? 'buf' : undefined, document: content.document ? 'buf' : undefined }); } } as any;
  await bot.sendFile('123@g.us', { buffer: Buffer.from('x'), mime: 'image/png', fileName: 'slide.png', caption: 'Slide 4' });
  await bot.sendFile('123@g.us', { buffer: Buffer.from('x'), mime: 'application/pdf', fileName: 'Proposal.pdf' });
  await bot.sendFile('123@g.us', { buffer: Buffer.from('x'), mime: 'image/gif', fileName: 'party.gif' });
  assert.deepEqual(messages, [
    { jid: '123@g.us', image: 'buf', mimetype: 'image/png', caption: 'Slide 4', document: undefined },
    { jid: '123@g.us', document: 'buf', mimetype: 'application/pdf', fileName: 'Proposal.pdf', image: undefined },
    { jid: '123@g.us', document: 'buf', mimetype: 'image/gif', fileName: 'party.gif', image: undefined },
  ]);
});

test('a whole-message sticker placeholder is sent as the sticker, anything else as text', async () => {
  const bot = setup();
  const sent: any[] = [];
  bot.sock = { sendMessage: async (jid: string, content: any, options?: any) => { sent.push({ jid, ...content, options }); return { key: { id: 'sent1' } }; } } as any;
  const stickerBuf = Buffer.from('webp');
  (bot as any).getMedia = async (id: string) => {
    if (id == 'STK1') return { buffer: stickerBuf, mime: 'image/webp', kind: 'sticker' };
    if (id == 'IMG1') return { buffer: stickerBuf, mime: 'image/jpeg', kind: 'image' };
    throw Error('not found');
  };
  const send = (text: string, options?: any) => (bot as any).sendTextOrSticker('123@g.us', text, options);

  // Both placeholder forms become the sticker, and the quoted option is passed through
  await send('<WhatsApp Sticker media_id=STK1>', { quoted: { key: { id: 'q' } } });
  await send('<WhatsApp Sticker media_id=STK1 (animated)>');
  assert.deepEqual(sent.map(s => s.sticker), [stickerBuf, stickerBuf]);
  assert.deepEqual(sent[0].options, { quoted: { key: { id: 'q' } } });

  // A placeholder inside a longer message, an unreadable id, a non-sticker, and plain text all stay text
  sent.length = 0;
  await send('here you go <WhatsApp Sticker media_id=STK1>');
  await send('<WhatsApp Sticker media_id=NOPE>');
  await send('<WhatsApp Sticker media_id=IMG1>');
  await send('plain hello');
  assert.deepEqual(sent.map(s => s.text), [
    'here you go <WhatsApp Sticker media_id=STK1>',
    '<WhatsApp Sticker media_id=NOPE>',
    '<WhatsApp Sticker media_id=IMG1>',
    'plain hello',
  ]);
  assert.equal(sent.every(s => s.sticker === undefined), true);
});

test('searchMessages filters by text, sender and time, dedupes, newest first', async () => {
  const bot = setup();
  bot.sock = { user: { id: '6599999999:1@s.whatsapp.net', lid: '100000000000099:1@lid' } } as any;
  bot.store = {} as any;
  const mary = { id: 'u-mary', whatsapp_jid: '6590000001@s.whatsapp.net' };
  (bot.db as any).user.findAll = async () => [mary];
  (bot.db as any).user.findById = async (id: string) => id == 'u-mary' ? mary : null;
  const m = (id: string, user: string | null, time: number, text: string): any => ({ id, user, time, text });
  (bot as any).loadChatById = async (id: string) => id == 'u-mary' ? [
    m('a', '6590000001@s.whatsapp.net', 100, 'the test is Friday'),
    m('a', '6590000001@s.whatsapp.net', 100, 'the test is Friday'), // same message under the lid jid too
    m('b', 'AI', 200, 'Friday! bring a calculator'),
    m('c', '6590000001@s.whatsapp.net', 300, 'lunch?'),
  ] : [];
  (bot as any).listGroups = async () => [{ id: '123@g.us', name: 'IT2504' }];
  (bot as any).loadChat = async (jid: string) => jid == '123@g.us' ? [m('d', '6590000001@s.whatsapp.net', 400, 'test in group')] : [];

  assert.deepEqual((await bot.searchMessages({ text: 'test' })).map(h => h.id), ['d', 'a']); // deduped, newest first
  assert.deepEqual((await bot.searchMessages({ user: 'u-mary' })).map(h => h.id), ['d', 'c', 'a']); // not Sofia's 'b'
  assert.deepEqual((await bot.searchMessages({ from: 200, to: 300 })).map(h => h.id), ['c', 'b']);
  await assert.rejects(bot.searchMessages({ user: 'nope' }), /Unknown user with id nope/);
});

test('a buffered reply reloads the chat until its triggering message is in the store', async () => {
  const bot = setup();
  (bot as any).storeReloadDelayMs = 0;
  const trigger = msg('azlan', 'can u search up on products like dots');
  let loads = 0;
  // The bottle's insert commits after the first read: without the reload the run finds nothing unseen and drops it
  (bot as any).loadChat = async () => {
    loads++;
    return loads == 1 ? [] : [trigger];
  };
  const history = await bot.loadChatForReply('100000000000001@lid', '6590000001@s.whatsapp.net', trigger.id);
  assert.equal(loads, 2);
  assert.deepEqual(history.map(m => m.id), [trigger.id]);

  // Already in the store: one load, no waiting
  loads = 0;
  (bot as any).loadChat = async () => { loads++; return [trigger]; };
  await bot.loadChatForReply('100000000000001@lid', '6590000001@s.whatsapp.net', trigger.id);
  assert.equal(loads, 1);
});

test('reloading stops after three attempts when the message never lands in the store', async () => {
  const bot = setup();
  (bot as any).storeReloadDelayMs = 0;
  let loads = 0;
  (bot as any).loadChat = async () => { loads++; return []; };
  const history = await bot.loadChatForReply('100000000000001@lid', '6590000001@s.whatsapp.net', 'missing');
  assert.equal(loads, 4); // first read + three reloads
  assert.deepEqual(history, []);
});

test('a message stored under both the phone number and lid jid is loaded once, so its tool calls are replayed once', async () => {
  const bot = setup();
  const stored = (id: string, text: string, fromMe: boolean, time: number): any => ({
    key: { id, fromMe, remoteJid: '6590000001@s.whatsapp.net' },
    message: { conversation: text },
    messageTimestamp: time,
  });
  const pnChat = [stored('a', 'sofia when is the test', false, 1791550000)];
  const lidChat = [stored('a', 'sofia when is the test', false, 1791550000), stored('b', 'Friday!', true, 1791550060)]; // 'a' under the lid jid too
  bot.store = { messages: { all: async (jid: string) => jid == '100000000000001@lid' ? lidChat : pnChat } } as any;
  bot.sock = {} as any;

  const history = await bot.loadChat('100000000000001@lid', '6590000001@s.whatsapp.net');
  assert.deepEqual(history.map(m => m.id), ['a', 'b']);

  // A duplicate would replay the trail after 'a' twice, and Model Studio rejects the repeated item ids (400)
  (bot.db.user as any).store.toolCallHist.trailsFor = async () => new Map([['a', [
    { data: { type: 'function_call', id: 'msg_1', call_id: 'c1', name: 'assignment_list', arguments: '{}' }, createdAt: null },
  ]]]);
  const [formatted] = await bot.formatHistory(history, []);
  assert.equal(formatted.filter(i => i.type == 'function_call').length, 1);
});
