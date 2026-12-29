/** In MCP queries, c is the chat. Hiding any address excludes the whole contact
 * in that account. A WhatsApp lock and account readiness are checked separately.
 * Resolve both directions of an alias, including multiple LIDs sharing a number. */
const number = 'COALESCE((SELECT pn FROM wa_jid_alias own WHERE own.account_id=c.account_id AND own.lid=c.jid),c.jid)';
export const mcpChatNotHidden = `NOT c.hidden
  AND NOT EXISTS (SELECT 1 FROM wa_chats pn_chat
    WHERE pn_chat.account_id=c.account_id AND pn_chat.jid=${number} AND (pn_chat.hidden OR pn_chat.wa_locked IS TRUE))
  AND NOT EXISTS (SELECT 1 FROM wa_jid_alias other JOIN wa_chats lid_chat
    ON lid_chat.account_id=other.account_id AND lid_chat.jid=other.lid
    WHERE other.account_id=c.account_id AND other.pn=${number} AND (lid_chat.hidden OR lid_chat.wa_locked IS TRUE))`;
