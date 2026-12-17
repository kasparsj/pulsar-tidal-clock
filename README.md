# Pulsar Tidal Clock

Follow your [TidalCycles](https://tidalcycles.org/) set from the [Pulsar](https://pulsar-edit.dev/) status bar. The clock shows your current cycle, movement, section and position in the set.

```text
Tidal · C352 · M3/6 · S3/10 · 11:00/30:00
```

Click the status item to open a larger dashboard above the editor. It adds the beat, bar within the section, remaining time, set pass and a progress bar.

## Install from GitHub

First, make sure you can boot TidalCycles in Pulsar with the [tidalcycles package](https://packages.pulsar-edit.dev/packages/tidalcycles) and GHCi. Then run this in a terminal with Git and Pulsar's package manager on your path.

```sh
ppm install kasparsj/pulsar-tidal-clock
```

Reload Pulsar. No edits to `BootTidal.hs` are needed. The clock expects a stream named `tidal` in the same window. The standalone `tidal-listener` interpreter is unsupported.

## Use the clock

Boot TidalCycles as usual, then open **Packages → Tidal Clock**.

| Command | What it does |
| --- | --- |
| **Start Clock** | Shows the current position in the running stream. Starting twice leaves one clock running. |
| **Toggle Dashboard** | Shows or hides the dashboard while the status bar keeps updating. |
| **Stop Clock** | Stops the clock and removes both displays. Your music keeps playing. |

Starting the clock midway through a set picks up the current cycle. It follows `setCycle` and `resetCycles`. After rebooting TidalCycles, choose **Start Clock** again.

## Plan a set

Open **Settings → Packages → pulsar-tidal-clock** to change the arrangement. The defaults give you a 30-minute set.

| Setting | Default | Result |
| --- | ---: | --- |
| BPM | 128 | 0.46875 seconds per beat |
| Beats per cycle | 4 | 1.875 seconds per cycle |
| Cycles per section | 16 | 30 seconds per section |
| Sections per movement | 10 | 5 minutes per movement |
| Movements | 6 | 30 minutes per set |

At cycle 960 the dashboard starts a new pass at movement 1, section 1. The cycle counter continues to follow Tidal. Each cycle counts as one bar in the dashboard.

**Time is calculated from the configured BPM.** Changing the tempo live changes how quickly the cycles advance. The displayed position and remaining time still use the configured tempo.

## How it works

The package sends [clock.tidal](clock.tidal) to the GHCi session managed by the Pulsar TidalCycles package. A background thread samples `streamGetnow tidal` four times per second and writes the cycle to a private temporary file. The clock sends no musical events and leaves the stream's timing unchanged. Stopping or disabling the clock removes the temporary file.

If updates stop for three seconds, the clock closes. Check the Tidal console for errors, confirm that `streamGetnow tidal` returns a cycle, then choose **Start Clock** again.

## Development

The clock uses the TidalCycles package's internal GHCi interface. Tested on macOS with Pulsar 1.131.1 and tidalcycles 4.3.0.

With `tidalcycles` installed beside this package and Tidal available to GHCi, run the integration test from the package directory.

```sh
pulsar --test spec
```

The test boots a silent stream with no OSC targets or Link synchronization. It checks live updates, dashboard controls, stopping and restarting the clock, and cleanup when GHCi exits.
