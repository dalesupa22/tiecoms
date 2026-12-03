-- CH102f El grupo de chaggu (en la relación con la otra empresa) al que se invitó un grupo de WhatsApp.
-- Aparte de linked_conversation_id, que además copia cada mensaje de WhatsApp al grupo.
ALTER TABLE wa_chats ADD COLUMN IF NOT EXISTS invite_conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL;
