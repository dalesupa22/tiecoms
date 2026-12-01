-- CH093: un cliente solo cuenta como «el que avisa» si el sistema le deja mostrar notificaciones.
-- Antes bastaba con tener la app de escritorio abierta: con las notificaciones de chaggu bloqueadas en macOS o
-- Windows, la web se callaba y nadie avisaba. Los escritorios que no lo informan (0.3.22 y anteriores) quedan en
-- false, así que la web vuelve a avisar por su cuenta.
ALTER TABLE client_presence ADD COLUMN IF NOT EXISTS alerts boolean NOT NULL DEFAULT false;
