import Sound.Tidal.Context
tidal <- startStream (defaultConfig {cCtrlListen = False, cEnableLink = False}) []
putStrLn "TEST_STREAM_READY"
