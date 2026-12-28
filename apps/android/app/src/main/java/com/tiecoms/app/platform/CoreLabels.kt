package com.tiecoms.app.platform

import android.content.Context
import com.tiecoms.app.R
import com.tiecoms.app.core.Companies
import com.tiecoms.app.core.Names

/**
 * Los textos que escriben las reglas de core (que no conocen los recursos de Android), en el idioma de la app. Se cargan al
 * arrancar y cada vez que cambia el idioma con la app viva.
 */
object CoreLabels {
    fun load(ctx: Context) {
        fun s(id: Int) = ctx.getString(id)
        // Títulos de chats grupales sin nombre.
        Names.labels = Names.Labels(s(R.string.chat_group_chat), s(R.string.chat_and_more), s(R.string.side_default_name), s(R.string.common_you_short))
        // Con quién es cada grupo, perfiles de empresa y comunidades (CH125).
        Companies.labels = Companies.Labels(
            shared = s(R.string.co_shared),
            inside = s(R.string.co_inside),
            withNames = s(R.string.co_with),
            mine = s(R.string.co_mine),
            myGroups = s(R.string.co_my_groups),
            guest = s(R.string.co_guest),
            thirdParty = s(R.string.common_guest),
            pending = s(R.string.co_pending),
            waiting = s(R.string.co_waiting),
            community = s(R.string.co_community),
            peopleOf = s(R.string.co_people_of),
            view = s(R.string.co_view),
            viewCommunity = s(R.string.co_view_community),
            openCommunity = s(R.string.co_open_community),
            runs = s(R.string.co_runs),
            fromIt = s(R.string.co_from_it),
            since = s(R.string.co_since),
            mentioned = s(R.string.mention_you_mentioned),
            announcements = s(R.string.co_announcements),
            announceHint = s(R.string.co_announce_hint),
            askWho = s(R.string.co_ask_who),
            netOf = s(R.string.co_net_of),
            today = s(R.string.co_paper_today),
            yesterday = s(R.string.co_paper_yesterday),
            daysAgo = s(R.string.co_paper_days),
            monthsAgo = s(R.string.co_paper_months),
            yearsAgo = s(R.string.co_paper_years),
            persons = Companies.Words(s(R.string.co_person), s(R.string.co_persons)),
            groups = Companies.Words(s(R.string.co_group), s(R.string.co_groups)),
            companies = Companies.Words(s(R.string.co_company), s(R.string.co_companies)),
            unread = Companies.Words(s(R.string.co_unread_one), s(R.string.co_unread)),
            papers = mapOf("rut" to s(R.string.co_paper_rut), "existence" to s(R.string.co_paper_existence), "bank" to s(R.string.co_paper_bank),
                "brochure" to s(R.string.co_paper_brochure), "other" to s(R.string.co_paper_other)),
        )
    }
}
