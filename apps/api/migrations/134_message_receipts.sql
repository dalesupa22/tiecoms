-- Solo metadatos de localización y claves de idempotencia. El contenido vive en la cadena firmada.
CREATE TABLE message_receipts (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  source_message_id uuid NOT NULL UNIQUE REFERENCES messages(id),
  message_id uuid NOT NULL UNIQUE REFERENCES messages(id),
  sender_id uuid NOT NULL REFERENCES users(id),
  recipient_id uuid NOT NULL REFERENCES users(id),
  request_id uuid NOT NULL,
  UNIQUE (sender_id, request_id),
  CHECK (sender_id <> recipient_id)
);

CREATE TABLE message_receipt_events (
  receipt_id uuid NOT NULL REFERENCES message_receipts(id),
  step smallint NOT NULL CHECK (step BETWEEN 1 AND 3),
  event jsonb NOT NULL CHECK (jsonb_typeof(event) = 'object'),
  PRIMARY KEY (receipt_id, step)
);

-- No permitir ediciones ordinarias ni sustituciones. El rol propietario de la BD
-- sigue teniendo privilegios administrativos. La firma se verifica fuera de la BD.
CREATE FUNCTION receipt_write_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Las constancias son de solo inserción';
END $$;
CREATE TRIGGER preserve_receipt BEFORE UPDATE OR DELETE ON message_receipts
  FOR EACH ROW EXECUTE FUNCTION receipt_write_once();
CREATE TRIGGER preserve_receipt_events BEFORE UPDATE OR DELETE ON message_receipt_events
  FOR EACH ROW EXECUTE FUNCTION receipt_write_once();
