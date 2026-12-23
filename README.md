# Donut Manager 4.13

Use [INSTALL_4.13.txt](INSTALL_4.13.txt) for Termux, publishing a clean public GitHub repository, Ubuntu upgrades, encrypted backups, migration and automatic startup. For an upgrade from 4.4, leave the old workers running until the upgrade tool captures their online counters.

## Head direction and distance checks

Open Player view and press **Straight** to level the bot's head without changing its horizontal direction. Use left and right to turn 15 degrees and up and down to tilt 10 degrees. Keyboard arrows work with the viewer focused. Changes are saved per profile and reapplied on spawn and teleport. Dragging moves only the preview camera. **Reset camera** follows the bot. **Clear saved direction** releases the saved angle. A server can still override a turn.

Save 32 under Requested render distance (chunks) and press Apply for each existing bot. New profiles default to 32. The upgrade keeps existing settings. The Java client or Bedrock client requests the saved radius when the viewer is closed. A 32-chunk request covers up to 512 blocks in each direction. The profile shows the request, any radius the server reports, the number of columns available at player height and the farthest such column within the requested square. The client checks the local setting every five seconds and samples columns every 15 seconds. A missing request is retried with a cooldown. A lower server report alone never triggers repeated requests. Queued and RakNet indicate local progress. Java client indicates an observed settings write. Check Farthest after the server has sent terrain. A single distant column does not mean the entire area has loaded. Simulation distance is a separate server setting that controls ticking. A larger view cannot force a server to run more farm chunks.

The Bedrock input counter measures locally queued player input packets over a short period. With stationary input enabled on 1.26.60 the target is 20 per second. With stationary input off a saved head direction uses individual turn packets on changes, joins and position resets. Zero during idle time is normal. Changing the chunk radius does not change the input clock.

In dense scenes the renderer reserves space for distant surfaces. Terrain outside the detailed foreground is approximate. The viewer retries missing advertised sections up to twice while active and retains a small set of out-of-order teleport columns. Server limits, undisclosed blocks and missing textures can still produce incomplete views.

## Bedrock chat and menus

Common death notices for other players are counted separately from chat history. The client still receives those packets. This reduces local processing, preserves the profile's own death alerts and leaves menu packets and direct messages available. Commands, chat and menu interactions flush in order. A detected transport failure reconnects the affected profile and leaves delivery uncertain. Check the result before resending anything sensitive.

The Bedrock monitor checks for outgoing batches that stop draining even when public messages continue. It can replace a stuck client. It also tracks repeated unanswered menu commands such as /shop and /ah without repeating them. An old maintenance message expires for command checks after 150 seconds. A fresh maintenance reply still pauses menu repair. A replacement connection cannot establish whether a previous command was accepted.

After about 20 seconds without a reply, AutoFix can request the exact /settings menu once more. A second unanswered request can reconnect that profile. Open menus, a new unrelated action, maintenance, a server denial, Stop and a recent automatic reset suppress the retry. The controller never retries payments, free text or clicks. Only configured travel follows the separate home recovery policy.

## Home and command checks

Save a direct destination for each profile, for example `/home 3` if that home exists on the account. A command opening a selector requires a manual choice. An ordinary login starts the same verification process used for maintenance. It watches for teleport feedback, cooldowns, cancellations, random-location searches, invalid homes, menu replies and the local player's forced position updates. Ordinary walking and other players' packets cannot confirm a home. Avoid running two different recovery systems on one account.

The Bedrock client uses a distinct command request ID per submission, observes matching replies and acknowledges dimension transitions. It monitors home, warp and settings requests independently of the public chat feed. Two or more unresolved requests in two minutes, spaced at least four seconds apart and unanswered for at least 20 seconds, can trigger a fresh connection for that account. This is a heuristic. An intentionally silent server can trigger it too. Command-triggered resets have a five-minute cooldown and are suppressed during recent maintenance replies and open menus. Silent automatic home recovery has a separate 15-minute reset cooldown. Other bots keep their sessions. The usual saved recovery runs after rejoining. A fresh connection cannot grant missing permissions or create a nonexistent destination.

## Player view up to 32 chunks

Version 4.13 separates the floor from overhead blocks in the distant mesh, checks deeper ground below high Java farms and isolates unloading columns. The near and far meshes meet along a square boundary. The column counter covers the selected square, including the centre. A circular server view may leave the corners unavailable. The percentage of known nearby cells is independent of that counter.

