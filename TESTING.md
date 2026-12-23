# Donut Manager 4.13 verification

Built from 4.12 on Node 24.24.0. The tests use generated terrain, local data and mock clients.

## Release checks for 4.13

Six simulated five-hour tests run the actual timers on a virtual clock with mock clients. Each edition has a fresh login with no known destination, a learned home and a manual mark. In the last two cases the bot loses its connection, rejoins at a random location and receives no maintenance announcement. Wrong jumps and a generic success message before and after a worker restart cannot clear a known target. After a return, the test advances another 15 minutes to catch duplicates. Other tests check stale callbacks, permission replies for unrelated commands, late random teleports, an HTTP mark, clear and retry, and isolation across workers.

The AFK tests observe the Java settings writer and Bedrock radius request with the viewer closed. They simulate a smaller server report, local setting drift, a failed temporary distance restore, distant columns and requests for advertised sections. The largest test range is a 512-block radius. The command tests include stalled outgoing buffers with continuing inbound traffic and delayed menu failures. These are controlled regressions. No test can guarantee a particular server will accept a command or simulate a requested radius.

Run `node --test tests/terrain412.test.js` to replay synthetic player views. The cases include a delayed Bedrock teleport with 1,089 supplied columns, a shorter relocation, partial and mixed sections, palette mismatches and PNG replacement. Java tests check a roof over a floor, high farms, missing columns and an unloading column. The 16-chunk test checks actual layer vertices beyond 250 blocks. The 32-chunk test checks that supplied terrain produces geometry beyond 500 blocks in both editions. These checks do not measure live DonutSMP availability or a specific phone GPU.

Java and Bedrock replays cover a 30-minute freeze at the farm, a late disconnect, a random spawn, over an hour of silent maintenance and cancellation on return. They also exercise a rejoin at the previous farm, short teleports, late callbacks, manual overrides and permission errors. Bedrock tests cover position resets, prediction corrections and two unanswered menu requests during a freeze. Java tests check entity movement without a forced move event.

The synthetic tests feed 10,000 death notices through the Bedrock text listener, simulate a swallowed transport exception, verify the order of queued actions, and test settings retry, cancellation, cooldown and reconnect. They exercise head direction, rapid taps, an exact level pitch, clearing, reconnects, held sneak and a simulated 20 Hz clock. Two worker profiles save different angles and submit 32 chunks while the mock servers report 8 and 12. An empty initial preview must expand to the selected range. Both editions retain vertices more than 250 blocks away in dense scenes under three graphics budgets. Missing advertised sections have a three-attempt cap.

The installed preflight runs the real Mineflayer settings writer and Bedrock serializers locally on the target host. It checks a radius of 32 and the Bedrock rotation fields. The head controls do not send movement vectors. Inspect the saved, local and server values separately after the real bot joins. A protocol check cannot determine a live server's cap.

## Bedrock commands and returning home

Run `node --test tests/bedrock-repair.test.js tests/maintenance.test.js` to replay synthetic Bedrock and Java sessions. One replay receives unrelated public chat while three commands are unanswered. A single retry chain replaces that client and leaves a second bot connected. Tests cover a matching command ID, a menu, the cooldown on resets, a change of dimension, a cancelled teleport, a random-location search, other players, permission failures, delayed teleports and Stop. The saved destination is checked without requiring a maintenance notice first.

These checks cannot determine the cause of a particular remote server ignoring a command. They cannot verify that a saved home exists or that a forced teleport went to the correct farm. Installed packet encoders are checked by the Ubuntu upgrade before the copy.

## Wide Player view

Run `node --test tests/range49.test.js` for the extended range. Generated Java and Bedrock worlds exercise the compressed API and the actual CPU renderer. Both produce textured geometry beyond 250 blocks, with a 65 × 65 × 32 close grid and a separate sampled surface out to 256 blocks. Tests also cover missing chunks, a server-side block update, distant Bedrock request offsets, an expired wide view and the temporary distance cap. The visual checks use a software canvas and simulated browser APIs.

