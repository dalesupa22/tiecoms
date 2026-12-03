-- CH102e Registro desde el enlace de un grupo: la confirmación por correo recuerda a qué grupo iba la persona
-- (/invite/<token>) para meterla al confirmar, y la deja entrar a la empresa de su dominio aunque esa empresa
-- pida invitación (el enlace del grupo y el correo confirmado son la invitación).
ALTER TABLE signup_confirmations ADD COLUMN IF NOT EXISTS next_path text;
