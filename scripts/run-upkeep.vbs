' Runs scripts/upkeep.js --run for an archive with no console window (the scheduled task from install-upkeep.ps1).
' Arguments: the path to node, the path to upkeep.js, the archive's folder. Output goes to _raw/upkeep/upkeep.log.
Set sh = CreateObject("WScript.Shell")
If WScript.Arguments.Count < 3 Then WScript.Quit 1
sh.CurrentDirectory = WScript.Arguments(2)
WScript.Quit sh.Run("""" & WScript.Arguments(0) & """ """ & WScript.Arguments(1) & """ --run", 0, True)
