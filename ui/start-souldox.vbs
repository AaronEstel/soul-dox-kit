' Starts the Soul Dox viewer with no console window. Output goes to souldox.log next to this file.
' The archive is %SOULDOX_DATA% (set by install-startup.ps1 -Data), else the folder above ui\.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
data = sh.ExpandEnvironmentStrings("%SOULDOX_DATA%")
If data = "%SOULDOX_DATA%" Then data = fso.GetParentFolderName(dir)
sh.Run "cmd /c cd /d """ & data & """ && node """ & dir & "\server.js"" >> """ & dir & "\souldox.log"" 2>&1", 0, False
