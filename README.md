# Pulsar Tidal Clock

Track tempo, cycle, beat, section and performance time above the editor in [Pulsar](https://pulsar-edit.dev/). The dashboard reads your active [TidalCycles](https://tidalcycles.org/) GHCi stream and lets you change tempo or jump to another part of your set.

![Pulsar clock at cycle 70 in section 9. The white playhead marks the end of the bright fill. Hover previews cycle 64, with 02:12 elapsed and 02:48 remaining.](docs/dashboard.png)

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

Click the gear beside **Remaining** and enter a set length and **Cycles per section**. Choose **Apply settings** to save them in Pulsar. The defaults are `05:00` (five minutes) and eight cycles per section. Section size accepts whole numbers from 1 to 1,000,000.

| Enter | Meaning | Progress bar |
| --- | --- | --- |
| `05:00` | Positive duration in minutes and seconds (MM:SS) | Seek by cycle while elapsed time keeps running |
| `200` | Positive whole number of cycles (up to 1,000,000,000) | Seek to an absolute cycle |

**Time mode** measures elapsed time from the first online clock sample, even when you attach to a stream already playing. Tempo changes, musical seeks, Hush and dashboard visibility do not interrupt the timer. If the same bridge session reconnects, elapsed time includes the connection gap. Stopping and starting the clock or connecting to a new session starts a new timer.

**Cycle mode** measures the absolute Tidal cycle from zero. Elapsed and remaining seconds are estimates based on the current BPM and beats per cycle. For example, 200 cycles at 128 BPM and four beats per cycle take an estimated 6:15. Changing tempo updates the estimates while preserving the target cycle.

**Hover anywhere on the bar** to preview the section and absolute cycle. Click to seek to that cycle in either mode. With the bar focused, use the arrow keys to step one cycle, Home to seek to zero or End to seek to the last whole cycle on the bar.

The **white playhead and the edge of the bright fill** show the same musical position in both modes. They move together when you seek. Between samples, the clock estimates motion from Tidal’s tempo and meter for up to 600 ms from the sample timestamp, then holds. Cycle, Beat, Section, accessible slider values and commands use measured samples, so the numbers can briefly trail the line. A seek moves the line when Tidal reports the change.

The bar starts at zero. In cycle mode it ends at the target, including any partial final section. In time mode the clock adds one full set’s worth of cycles to the position at attachment (or zero if negative). For example, `05:00` at 128 BPM and four beats per cycle adds 160 cycles. Attach at cycle 70 and the bar ends at 230. The range stays fixed through seeks, tempo and meter changes, and same-session reconnects. Changing length or mode sets a new range at the current position. An acknowledged Reset recalculates it from zero. The limit is 1,000,000,000 cycles.

Six repeating colors mark sections and thin lines divide cycles. Large starting positions compress the grid. Dense bars omit dividers or use a neutral color. If the range changes while you click, click again after checking the preview.

**Beyond bar** means the measured cycle has passed the right edge. The line and fill stay there until you return to range. You can still edit Cycle or use Next in time mode to go farther. **Overtime** means you passed the set target. In time mode you can reach the edge early after a forward seek, or enter overtime mid-bar after a backward seek. Read Remaining or Overtime for the time budget. Neither limit stops playback.

You can change the target, section size or mode during a set. Settings changes preserve both the current musical position and the original timer, so returning to time mode restores elapsed time since the original start or last acknowledged reset. Settings can also be saved while the clock is offline. An invalid saved length disables set progress and section navigation while retaining available live BPM, Cycle, Beat, Reset cycle and Hush controls. An invalid section size disables section navigation and colored bands, leaving set timing and bar seeking available. Correct the relevant setting to restore the missing display or controls. If saved settings change while you are editing, review your draft and apply again.

## Edit values and control playback

**BPM**, **Cycle** and **Beat** come from Tidal. The clock displays whole cycles and uses the stream’s meter for beats. The cycle can briefly be negative around a reset or before the starting beat. **Section** shows the current section based on the absolute cycle, starting with section 1 at cycle zero. With the default size, cycles 0–7 belong to section 1 and cycles 8–15 to section 2. Section numbers continue into overtime.

Select **BPM** or **Cycle** to edit. Enter the value and choose **Apply**, or press Enter. Press Escape or Cancel to discard the edit. The bridge validates the request against the current stream and the display changes when Tidal reports the result. Live updates cannot overwrite an open edit. If its session or relevant timing context changes, review the updated context and explicitly apply again.

- **BPM** accepts a number from 20 to 999 and changes Tidal's live tempo.
- **Cycle** accepts an absolute cycle from 0 to 1,000,000,000, including fractional cycles. Use it to seek in either mode.
- **Previous section** and **Next section**, the chevrons beside Section, seek to the beginning of the adjacent section in either mode. Previous is disabled in section 1. In cycle mode, Next is disabled when the adjacent section would start at or beyond the set target. In overtime, Previous still steps back one section. Time mode allows Next within the absolute transport limit, and section seeks leave the elapsed timer running.
- **Reset cycle** requests cycle zero and restarts the elapsed timer once the dashboard receives the matching successful acknowledgement. Patterns continue on the new clock position. Ordinary seeks to cycle zero, including via the progress bar, leave the elapsed timer running. If Reset is rejected or its outcome is uncertain, the existing timer continues.
- **Hush** replaces active Tidal patterns with silence. Already scheduled events or sounding tails may continue. To resume musical patterns, evaluate them again. The existing TidalCycles hush command is still available for urgent use during a pending dashboard request.

**With Ableton Link**, the section chevrons and the progress bar in either mode seek without confirmation and can affect peers. When Link is enabled at startup, manual BPM and Cycle edits and **Reset cycle** require confirmation. The Link label reflects the startup configuration. The clock cannot detect later changes to Link enablement.

## Connection and recovery

The bridge takes observations from the selected GHCi stream every 250 ms. Requests and observations live in a private local IPC directory (`~/.tidal-pulsar-clock-ipc` by default). Only one active registration can accept transport commands. The dashboard reports when the clock is offline or conflicted, disables live controls, and never replays requests on reconnect. A stale heartbeat expires after three seconds.

Pulsar logs command progress, results (including Hush), warnings and recovery details in the Developer Tools console under `[Tidal Clock]`. A busy Tidal scheduler action slot or pattern registry rejects the corresponding dashboard command immediately; the bridge does not wait to dispatch it later. Inspect the active action before deliberately trying again. A seek may be delayed by Tidal's scheduler and Link quantum. If confirmation is lost or times out, the console reports an unknown outcome. Check Tidal's actual position and patterns before deliberately sending another command. An already queued Tidal action may still take effect.

If an active bridge stops updating, check the Tidal console, choose Stop Clock, and then Start Clock. If a duplicate clock is reported, use the Stop Clock menu in the window that started each unwanted clock, or close the corresponding Tidal session when appropriate. Start Clock once in the intended GHCi after the duplicate is resolved. A failed Tidal OSC-listener bind also prevents the bridge from accepting writes. Resolve the reported port conflict, reboot TidalCycles in the intended window, then choose Start Clock again. Don't delete files for a live session. Stale registrations whose process is gone are pruned on a subsequent Start Clock. If the private directory's ownership or permissions are wrong, correct them only after identifying the exact directory and confirming no live owner.

If Stop Clock reports a cleanup failure, check the Tidal console and identify the specific registration directory `p-PID-token` inside `~/.tidal-pulsar-clock-ipc`. The PID identifies the GHCi process, and the token is the 32-character hexadecimal launch identifier. Only after identifying that same GHCi session and safely repairing the unexpected data causing the cleanup failure, retry Stop from that session's console:

```haskell
tidalPulsarStop "token"
```

Replace `token` with the exact launch token from the registration name. Do not remove a live registration directory or run the retry in a different GHCi. If the process has exited, the stale registration is handled at the next Start Clock.

## Development

The clock uses the TidalCycles package's internal GHCi interface. The integration tests use macOS Pulsar 1.131.1 and tidalcycles 4.3.0 with Tidal 1.10.1.

With `tidalcycles` installed and Tidal available to GHCi, run these checks from the package directory.

```sh
node --test test/*.test.js
pulsar --test spec
pulsar --test test/dashboard-spec.js
```

The `spec` integration test boots a silent stream with no OSC targets or Link synchronization, uses a disposable IPC directory, and launches GHCi with `-ignore-dot-ghci`. It checks both set length modes, configurable section sizes, live tempo and section seeks, Reset cycle and Hush acknowledgements, manual Start and Stop, and teardown when GHCi exits. The separate dashboard renderer fixture uses a simulated bridge to exercise timing, settings, controls, recovery and responsive layout. Both use the Pulsar spec runner's disposable configuration. Check live playback, SuperDirt sound tails and Link peer timing separately in your rehearsal setup.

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

The simulated run checks transitions such as seeks, Reset, meter changes and reconnects directly in Pulsar. To refresh the dashboard image, run `TIDAL_CLOCK_UI_EVIDENCE="$out/ui" pulsar --test test/dashboard-spec.js` and inspect `hover-1200.png`.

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

1. Boot the rehearsal stream, play one familiar pattern and wait five seconds before starting the clock. With `05:00` and eight cycles per section, watch the white line and bright edge move together past fixed section marks. Hover on either side and click to check the previewed cycle. Try both section chevrons, edit BPM and reopen the dashboard. The range should stay fixed and elapsed time should keep increasing.
2. Apply a short time target and allow it to run into overtime. Switch to a cycle target of 17 and keep eight cycles per section. Check the shorter final section, change BPM, and seek with the bar and section chevrons. The colors should stay fixed while the time estimates change. Previous should be disabled in section 1 and Next in section 3. Let playback continue past the target, then change the section size and confirm that the musical position stays the same.
3. Switch back to time mode. Check that the original elapsed timer has been retained, then use **Reset cycle** and confirm it returns to zero after acknowledgement. Check Hush separately.
4. Stop the clock, then quit the rehearsal Tidal stream and Pulsar window.

For audible rehearsal, use your performance boot configuration in an isolated audio environment. Listen through the target and into overtime. Note audible skips and visual stalls separately, with their times. Silent tests cannot establish audio continuity, device latency or peer sync. Test Link only with the other players’ agreement.
