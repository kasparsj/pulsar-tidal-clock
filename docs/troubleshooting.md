# Connection and recovery

**No dashboard?** Check that Pulsar loaded the package after restart. Boot from a `.tidal` file using the default GHCi interpreter and check the Tidal console for errors. Put `` tidal `seq` putStrLn "tidal stream exists" `` on its own line in that file. With the cursor there, choose **Packages → TidalCycles → Eval** and check for the message in the console. Then choose **Packages → Tidal Clock → Start Clock** and **Toggle Dashboard**. Auto-Start can detect GHCi even if boot failed.

**Missing commands?** Check the [installed revision](../README.md#install-and-start) and start Clock in the current interpreter before evaluating the examples. On upgrade remove any old Clock startup line and restart GHCi.

**Invalid length or sections?** Open the gear and try `05:00` and `8`, then **Apply settings**. See [setting limits](user-guide.md#set-length-and-progress).

## Offline, conflicting or delayed commands

The bridge takes observations from the selected GHCi stream every 250 ms. Requests and observations live in a private local IPC directory (`~/.tidal-pulsar-clock-ipc` by default). Only one active registration can accept transport commands. The dashboard reports when the clock is offline or conflicted, disables live controls, and never replays requests on reconnect. A stale heartbeat expires after three seconds.

Pulsar logs command progress, results (including Hush), warnings and recovery details in the Developer Tools console under `[Tidal Clock]`. A busy Tidal scheduler action slot or pattern registry rejects the corresponding dashboard command immediately; the bridge does not wait to dispatch it later. Inspect the active action before deliberately trying again. A seek may be delayed by Tidal's scheduler and Link quantum. If confirmation is lost or times out, the console reports an unknown outcome. Check Tidal's actual position and patterns before deliberately sending another command. An already queued Tidal action may still take effect.

If an active bridge stops updating, check the Tidal console, choose Stop Clock, and then Start Clock. If a duplicate clock is reported, use the Stop Clock menu in the window that started each unwanted clock, or close the corresponding Tidal session when appropriate. Start Clock once in the intended GHCi after the duplicate is resolved. A failed Tidal OSC-listener bind also prevents the bridge from accepting writes. Resolve the reported port conflict, reboot TidalCycles in the intended window, then choose Start Clock again. Don't delete files for a live session. Stale registrations whose process is gone are pruned on a subsequent Start Clock. If the private directory's ownership or permissions are wrong, correct them only after identifying the exact directory and confirming no live owner.

If Stop Clock reports a cleanup failure, check the Tidal console and identify the specific registration directory `p-PID-token` inside the active IPC directory (`$profile/ipc` in the [isolated rehearsal](testing.md)). The PID identifies the GHCi process, and the token is the 32-character hexadecimal launch identifier. Only after identifying that same GHCi session and safely repairing the unexpected data causing the cleanup failure, evaluate this line in a `.tidal` file connected to that session.

```haskell
tidalPulsarStop "token"
```

Replace `token` with the exact launch token from the registration name. Do not remove a live registration directory or run the retry in a different GHCi. If the process has exited, the stale registration is handled at the next Start Clock.
