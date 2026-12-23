' Runs a kit script for an archive with no console window (the hourly Spotify task from install-upkeep.ps1 -Spotify).
' Arguments: the path to node, the path to the script, the archive's folder.
Set sh = CreateObject("WScript.Shell")
If WScript.Arguments.Count < 3 Then WScript.Quit 1
sh.CurrentDirectory = WScript.Arguments(2)
WScript.Quit sh.Run("""" & WScript.Arguments(0) & """ """ & WScript.Arguments(1) & """", 0, True)
