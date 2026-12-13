Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

dossier = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = dossier

' Lance python.exe en mode caché (0 = aucune fenêtre)
WshShell.Run "cmd.exe /c cd /d """ & dossier & """ && python app.py", 0, False

' Attend 2 secondes puis ouvre l'interface dans le navigateur par défaut
WScript.Sleep 2000
WshShell.Run "http://127.0.0.1:8000", 1, False