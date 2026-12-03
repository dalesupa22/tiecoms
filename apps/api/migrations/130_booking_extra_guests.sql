-- Citas por enlace (docs/CITAS.md, CH101): quien reserva puede invitar a más personas (como «Add guests» de Calendly).
-- Van al evento del calendario y reciben la confirmación; el enlace para cambiar o cancelar solo le llega a quien reservó.
ALTER TABLE bookings ADD COLUMN extra_guests text[] NOT NULL DEFAULT '{}' CHECK (cardinality(extra_guests) <= 10);
