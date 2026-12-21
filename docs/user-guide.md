# Clock user guide

[Install and first run](../README.md) · [Troubleshooting](troubleshooting.md)

## Start and stop

1. Boot TidalCycles normally in Pulsar so that your performance stream `tidal` exists.
2. Choose **Packages → Tidal Clock → Start Clock**. This loads the local clock bridge into the existing GHCi process. It sends no musical patterns and does not boot TidalCycles or enable Link.
3. Click the Tidal status-bar item or choose **Toggle Dashboard** to show the initially hidden panel. **Close** hides it again without stopping Clock.
4. Starting twice leaves one clock running. Choose **Stop Clock** to stop the bridge belonging to that Start Clock invocation and remove its dashboard. The Tidal stream keeps running.

Choose **Packages → Tidal Clock → Enable Auto-Start** once to start the clock whenever TidalCycles boots or reboots. If GHCi is already running, the clock starts immediately. Pulsar saves this setting for all windows in the profile. It defaults to off and leaves `BootTidal.hs` unchanged.

**Stop Clock** stops the clock for this session. **Disable Auto-Start** disables future automatic starts and leaves the current clock running. The old clock closes when its GHCi exits. If upgrading from a version that used a `:script …/clock.tidal` startup line, remove that line before booting.

## Set length and progress

Click the gear beside **Position (cycle)** to edit **Set length**, **Cycles per section** and **At set end**. Choose **Apply settings** to save them in Pulsar. The defaults are `05:00` (five minutes), eight cycles per section and **Passes**. Section size accepts whole numbers from 1 to 1,000,000.

After **Start Clock**, you can also evaluate these commands in a `.tidal` file:

```haskell
setLength "05:00"  -- five minutes at the current tempo
setLength 320      -- 320 cycles

setCyclesPerSection 8             -- every section lasts eight cycles
setCyclesPerSection "8 16 8 32"   -- repeat these four sizes
```

Use a whole number for cycles or quote a duration such as `"05:00"`. Quoted cycle counts like `setLength "200"` also work. The clock saves length and section edits independently in Pulsar on its next update. You can edit either again from the gear or your file. If you just changed `setcps`, wait for the new BPM to appear before setting a duration.

In **Cycles per section**, enter `8` or a space-separated list like `8 16 8 32` without quotes. Choose **Apply settings**. The colored bands show how long each section lasts.

![Pulsar clock settings with 8 16 8 32 in Cycles per section and four proportional bands across a 64-cycle set.](variable-sections.png)

*In this simulated set, sections start at cycles 0, 8, 24 and 32. At cycle 20, the clock shows section 2, bar `13 / 16`.*

The list repeats after 64 cycles. **Passes** restarts the list at each pass boundary, even after a partial section. **Overtime** continues the list beyond the set. Changing the list never seeks or restarts playback.

Use full Tidal expressions only in your `.tidal` file. `setCyclesPerSection` takes a `Pattern Int` and queries cycles `[0, 1)` once per call. The gear shows the resulting numbers in time order, keeping query order for ties. Only those numbers repeat; evaluate again to refresh them. The clock accepts 1–256 values of 1–1,000,000 cycles each. Empty, invalid or oversized results and evaluations that time out after one second leave the previous setting in place. Start Clock enables `OverloadedStrings` for quoted patterns in GHCi; no `BootTidal.hs` edit is needed.

Both length formats define a fixed **span in cycles**, starting at cycle zero:

- **Duration** (`05:00`): the clock converts seconds × BPM ÷ (60 × beats per cycle) once, using the sample when you apply a changed length or the first online sample if saved offline. Fractional cycles count. At 128 BPM and four beats per cycle, five minutes ends at cycle 160, even if you attach at cycle 70.
- **Cycles** (`200`): enter the span directly as a positive whole number. Either length must resolve to more than zero and at most 1,000,000,000 cycles.

Hover over **Position (time)** to see the saved setting. Changing BPM or meter leaves the cycle boundaries and section marks in place. Once the new rate appears, run `setLength "05:00"` again to recalculate five minutes at that rate, even if the saved duration is already five minutes. A new session or an acknowledged **Reset cycle** also recalculates a saved duration. Applying dashboard settings with the same length keeps the existing span.

**At set end** controls what the dashboard shows as Tidal keeps playing:

- **Passes** (default): the pass number beside the gear advances at each boundary. Musical time, the progress bar, the countdown, Bar and Section start over. With a 160-cycle span, cycle 160 starts pass 2 and cycle 320 starts pass 3. Seeking backward also updates the pass. The clock never loops or resets the stream at a boundary.
- **Overtime**: the bar stays full after the first span and the status bar counts up from the end. Seek back inside the set to restore the countdown.

**Position (time)** shows current / total musical time at the current BPM and meter. **Position (cycle)** shows the absolute Tidal cycle / span, so it can read `168 / 160` eight cycles into pass 2. The Pulsar setting `pulsar-tidal-clock.endBehavior` accepts `passes` or `overtime`.

