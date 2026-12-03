-- CH102 Llamada repetida: se anota si a la persona no le sonó por No molestar/descanso. Si quien llamó vuelve a llamar
-- en menos de 3 minutos, esa segunda vez sí suena (calls.ring).
ALTER TABLE call_ringees ADD COLUMN IF NOT EXISTS silenced boolean NOT NULL DEFAULT false;