Bedrock prioritizes early terrain around an announced destination for up to 30 seconds. Buffer limits are 8 MiB for a pending announced destination and 2 MiB otherwise. Mixed inline and advertised sections can load together during an active view. Partial columns retain complete sections. The material loader recognizes more Bedrock aliases and recovers missing textures when a usable pack arrives. Alternative vanilla materials approximate the original model.

Both editions start with a small preview. The default wide view uses detailed geometry up to 32 blocks away and a sampled height field for more distant terrain. Distant tiles use a surface sample every 16 blocks at the 32-chunk range and every eight blocks at shorter wide ranges within a vertical band around the player. Their textures come from the same palette. This can miss small structures, caves and overhangs. The viewer reports the requested distance and sampled extent separately. Unknown distant land stays empty. Bedrock retains a bounded set of distant columns and discards them on a world change. Wide viewing may temporarily increase the requested terrain distance to 32 chunks. The saved value is restored after the viewer stops polling. Server limits and Bedrock protection may reduce coverage.

## Player view AutoFix

The Java and Bedrock viewer now measures the exposed block faces and nearby entities before allocating the vertex buffer. If a scene is too dense, it draws the closest complete distance bands with their normal textures. The visible distance can drop below 16 blocks. It is recalculated on each update. The selected range remains unchanged and the picture expands automatically once there is room. The percentage loaded measures terrain received in the requested sample.

- A graphics allocation failure retries the frame with a lower vertex limit. An unavailable or lost WebGL context can switch to CPU rendering. Reopen the viewer to try GPU rendering again.
- If a model, image or texture bundle fails, the viewer can show a fallback while waiting for a fresh pack. Failed decodes and broken bundles are retried after 20 seconds.
- A failed wide request falls back to a 16-block request for ten seconds. Repeated errors use a temporary terrain preview and retries between half a second and eight seconds apart. Closing the view cancels the request and invalidates late results.

This recovery is automatic and runs separately from bot connection recovery. It only retries read-only viewer requests. It never resends chat, clicks a menu, changes saved game settings or disconnects a working bot. Server outages, unsupported resources, missing terrain and devices with no usable drawing context can still prevent a live view.

## Bedrock AutoFix

With 32 saved, Bedrock can fetch missing sections from advertised request-mode columns after 15 seconds of stable play even with the viewer closed. It observes the reported radius and limits background batches to 12 sections per half second. The outer 17–32 chunk band retains packed terrain near player height with a separate 24 MiB data budget. Background requests pause during pending home recovery or passive mode. An empty column alone does not trigger requests. The active viewer can request batches at 160 ms intervals. A join suppresses duplicate radius requests.

When a Bedrock connection closes without an explicit server reason within 30 seconds of spawn, the bot reconnects with a fresh client. On the first retry it can send one loading-complete acknowledgement after both spawn and start-game arrive and the codec can encode it. After two short closes the next client requests at most eight chunks. When traffic stays healthy the saved distance returns after 90 seconds. If a close follows restoration within 30 seconds, the next recovery waits five minutes before restoration. The slider can override the limit. The temporary reduction may reduce what the server sends. It leaves the saved distance and server simulation settings intact.

A close within 15 seconds of an optional terrain request, a matching protocol violation or a local terrain send error can put that bot into passive view. This avoids additional viewer requests until a manual Stop and Start. On servers that send only requested sections, parts of the picture may remain empty. A timing correlation does not identify the server's reason. The card and Activity show the recovery action. Short silent closes share one retry chain with delays of 5, 10, 15, 20, 25 and then 30 seconds. Each profile keeps its own state across automatic reconnects and worker restarts.

AutoFix follows these bounded rules. It cannot repair server outages, expired sign-ins or access restrictions. If disconnects persist, check the card's last disconnect and the nearby AutoFix events.

## Player view

Open Player view on an online Java or Bedrock profile. Drag to look around and reset to follow the bot. The first request covers a 16-block radius. The viewer then requests the selected distance of up to 32 chunks (512 blocks in each direction). The dashboard shows the first frame time, how much of the surrounding area has loaded, and whether any textures are approximations. This viewer does not control player movement.

