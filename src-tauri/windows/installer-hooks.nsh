; Usagii NSIS installer hooks (wired via bundle.windows.nsis.installerHooks).
;
; The app was renamed from "Uraura" (app.uraura.desktop) to "Usagii" (app.usagii.desktop).
; NSIS keys installs by PRODUCTNAME, so a new Usagii install would sit next to the old
; Uraura one instead of upgrading it. Before installing, silently run the old Uraura
; uninstaller in place.
;
; App data is never touched:
;   - The Tauri uninstaller only deletes app data when the "Delete app data" checkbox on
;     its confirm page is ticked ($DeleteAppDataCheckboxState = 1). That page doesn't run
;     with /S, so the variable stays 0 and %APPDATA%\app.uraura.desktop and
;     %LOCALAPPDATA%\app.uraura.desktop are kept.
;   - The uninstaller removes only its own files from the install dir, then runs a
;     non-recursive RMDir, so %LOCALAPPDATA%\Uraura\profiles survives. This hook also
;     deletes only named files and uses only non-recursive RMDir.
;   - Nothing here touches the keyring or any other per-user data.
; Usagii's legacy migration copies from those locations on first launch.
;
; Success is judged by whether uraura.exe is gone from the old install dir, not by the
; uninstaller's exit code (an aborted silent uninstall can still return 0).
;
; Any failure here is logged with DetailPrint and never aborts the Usagii install.

!define USAGII_LEGACY_PRODUCTNAME "Uraura"
!define USAGII_LEGACY_MAINBINARY "uraura.exe"
!define USAGII_LEGACY_MAINPROCESS "uraura"
!define USAGII_LEGACY_ENGINEBINARY "uraura-engine.exe"
!define USAGII_LEGACY_ENGINEPROCESS "uraura-engine"
!define USAGII_LEGACY_UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${USAGII_LEGACY_PRODUCTNAME}"

; Force-closes processes named PROCESS (no .exe) whose image lives under the old install dir
; $1, so an unrelated copy elsewhere (e.g. a dev build) is left alone. The dir is handed to
; PowerShell through an environment variable, so quotes or wildcard characters in the path
; can't break the command. Only if PowerShell can't be started at all does it fall back to
; `taskkill /IM`, which matches by name in the whole session. Uses $3.
!macro _USAGII_KILL_IN_DIR PROCESS BINARY
  System::Call 'kernel32::SetEnvironmentVariable(t "USAGII_LEGACY_DIR", t "$1")'
  nsExec::Exec `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = $$env:USAGII_LEGACY_DIR.TrimEnd('\') + '\'; Get-Process -Name '${PROCESS}' -ErrorAction SilentlyContinue | Where-Object { $$_.Path -and $$_.Path.StartsWith($$d, [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue; exit 0"`
  Pop $3
  System::Call 'kernel32::SetEnvironmentVariable(t "USAGII_LEGACY_DIR", p 0)'
  ${If} $3 == "error"
    DetailPrint "Could not start PowerShell; closing ${BINARY} by name"
    nsExec::Exec 'taskkill /F /T /IM ${BINARY}'
    Pop $3
  ${EndIf}
!macroend

