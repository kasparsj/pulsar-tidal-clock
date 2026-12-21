# Development

[Musician quick start](README.md) · [Isolated RC rehearsal and cleanup](docs/testing.md) · [Transport service v1](docs/transport-service.md)

The clock uses the TidalCycles package's internal GHCi interface. The integration tests use macOS Pulsar 1.131.1 and tidalcycles 4.3.0 with Tidal 1.10.1.

With `tidalcycles` installed and Tidal available to GHCi, run these checks from the package directory.

```sh
node --test test/*.test.js
fixture="$(mktemp -d "${TMPDIR:-/tmp}/tidal-clock-integration-XXXXXXXX")"
TIDAL_CLOCK_INTEGRATION_FIXTURE="$fixture" TIDAL_PULSAR_CLOCK_DIR="$fixture/ipc" pulsar --test spec
pulsar --test test/dashboard-spec.js
```

The `spec` integration test boots a silent stream with no OSC targets and GHCi network access denied (macOS sandbox-exec), uses a disposable IPC directory, and launches GHCi with `-ignore-dot-ghci`. It checks the default Passes behavior on a one-second span, switches to Overtime and checks both length formats, configurable section sizes, live Link switching and readback after direct Tidal changes, live tempo, Position and section seeks, Reset cycle and Hush acknowledgements, manual Start and Stop, and teardown when GHCi exits. It also checks Auto-Start on boot and reboot, Stop for the current session and Disable Auto-Start for future boots. The dashboard renderer fixture uses a simulated bridge to exercise timing, settings, recalculation on repeated duration commands, controls, recovery and responsive layout. Both use the Pulsar spec runner's disposable configuration. Check live playback, SuperDirt sound tails and Link peer timing separately in your rehearsal setup.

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
