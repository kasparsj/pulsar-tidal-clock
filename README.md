# Pulsar Tidal Clock

Track tempo, cycle, beat and set position above the editor in [Pulsar](https://pulsar-edit.dev/). The dashboard reads your active [TidalCycles](https://tidalcycles.org/) GHCi stream and lets you change tempo or jump to another part of your set.

![Pulsar Tidal Clock showing movement 4 of 6, section 4 of 10 and a color-coded progress bar](docs/dashboard.png)

*Dashboard preview with a simulated stream at 128 BPM. The white line marks the current position. Dimmer colors show what’s ahead.*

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

## Navigate the set

- **Movement and Section arrows** jump to the start of the previous or next movement or section. Movement arrows stay within the current pass. Section arrows stay within the current movement. Each pair disappears at 1/1, and each arrow is disabled at its end of the range.
- **Click the progress bar** to jump to a cycle in the current pass. With the bar focused, use the arrow keys to move one cycle or Home and End to jump to the first or last cycle.

| Arrangement | Colors | Dividers | Hover label |
| --- | --- | --- | --- |
| Multiple movements | Movements | Sections | Section within the movement |
| One movement | Sections | Bars | Bar within the section |

**With Ableton Link**, the arrows and progress bar seek without confirmation and can affect peers. When Link is enabled at startup, manual tempo edits, position edits and **Reset cycle** require confirmation. The Link label reflects the startup configuration. The clock cannot detect later changes to Link enablement.

## Edit values and control playback

**BPM**, **Cycle** and **Beat** come from Tidal. The clock displays whole cycles and uses the stream’s meter for beats. The cycle can briefly be negative around a reset or before the starting beat. The arrangement begins at zero.

Select BPM, Cycle, Movement, Section, Bar in section or Set position to edit. Enter the value and choose **Apply**, or press Enter. Press Escape or Cancel to discard the edit. The bridge validates the request against the current stream and the display changes when Tidal reports the result. Live updates cannot overwrite an open edit. If its session, timing or arrangement context changes, review the updated context and explicitly apply again.

- **BPM** accepts a number from 20 to 999, and changes Tidal's live tempo.
- **Cycle** accepts an absolute cycle from 0 to 1,000,000,000, including fractional cycles.
- **Movement, Section, Bar in section** use one-based indices. An edit preserves the current pass and the other position indices captured when the edit opened. The editor displays those retained indices.
- **Set position** accepts `MM:SS` within the current arrangement pass using sampled BPM and beats per cycle. The server receives the corresponding absolute cycle, including fractions. Time represents musical position at the current tempo.
- **Reset cycle** requests cycle zero. Patterns continue on the new clock position.
- **Hush** replaces active Tidal patterns with silence. It does not reset the clock, and already scheduled events or sounding tails may continue. To resume musical patterns, evaluate them again. The existing TidalCycles hush command is still available for urgent use during a pending dashboard request.

## Arrangement settings

Click the gear under the pass number beside **Remaining** to edit cycles per section, sections per movement and movements. Apply saves them through Pulsar's package settings, including while the clock is offline. Each must be a positive whole number up to 1,000,000; the total arrangement may contain at most 1,000,000,000 cycles. These settings change only the arrangement model and never seek or change tempo automatically. If saved settings produce an invalid arrangement, the live BPM, cycle and beat remain visible, and BPM, cycle, Reset and Hush controls remain usable. Correct the arrangement settings to restore derived position fields and navigation.

The default arrangement has 16 cycles per section, 10 sections per movement and 6 movements. At 128 BPM and 4 beats per cycle, a cycle takes 1.875 seconds, a section takes 30 seconds, a movement takes 5 minutes, and 960 cycles make one 30-minute pass. Actual time uses your current Tidal tempo and meter. After a pass boundary, arrangement values wrap and the pass number increments while the absolute cycle continues.

## Connection and recovery

The bridge takes observations from the selected GHCi stream every 250 ms. Requests and observations live in a private local IPC directory (`~/.tidal-pulsar-clock-ipc` by default). Only one active registration can accept transport commands. The dashboard reports when the clock is offline or conflicted, disables live controls, and never replays requests on reconnect. A stale heartbeat expires after three seconds.

Pulsar logs successful tempo and position changes in the Developer Tools console under `[Tidal Clock]`. Pending requests and warnings appear on the dashboard. A busy Tidal scheduler action slot or pattern registry rejects the corresponding dashboard command immediately; the bridge does not wait to dispatch it later. Inspect the active action before deliberately trying again. A seek may be delayed by Tidal's scheduler and Link quantum. If confirmation is lost or times out, the dashboard reports an unknown outcome. Check Tidal's actual position and patterns before deliberately sending another command. An already queued Tidal action may still take effect.

If an active bridge stops updating, check the Tidal console, choose Stop Clock, and then Start Clock. If a duplicate clock is reported, use the Stop Clock menu in the window that started each unwanted clock, or close the corresponding Tidal session when appropriate. Start Clock once in the intended GHCi after the duplicate is resolved. A failed Tidal OSC-listener bind also prevents the bridge from accepting writes. Resolve the reported port conflict, reboot TidalCycles in the intended window, then choose Start Clock again. Don't delete files for a live session. Stale registrations whose process is gone are pruned on a subsequent Start Clock. If the private directory's ownership or permissions are wrong, correct them only after identifying the exact directory and confirming no live owner.

If Stop Clock reports a cleanup failure, check the Tidal console and identify the specific registration directory `p-PID-token` inside `~/.tidal-pulsar-clock-ipc`. The PID identifies the GHCi process, and the token is the 32-character hexadecimal launch identifier. Only after identifying that same GHCi session and safely repairing the unexpected data causing the cleanup failure, retry Stop from that session's console:

```haskell
tidalPulsarStop "token"
```

Replace `token` with the exact launch token from the registration name. Do not remove a live registration directory or run the retry in a different GHCi. If the process has exited, the stale registration is handled at the next Start Clock.

## Development

The clock uses the TidalCycles package's internal GHCi interface. The integration tests use macOS Pulsar 1.131.1 and tidalcycles 4.3.0 with Tidal 1.10.1.

With `tidalcycles` installed beside this package and Tidal available to GHCi, run the integration test from the package directory:

```sh
pulsar --test spec
node --test test/*.test.js
pulsar --test test/dashboard-spec.js
```

The `spec` integration test boots a silent stream with no OSC targets or Link synchronization, uses a disposable IPC directory, and launches GHCi with `-ignore-dot-ghci`. It checks live tempo and seek commands, manual Start and Stop, selected-session identity, and teardown when GHCi exits. The separate dashboard renderer fixture uses a simulated bridge. Both use the Pulsar spec runner's disposable configuration. Check live playback, SuperDirt sound tails and Link peer timing separately in your rehearsal setup.