Bedrock tracks nearby network sections and block updates, using normal subchunk requests for request-mode terrain. Both editions render with Java vanilla resources. Bedrock maps block states to Java 1.21.11 resources. The dashboard downloads the official matching client archive on the host and caches it in data/viewer-assets. No game textures are included in the release. Until it is ready you may see a labelled generated preview. Custom packs, unknown runtime IDs, block entity details, some animations, liquids and lighting can differ or be absent. Offline players and missing server chunks cannot be rendered. The two-second first-frame target depends on terrain delivery, cache, device and network.

Run `node scripts/bench-view.cjs` using Node 24 to benchmark a generated scene with the dashboard HTTP handler and CPU rasterizer. Use `bash scripts/upgrade-vps.sh` from a separate clone on your VPS. The in-place upgrade uses the existing restart permission and leaves automatic startup settings as they were. Use the separate encrypted export for migration.

## Three layers of maintenance recovery

In **Account profiles → Auto recovery & reconnect**, save a command that takes the bot directly to its destination. For example, use `/home farm` if the home is named farm. A command that opens a GUI still requires manual selection. Clearing the saved command disables home recovery.

If the bot is already at random spawn, use **Check home now** after saving
the command. Only press **Mark AFK spot** when you can confirm the bot is at
the correct farm. Marking at random spawn would teach the wrong location.
Clear mark or Clear learned spot removes an incorrect target. Check home
now starts a fresh check without waiting for another disconnect.

1. **Stay connected.** A bot settled at the farm can stay connected through a freeze. After a disconnect, recovery starts even when the bot missed every announcement. It checks whether the bot is already back before sending a command.
2. **Keep retrying.** The first normal attempt waits 23–30 seconds after spawn. Silent attempts wait 30, 60 and 120 seconds, then 120 seconds repeatedly without a time limit. Explicit maintenance replies normally schedule a 30-second wait. Reopening can bring the next attempt forward to five seconds. A health check repairs overdue timers. Four unanswered home attempts can trigger a fresh client for that profile at most once every 15 minutes. Recovery resumes after login. Cooldowns and open menus can delay a request.
3. **Verify the destination.** A known destination requires a return to the same dimension within about two blocks. A wrong teleport or success text alone cannot satisfy this. Without a reference the manager infers arrival from server feedback or movement. After 30 seconds at an inferred landing, it can remember it through a worker restart. This is an estimate. A manual mark takes priority. A late random teleport can restart the check. Manual Stop or a change of home clears the location for this run.

If the command opens a selector, enter a direct destination instead. A
missing home or an explicit permission error needs user attention. Watch
the profile's status and countdown. Close an unrelated menu to let a
pending check continue. Home retries alone cannot end server maintenance.

The active worker journal stores a digest of the rounded position and dimension bound to this profile and destination. Treat the journal and backups as private. Raw coordinates are kept out of the dashboard and the journal. A stable inferred landing is less reliable than a mark you verify yourself. A silent, unannounced teleport to the wrong place on the very first run may be mistaken for home.

Automatic travel repeats are limited to saved `/home`, `/homes` or `/warp` commands with at most one simple destination argument. Other saved commands retain the one-shot behavior. Entering the exact saved direct command starts a fresh verification cycle. A different manual destination cancels pending home recovery. Arbitrary manual commands and GUI clicks are never replayed. Editing or clearing a destination cancels the old retry. Stop and Stop All cancel reconnection and recovery.

## Online timer

**Online this run** adds time from each successful spawn, pauses during disconnects and resumes on reconnect. A new manual Start resets the run. **Total online** is separate. Active VPS workers save both timers on disconnect, orderly shutdown and approximately every 30 seconds. A crash can lose the last partial interval. A live 4.4 upgrade seeds the run timer from the old worker's available Total online value, which can include earlier manual runs. Earlier time that 4.4 already lost cannot be reconstructed.

## Operating notes

Connection attempts use the original 5, 10, 15, 20, 25 and then 30 second delays until stopped. An ordinary successful spawn resets the connection delay. Bedrock AutoFix carries the delay across short, unexplained post-spawn failures. VPN workers wait for the selected route. A changed destination, unavailable authentication, missing VPN, unsupported server messages or incompatible protocol may need attention. Bedrock Hold sneak still requires experimental stationary input on 1.26.60. Use automated clients only where permitted.

The upgrade supports standard 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11 and 4.12 VPS installations with matching dependencies. It retains account data and takes a private local snapshot. Store snapshots and encrypted exports outside GitHub. No personal credentials are included. See [TESTING.md](TESTING.md) for verification and limitations.
