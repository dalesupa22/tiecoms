package com.tiecoms.app.ui

import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import com.tiecoms.app.core.ReadDwell
import com.tiecoms.app.core.ReadProgress
import com.tiecoms.app.core.TieComsClient
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.collectLatest

/** Look up just the laid-out rows. A previous layout may still have indices from before a page insert. */
internal fun LazyListLayoutInfo.visibleSeqs(items: List<ChatItem>): Set<Long> = buildSet {
    for (row in visibleItemsInfo) {
        val item = items.getOrNull(row.index) as? ChatItem.Msg ?: continue
        if (item.key != row.key || row.size <= 0) continue
        val exposed = minOf(row.offset + row.size, viewportEndOffset) - maxOf(row.offset, viewportStartOffset)
        if (exposed >= minOf(row.size, 16)) add(item.m.seq)
    }
}

private data class ReadTarget(val from: Long, val through: Long)

/** Observe only while resumed. Scrolling can cancel a timer, never the client's in-flight write. */
@Composable
internal fun ChatRead(
    client: TieComsClient, id: String, me: String, list: LazyListState, items: List<ChatItem>,
    active: Boolean, cursor: Long, last: Long, retry: Int, onError: (Boolean) -> Unit,
) {
    val generation = client.sessionGeneration
    val progress = remember(client, generation, id, me) { ReadProgress() }
    var pending by remember(progress) { mutableStateOf<ReadTarget?>(null) }
    val itemsNow by rememberUpdatedState(items)
    val cursorNow by rememberUpdatedState(cursor)
    val lastNow by rememberUpdatedState(last)
    val report by rememberUpdatedState(onError)

    LaunchedEffect(progress, retry) {
        snapshotFlow { pending }.collectLatest { target ->
            if (target == null || client.sessionGeneration != generation) return@collectLatest
            try {
                client.markViewportRead(id, target.from, target.through, generation)
                report(false)
            } catch (_: CancellationException) {
                ensureActive() // intentional unread may cancel the request, not the next observation
            } catch (_: Exception) {
                report(true)
            }
        }
    }
    LaunchedEffect(progress, active, retry) {
        if (!active) return@LaunchedEffect
        val dwell = ReadDwell()
        var previous = cursorNow
        var held: Set<Long>? = null
        snapshotFlow {
            // Once caught up, stop observing layout altogether until another message arrives.
            val visible = if (cursorNow < lastNow) list.layoutInfo.visibleSeqs(itemsNow) else emptySet()
            Triple(visible, cursorNow, lastNow)
        }
            .collectLatest { (visible, read, _) ->
                if (read < previous) {
                    // Respect a deliberate mark-unread until the user moves to a different viewport.
                    pending = null
                    progress.reset()
                    dwell.update(emptySet(), 0)
                    held = visible
                }
                previous = read
                if (held == visible) return@collectLatest
                held = null
                while (client.sessionGeneration == generation) {
                    val now = android.os.SystemClock.uptimeMillis()
                    val viewed = dwell.update(visible, now)
                    val current = client.meta(id) ?: break
                    val state = client.state.value
                    val loaded = state.conversations[id]?.messages ?: break
                    if (current.lastReadSeq < read) break
                    val through = progress.observe(current.lastReadSeq, current.historyFromSeq, loaded, viewed, me, state.blockedUserIds, state.anonMine[id].orEmpty())
                    if (through > current.lastReadSeq) pending = ReadTarget(current.lastReadSeq, through)
                    delay(dwell.nextDelay(now) ?: break)
                }
            }
    }
}
