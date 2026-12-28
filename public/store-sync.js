/* Works out what changed in the saved chats, and joins changes made in two windows.
   Shared by the page and server.js, and free of DOM code so it can be tested on its own. */
(function () {
  const FIELDS = ["id", "title", "titleLocked", "createdAt", "updatedAt", "model", "systemPrompt", "temperature", "numCtx", "messages"];
  const META = FIELDS.filter((field) => field !== "id" && field !== "messages");

  const json = (value) => JSON.stringify(value) ?? "null";

  // A chat as it is saved. "streaming" only means something while the reply is arriving.
  function cleanChat(chat) {
    const clean = {};
    for (const field of FIELDS) clean[field] = chat[field];
    clean.messages = (chat.messages || []).map(({ streaming, ...message }) => message);
    return clean;
  }

  const chatJson = (chat) => JSON.stringify(cleanChat(chat));

  // Remembers what the server has, to compare against later.
  function snapshot(conversations, bots) {
    return {
      chats: new Map(conversations.map((chat) => [chat.id, chatJson(chat)])),
      bots: Object.fromEntries(Object.entries(bots || {}).map(([model, bot]) => [model, json(bot)])),
    };
  }

  const messageKeys = (messages) => messages.map((message) => message.id || json(message));

  // Only what differs from the snapshot. A chat whose messages are unchanged goes without them,
  // which keeps a rename small enough to be sent while the window is closing.
  function changes(saved, conversations, bots) {
    const result = { chats: [], removed: [], bots: {} };
    const present = new Set();
    for (const chat of conversations) {
      present.add(chat.id);
      const before = saved.chats.get(chat.id);
      if (before === chatJson(chat)) continue;
      const change = cleanChat(chat);
      if (before) {
        const old = JSON.parse(before);
        if (json(old.messages) === json(change.messages)) delete change.messages;
        else change.baseKeys = messageKeys(old.messages);
      }
      result.chats.push(change);
    }
    for (const [id, before] of saved.chats) {
      if (!present.has(id)) result.removed.push({ id, updatedAt: JSON.parse(before).updatedAt });
    }
    for (const [model, bot] of Object.entries(bots)) {
      if (saved.bots[model] !== json(bot)) result.bots[model] = bot;
    }
    return result;
  }

  const covers = (longer, shorter) => {
    const keys = new Set(messageKeys(longer));
    return messageKeys(shorter).every((key) => keys.has(key));
  };

  function otherWindowCopy(chat, newId) {
    return { ...cleanChat(chat), id: newId(), title: `${chat.title || "New chat"} (other window)`, titleLocked: true };
  }

  // Server side of changes(): applies them to the stored office without touching anything else.
  function applyChanges(store, change, newId) {
    const chats = [...store.conversations];
    for (const { baseKeys, ...edit } of change.chats || []) {
      const index = chats.findIndex((chat) => chat.id === edit.id);
      if (index < 0) {
        if (edit.messages) chats.unshift(edit);
        continue;
      }
      const stored = chats[index];
      const untouched = json(messageKeys(stored.messages)) === json(baseKeys || []);
      if (edit.messages && !untouched && !covers(edit.messages, stored.messages)) chats.push(otherWindowCopy(stored, newId));
      chats[index] = { ...stored, ...edit };
    }
    const removed = new Map((change.removed || []).map((item) => [item.id, item.updatedAt]));
    return {
      ...store,
      activeId: change.activeId ?? null,
      lastModel: change.lastModel ?? store.lastModel,
      bots: { ...store.bots, ...change.bots },
      conversations: chats.filter((chat) => !(removed.has(chat.id) && removed.get(chat.id) === chat.updatedAt)),
    };
  }

  // Joins this window's chats with a newer saved version. "saved" is the version both started from.
  // Chats are only dropped when one side deleted them and the other side left them alone. Existing chat
  // objects are updated in place, because a reply may be streaming into one of them (busyId).
  function merge({ saved, mine, theirs, mineBots, theirBots, busyId = null, newId }) {
    const theirChats = new Map(theirs.map((chat) => [chat.id, chat]));
    const mineIds = new Set(mine.map((chat) => chat.id));
    const conversations = [];
    const added = theirs.filter((chat) => !mineIds.has(chat.id) && saved.chats.get(chat.id) !== chatJson(chat));

    for (const chat of mine) {
      const other = theirChats.get(chat.id);
      const before = saved.chats.get(chat.id);
      if (!other) {
        if (before !== chatJson(chat) || chat.id === busyId) conversations.push(chat);
        continue;
      }
      conversations.push(chat);
      const base = before ? JSON.parse(before) : null;
      const own = cleanChat(chat);
      const theirClean = cleanChat(other);
      if (base) for (const field of META) if (json(own[field]) === json(base[field])) chat[field] = other[field];
      const ours = json(own.messages);
      const others = json(theirClean.messages);
      if (ours === others || (base && others === json(base.messages))) continue;
      const busy = chat.id === busyId;
      if (!busy && ((base && ours === json(base.messages)) || covers(other.messages, chat.messages))) chat.messages = other.messages;
      else if (!covers(chat.messages, other.messages)) conversations.push(otherWindowCopy(other, newId));
    }

    const bots = { ...mineBots };
    for (const [model, bot] of Object.entries(theirBots || {})) {
      if (!(model in bots) || json(bots[model]) === saved.bots[model]) bots[model] = bot;
    }
    return { conversations: [...added, ...conversations], bots };
  }

  globalThis.BotWorldStore = { cleanChat, snapshot, changes, applyChanges, merge };
})();
