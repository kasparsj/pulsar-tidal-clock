# 0.2.0-rc.3 · Release candidate

- Click **Link** on the dashboard or use **Enable**, **Disable** or **Toggle Ableton Link** in the Tidal Clock menu. Switching keeps the current score running.
- See changes made directly in Tidal. Rebooting restores the Link setting from your boot script.
- Clock rejects stale transport edits after it observes a Link change. If it cannot read Link state, it disables edits that depend on that state.
- When upgrading, stop Clock and start a fresh interpreter once to load the new bridge.

# 0.2.0-rc.2 · Release candidate

- Enable or disable automatic Clock startup on TidalCycles boot and reboot. The default is off.
- Pass whole cycle counts directly, as in `setLength 320`.
- Repeat a duration such as `setLength "05:00"` to recalculate the cycle span at the current tempo and meter.
- Follow the new musician quick start, user guide and troubleshooting guide.

# 0.2.0-rc.1 · Release candidate

Since 0.1.0: optional transport service v1, publisher-aware commands and observations, state v4 and linked request v2. Stop and restart the bridge with a fresh interpreter on upgrade. Includes a standalone Silent boot.
