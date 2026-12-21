# Pulsar Tidal Clock

Track tempo, cycle, beat, section and performance time above the editor in [Pulsar](https://pulsar-edit.dev/). The dashboard reads your active [TidalCycles](https://tidalcycles.org/) GHCi stream and lets you change tempo or jump to another part of your set.

![Pulsar clock at bar 7 of 8 in section 9 of 20, cycle 70 of 160. The white playhead marks the end of the bright fill. Position is 02:12 of 05:00.](docs/dashboard.png)

*Captured in Pulsar with a simulated clock at 128 BPM and eight cycles per section.*

## Install and start

You’ll need a working **tidalcycles** package in Pulsar with the default GHCi interpreter and a stream named `tidal`. The standalone tidal-listener interpreter is unsupported.

Install the development version from a terminal with Pulsar’s package manager on your PATH.

```sh
ppm install kasparsj/pulsar-tidal-clock -b main
```

1. Restart Pulsar. Open a `.tidal` file and boot as usual with **Packages → TidalCycles → Boot TidalCycles**. Wait for your stream to be ready.
2. Choose **Packages → Tidal Clock → Start Clock**. Clock attaches to the running stream. The dashboard starts hidden.
3. Click **Tidal** in the status bar or choose **Packages → Tidal Clock → Toggle Dashboard**. Check that you see your BPM and that **Position (cycle)** advances.

**Close** hides the dashboard. **Stop Clock** removes it and stops Clock while Tidal keeps playing. For automatic starts on boot and reboot, choose **Enable Auto-Start** in the same Tidal Clock menu. It’s off by default. **Disable Auto-Start** affects future boots.

For a fixed version, [download RC3 and verify its checksum](docs/testing.md). RC3 lets you switch Ableton Link while the score keeps playing. When upgrading, stop Clock and start a fresh interpreter once.

## Plan your set

Click the gear beside **Position (cycle)**. The defaults are five minutes (`05:00`), eight cycles per section and **Passes**. To match the simulation below, enter `64` in **Set length** and `8 16 8 32` in **Cycles per section**, then choose **Apply settings**. Changing settings leaves playback where it is.

![Four sections of 8, 16, 8 and 32 cycles. At cycle 20 the dashboard shows bar 13 of section 2.](docs/variable-sections.png)

After starting Clock, you can also evaluate one line at a time in your `.tidal` file. Place the cursor on a line and choose **Packages → TidalCycles → Eval**. Each pair shows alternatives.

```haskell
setLength "05:00"               -- five minutes at the current tempo
setLength 320                   -- 320 cycles

setCyclesPerSection 8           -- eight cycles per section
setCyclesPerSection "8 16 8 32" -- repeat these section sizes
```

Lengths count from cycle zero. A duration fixes the number of cycles at the current tempo and meter. After a tempo change, wait for the new BPM and run `setLength "05:00"` again to get five minutes at that tempo.

Under **At set end**, **Passes** restarts the display and section list each pass. **Overtime** keeps the bar full and counts up past the end. Tidal keeps playing in both modes.

## Control playback

**Playing with Ableton Link?** The dashboard’s Link button shows the live state and switches the existing Tidal stream without rebooting or editing boot configuration. Agree with peers before enabling Link or changing tempo or position. Clicking the progress bar, using its arrow keys or clicking the section arrows sends a seek **without confirmation** and can affect everyone.

- Hover over the bar to preview a cycle. Click to jump there or use the section arrows to jump to adjacent section starts.
- Select **BPM** or either **Position** value, edit it and press Enter to apply or Escape to cancel.
- **Reset cycle** returns to zero and restarts the elapsed stopwatch on success. **Hush** silences patterns. Tails may continue. Evaluate your patterns again to resume.

## If the clock stalls

Check the Tidal console for boot errors. Once `tidal` is running, choose **Stop Clock**, then **Start Clock** and reopen the dashboard. If a command timed out, check the stream before retrying. [Troubleshooting](docs/troubleshooting.md) covers duplicates and connection errors.

[User guide](docs/user-guide.md) · [Optional Timeline integration](docs/user-guide.md#optional-timeline) · [RC rehearsal](docs/testing.md) · [Transport service](docs/transport-service.md) · [Changes](CHANGELOG.md) · [GPL-3.0-only](LICENSE) · [Notices](NOTICE.md)
