-- A search hint on the exact contact. Usernames can change or be reassigned,
-- so neither uniqueness nor an identity relationship is implied.
ALTER TABLE wa_contacts
  ADD COLUMN IF NOT EXISTS username text,
  ADD COLUMN IF NOT EXISTS username_observed boolean NOT NULL DEFAULT false;

-- An explicit removal is (NULL, true). Older history must not restore it.
COMMENT ON COLUMN wa_contacts.username_observed IS 'Observed in a live contact update, including explicit removal';