Hover over the status-bar clock to see the separate **Elapsed** stopwatch. It starts at the first online sample and includes hidden time and same-session connection gaps. Seeks (even to zero), Hush, settings and tempo edits leave it running. A matching successful Reset acknowledgement restarts it. Stopping and starting the clock or attaching to a new session starts a new stopwatch.

For example, set `05:00` at 120 BPM and four beats per cycle. After two minutes, seek from cycle 60 to 30. Position returns to `01:00`, the status bar shows `04:00` left, the stopwatch stays at `02:00`, and both bar indicators move to 20% of the 150-cycle set.

**With Ableton Link**, the section chevrons and the progress bar in either mode seek without confirmation and can affect peers. When Link is on, manual BPM and Position edits and **Reset cycle** require confirmation. Click **Link off** or **Link on** to switch the existing stream, or choose Enable, Disable or Toggle Ableton Link from the Tidal Clock package menu. The state reflects live readback, including direct changes from Tidal; it does not change boot settings, restart the interpreter or reset the score. While Link state is unavailable, live tempo, position, reset and Link controls are disabled; Hush remains available if the Clock is connected. Peer timing must be checked separately.

**Hover anywhere on the bar** to preview a section and absolute Tidal cycle. Click to seek to the previewed position. With the bar focused, use the arrow keys to step between cycle marks or Home to seek to the start of the current pass. End and the rightmost pixel seek to the exact start of the next pass, even at a fractional cycle. In Overtime, Home and End select cycle zero and the original set endpoint.

The **white playhead and the edge of the bright fill** show the same musical position in both modes. They move together when you seek. Between samples, the clock estimates motion from Tidal’s tempo and meter for up to 600 ms from the sample timestamp, then holds. Cycle, Beat, Section, accessible slider values and commands use measured samples, so the numbers can briefly trail the line. A seek moves the line when Tidal reports the change.

Six repeating colors mark sections and thin lines divide cycles. The final section may be shorter. Dense bars omit dividers or use a neutral color. If the range changes while you click, check the preview and click again.

Settings never seek the stream. An invalid length disables set progress, bar seeking, Position (time) editing and section navigation. You can still edit BPM and Position (cycle) when online. If a duration saved offline exceeds the cycle limit on reconnect, change the length; tempo edits alone will not activate it. An invalid section size disables the chevrons and colored bands but leaves timing and bar seeking available. If saved settings change while you edit, review your draft and apply again.

## Edit values and control playback

**BPM**, **Beat** and **Position (cycle)** come from Tidal. The clock displays whole cycles and uses the stream’s meter for beats. The cycle can briefly be negative around a reset or before the starting beat. **Bar** counts cycles within the current section, starting at 1. With eight cycles per section, cycle 7 shows `8 / 8` and cycle 8 starts the next section at `1 / 8`. **Section** shows the current section and the total for the set, counting a partial final section. A 17-cycle set shows `3 / 3` at cycle 16. In overtime the current section keeps increasing while the total stays fixed.

Select **BPM** or either **Position** readout to edit its current value. Enter the value and choose **Apply**, or press Enter. Press Escape or Cancel to discard the edit. The bridge validates the request against the current stream and the display changes when Tidal reports the result. Live updates cannot overwrite an open edit. If its session or relevant timing context changes, review the updated context and explicitly apply again.

- **BPM** accepts a number from 20 to 999 and changes Tidal's live tempo.
- **Position (cycle)** accepts an absolute cycle from 0 to 1,000,000,000, including fractional cycles. Use it to seek in either mode.
- **Position (time)** accepts `MM:SS`. In Passes, `00:00` means the start of this pass and the time must be strictly less than the pass duration. For example, at 120 BPM and four beats per cycle, `01:01` seeks 30.5 cycles into this pass. Use End to reach the next boundary. In Overtime, time starts at cycle zero and can extend past the set length within the same cycle limits. If the pass, BPM or meter changes during editing or confirmation, review the new target and apply again.
- **Previous section** and **Next section**, the chevrons beside Section, seek to the beginning of the adjacent section. They stay within the current pass: Previous is disabled in section 1 and Next in the last section, even if it is short. In Overtime, Next cannot jump past or to the set endpoint, but Previous still steps back one section from overtime.
- **Reset cycle** requests cycle zero and restarts the elapsed timer once the dashboard receives the matching successful acknowledgement. Patterns continue on the new clock position. Ordinary seeks to cycle zero, including via the progress bar, leave the elapsed timer running. If Reset is rejected or its outcome is uncertain, the existing timer continues.
- **Hush** replaces active Tidal patterns with silence. Already scheduled events or sounding tails may continue. To resume musical patterns, evaluate them again. The existing TidalCycles hush command is still available for urgent use during a pending dashboard request.

## Optional Timeline

Clock works alone. With a matching generated boot from [Tidal Timeline](https://github.com/kasparsj/pulsar-tidal-timeline) in the same window, boot normally, then choose **Start Clock**. Timeline follows the measured cycle and uses the Clock span when it fits 0.25–512 cycles. Edit length here, including through `setLength`. Passes and Overtime only affect Clock’s display; Timeline’s rows keep their own periods. Stop Clock to restore standalone Timeline. No automatic installation, startup or configuration writes on connection.

[Transport service for package authors](transport-service.md)