## Player view AutoFix

Run `node --test tests/view-autofix.test.js` for 18 focused cases.

- A 33 × 32 × 33 sample at the smallest selectable 16-block range with 11 occupied layers and 30 exposed faces per block produces 359,370 quads. Replaying that load against the 4.7 mesh builder reproduced the reported exception. The new renderer counts the exposed faces before allocation, draws the closest bands, and restores full range for a lighter frame.
- Stress checks cover 16, 24 and 32 blocks, 128 actors, direction changes, neighbouring transparent and opaque blocks, and the 48,000 WebGL, 12,000 CPU and 4,096 reduced memory face limits. At 192 bytes per face the largest vertex allocation is 9,216,000 bytes. This is only the vertex buffer. Images, textures and frame data also use memory.
- Both editions drew textured pixels with the real CPU renderer in a portrait software canvas. The dashboard tests run the shipped UI in a simulated DOM with delayed responses, failed requests, damaged models, missing textures, failed image decoding, corrupt resource bundles, a failed shader, a lost context and allocation errors. Injected WebGL failures exercise the switch to CPU. A close cancels polling and a late frame cannot replace a newly opened view.
- This host lacks the Chromium browser binary. Real mobile GPU performance, live server terrain and network delays were not measured.

## Other release checks

- 324 of 334 native Node tests passed in the build environment. Unix socket creation failed with EPERM in ten worker and broker tests. All 334 passed using the test-only loopback TCP fixture. Production and upgrade preflight continue to use native sockets.
- Seventeen in-place upgrade tests cover 4.12, 4.11, 4.10, 4.9, 4.8, 4.7, 4.6, 4.5, older timer imports, service permission checks, data preservation and rollback. Nine backup and maintenance tests cover temporary accounts, real GPG encryption and decryption, simulated systemd operations and migration.
- Regression tests exercise Bedrock disconnect recovery, Java and Bedrock menus, sneaking, online timers and maintenance retries. The package checks cover JavaScript, Python and Bash syntax, an authenticated HTTPS dashboard, ZIP contents and a local Git commit.

## Test the installed copy on Ubuntu

```bash
cd ~/donut-manager
export PATH="$PWD/.runtime/node/bin:$PATH"
node --test
node --test tests/view-autofix.test.js tests/range49.test.js
node --test tests/maintenance.test.js
python3 -B tests/vps-maintenance.py
python3 -B tests/vps-app.py
node scripts/bench-view.cjs
node scripts/check-java-menu.js
node scripts/check-bedrock.js
```

A development host without Unix socket support can run the alternate transport suite with `node --require ./scripts/loopback-fixture.cjs --test`.

## Live checks

Reload the dashboard after upgrading. On an authorized server, open a dense area at 16 blocks and watch for a visible scene and AutoFix status. Change range, rotate the camera and close the viewer. At a simpler location, the viewer should return to the selected range without changing the bot settings.

On an authorized server, start one Bedrock bot, leave Player view closed for two minutes, then open it. Check received chunks, sent distance, the last disconnect and any AutoFix events. A server can still close the session. A transport code or last packet is a diagnostic clue and does not prove the cause.

Open Player view for both online editions, compare nearby terrain with the game and verify a block change, a teleport, rotation and a rejoin. Compare the first frame and texture timings on the actual device. Preview is a generated approximation while the official assets are loading or missing. The two-second target depends on chunk arrival, the cache, browser and network.

On an authorized test server save a direct home and mark the correct AFK spot. Test once with an explicit reply and once with no notice or command response at all. Let the bot reconnect and let the server reject a home request with a maintenance message. Check that the bot stays connected and the card counts down to another request. Allow the teleport, confirm the actual destination and check that retries cease. Stop a second bot during its countdown and verify that it stays stopped. Compare the online timer before and after a disconnect.

The local tests did not use real Microsoft accounts, a live DonutSMP maintenance event, Minecraft codecs, a VPN provider, a physical browser, GitHub publishing or a running VPS. The installed codec checks and native socket tests run before the upgrade copies new files.