; Uses $0..$4 (the caller saves and restores them). LogicLib only, no labels, so it can
; be inserted more than once. Reads ROOT in the current registry view.
!macro _USAGII_REMOVE_LEGACY_URAURA ROOT
  StrCpy $0 ""
  ReadRegStr $0 ${ROOT} "${USAGII_LEGACY_UNINSTKEY}" "UninstallString"
  ${If} $0 != ""
    ; UninstallString is written as "\"$INSTDIR\uninstall.exe\"", so strip the quotes.
    StrCpy $1 $0 1
    ${If} $1 == '"'
      StrCpy $0 $0 "" 1
    ${EndIf}
    StrCpy $1 $0 1 -1
    ${If} $1 == '"'
      StrCpy $0 $0 -1
    ${EndIf}
    ${GetParent} "$0" $1 ; $1 = old install dir
    StrCpy $4 "$1\uninstall.exe"

    ${If} $1 == ""
    ${OrIf} $0 != $4 ; LogicLib ==/!= compare case-insensitively
      DetailPrint "Previous ${USAGII_LEGACY_PRODUCTNAME} uninstall entry (${ROOT}) points at an unexpected path ($0); skipping"
    ${ElseIf} ${FileExists} "$0"
      DetailPrint "Removing previous ${USAGII_LEGACY_PRODUCTNAME} install (${ROOT}): $1"
      ; /S = silent (no app-data checkbox). _?= runs it in place and makes ExecWait block
      ; until it's done. It has to be the last argument and must not be quoted.
      ClearErrors
      ExecWait '"$0" /S _?=$1' $2
      ${If} ${Errors}
        StrCpy $2 "launch-failed"
      ${EndIf}

      ; If uraura.exe is still there (the uninstaller force-closes a running Uraura
      ; through Restart Manager in silent mode, but can fail, e.g. when the app runs
      ; elevated, and an aborted run may still exit 0), close it and retry once.
      ${If} ${FileExists} "$1\${USAGII_LEGACY_MAINBINARY}"
        DetailPrint "${USAGII_LEGACY_MAINBINARY} still present after uninstall (exit code $2); closing it and retrying"
        !insertmacro _USAGII_KILL_IN_DIR "${USAGII_LEGACY_MAINPROCESS}" "${USAGII_LEGACY_MAINBINARY}"
        Sleep 1000
        ClearErrors
        ExecWait '"$0" /S _?=$1' $2
        ${If} ${Errors}
          StrCpy $2 "launch-failed"
        ${EndIf}
      ${EndIf}

      ${If} ${FileExists} "$1\${USAGII_LEGACY_MAINBINARY}"
        DetailPrint "Could not remove the previous ${USAGII_LEGACY_PRODUCTNAME} install (exit code $2, ${USAGII_LEGACY_MAINBINARY} still present); continuing"
      ${Else}
        DetailPrint "Previous ${USAGII_LEGACY_PRODUCTNAME} install removed (exit code $2; user data kept)"
        ; A sidecar left running would keep its exe locked. Only the old engine name
        ; is targeted (the new one is usagii-engine.exe).
        ${If} ${FileExists} "$1\${USAGII_LEGACY_ENGINEBINARY}"
          !insertmacro _USAGII_KILL_IN_DIR "${USAGII_LEGACY_ENGINEPROCESS}" "${USAGII_LEGACY_ENGINEBINARY}"
          Sleep 500
          Delete "$1\${USAGII_LEGACY_ENGINEBINARY}"
        ${EndIf}
        ; Running in place, the uninstaller can't delete itself. Non-recursive RMDir
        ; only removes the dir if it's empty (it keeps e.g. a profiles\ subfolder).
        Delete "$1\uninstall.exe"
        RMDir "$1"
        ; An uninstaller that aborted before its own DeleteRegKey leaves a dead
        ; Add/Remove Programs entry; drop it once nothing runnable is left.
        ${IfNot} ${FileExists} "$1\uninstall.exe"
          DeleteRegKey ${ROOT} "${USAGII_LEGACY_UNINSTKEY}"
        ${EndIf}
      ${EndIf}
    ${Else}
      DetailPrint "Previous ${USAGII_LEGACY_PRODUCTNAME} uninstaller not found at $0; skipping"
      ; Drop the stale Add/Remove Programs entry only when nothing of the old app remains.
      ${IfNot} ${FileExists} "$1\${USAGII_LEGACY_MAINBINARY}"
        DeleteRegKey ${ROOT} "${USAGII_LEGACY_UNINSTKEY}"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  ; main's tauri.conf.json had no installMode, so the default is currentUser (HKCU).
  ; HKLM is checked as well in case of a per-machine install, in both registry views
  ; (the 32-bit installer writes to the WOW6432Node view by default). HKCU\Software isn't
  ; redirected, so one read suffices there. `lastused` restores the caller's view.
  !insertmacro _USAGII_REMOVE_LEGACY_URAURA HKCU
  SetRegView 64
  !insertmacro _USAGII_REMOVE_LEGACY_URAURA HKLM
  SetRegView lastused
  SetRegView 32
  !insertmacro _USAGII_REMOVE_LEGACY_URAURA HKLM
  SetRegView lastused
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend
