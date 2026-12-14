package com.tiecoms.app.core

/** Rangos UTF-16 del cuerpo original. Solo el destino, nunca el texto visible, se normaliza. */
object MessageContacts {
    enum class Kind { EMAIL, PHONE }
    data class Contact(val range: IntRange, val kind: Kind, val value: String)

    // No buscar ni siquiera dentro de la consulta de una URL. Los fragmentos de código y las
    // marcas de formato se ocultan antes de detectar, sin cambiar la posición de las menciones.
    private val token = Regex(
        """\b(?:[a-zA-Z][a-zA-Z0-9+.-]{0,19}://|www\.)[^\s<>"'`]+""" +
            """|(?<![\p{L}\p{N}._%+@/-])([a-zA-Z0-9_%+.-]{1,64}@(?:[a-zA-Z0-9-]{1,63}\.){1,126}[a-zA-Z]{2,63})(?![\p{L}\p{N}_@-]|\.[\p{L}\p{N}])""" +
            """|(?<![\p{L}\p{N}._%+#@$/-])((?:\+|00)?\(?[0-9](?:(?:\.|[ ()\u00a0\u202f\-]{0,3})[0-9]){7,16}+)(?![\p{L}\p{N}_@%#-]|[.,][0-9])""",
        RegexOption.IGNORE_CASE
    )
    private val notPhone = Regex(
        """(?:[$€£#]|\b(?:cc|c\.c\.|cédula|cedula|nit|id|doc|documento|ref|referencia|factura|invoice|pedido|orden|order|cuenta|código|codigo|code|cop|usd|eur))\s*[:.#-]?\s*$""",
        RegexOption.IGNORE_CASE
    )
    private val currency = Regex("""^\s*(?:[$€£]|(?:cop|usd|eur)\b)""", RegexOption.IGNORE_CASE)
    private val colombia = Regex("""3[0-9]{9}|60[1245678][0-9]{7}""")
    private val money = Regex("""[0-9]{1,3}(?:\.[0-9]{3}){3,}""")
    private val area = Regex("""\([0-9]{1,5}\)""")

    private fun phone(raw: String): String? {
        val digits = raw.removePrefix("00").filter { it in '0'..'9' }
        if (digits.length !in 8..15 || digits.startsWith('0') || money.matches(raw)) return null
        if ('(' in raw || ')' in raw) {
            if (raw.count { it == '(' } != 1 || raw.count { it == ')' } != 1 || !area.containsMatchIn(raw)) return null
        }
        val international = raw.startsWith('+') || raw.startsWith("00")
        return when {
            !international && colombia.matches(digits) -> "+57$digits"
            digits.startsWith("57") -> if (colombia.matches(digits.drop(2))) "+$digits" else null
            international -> "+$digits"
            else -> null
        }
    }

    fun find(text: String): List<Contact> {
        if ('@' !in text && (text.length < 8 || text.none { it == '+' || it == '0' || it == '3' || it == '6' })) return emptyList()
        val spans = Fmt.spans(text)
        val blocks = Fmt.blocks(text)
        val source = if (spans.isEmpty() && blocks.isEmpty()) text else {
            val masked = text.toCharArray()
            for (block in blocks) masked.fill('\n', block.start, block.end)
            for (s in spans) {
                if (s.kind == Fmt.Kind.CODE) masked.fill('\n', s.start, s.end)
                else repeat(s.marks) { i -> masked[s.start + i] = '\n'; masked[s.end - i - 1] = '\n' }
            }
            String(masked)
        }
        return token.findAll(source).mapNotNull { match ->
            val email = match.groups[1]?.value
            if (email != null) {
                if (!InviteRules.isEmail(email) || email.substringBefore('@').endsWith('.') ||
                    email.substringAfter('@').split('.').any { it.startsWith('-') || it.endsWith('-') }) return@mapNotNull null
                Contact(match.range, Kind.EMAIL, email)
            } else {
                val number = match.groups[2]?.value?.let(::phone) ?: return@mapNotNull null
                val start = match.range.first
                if (notPhone.containsMatchIn(source.substring(maxOf(0, start - 32), start))) return@mapNotNull null
                val end = match.range.last + 1
                if (currency.containsMatchIn(source.substring(end, minOf(end + 12, source.length)))) return@mapNotNull null
                Contact(match.range, Kind.PHONE, number)
            }
        }.toList()
    }
}
