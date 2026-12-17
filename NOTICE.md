# Pulsar Tidal Clock

Copyright © 2026 Kaspars (kasparsj) and contributors. Distributed under the [GNU GPL version 3 only](LICENSE), without warranty.

`clock.tidal` adapts the `streamHush` update from [Tidal 1.10.1](https://hackage.haskell.org/package/tidal-1.10.1) (`Sound.Tidal.Stream.UI`, copyright © 2025 Alex McLean and contributors) and the `setClock`/`setBPM` scheduler operations from [tidal-link 1.2.0](https://hackage.haskell.org/package/tidal-link-1.2.0) (`Sound.Tidal.Clock`, copyright © 2021 Pierre Krafft and contributors). Both packages declare GPL-3.0-only. Changes as of 2026-12-17: reject busy operations instead of waiting and check session ownership before dispatch.

Tidal, tidal-link and the [tidalcycles editor package](https://github.com/tidalcycles/pulsar-tidalcycles) are external prerequisites. Screenshots show the dashboard inside Pulsar. Third-party UI and marks belong to their respective owners.
