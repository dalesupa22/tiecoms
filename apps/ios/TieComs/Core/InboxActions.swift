import Foundation

// Acciones sobre las filas de la bandeja (CH125): abrir lo que muestran y ponerse al día sin abrir cada chat. Un gesto se
// hace sin querer, así que marcar como leído siempre se puede deshacer.
extension AppStore {
    /// Abre lo que la fila muestra: el chat o, si lo nuevo está en un hilo, ese hilo.
    func openRow(_ chat: InboxChat) { push(.conversation(chat.lead.id)) }

    /// Fijar o quitar, con «Deshacer».
    func togglePin(_ c: ConversationDTO) {
        let pinned = c.pinnedAt != nil
        Haptics.tap()
        Task {
            do {
                try await setConversationPrefs(c.id, pinned: !pinned)
                show(L(pinned ? "toast.unpinned" : "toast.pinned")) { [weak self] in
                    Task { do { try await self?.setConversationPrefs(c.id, pinned: pinned) } catch { self?.show(L10n.errorText(error)) } }
                }
            } catch { show(L10n.errorText(error)) }
        }
    }

    /// Deslizar a la izquierda: «Leído» marca el chat y sus hilos; «No leído» lo deja como si no lo hubieras abierto.
    func toggleRead(_ chat: InboxChat) {
        Haptics.tap()
        if chat.tree.canMarkRead { markRowsRead([chat]); return }
        Task {
            do { try await markUnread(chat.id, seq: chat.conv.lastMessageSeq); show(L("toast.markedUnread")) } catch { show(L10n.errorText(error)) }
        }
    }

    /// Las filas con algo pendiente de una lista (o de las dos): lo que marca «Marcar todo como leído».
    func pendingRows(_ place: InboxPlace) -> (chats: [InboxChat], wa: [WaChatDTO]) {
        guard let d = data else { return ([], []) }
        let ix = ReadTree.Index(d)
        let chats = d.conversations
            .filter { !$0.archived && !ix.isNested($0) && Naming.isGroupRow($0) == (place == .groups) }
            .map(ix.chat).filter(\.tree.isUnread)
        return (chats, WaInbox.rows(waInbox, place: place == .groups ? WaInbox.groups : WaInbox.dms, filter: .unread, workOnly: waWorkOnly))
    }

    /// Marca filas enteras como leídas (cada chat con sus hilos) y ofrece deshacerlo.
    func markRowsRead(_ chats: [InboxChat], wa: [WaChatDTO] = []) {
        guard let d = data, !chats.isEmpty || !wa.isEmpty else { return }
        let ix = ReadTree.Index(d)
        // De dónde venía cada uno: «Deshacer» los devuelve a su primer mensaje sin leer.
        let before = chats.flatMap { [$0.conv] + ix.derived(of: $0.id) }
            .filter { $0.unread > 0 || $0.unreadMentions > 0 }.map { (id: $0.id, from: $0.lastReadSeq) }
        let stamp = sessionStamp
        let work = Task { () -> Error? in
            var failed: Error?
            for c in chats { do { try await markTreeRead(c.id) } catch { failed = error } }
            return failed
        }
        // WhatsApp no tiene «marcar como no leído»: se le avisa cuando ya no se puede deshacer.
        for w in wa { patchWaUnread(w, 0) }
        let later = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 5_500_000_000)
            guard !Task.isCancelled, let self, stamp == self.sessionStamp else { return }
            for w in wa { try? await self.api.requestData("/whatsapp/chats/\(w.accountId)/\(self.enc(w.jid))/messages?limit=1") }
        }
        let n = chats.count + wa.count
        show(n == 1 ? L("toast.markedRead") : "\(n) " + L("read.done")) { [weak self] in
            later.cancel()
            guard let self, stamp == self.sessionStamp else { return }
            for w in wa { self.patchWaUnread(w, w.unread) }
            Task {
                _ = await work.value
                for b in before { try? await self.markUnread(b.id, seq: b.from + 1) }
                try? await self.loadBootstrap() // recupera también las menciones
            }
        }
        Task { if let e = await work.value, stamp == sessionStamp { show(L10n.errorText(e)) } }
    }

    private func patchWaUnread(_ w: WaChatDTO, _ n: Int) {
        guard let i = waInbox.firstIndex(where: { $0.id == w.id }) else { return }
        waInbox[i].unread = n
    }
}

/// Las dos listas de la bandeja.
enum InboxPlace { case groups, dms }
