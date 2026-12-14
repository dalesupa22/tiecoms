package com.tiecoms.app.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.ContactsContract
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import com.tiecoms.app.R
import com.tiecoms.app.core.MessageContacts.Contact
import com.tiecoms.app.core.MessageContacts.Kind

/** Solo se crea la intención que el usuario eligió. Android confirma la llamada, el envío o el guardado. */
internal enum class ContactAction(val label: Int, val icon: String) {
    DIAL(R.string.person_call, "📞"),
    WHATSAPP(R.string.contact_whatsapp, "💬"),
    SMS(R.string.contact_sms, "✉"),
    EMAIL(R.string.contact_compose, "✉"),
    SAVE(R.string.contact_save, "👤");

    fun intent(contact: Contact): Intent {
        val value = contact.value
        return when (this) {
            DIAL -> Intent(Intent.ACTION_DIAL, Uri.parse("tel:$value"))
            WHATSAPP -> Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/${value.removePrefix("+")}"))
            SMS -> Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:$value"))
            EMAIL -> Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:" + Uri.encode(value, "@")))
            SAVE -> Intent(Intent.ACTION_INSERT).apply {
                type = ContactsContract.Contacts.CONTENT_TYPE
                putExtra(if (contact.kind == Kind.PHONE) ContactsContract.Intents.Insert.PHONE else ContactsContract.Intents.Insert.EMAIL, value)
            }
        }
    }
}

@Composable
internal fun ContactActions(contact: Contact, onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    val phone = contact.kind == Kind.PHONE
    fun unavailable() = Toast.makeText(ctx, R.string.contact_unavailable, Toast.LENGTH_LONG).show()
    fun item(action: ContactAction) = SheetItem(ctx.getString(action.label), action.icon, tag = "contact-${action.name}") {
        try {
            ctx.startActivity(action.intent(contact))
        } catch (_: ActivityNotFoundException) {
            unavailable()
        } catch (_: SecurityException) {
            unavailable()
        }
    }
    ActionSheet(contact.value, buildList {
        if (phone) {
            add(item(ContactAction.DIAL))
            add(item(ContactAction.WHATSAPP))
            add(item(ContactAction.SMS))
        } else add(item(ContactAction.EMAIL))
        add(item(ContactAction.SAVE))
        add(SheetItem(ctx.getString(if (phone) R.string.contact_copy_number else R.string.contact_copy_email), "⧉", tag = "contact-copy") {
            copyToClipboard(ctx, contact.value)
            if (Build.VERSION.SDK_INT < 33) Toast.makeText(ctx, R.string.contact_copied, Toast.LENGTH_SHORT).show()
        })
    }, onDismiss)
}
