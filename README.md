# Pulsar Tidal Clock

Track tempo, cycle, beat, section and performance time above the editor in [Pulsar](https://pulsar-edit.dev/). The dashboard reads your active [TidalCycles](https://tidalcycles.org/) GHCi stream and lets you change tempo or jump to another part of your set.

![Pulsar clock at bar 7 of 8 in section 9 of 20, cycle 70 of 160. The white playhead marks the end of the bright fill. Position is 02:12 of 05:00.](docs/dashboard.png)

*Captured in Pulsar with a simulated clock at 128 BPM and eight cycles per section.*

## Install from GitHub

First, make sure you can boot TidalCycles in Pulsar with the [tidalcycles package](https://packages.pulsar-edit.dev/packages/tidalcycles) and GHCi. In a terminal with Git and Pulsar's package manager on your path, run:

```sh
ppm install kasparsj/pulsar-tidal-clock
```

Reload Pulsar. No edits to `BootTidal.hs` are needed. The clock expects a stream named `tidal` in the same window. The standalone `tidal-listener` interpreter is unsupported.

## Start and stop

1. Boot TidalCycles normally in Pulsar so that your performance stream `tidal` exists.
2. Choose **Packages → Tidal Clock → Start Clock**. This loads the local clock bridge into the existing GHCi process. It sends no musical patterns and does not boot TidalCycles or enable Link.
3. Click the Tidal status-bar item or choose **Toggle Dashboard** to show the panel.
4. Starting twice leaves one clock running. Choose **Stop Clock** to stop the bridge belonging to that Start Clock invocation and remove its dashboard. The Tidal stream keeps running.

After replacing the old clock package, remove any old `:script …/clock.tidal` startup line before your next ordinary Tidal boot. This version starts only from the menu. If Tidal is restarted or exits, the old clock closes automatically. Choose Start Clock again in the new session.

## Set length and progress

Click the gear beside **Position (cycle)** to edit **Set length**, **Cycles per section** and **At set end**. Choose **Apply settings** to save them in Pulsar. The defaults are `05:00` (five minutes), eight cycles per section and **Passes**. Section size accepts whole numbers from 1 to 1,000,000.

After **Start Clock**, you can also evaluate these commands in a `.tidal` file:

```haskell
setLength "05:00"  -- five minutes at the current tempo
setLength "200"    -- 200 cycles

setCyclesPerSection 8             -- every section lasts eight cycles
setCyclesPerSection "8 16 8 32"   -- repeat these four sizes
```

Use quotes for both `setLength` formats. The clock saves length and section edits independently in Pulsar on its next update. You can edit either again from the gear or your file. If you just changed `setcps`, wait for the new BPM to appear before setting a duration.

In **Cycles per section**, enter `8` or a space-separated list like `8 16 8 32` without quotes. Choose **Apply settings**. The colored bands show how long each section lasts.

![Pulsar clock settings with 8 16 8 32 in Cycles per section and four proportional bands across a 64-cycle set.](docs/variable-sections.png)

*In this simulated set, sections start at cycles 0, 8, 24 and 32. At cycle 20, the clock shows section 2, bar `13 / 16`.*

The list repeats after 64 cycles. **Passes** restarts the list at each pass boundary, even after a partial section. **Overtime** continues the list beyond the set. Changing the list never seeks or restarts playback.

Use full Tidal expressions only in your `.tidal` file. `setCyclesPerSection` takes a `Pattern Int` and queries cycles `[0, 1)` once per call. The gear shows the resulting numbers in time order, keeping query order for ties. Only those numbers repeat; evaluate again to refresh them. The clock accepts 1–256 values of 1–1,000,000 cycles each. Empty, invalid or oversized results and evaluations that time out after one second leave the previous setting in place. Start Clock enables `OverloadedStrings` for quoted patterns in GHCi; no `BootTidal.hs` edit is needed.

Both length formats define a fixed **span in cycles**, starting at cycle zero:

- **Duration** (`05:00`): the clock converts seconds × BPM ÷ (60 × beats per cycle) once, using the sample when you apply a changed length or the first online sample if saved offline. Fractional cycles count. At 128 BPM and four beats per cycle, five minutes ends at cycle 160, even if you attach at cycle 70.
- **Cycles** (`200`): enter the span directly as a positive whole number. Either length must resolve to more than zero and at most 1,000,000,000 cycles.

Hover over **Position (time)** to see the saved setting. Changing BPM or meter moves neither the boundaries nor the section marks. A new session or an acknowledged **Reset cycle** converts a saved duration again at the new rate. Saving the same length or changing only section size or end behavior keeps the existing span.

**At set end** controls what the dashboard shows as Tidal keeps playing:

- **Passes** (default): the pass number beside the gear advances at each boundary. Musical time, the progress bar, the countdown, Bar and Section start over. With a 160-cycle span, cycle 160 starts pass 2 and cycle 320 starts pass 3. Seeking backward also updates the pass. The clock never loops or resets the stream at a boundary.
- **Overtime**: the bar stays full after the first span and the status bar counts up from the end. Seek back inside the set to restore the countdown.

**Position (time)** shows current / total musical time at the current BPM and meter. **Position (cycle)** shows the absolute Tidal cycle / span, so it can read `168 / 160` eight cycles into pass 2. The Pulsar setting `pulsar-tidal-clock.endBehavior` accepts `passes` or `overtime`.

Hover over the status-bar clock to see the separate **Elapsed** stopwatch. It starts at the first online sample and includes hidden time and same-session connection gaps. Seeks (even to zero), Hush, settings and tempo edits leave it running. A matching successful Reset acknowledgement restarts it. Stopping and starting the clock or attaching to a new session starts a new stopwatch.

For example, set `05:00` at 120 BPM and four beats per cycle. After two minutes, seek from cycle 60 to 30. Position returns to `01:00`, the status bar shows `04:00` left, the stopwatch stays at `02:00`, and both bar indicators move to 20% of the 150-cycle set.

**Hover anywhere on the bar** to preview a section and absolute Tidal cycle. Click to seek to the previewed position. With the bar focused, use the arrow keys to step between cycle marks or Home to seek to the start of the current pass. End and the rightmost pixel seek to the exact start of the next pass, even at a fractional cycle. In Overtime, Home and End select cycle zero and the original set endpoint.

The **white playhead and the edge of the bright fill** show the same musical position in both modes. They move together when you seek. Between samples, the clock estimates motion from Tidal’s tempo and meter for up to 600 ms from the sample timestamp, then holds. Cycle, Beat, Section, accessible slider values and commands use measured samples, so the numbers can briefly trail the line. A seek moves the line when Tidal reports the change.

Six repeating colors mark sections and thin lines divide cycles. The final section may be shorter. Dense bars omit dividers or use a neutral color. If the range changes while you click, check the preview and click again.

Settings never seek the stream. An invalid length disables set progress, Position editing and section navigation. The live transport controls remain available. If a duration saved offline exceeds the cycle limit on reconnect, change the length; tempo edits alone will not activate it. An invalid section size disables the chevrons and colored bands but leaves timing and bar seeking available. If saved settings change while you edit, review your draft and apply again.

## Edit values and control playback

**BPM**, **Beat** and **Position (cycle)** come from Tidal. The clock displays whole cycles and uses the stream’s meter for beats. The cycle can briefly be negative around a reset or before the starting beat. **Bar** counts cycles within the current section, starting at 1. With eight cycles per section, cycle 7 shows `8 / 8` and cycle 8 starts the next section at `1 / 8`. **Section** shows the current section and the total for the set, counting a partial final section. A 17-cycle set shows `3 / 3` at cycle 16. In overtime the current section keeps increasing while the total stays fixed.

Select **BPM** or either **Position** readout to edit its current value. Enter the value and choose **Apply**, or press Enter. Press Escape or Cancel to discard the edit. The bridge validates the request against the current stream and the display changes when Tidal reports the result. Live updates cannot overwrite an open edit. If its session or relevant timing context changes, review the updated context and explicitly apply again.

- **BPM** accepts a number from 20 to 999 and changes Tidal's live tempo.
- **Position (cycle)** accepts an absolute cycle from 0 to 1,000,000,000, including fractional cycles. Use it to seek in either mode.
- **Position (time)** accepts `MM:SS`. In Passes, `00:00` means the start of this pass and the time must be strictly less than the pass duration. For example, at 120 BPM and four beats per cycle, `01:01` seeks 30.5 cycles into this pass. Use End to reach the next boundary. In Overtime, time starts at cycle zero and can extend past the set length within the same cycle limits. If the pass, BPM or meter changes during editing or confirmation, review the new target and apply again.
- **Previous section** and **Next section**, the chevrons beside Section, seek to the beginning of the adjacent section. They stay within the current pass: Previous is disabled in section 1 and Next in the last section, even if it is short. In Overtime, Next cannot jump past or to the set endpoint, but Previous still steps back one section from overtime.
- **Reset cycle** requests cycle zero and restarts the elapsed timer once the dashboard receives the matching successful acknowledgement. Patterns continue on the new clock position. Ordinary seeks to cycle zero, including via the progress bar, leave the elapsed timer running. If Reset is rejected or its outcome is uncertain, the existing timer continues.
- **Hush** replaces active Tidal patterns with silence. Already scheduled events or sounding tails may continue. To resume musical patterns, evaluate them again. The existing TidalCycles hush command is still available for urgent use during a pending dashboard request.

**With Ableton Link**, the section chevrons and the progress bar in either mode seek without confirmation and can affect peers. When Link is enabled at startup, manual BPM and Position edits and **Reset cycle** require confirmation. The Link label reflects the startup configuration. The clock cannot detect later changes to Link enablement.

## Connection and recovery

The bridge takes observations from the selected GHCi stream every 250 ms. Requests and observations live in a private local IPC directory (`~/.tidal-pulsar-clock-ipc` by default). Only one active registration can accept transport commands. The dashboard reports when the clock is offline or conflicted, disables live controls, and never replays requests on reconnect. A stale heartbeat expires after three seconds.

Pulsar logs command progress, results (including Hush), warnings and recovery details in the Developer Tools console under `[Tidal Clock]`. A busy Tidal scheduler action slot or pattern registry rejects the corresponding dashboard command immediately; the bridge does not wait to dispatch it later. Inspect the active action before deliberately trying again. A seek may be delayed by Tidal's scheduler and Link quantum. If confirmation is lost or times out, the console reports an unknown outcome. Check Tidal's actual position and patterns before deliberately sending another command. An already queued Tidal action may still take effect.

If an active bridge stops updating, check the Tidal console, choose Stop Clock, and then Start Clock. If a duplicate clock is reported, use the Stop Clock menu in the window that started each unwanted clock, or close the corresponding Tidal session when appropriate. Start Clock once in the intended GHCi after the duplicate is resolved. A failed Tidal OSC-listener bind also prevents the bridge from accepting writes. Resolve the reported port conflict, reboot TidalCycles in the intended window, then choose Start Clock again. Don't delete files for a live session. Stale registrations whose process is gone are pruned on a subsequent Start Clock. If the private directory's ownership or permissions are wrong, correct them only after identifying the exact directory and confirming no live owner.

If Stop Clock reports a cleanup failure, check the Tidal console and identify the specific registration directory `p-PID-token` inside `~/.tidal-pulsar-clock-ipc`. The PID identifies the GHCi process, and the token is the 32-character hexadecimal launch identifier. Only after identifying that same GHCi session and safely repairing the unexpected data causing the cleanup failure, retry Stop from that session's console:

```haskell
tidalPulsarStop "token"
```

Replace `token` with the exact launch token from the registration name. Do not remove a live registration directory or run the retry in a different GHCi. If the process has exited, the stale registration is handled at the next Start Clock.

## Optional Timeline and transport service v1

Clock works alone. With a matching Tidal Timeline generated boot in the same window, boot normally, then choose **Start Clock**. Timeline follows the measured cycle and uses the Clock span when it fits 0.25–512 cycles. Edit length here, including through `setLength`. Passes and Overtime only affect Clock’s display; Timeline’s rows keep their own periods. Stop Clock to restore standalone Timeline. No automatic installation, startup or configuration writes on connection.

Pulsar provides `pulsar-tidal-clock` version `1.0.0`, scoped to one package activation. Consumers declare `^1.0.0` in `consumedServices`, return a disposable and use the provided object (`version: 1`). No running Clock is required to subscribe.

- `snapshot()` returns `null` while stopped, offline, conflicted, expired or detached; otherwise a frozen observation. `subscribe(fn)` immediately delivers the current value, then updates including withdrawals; call the returned `.dispose()` to unsubscribe. Duplicates are possible. Deactivation retires the API. Always read again before using a cached value.
- `session` is Clock’s PID plus random Start registration, `sequence` a nonnegative heartbeat index, `sampledAt` Unix milliseconds, `cycle` absolute fractional cycles, `bpm` beats/minute and `beatsPerCycle` the stream meter. `span` is the resolved fixed length in cycles or `null`. `link` reflects startup configuration. `ack` contains `id`, `status` (`none`, `accepted`, `applied`, `rejected`, `uncertain`) and `message`. These are observations, not playback guarantees. At 4 Hz, service validity ends at three seconds by sample age or monotonic deadline; future timestamps are unavailable. Notifications follow Clock’s update loop.
- `publisher` is nullable. State format 4 appends a same-PID Timeline session or `-` to format 3. Formats 1–3 give no proof. Only a generated boot advertising `TIDAL_STREAM_WITNESS=1` supplies the optional `tidalStreamWitnessV1` function: it checks the actual Start stream’s identity against the boot stream and reports the active publisher generation. Consumers must match their independently verified publisher and window child. Never match by PID alone. Keep tokens private. Same-user code is trusted.
- `request(basis, action, value?)` takes the **exact current snapshot object**. Use `bpm` (20–999), `seek` (absolute 0–10⁹), `reset` or `hush` (last two without a value). It uses Clock’s command path, rejects invalid/stale/busy requests, and allows at most one submission attempt per heartbeat. It returns a request ID for correlation with subsequent `ack` values, or `confirmation` for manual confirmation on the Clock panel when Link requires it. Confirmation can be cancelled; check the dashboard and console for the result. No promise of completion, automatic retry or replay. A changed publisher invalidates the linked basis through confirmation and final bridge read. Linked wire requests additionally carry the expected publisher for a last check before dispatch. An already dispatched action can still take effect after loss. Timeline only observes; it never calls `request`.

## Development

The clock uses the TidalCycles package's internal GHCi interface. The integration tests use macOS Pulsar 1.131.1 and tidalcycles 4.3.0 with Tidal 1.10.1.

With `tidalcycles` installed and Tidal available to GHCi, run these checks from the package directory.

```sh
node --test test/*.test.js
pulsar --test spec
pulsar --test test/dashboard-spec.js
```

The `spec` integration test boots a silent stream with no OSC targets or Link synchronization, uses a disposable IPC directory, and launches GHCi with `-ignore-dot-ghci`. It checks the default Passes behavior on a one-second span, switches to Overtime and checks both length formats, configurable section sizes, live tempo, Position and section seeks, Reset cycle and Hush acknowledgements, manual Start and Stop, and teardown when GHCi exits. The separate dashboard renderer fixture uses a simulated bridge to exercise timing, settings, controls, recovery and responsive layout. Both use the Pulsar spec runner's disposable configuration. Check live playback, SuperDirt sound tails and Link peer timing separately in your rehearsal setup.

### Measure renderer timing

Keep Pulsar in the foreground on a 60 Hz or faster display. This opt-in test attaches five seconds late to a silent Tidal pattern, then records two minutes in each mode. The analyzer checks alignment, stalls, jumps and drift against source timestamps. It writes `metrics.json` next to each trace and exits nonzero on a failed check.

```sh
out="$(mktemp -d)"
for target in 05:00 200; do
  run="$out/${target/:/-}"
  CLOCK_TIMING_OUT="$run" CLOCK_TIMING_TARGET="$target" CLOCK_TIMING_MS=120000 \
    pulsar --test test/timing-spec.js && node test/analyze-timing.js "$run/trace.json" || break
done
CLOCK_TIMING_OUT="$out/transitions" CLOCK_TIMING_SOURCE=simulated CLOCK_TIMING_TRANSITIONS=1 \
  pulsar --test test/timing-spec.js
```

The simulated run checks transitions such as seeks, Reset, meter changes and reconnects directly in Pulsar. To refresh the dashboard image, run `TIDAL_CLOCK_UI_EVIDENCE="$out/ui" pulsar --test test/dashboard-spec.js` and inspect `dashboard-1200.png`.

### Rehearse a local checkout on macOS

From the checkout directory, launch a separate Pulsar profile with the installed TidalCycles package and this checkout linked into it. The temporary profile and private IPC directory keep the installed clock and its settings separate.

```sh
(
  profile="$(mktemp -d)" &&
    mkdir "$profile/packages" &&
    ln -s "$PWD" "$profile/packages/pulsar-tidal-clock" &&
    ln -s "$HOME/.pulsar/packages/tidalcycles" "$profile/packages/tidalcycles" &&
    ATOM_HOME="$profile" TIDAL_PULSAR_CLOCK_DIR="$profile/ipc" \
      /Applications/Pulsar.app/Contents/MacOS/Pulsar --user-data-dir="$profile/data" --new-window
)
```

This recipe assumes Pulsar is installed in Applications and TidalCycles in the default package directory. If needed, set the GHCi and boot file paths in the temporary profile. Use the silent test boot file `spec/BootTidal.hs` for a first rehearsal.

1. Boot the silent rehearsal stream and wait five seconds before starting the clock. Position should reflect the running stream while Elapsed starts at zero. Check that the white line and bright edge move together.
2. With four beats per cycle, set 120 BPM, choose `05:00`, then use **Reset cycle**. Around two minutes in, enter `01:00` in Position (time). Check for cycle 30, about four minutes remaining, two minutes elapsed and 20% fill. Allow for the stream advancing during acknowledgement.
3. Try a Position (cycle) edit, timeline click and both section arrows. Change BPM and check that the time estimates change but the colored grid stays fixed. Hide and reopen the dashboard. Seek to `00:00` and verify Elapsed keeps running.
4. Enter `17` cycles with eight cycles per section. Seek to cycle 16 and check the short final section and disabled Next in section 3. At cycle 17, check that pass 2 starts in section 1. Switch **At set end** to **Overtime** and check that the bar fills. Seek back inside the set. Check Hush separately and verify only an acknowledged Reset restarts Elapsed. Stop the clock, then quit the rehearsal stream and Pulsar window.

For audible rehearsal, use your performance boot configuration in an isolated audio environment. Listen through the target and into overtime. Note audible skips and visual stalls separately, with their times. Silent tests cannot establish audio continuity, device latency or peer sync. Test Link only with the other players’ agreement.
